# Clawd 🚦

A lamp in the corner of your Windows desktop that shows what Claude Code is doing, so you can tab away without losing time:

| Lamp | Meaning |
|---|---|
| *(hollow ring)* | No Claude Code sessions running |
| 🟢 Green | Ready for your next prompt. *Done* beside it means a turn has finished that you haven't looked at |
| 🟡 Amber, a hand going round it | Claude is working, or the subagents it launched are |
| 🔴 Red, the wait time beside it | Claude is waiting on you (a permission prompt, a question, a plan to review) |
| 🔴 Red, *Stopped* beside it | A turn ended in an error, such as a rate limit. Green again once you have looked |

With several sessions running, the lamp shows the most urgent of them.

**At rest** all you see is the lamp, 36 px across. The rest of its window is transparent, and clicks on it pass straight through to whatever is beneath.

**Press Ctrl + Alt + J**, wherever you are, to go to the session that has waited on you longest. Press it again for the next, then for those that stopped or finished. With nobody waiting, it opens the panel. The keys can be changed in Settings.

**Rest the pointer on it** and a panel opens out of the lamp, away from the screen's corner: plan usage, your sessions, and a foot with the state in a word and how long it has held. Clawd is in the lamp's window, doing what Claude is doing. The panel shuts when the pointer leaves. A click on the tray icon opens it too, and holds it open for the keyboard: ↑ ↓ move, Enter goes to the session, Delete removes it, Esc shuts the panel.

**Point at something** in the panel and a plate opens beside it with the detail. Nothing in the panel moves to make room, and nothing is covered.

- **On a session**: the subagents it has running, each with its task, what it is doing and for how long (they leave the plate as they finish), the model and how full its context is, any commands left running in the background, and its folder.
- **On the usage**: how each figure stands against an even pace, when it runs out at this rate if it does, when it resets, and the tokens and sessions of the last 24 hours, 7 days and 30 days.

## Allow and deny from the panel

When Claude asks for permission, its row has **Allow** and **Deny** under the command. Claude Code's own prompt stays up in the session's window as well; the first answer counts, wherever it is given.

- **Allow** is for that one request. Anything lasting ("always allow…") is still chosen in the session's own window.
- **Deny** tells Claude that you said no and to carry on without it or ask you.
- **You can always read what you are allowing.** Point at the row and the plate has all of it: the whole command, or the file and the lines an edit changes. A command too long to show has no buttons.
- **A stray click does nothing**: the buttons work only once they have been in sight for a moment.
- Questions and plans are answered in the session's own window, where there is room to.
- A run in a script (`claude -p`) is never held up for an answer, and is refused as it always was.

It is on by default. **Settings → Sessions → Allow and deny from the panel** turns it off.

## The sessions

- **What each is doing** is under its name: *Edit: main.js*, *Waiting for 2 agents*, *Finished*, *Stopped: rate limit*. One that needs you says what for, in full: *Allow Bash?* and the command, or the question.
- **The most urgent is nearest the lamp.** The order holds still while the pointer is on the list, so a row never changes places as you go to click it. With more than fit, the list scrolls.
- **A click** brings that session's window to the front. It is found from the session's own process: the terminal window its console is in, or else the program it runs under, such as an editor or the Claude app. It cannot pick a tab within a window, or a session within the Claude app. If there is no window to be found, the row says so.
- **Context**: from 80% full, the row says so, since Claude Code compacts a conversation as it runs out of room. In a terminal the figure is Claude Code's own, of the room it has before it compacts. In the Claude app it is worked out from the session's transcript, of the model's whole context.
- **Subagents are part of their session**, never sessions of their own. When Claude launches some and stops to wait for them, the session goes on working until the last has reported back. A background *command* (a dev server, say) is different: Claude may never hear from it again, so the session is ready, and says what is still running.
- **Finished turns** are in bold until they have been in view for a moment. One scrolled out of sight stays marked.
- **Names**: a session is named after its project folder, or by the name you gave it with `/rename`; two in the same folder show Claude Code's own names for them (e.g. *alex-obsidian-e7* and *alex-obsidian-ec*).
- **Remove a session** with the cross that shows on its row under the pointer, or from its right-click menu. The panel stays open, and the row keeps its place until it shuts: click it to undo. A session in the Claude app reads *Ready* for as long as the app keeps it open. Removed, it stays off the panel and out of the lamp until it is put to use again. **Reset sessions** in the menu brings back any that are still running.
- **Notifications**: once a session has waited on you for 30 seconds (adjustable), Windows shows a notification naming the session and what it wants. Another comes when a turn of two minutes or more finishes, with the start of what Claude said, or when any turn ends in an error. Click one to go to the session. Each goes by itself once the wait is over, or the result has been looked at. **Snooze notifications for an hour** is in the tray menu.
- **A long wait**: after five minutes the lamp's housing turns red and the light blinks.

**Not shown: cloud sessions.** They run on another computer, which reads none of the settings on yours, so their hooks never reach the widget. Sessions in the Claude desktop app that run on this computer are shown.

## Plan usage

The same numbers as Claude Code's `/usage`: the 5-hour window, the weekly all-models window, and the weekly window for the top model (named by the API, e.g. *Fable*). Each has its percentage and the time until it resets.

The short line across each scale is an even pace: where it would stand by now if the whole window were used up exactly at its reset, so 50% halfway through the week. The figure beside it is how you stand against that: **−18%** in green is 18% in hand, **+18%** in amber is 18% more than lasts until the reset, and the part of the bar past the line is amber too. Near the limit the whole bar is coloured: amber from 75% if you are over the pace, and red from 90% whatever the pace. A window that has not begun has no line. See [Where the usage figures come from](#where-the-usage-figures-come-from).

**The tokens and sessions** on the plate come from Claude Code's own transcripts on this computer (`%USERPROFILE%\.claude\projects`), which record the usage of every reply. Every token a reply was billed for is counted, cache reads included, which is most of the total. None of a transcript's text is kept: only the counts, the times and the ids that tell one reply from the next, in `%USERPROFILE%\.claude-stoplight\activity.json`. Sessions on another computer or in the cloud are not counted.

## Clawd

He is always the same drawing, generated by `scripts/clawd-scenes.js`, and a pose only changes what he wears or holds: a lightbulb while he thinks, a laptop for edits, a magnifying glass for reads and searches, a hard hat and hammer for commands, a speech bubble when Claude asks you something, a glance at his watch while a permission prompt waits, a stopwatch while background commands run. He hops when a long turn finishes and flinches when a permission is denied or a turn fails. After three idle minutes he goes to bed.

## Moving it

Drag it by the lamp, open or shut, or by the panel's foot. The panel always opens towards the middle of the screen, so in the top-left corner it opens down and to the right. It lives only in the system tray (look in the hidden-icons overflow ^ menu), never in the taskbar or Alt-Tab. The icon there is the lamp too, in the same colours, for when a full-screen window covers the widget: drag it out of the overflow to keep it in sight.

## Install

Download **`Clawd-Setup-<version>.exe`** from the [latest release](https://github.com/alexjyang618-cloud/claude-stoplight/releases/latest) and run it. It installs per-user (no admin prompt) and starts with Windows by default. The installer is not code-signed, so Windows SmartScreen may stop it the first time; choose **More info → Run anyway**.

On first launch it registers its status hooks and its status line command in your user-level Claude Code settings (`%USERPROFILE%\.claude\settings.json`, or under `CLAUDE_CONFIG_DIR` if you have set that), after saving a timestamped backup next to it. When an update changes them, the next launch rewrites them the same way, backup included. The file is replaced in one step, never written in place, so nothing can find it half-written. Claude Code watches that file, so sessions already running normally pick the changes up by themselves; restart one if it doesn't. Either way, every session that is already running shows up in the widget right away (see below).

## How it works (and how it stays out of Claude's way)

Claude Code hooks fire on session events (prompt submitted, tool use, permission prompt, response finished…). Each hook is a one-line `curl.exe` call — built into Windows 10/11, no other software needed — that POSTs the event to the widget at `http://127.0.0.1:47615` and then **always exits 0**:

- output is fully suppressed, so nothing is ever injected into Claude's context,
- it decides nothing by itself. One hook, the one for permission prompts, stays open while a prompt is up so that it can pass on your answer if you give it in the panel; without a click on **Allow** or **Deny** it returns nothing, and Claude Code's own prompt is there all along. With that setting off, no hook returns anything,
- the hooks that fire on every tool call run in the background (`async`), so Claude never waits on them; the rest fire a few times per turn or per subagent and take well under 100 ms, capped at 1 s, with a 5 s hook timeout as a second safety net (the permission hook apart, which waits up to an hour),
- if the widget isn't running, the call fails instantly and silently — Claude is unaffected. The same goes for one that is waiting when the widget quits.

The widget just listens, tracks each session's state (what it and its subagents are doing, since when, and in which project folder), and draws the lamp. At rest it does next to nothing: while the panel is shut the only thing that moves is the hand going round the lamp, and only while Claude is working. It only takes events from local programs like curl: a request that carries a browser's `Origin` header, or is addressed to any host but `127.0.0.1` or `localhost`, is refused, so a web page can't feed it fake sessions. It also reads Claude Code's own list of running processes (`%USERPROFILE%\.claude\sessions\`, one small file per process) so that sessions already running or sitting idle when the widget starts appear immediately, each session is tied to its process and its name from the first moment, and a session disappears within about 20 s of its process exiting even if it never sent SessionEnd. It stores its own data in `%USERPROFILE%\.claude-stoplight\`.

## Where the usage figures come from

**Claude Code's status line**, for the 5-hour and weekly figures. After every reply, Claude Code in a terminal runs one status line command and hands it the session's data, including the usage the API has just reported to it. The widget registers a command that passes that data on, the same way the hooks do: one `curl.exe` call to `127.0.0.1` that prints nothing, so your status line stays blank. This needs no sign-in token and makes no request to Anthropic, and the figures are current whenever Claude Code is in use in a terminal.

- Only a terminal session has a status line. A session in the Claude desktop app's Code tab runs the hooks, so the lamp follows it, but it never runs the status line command, so its replies bring no usage figures.

- If you already have a status line of your own, it is kept. Claude Code is pointed at a small PowerShell script in `%USERPROFILE%\.claude-stoplight\` instead, which forwards the data to the widget without waiting for it and then runs your command with the same input, through the same shell Claude Code would have used, passing its output and exit code straight through. It costs your status line the time PowerShell takes to start. Before `settings.json` is changed the widget tries the wrapper on stand-in data; if your status line does not run cleanly through it, yours is left exactly as it was.
- Turning off **Settings → Plan usage → Read usage from the status line**, or removing the hooks from the tray menu, takes the command out again and puts back the entry it wrapped, exactly.

**The usage service** (`api.anthropic.com/api/oauth/usage`, read with the Claude Code sign-in token from `.credentials.json`), for the top model's weekly figure, which the status line does not carry, and for the other two before any session has replied. That service is undocumented and refuses anything that asks it often, so the widget asks rarely: when a turn ends or the panel is opened and its own figure is more than a quarter of an hour old, never more than once in five minutes, and never with a token that has expired (Claude Code renews its token only when it next runs, so an expired one just means Claude Code has been idle). After a refusal it waits as long as the service asks, or ten minutes, doubling each time up to an hour.

When a figure cannot be refreshed, nothing is reported as an error. The figure stays up; once it is a quarter of an hour old it is drawn dim with its age (*40m ago*) in place of its reset time, and when its reset time passes it returns to zero. What went wrong is noted in `%USERPROFILE%\.claude-stoplight\liveness.log`. The last figures are remembered across restarts.

**Claude Code's own saved answer.** Claude Code keeps the usage service's last answer to it in its config file (`cachedUsageUtilization` in `.claude.json`). The widget reads that when it is newer than what it holds: no token, no request.

**If you work only in the Claude app**, the first two sources dry up: the app's sessions run no status line, and the sign-in token is renewed only when Claude Code itself makes a request from a terminal session (it lasts about eight hours). So when the token has expired and a figure is wanted, the widget has Claude Code renew it, by running what you would type at a terminal:

```
claude -p /usage --setting-sources local --strict-mcp-config --no-session-persistence
```

- `/usage` run this way is not a conversation: nothing is sent to a model, and it takes a second or two. Claude Code renews its sign-in to ask the usage service, and saves the answer where the widget reads it.
- The run is kept to itself: none of your settings are loaded, so none of your hooks fire for it; none of your MCP servers are started; no transcript is saved. It runs in `%USERPROFILE%\.claude-stoplight\usage-renewal\`, and by that folder the widget keeps it out of the sessions list.
- The widget never handles the sign-in's refresh token or writes Claude Code's credentials. It only looks at what Claude Code leaves behind.
- It happens at most once in a quarter of an hour, and after a run that left the sign-in expired (signed out, offline, no `claude` on this computer) not again for half an hour, doubling up to six hours. Each run is noted in `liveness.log`.
- **Settings → Plan usage → Keep Claude Code signed in** turns it off.

With no figure at all (Claude Code is not installed, or was never signed in on this computer), the panel reads *Usage appears when Claude replies in a terminal*: one reply there brings the figures and a sign-in the widget can keep renewed.

## Where the activity figures come from

From Claude Code's own transcripts on this computer: the `.jsonl` files under `projects` in its config folder (`%USERPROFILE%\.claude`), where it saves every reply with the usage the API reported for it. Nothing is asked of Anthropic for them, and no sign-in is used.

- **What is counted.** Every token a reply was billed for: what was sent, what came back, and what was written to and read from the prompt cache. Cache reads are most of the total, as they are in Claude Code's own figures, which is why a day's work runs to tens of millions. A row's tooltip gives the four parts.
- **Each reply once.** A reply is written down once for each block of its content, and again in the transcript of a session resumed from it. Replies are told apart by their ids and counted once.
- **Sessions.** A session counts towards a window if any reply of its was sent in it. A subagent's transcript belongs to the session that started it.
- **What is read.** Only a reply's usage counts, its time, and the ids that tell one reply and one session from the next. None of a transcript's text is kept. The widget keeps its own books of this (a line per reply) in `activity.json` in its data folder, so each transcript is read once and after that only from where the last reading stopped.
- **When.** A few seconds after the widget starts, and each time the tile opens (at most once in 20 seconds).
- **What is not there.** Sessions that ran somewhere else: on another computer, or a cloud session in the Claude app. Their transcripts are not on this computer.

## Tray menu & settings

Right-click the tray icon (or the widget itself): open **Settings**, reset sessions if the lamp gets stuck (a session whose Claude Code process has exited is dropped automatically, even if it never sent SessionEnd), toggle *Start with Windows*, install/remove the Claude Code hooks (the status line command goes with them), check for updates, or quit. Drag the widget anywhere; where the lamp is, is remembered. Leave it against a screen edge and it stays docked to that edge: if you later hide, resize or move the taskbar, or change displays, it follows the edge instead of floating where the taskbar used to be.

Settings lets you change:

Every change takes effect as you make it.

- **Size** (70–150%).
- **Dim when idle** — fades the lamp when it is green or unlit.
- **Click through when idle** — when green/unlit, clicks pass straight through the lamp to whatever is beneath it. Hovering still opens the panel, and an open panel takes clicks as usual.
- **Notifications** — for a session that is waiting on you, and how long it waits first (default 30 s); for a long turn that finishes, or any that ends in an error; and whether they play the Windows notification sound (off by default).
- **Plan usage** — whether to read usage from Claude Code's status line, and whether to have Claude Code renew its sign-in when it lapses (both on by default; see above).
- **Allow and deny from the panel** — see above (on by default).
- **Go to whoever needs you** — the keys that do it. Click, then press others; Backspace for none.
- **Forget silent sessions after** — fallback for a silent session whose process could not be identified: how long it lingers before it's forgotten (default 6 h). Normally a session disappears within about 20 s of its Claude Code process exiting.
- **Listen port** — changing it restarts the listener and re-installs the hooks and the status line command automatically.

## Auto-update

The installed app checks this repo's [GitHub Releases](https://github.com/alexjyang618-cloud/claude-stoplight/releases) for a new version at launch and once a day, and downloads it in the background. A notification says when it is ready; **Restart to install** is then in the tray menu, and otherwise it installs the next time Clawd quits. Nothing takes the keyboard from you. **Check for updates…** in the same menu looks at once.

Each release is tagged `v<version>` and carries the three files of one `npm run dist` build: the setup exe, its `.blockmap`, and `latest.yml`. The updater reads `latest.yml` to find the installer, so the three always travel together under the names the build gave them.

A fork that wants its own update channel sets `build.publish.owner` in `package.json` to its GitHub username before building.

## Uninstall

1. Right-click the tray icon → **Remove Claude Code hooks** (this also removes the status line command, and restores yours if you had one).
2. Uninstall *Clawd* from Windows Settings → Apps.
3. Optionally delete `%USERPROFILE%\.claude-stoplight\`. Do step 1 first: if Clawd wrapped a status line of your own, the wrapper lives in that folder.

## Building from source

```
npm install
npm start        # run in dev
npm test         # unit tests
npm run dist     # build dist/Clawd-Setup-<version>.exe
npm run release  # publish that build as GitHub release v<version>
```

`npm run release` publishes with the [GitHub CLI](https://cli.github.com) once the version's commit is pushed; the release notes are that version's section of `CHANGELOG.md`.

Every push is also built and tested on a Windows machine by GitHub Actions (`.github/workflows/build.yml`): the unit tests, the status line wrapper run for real through Git Bash and PowerShell, and a scripted run of the widget itself, from source and from the built app. A commit whose message contains `[release]` is then published as the release for its version, if everything before it passed.

The scripted run is also there to use by hand: start the app with `CLAWD_SMOKE` set to a folder and it plays a short session at itself, saves a picture of each step there with `report.json`, and exits. Point `CLAWD_DATA_DIR` and `CLAUDE_CONFIG_DIR` at scratch folders first, so it touches neither your widget's data nor your Claude Code settings.

If port `47615` clashes with something on your machine, pick a different port in Settings.

## License

[MIT](LICENSE). The Inter font files in `renderer/fonts` are under the SIL Open Font License (`renderer/fonts/OFL.txt`).
