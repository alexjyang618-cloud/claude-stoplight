// A real console window with a real program in it, opened the way a user
// would, for checking that lib/windows.js finds it (the tests and the scripted
// run use it, on Windows only).
//
// The program writes its own process id to a file, so whether it is running is
// known without asking the code being checked. The file is in a temporary folder
// of its own, which is gone again once it has been read, or given up on.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function openConsole(title, timeoutMs = 20000) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'telltale-console-')), 'pid.txt');
  const inside = `[IO.File]::WriteAllText('${file.replace(/'/g, "''")}', [string]$PID); Start-Sleep 90`;
  const opener = spawn('cmd.exe', ['/d', '/s', '/c', `"start "${title}" powershell.exe -NoProfile -Command "${inside}""`], {
    windowsVerbatimArguments: true,
    stdio: 'ignore',
  });
  let trouble = null;
  opener.on('error', (err) => {
    trouble = err.message;
  });
  try {
    for (const until = Date.now() + timeoutMs; Date.now() < until && !trouble; await wait(100)) {
      try {
        const pid = Number(fs.readFileSync(file, 'utf8'));
        if (pid) return { pid, close: () => spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }) };
      } catch {}
    }
    throw new Error(`no console opened (${trouble || 'the program in it was not heard from'})`);
  } finally {
    try {
      fs.rmSync(path.dirname(file), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {}
  }
}

module.exports = { openConsole };
