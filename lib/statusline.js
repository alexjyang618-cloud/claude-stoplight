// Claude Code's status line, as Telltale's source for plan usage.
//
// Claude Code's terminal UI runs one status line command (settings.json's
// statusLine) after every reply and hands it the session's data on stdin,
// including the 5-hour and weekly usage it has just been told by the API. (A
// session the Claude app hosts has no status line and never runs it.) Telltale
// registers a command that passes that data on to the widget, and nothing else:
//
//  - With no status line configured, the command is a single curl call that
//    prints nothing, so the status line stays blank.
//
//  - With one already configured, it is kept. Claude Code is pointed at a
//    small PowerShell script instead (the form Claude Code's docs give as
//    working whether it runs commands through Git Bash or PowerShell), which
//    forwards stdin to Telltale without waiting for it and then runs the original
//    command with the same input, through the same shell Claude Code would
//    have used, passing its output and exit code straight through. The
//    original entry is saved and put back, exactly, when Telltale's is removed.
//
// This file only builds and recognises those things; main.js reads and writes
// the files.

const { ROUTE: BASE, LEGACY } = require('./app');
const { until } = require('./limits');

const ROUTE = `${BASE}/statusline`; // in the plain command's URL
// the same under the widget's old name: one of ours still, to be replaced or taken out
const OLD_ROUTE = `${LEGACY.route}/statusline`;
// The same, for when what the widget answers is to be the status line: Claude
// Code shows what the command prints, and the command prints what comes back.
const SHOWN = `${ROUTE}/shown`;

const FILES = {
  wrapper: 'telltale-statusline.ps1', // by this name the wrapped one is recognised, wherever it is kept
  originalSh: 'statusline-original.sh', // the original command, for Git Bash
  originalPs1: 'statusline-original.ps1', // and for PowerShell
  shell: 'statusline-shell.txt', // which shell the wrapper found itself under
};

const fwd = (p) => String(p).replace(/\\/g, '/');

// the last line of the PowerShell copy of the original command
const PS_EXIT = 'if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }';

// `show`: the usage figures are to be seen in Claude Code's own status line,
// not only passed on. With the widget not running the call fails and prints
// nothing, so the line is blank, as it would be without `show`.
function plainCommand(port, show, route = ROUTE) {
  if (show) return `curl.exe -s -m 1 -X POST --data-binary "@-" http://127.0.0.1:${port}${route}/shown ; exit 0`;
  return `curl.exe -s -o NUL -m 1 -X POST --data-binary "@-" http://127.0.0.1:${port}${route} ; exit 0`;
}

// Forward slashes: Git Bash eats unquoted backslashes, and PowerShell takes either.
function wrapperCommand(dir) {
  return `powershell -NoProfile -ExecutionPolicy Bypass -File "${fwd(dir)}/${FILES.wrapper}"`;
}

function isCommand(sl) {
  return Boolean(sl && typeof sl === 'object' && sl.type === 'command' && typeof sl.command === 'string' && sl.command.trim());
}

// Only a command of a shape Telltale itself writes, under this name or the one
// before, is taken for its own: one of the user's that mentions the route or
// the file somewhere is theirs.

// The wrapper script this entry runs, or null when it is not our command for
// running one.
function wrapperPath(sl) {
  if (!sl || typeof sl !== 'object' || typeof sl.command !== 'string') return null;
  const m = /^powershell -NoProfile -ExecutionPolicy Bypass -File "([^"]+\/([^"\/]+))"$/.exec(fwd(sl.command.trim()));
  return m && (m[2] === FILES.wrapper || m[2] === LEGACY.wrapper) ? m[1] : null;
}

const isWrapper = (sl) => wrapperPath(sl) !== null;

// Does this entry run the wrapper kept in `dir`, as the whole of its command or
// as part of it?
function runsWrapper(sl, dir) {
  return Boolean(sl && typeof sl === 'object' && typeof sl.command === 'string' && fwd(sl.command).toLowerCase().includes(`${fwd(dir)}/${FILES.wrapper}`.toLowerCase()));
}

function isPlain(command) {
  const m = /\/\/127\.0\.0\.1:(\d{1,5})\//.exec(command);
  return Boolean(m) && [ROUTE, OLD_ROUTE].some((route) => [false, true].some((show) => command === plainCommand(m[1], show, route)));
}

function isOurs(sl) {
  if (isWrapper(sl)) return true;
  return Boolean(sl && typeof sl === 'object' && typeof sl.command === 'string' && isPlain(sl.command.trim()));
}

const clone = (v) => JSON.parse(JSON.stringify(v));

// What installing would make of settings.json's statusLine.
//   kind 'plain': no status line of the user's own; ours is the bare curl call
//   kind 'wrap':  the user's is kept, behind the wrapper; `original` is theirs
//   kind 'skip':  an entry we do not understand; leave it alone
// `current` is true when settings.json already says exactly this. `saved` is
// the original entry remembered from an earlier wrap.
function plan(settings, { port, dir, saved, show }) {
  const cur = settings && settings.statusLine;
  if (isWrapper(cur)) {
    const command = wrapperCommand(dir);
    return {
      kind: 'wrap',
      statusLine: Object.assign({}, cur, { type: 'command', command }),
      original: isCommand(saved) ? clone(saved) : null,
      current: cur.command === command,
    };
  }
  if (isOurs(cur) || cur === undefined || cur === null) {
    const command = plainCommand(port, show);
    return {
      kind: 'plain',
      statusLine: { type: 'command', command },
      original: null,
      current: Boolean(cur && cur.type === 'command' && cur.command === command),
    };
  }
  // (one that runs our wrapper as part of something else cannot go behind it:
  // the wrapper would run itself, over and over)
  if (isCommand(cur) && !runsWrapper(cur, dir)) {
    // their other keys (padding, refreshInterval...) keep applying
    return {
      kind: 'wrap',
      statusLine: Object.assign({}, cur, { command: wrapperCommand(dir) }),
      original: clone(cur),
      current: false,
    };
  }
  return { kind: 'skip', statusLine: cur, original: null, current: true };
}

// The user's entry put back together from the wrapper's own copy of their
// command (`text`), for when the widget's record of it is gone. The keys that
// were beside the command are still on the wrapper's entry. Null when the copy
// says nothing of theirs.
function fromCopy(sl, text) {
  if (!isWrapper(sl) || typeof text !== 'string') return null;
  const entry = Object.assign({}, sl, { command: text.replace(/\n+$/, '') });
  return isCommand(entry) && !isOurs(entry) ? entry : null;
}

// Take ours out of a settings object, putting back the entry it wrapped. A
// wrapper with nothing to put back stays where it is, since it is then all that
// still leads to the user's own status line; unless the script itself is
// `gone`, and the entry runs nothing. Returns true when the object changed.
function remove(settings, saved, gone) {
  if (!settings || !isOurs(settings.statusLine)) return false;
  if (!isWrapper(settings.statusLine)) delete settings.statusLine;
  else if (isCommand(saved)) settings.statusLine = clone(saved);
  else if (gone) delete settings.statusLine;
  else return false;
  return true;
}

// The wrapper is tried before settings.json is pointed at it: run once on a
// stand-in for what Claude Code sends (samplePayload), it must end well, print
// something (a status line that shows nothing through it is not one to risk),
// and forward what it was sent, which main.js hears on the port and says here
// (`heard`). It does not wait for its forward, so that is given a moment to
// land after it has ended.
//   start   starts the wrapper and gives it the sample: returns the program
//   end     ends it with everything it started (lib/renew.js: endTree): the
//           user's own command is what hangs, two programs further down, and
//           ending the wrapper alone would leave it there
// Returns { heard, done }: `done` resolves to { ok, why }, and never rejects.
//
// The trial always ends. Each thing it waits for has a time of its own, kept
// by a timer and not by the clock's time of day, which may be put back while
// it waits: the run, the forward, and the ending of a run that did not finish.
// Once it has ended nothing more comes of it, whatever the wrapper does next.
const TRIAL_RUN_MS = 20 * 1000;
const TRIAL_FORWARD_MS = 3 * 1000;
const TRIAL_END_MS = 10 * 1000;

function trial({ start, end, runMs = TRIAL_RUN_MS, forwardMs = TRIAL_FORWARD_MS, endMs = TRIAL_END_MS }) {
  let settle = null;
  const done = new Promise((resolve) => (settle = resolve));
  let over = false; // nothing the wrapper does from here on is anything to the trial
  let heard = false;
  let ran = false; // it has ended well and printed: only its forward is waited for
  let printed = 0;
  let timer = null;
  const finish = (ok, why) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    settle({ ok, why: ok ? null : why });
  };
  let child = null;
  try {
    child = start();
  } catch (err) {
    finish(false, err && err.message);
    return { heard: () => {}, done };
  }
  timer = setTimeout(() => {
    over = true;
    let said = false;
    const say = () => {
      if (said) return;
      said = true;
      clearTimeout(timer);
      settle({ ok: false, why: `it did not finish in ${Math.round(runMs / 1000)} s` });
    };
    timer = setTimeout(say, endMs);
    Promise.resolve()
      .then(() => end(child))
      .then(say, say);
  }, runMs);
  child.stdout.on('data', (chunk) => {
    printed += chunk.length;
  });
  child.on('error', (err) => finish(false, err && err.message));
  child.on('close', (code) => {
    if (over) return;
    // (the time it had to run in is done with: what is waited for below has its own)
    clearTimeout(timer);
    if (code !== 0) finish(false, `exit code ${code}`);
    else if (!printed) finish(false, 'the status line printed nothing through it');
    else if (heard) finish(true);
    else {
      ran = true;
      timer = setTimeout(() => finish(false, 'its forward never arrived'), forwardMs);
    }
  });
  return {
    heard: () => {
      heard = true;
      if (ran) finish(true);
    },
    done,
  };
}

// What to do once the wrapper has been tried. It carries the port it was
// written with (`tried`), so with the widget's `port` changed meanwhile it is
// built and tried afresh, however the trial went. `worked`: it passed;
// `wanted`: a status line of ours is still wanted at all.
// `deaf`: the port was not being listened on when the trial began (it was
// taken, and is tried for every half minute), and `hears`: it is now. A
// wrapper that failed in between had nowhere to forward to, and is tried
// again: the port being had asks for the status line too, but starts nothing
// while a trial is still going on.
function afterTrial({ worked, wanted, tried, port, deaf = false, hears = true }) {
  if (!wanted) return 'drop';
  if (tried !== port) return 'again';
  if (!worked && deaf && hears) return 'again';
  return worked ? 'install' : 'keep';
}

// The line Claude Code shows under the prompt, when the user wants the
// figures there: each limit as it stands, and how full this session's context
// is. A limit that is nearly used up is coloured (a terminal's own yellow and
// red) and says when it resets. One that could not be refreshed for a while
// says how old it is instead, and is not coloured. `bars`: lib/usage.js's snapshot; `context`:
// the percentage, or null.
const NEAR = 80;
const NEARLY_OUT = 95;
const MIN = 60 * 1000;
// (longer than the panel allows one before it is drawn old: opening the panel
// has the figures read again, and with nobody at it they are let grow this old
// while all is well: lib/usage.js: TIMER_AGE_MS, and ten minutes to the next look)
const STALE_MS = 30 * MIN;

function line({ bars, context, now, colour = true }) {
  const paint = (text, percent) => {
    if (!colour || percent < NEAR) return text;
    return `\x1b[${percent >= NEARLY_OUT ? 31 : 33}m${text}\x1b[0m`;
  };
  const parts = [];
  for (const b of bars || []) {
    if (!b || !Number.isFinite(b.percent)) continue;
    // a window that has reset since it was read starts again from nothing
    const rolled = Boolean(b.resetsAt && now >= b.resetsAt);
    const percent = rolled ? 0 : b.percent;
    // (one that is used up stays so until it resets, if it is known when)
    const age = Number.isFinite(b.asOf) ? now - b.asOf : 0;
    if (!rolled && age >= STALE_MS && (percent < 100 || !b.resetsAt)) {
      parts.push(`${b.label} ${percent}% (${until(age)} ago)`);
      continue;
    }
    const resets = !rolled && b.resetsAt && percent >= NEAR ? ` (resets in ${until(b.resetsAt - now)})` : '';
    parts.push(paint(`${b.label} ${percent}%${resets}`, percent));
  }
  if (Number.isFinite(context) && context !== null) parts.push(paint(`context ${context}%`, context));
  return parts.join(' \u00b7 ');
}

// The wrapper. Windows PowerShell 5.1 has to be able to run it, so: no
// ternaries, no null-conditional operators, and the bytes of stdin are passed
// on as bytes rather than through PowerShell's string pipeline, which would
// re-encode them.
function wrapperScript(port) {
  return `# Telltale's status line wrapper. The Telltale widget writes this file whenever it
# installs its status line, so edits here do not last.
#
# Claude Code runs it as the status line command. It hands the session data on
# stdin to Telltale (for the plan usage gauges) without waiting for it, then runs
# the status line that was configured before, with the same input, and passes
# its output and exit code straight through. If Telltale is not running, the
# first step fails silently and the second is unaffected.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$code = 0

# The shell Claude Code runs status lines through: Git Bash when it is
# installed, otherwise PowerShell. Whichever started this script is the one it
# picked; failing that, the same rule is applied here.
function Find-Shell {
  try {
    $me = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -Property ParentProcessId
    $parent = Get-Process -Id $me.ParentProcessId
    $name = $parent.ProcessName.ToLower()
    if (($name -eq 'bash' -or $name -eq 'sh') -and $parent.Path) { return @(('bash|' + $parent.Path), $true) }
    if (($name -eq 'powershell' -or $name -eq 'pwsh') -and $parent.Path) { return @(('powershell|' + $parent.Path), $true) }
  } catch {}
  $candidates = @()
  if ($env:CLAUDE_CODE_GIT_BASH_PATH) { $candidates += $env:CLAUDE_CODE_GIT_BASH_PATH }
  try {
    $dir = Split-Path -Parent (Get-Command git.exe -ErrorAction Stop).Source
    for ($i = 0; $i -lt 3 -and $dir; $i++) {
      $candidates += (Join-Path $dir 'bin\\bash.exe')
      $dir = Split-Path -Parent $dir
    }
  } catch {}
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Git\\bin\\bash.exe') }
  if (\${env:ProgramFiles(x86)}) { $candidates += (Join-Path \${env:ProgramFiles(x86)} 'Git\\bin\\bash.exe') }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\\Git\\bin\\bash.exe') }
  foreach ($c in $candidates) {
    if ($c -and (Test-Path -LiteralPath $c)) { return @(('bash|' + $c), $false) }
  }
  return @(('powershell|' + (Join-Path $PSHOME 'powershell.exe')), $false)
}

try {
  # the session data, as the bytes Claude Code sent
  $stdin = [Console]::OpenStandardInput()
  $buffer = New-Object System.IO.MemoryStream
  $stdin.CopyTo($buffer)
  $bytes = $buffer.ToArray()

  function Start-WithInput([string]$file, [string]$arguments, [bool]$quiet) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $file
    $psi.Arguments = $arguments
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    if ($quiet) {
      $psi.RedirectStandardOutput = $true
      $psi.RedirectStandardError = $true
    }
    $p = [System.Diagnostics.Process]::Start($psi)
    try { $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length) } catch {}
    try { $p.StandardInput.Close() } catch {}
    return $p
  }

  # 1. Telltale. Not waited for: the status line is no slower for it. Windows'
  # own curl, by its full path: started by bare name it would be looked for
  # in the session's working folder first, and that folder is someone's repo.
  try {
    $curl = Join-Path $env:SystemRoot 'System32\\curl.exe'
    if (Test-Path -LiteralPath $curl) {
      $null = Start-WithInput $curl '-s -o NUL -m 1 -X POST --data-binary @- http://127.0.0.1:${port}${ROUTE}' $true
    }
  } catch {}

  # 2. the status line that was configured before
  $shellFile = Join-Path $here '${FILES.shell}'
  $shell = $null
  try {
    $item = Get-Item -LiteralPath $shellFile -ErrorAction Stop
    if (((Get-Date) - $item.LastWriteTime).TotalHours -lt 12) {
      $shell = [string](Get-Content -LiteralPath $shellFile -TotalCount 1)
    }
  } catch {}
  if ($shell) {
    $shell = $shell.Trim()
    $at = $shell.IndexOf('|')
    if ($at -lt 1) { $shell = $null }
    elseif (-not (Test-Path -LiteralPath $shell.Substring($at + 1))) { $shell = $null }
  }
  if (-not $shell) {
    $found = Find-Shell
    $shell = $found[0]
    # only what the parent process showed is worth remembering
    if ($found[1]) {
      try { Set-Content -LiteralPath $shellFile -Value $shell -Encoding UTF8 } catch {}
    }
  }
  $at = $shell.IndexOf('|')
  $kind = $shell.Substring(0, $at)
  $exe = $shell.Substring($at + 1)
  if ($kind -eq 'bash') {
    $script = (Join-Path $here '${FILES.originalSh}') -replace '\\\\', '/'
    $run = Start-WithInput $exe ('"' + $script + '"') $false
  } else {
    $script = Join-Path $here '${FILES.originalPs1}'
    $run = Start-WithInput $exe ('-NoProfile -ExecutionPolicy Bypass -File "' + $script + '"') $false
  }
  $run.WaitForExit()
  $code = $run.ExitCode
} catch {
  # Claude Code shows only what a status line prints, so this is seen by
  # whoever runs the script by hand to find out why theirs has gone blank
  try { [Console]::Error.WriteLine('Telltale status line wrapper: ' + $_.Exception.Message) } catch {}
  $code = 1
}
exit $code
`;
}

// The files the wrapper needs beside it. `bom`: Windows PowerShell reads a
// script without a byte-order mark in the system's ANSI code page, which would
// garble any non-ASCII character in the original command; Git Bash, on the
// other hand, chokes on one.
function wrapperFiles(original, port) {
  const command = `${String(original.command).replace(/\r\n?/g, '\n').replace(/\n+$/, '')}\n`;
  return [
    { name: FILES.wrapper, text: wrapperScript(port), bom: true, eol: '\r\n' },
    { name: FILES.originalSh, text: command, bom: false, eol: '\n' },
    // run as a script file, PowerShell would exit 0 whatever the command did:
    // a command that failed still has to read as failed
    { name: FILES.originalPs1, text: `${command}${PS_EXIT}\n`, bom: true, eol: '\r\n' },
  ];
}

function encode({ text, bom, eol }) {
  const body = Buffer.from(text.replace(/\r\n?/g, '\n').replace(/\n/g, eol), 'utf8');
  return bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
}

// A stand-in for what Claude Code sends, for trying the wrapper before
// settings.json is pointed at it. `nonce` lets the widget recognise this
// payload when the wrapper forwards it. No rate_limits: it must not move the
// gauges.
function samplePayload(nonce, cwd) {
  return {
    cwd,
    session_id: '00000000-0000-4000-8000-000000000000',
    transcript_path: '',
    model: { id: 'claude-sample', display_name: 'Claude' },
    workspace: { current_dir: cwd, project_dir: cwd, added_dirs: [] },
    version: '2.1.0',
    output_style: { name: 'default' },
    cost: { total_cost_usd: 0, total_duration_ms: 0, total_api_duration_ms: 0, total_lines_added: 0, total_lines_removed: 0 },
    context_window: {
      total_input_tokens: 0,
      total_output_tokens: 0,
      context_window_size: 200000,
      used_percentage: 0,
      remaining_percentage: 100,
      current_usage: null,
    },
    exceeds_200k_tokens: false,
    telltale_selftest: nonce,
  };
}

// What may be left in the widget's folder from a wrapper written under its old name.
const OLD_FILES = [LEGACY.wrapper];

module.exports = {
  ROUTE,
  SHOWN,
  OLD_ROUTE,
  OLD_FILES,
  line,
  FILES,
  plainCommand,
  wrapperCommand,
  wrapperPath,
  runsWrapper,
  isCommand,
  isOurs,
  isWrapper,
  plan,
  TRIAL_RUN_MS,
  TRIAL_FORWARD_MS,
  TRIAL_END_MS,
  trial,
  afterTrial,
  fromCopy,
  remove,
  wrapperScript,
  wrapperFiles,
  encode,
  samplePayload,
};
