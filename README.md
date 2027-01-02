# Telltale

A lamp in the corner of your Windows desktop that shows what your coding agents are doing, so you can tab away without losing time. It follows **Claude Code** and **Codex**: both at once, or whichever of them you use, on this computer and [in the cloud](#cloud-sessions).

| Lamp | Meaning |
|---|---|
| *(hollow ring)* | No sessions running |
| Green | Ready for your next prompt. *Finished* beside it means a turn has finished that you haven't looked at, and goes once you have opened the panel |
| Amber, breathing | An agent is working, or the subagents it launched are |
| Red, *Needs you 4m* beside it | An agent is waiting on you (a permission prompt, a question, a plan to review) |
| Red, *Stopped* beside it | A turn ended in an error, such as a rate limit. Green again once you have looked |

With several sessions running, the lamp shows the most urgent of them, whichever agent's it is.

**Around the light is a ring**, open at the bottom: a gauge of the limit that binds first, which is one already reached, else the one that runs out soonest, else the fullest. It is filled as far as that limit is used, in amber or red when the limit is heading for trouble, and never in green, which is a session's colour. With no usage figures there is no ring. **Settings → Plan usage → The lamp's ring shows** sets it to one limit of your choosing instead.

**At rest** all you see is the lamp, 36 px across, with a word beside it when there is something to say: how long you have been waited for, that a turn has stopped or finished, or, with none of those, a limit at red (*Week full in 42m*, *Claude week used up for 1d 1h*). *Finished* (or *2 finished*) is said until you have opened the panel on it: that is having seen it, and when the panel shuts the word has gone, however briefly it was open. Once you have opened the panel on a limit that is used up, its line gives way to a small timer beside the lamp, whose ring is what is left of the wait (a limit whose window has no known length, as a spending cap's, keeps its line); it stays until the limit resets, and slides in behind the lamp whenever the panel opens. The rest of its window is transparent, and clicks on it pass straight through to whatever is beneath.

**Press Ctrl + Alt + J**, wherever you are, to go to the session that has waited on you longest. Press it again for the next, then for those that stopped or finished. With nothing to go to, it opens the panel. The keys can be changed in Settings.

**Rest the pointer on it** and a panel opens out of the lamp, along the edge of the screen:

- **Usage**: a bar for each of each agent's limits (the first four, where it has more), with a tick where an even pace would be, and where the limit is heading (see [Plan usage](#plan-usage)).
- **Sessions**, one to a row, the most urgent nearest the lamp. One that is waiting on you has under its row what it is asking and the buttons to answer it.
- **The lamp**, at the end of the sessions.

The opened lamp has a light for each session (up to 18, the most urgent first), in its colour: round for Claude's, square for Codex's, and hollow for one that runs in the cloud, as on the rows. The ring is round them still.

The panel shuts when the pointer leaves. A click on the tray icon opens it too, and holds it open for the keyboard: Up and Down move through each agent's usage, the sessions and the lamp, in the order they lie on screen; Enter goes to a session, Delete hides it, PageUp and PageDown scroll a plate that is taller than it has room for, and Esc shuts the panel.

**Point at something** in the panel and a plate opens beside it, level with it, on the side away from the screen's edge, with the detail. Nothing in the panel moves to make room.

- **On a session**: how it stands; whose it is and its model; its folder and the branch that is on; what you last asked it and, once it has finished, the start of what the agent said (which is how two sessions in one project are told apart); the call it is on, in full, and how long that has taken; the subagents it has running, each with its task, what it is doing and for how long (five of them, and how many more there are); any commands left running in the background (four at most); how full its context is, when that is known; its permission mode when that is not the usual one; the tokens it has used, and for Claude Code in a terminal what it says the session has cost and how many lines it has changed.
- **On an agent's usage**: how old the figures are; of each limit (six at most of Codex's), when it resets, where an even pace would be by now and, if it runs out first, at what time; that agent's tokens and sessions of the last 24 hours, 7 days and 30 days; which models the week's tokens went to when there was more than one, each with a bar for its share (the fourth is all the rest together, where there are more); and a bar for each of the last fourteen days (fewer when the earliest had nothing, though never under a week), with the busiest named. Point at a day to read it.
- **On the lamp**: what the ring shows, and the day's work. How many turns were finished today, how long they took, how often you were waited for and for how long in all, the tokens used; the same for the last seven days; and which agents and projects the week's tokens went to. The panel opens with the pointer on the lamp, so this plate waits until the pointer has been off it and come back.

The plate stays while the pointer is on it, so a long command can be scrolled through, and it does not change to something else while the pointer is on its way there.

## Claude Code and Codex

Telltale follows whichever of the two is on this computer, and both when both are. Nothing needs choosing: an agent that is not installed is simply not there, and one installed later is picked up within a minute. **Settings → Agents** turns either off.

| | Claude Code | Codex |
|---|---|---|
| Sessions in a terminal | Yes | Yes |
| Sessions in the desktop app | Yes, those that run on this computer | Yes, those that run on this computer |
| Sessions in the cloud | Yes: see [Cloud sessions](#cloud-sessions) | If you turn it on: it takes Codex's sign-in |
| Runs in a script | `claude -p`: shown, never held for an answer | `codex exec`: shown, never held for an answer |
| How it is followed | Hooks in its settings | Its own session files; one hook, for permission prompts |
| Allow and deny from the panel | Yes, for as long as the prompt is up | Yes, for the first 20 seconds, while you are away from its window |
| Usage | 5-hour, weekly, the top model's week, monthly spend | Whatever windows the plan has: 5-hour and weekly on most |

**Codex asks you to trust its hook.** Codex runs a hook only once its user has agreed to it. Telltale adds one line to `%USERPROFILE%\.codex\hooks.json`, and the next time Codex starts it asks whether to trust it (in the Codex app: Settings, Hooks). Until you do, everything else works: sessions, what they are doing, usage. What is missing is the red lamp while Codex waits for your permission, which only the hook can tell of. **Settings → Agents** says how the hook stands: installed, waiting for your trust, trusted, or turned off in Codex.

## Allow and deny from the panel

When an agent asks for permission, its row has **Allow** and **Deny** under the command. The agent's own prompt is in the session's window as well; the first answer counts, wherever it is given.

- **Allow** is for that one request.
- **Always allow**, for Claude Code, is between the two when Claude Code has a rule to offer: it allows the request and adds the rule that Claude Code itself suggests, so it does not ask again, kept where Claude Code would keep it. The plate says what the rule is and how far it reaches (*Bash(npm run deploy:\*) in this project*) before you press it. Only a rule that allows something is ever offered.
- **Deny** tells the agent that you said no and to carry on without it or ask you.
- **You can always read what you are allowing.** Point at the row and the plate has all of it: the whole command, or the file and the lines an edit changes. A request too long to show has no buttons.
- **A stray click does nothing**: the buttons work only once they have been in sight for a moment, where they are. If a row moves under the pointer, its buttons wait again.
- Questions and plans are answered in the session's own window, where there is room to.
- A run in a script is never held up for an answer.

**Codex's prompt is held only briefly.** Codex waits for its hook before it shows its own prompt, so while the panel has the request, Codex's window does not. Telltale therefore holds one for at most 20 seconds from when Codex asks, and only when you are not at that session's window: if you are, or the moment you come to it, Codex asks you there as it always did. One too long to show is not held at all. After the 20 seconds the row still says what is being asked, without the buttons, and a click takes you to the window to answer. A request that Codex's own reviewer is deciding is not shown unless it is still undecided after half a minute.

It is on by default. **Settings → Sessions → Allow and deny from the panel** turns it off for both.

## The sessions

- **Each is one row**: its mark, its name, what it is about, and at the end how it stands and since when (*Ready 4m*, *Working 40s*, *Needs you 1m*, *Finished 12m ago*, *Stopped 31m ago*). What it is about is the call it is on while it works (*Edit: main.js*, *Shell: npm test*, *2 subagents at work*, *Compacting the conversation*), and otherwise the start of what you last asked it, or a command left in the background (*Still running npm run dev*), or why it stopped. One that needs you says what for, with *Allow Bash?* on the row and the command or the question under it.
- **Whose it is** is the shape of its mark: round for Claude's, square for Codex's. A mark that is hollow is a session [in the cloud](#cloud-sessions). The plate says both in words.
- **The most urgent is nearest the lamp.** The order holds still while the pointer is on the list, so a session never changes places as you go to click it. With more than fit, the list scrolls, a whole row at a time.
- **A click** brings that session's window to the front. It is found from the session's own process: the terminal window its console is in, or else the program it runs under, such as an editor or a desktop app. It cannot pick a tab within a window, or a session within an app. Where its process leads to no window, one with the folder's name in its title is brought forward instead. That is a guess, so what the session had to show still counts as unread. If there is no window to be found, the row says so.
- **Context**: from 80% full, the row says so where it has room, since an agent compacts a conversation as it runs out of it. The plate has the figure whenever it is known, or only the tokens where it is not known how many the model holds.
- **Subagents are part of their session**, never sessions of their own. When an agent launches some and stops to wait for them, the session goes on working until the last has reported back. A background *command* (a dev server, say) is different: the agent may never hear from it again, so the session is ready, and says what is still running. (The command itself is not written to disk. After Telltale is restarted, and for a session it finds already running one, it says only *Still running a background command*.)
- **Finished turns** are in bold until you have seen them. Opening the panel on *Finished* is having seen every one it counted, whether or not its row came into view: they stay in bold for as long as the panel is open, so that you can tell which they were, and are plain the next time. A turn that finishes while the panel is open was not what you opened it on: it is in bold until its row has been in view for a moment, and one scrolled out of sight stays marked. *Needs you* and *Stopped* are not looked away like this: the one stays until it is answered, the other until its row has been in view.
- **Names**: a session is named after its project folder, or by the name you gave it (`/rename` in Claude Code, or the name Codex has for the thread); two in the same folder are told apart by the agent's own names for them. One in your own user folder is called *Home*.
- **Hide a session** with the word **Hide** that shows at the end of its row under the pointer (not on one that is asking you something, where it would be over the buttons), with the Delete key, or with **Remove from the list** in its right-click menu. The panel stays open, and the session keeps its place until it shuts: click it to undo. Hidden, it stays off the panel and out of the lamp until it is put to use again; taken back, it shows as it is by then. **Reset sessions** in the menu brings back any that are still running.
- **Right-click a session** to go to its window, open its folder, copy its folder's path, or copy the command that resumes it (`claude --resume …`, `codex resume …`).
- **Take up a session that has ended.** The tray menu's **Resume a session** lists the last dozen that you had typed something into, hidden ones among them (runs in a script are not), each with how long ago it ended. Choosing one opens a terminal in its folder (Windows Terminal if you have it and it opens, else a plain console) with its agent resuming it. **Start a session in** does the same for a new one, in any of the folders lately used; with both agents followed there is one such menu for each.
- **Idle sessions can put themselves away.** With **Settings → Sessions → Put away idle sessions after** set to a number of hours, a session nobody has used for that long is taken off the list as if you had hidden it, and is back the moment it is used. Never one with a result you have not looked at, or commands still running. Off (0) by default.
- **Notifications**: once a session has waited on you for 30 seconds (adjustable), Windows shows a notification naming the session and what it wants. Another comes when a turn of two minutes or more finishes, with the start of what the agent said, or when any turn ends in an error; neither comes for a result in the window you are looking at. Click one to go to the session. Each goes by itself once the wait is over, or the result has been looked at. **Snooze notifications** in the tray menu holds them off for half an hour, an hour, four hours, or until tomorrow morning (the next eight o'clock).
- **On your phone too**, if you want: give Telltale the address of an [ntfy](https://ntfy.sh) topic (**Settings → Notifications**) and each of these is posted there as well, and so is each about [plan usage](#plan-usage). What Telltale says of itself (an update that is ready, Codex's hook to be trusted) is not. It is off until you give an address, and it is the one thing Telltale sends anywhere: the session's name and what it is asking, as the notification on the computer reads. **Send a test** tries it.
- **A long wait**: after five minutes the lamp's housing turns red and the light blinks (not while the panel is open, nor with Windows' animation effects turned off).
- **Out of the way of a film or a game**, if you want: with **Settings → Widget → Hide over full-screen apps** on, the widget is hidden while a full-screen window is in front on its display. A panel you opened yourself, from the tray or by the shortcut, is not hidden; one left open by the pointer resting on it is. It comes back when that window goes, or at once when an agent needs you.

## Cloud sessions

A session that runs on its maker's servers tells this computer nothing: it runs none of your hooks and writes none of the files Telltale reads. That is Claude Code on the web (a session started at claude.ai/code, on your phone, in the Claude app's cloud, or sent there with `claude --cloud`) and a Codex Cloud thread. The only one who knows of such a session is the service, so the service is asked for the list of them, and each is a row on the panel like any other: working, waiting on you, finished.

- **What a row has**: a hollow mark, in its state's colour, round or square as its agent's are: the session is not here. Then its title, and what it is doing or asking, where the service says. Its plate has the repository and the branch it works in.
- **A click opens its page** in your browser, which is where it is read and answered. There is nothing to allow or deny from the panel.
- **The lamp and the notifications** take it as any session: red while it waits on you, a notification once it has waited a while, another when a long turn finishes. What was already so when Telltale started, or after hours without an answer from the service, is shown as it stands and is not announced as news.
- **Seen here is seen.** Claude's service calls a finished turn unread until the session has been opened on its page, and a turn it calls unread is marked as finished here. Once you have seen it on the widget it is not marked again, at the next answer or after a restart, for as long as the service lists the session; only something the session finishes after that is new. Turning Claude's cloud sessions off, or Claude itself, or signing in to another account, forgets what you had seen with everything else that was known of them. (That you saw it is kept on this computer, with what is known of the session. The service is told nothing, and is asked no more often.)
- **How long it is listed**: for as long as it works, and otherwise for twelve hours after anything last happened in it (the services go on listing a session for weeks). **Hide** takes one off sooner, and it is back when it is at work again or asks you something. Signed in to another account, the first one's cloud sessions leave the widget, and the new account's show the next time the list would have been asked for anyway.
- **Not listed**: a session that runs on a computer of yours and is only steered from elsewhere (Remote Control), which the computer it runs on shows; the runs of a scheduled task; and sessions you have archived.

**How seldom the services are asked.** Neither says how often it may be asked, and the usage service has shown how strict an unpublished limit can be. So the list is asked for as if it had a strict one:

- **One request** answers for every session. There is never a request for one session, nor for a second page.
- **By the clock**: every 3 minutes while a cloud session is working; every 10 while one waits on you or has finished and is still listed; every 30 when there is none, which is how one started somewhere else comes to be noticed at all.
- **On a look**: when the panel is opened and the list is more than 2 minutes old; when the widget starts or the computer wakes and it is more than 5.
- **After you have gone to one**, for ten minutes it is asked as often as if it were working, since what you do there is what changes it.
- **Never twice within a minute**, whatever asks. What is owed is written down before a request goes out, so a restart is no way round it; and a request that cannot be written down does not go.
- **A refusal is waited out.** Told it asks too often, the widget waits as long as the service says (up to a day), or 10 minutes, doubling up to 2 hours; and for a day after, it asks half as often. A renewed sign-in does not shorten that wait. A sign-in that is itself refused is tried again when it changes, or half an hour later (6 hours for *not allowed*); an address that no longer answers, after a day; a dropped connection after 2 minutes, doubling up to 30.

That comes to about 20 requests an hour while a cloud session works and 2 an hour when none does. A cloud session is also no reason to ask after the plan's usage figures unprompted. When the list cannot be had (signed out, offline, refused), nothing is reported as an error: the rows stay as they were last known, and after an hour a session last seen working is no longer said to be. An answer that is not a list (the service has changed) leaves them as they were too.

**Claude Code's are shown by default.** Anthropic is asked (`api.anthropic.com/v1/code/sessions`, the list Claude Code itself reads for `--teleport`) with the Claude Code sign-in from `.credentials.json`, the one the usage figures are asked for with. When that has lapsed while a cloud session is working or waiting, Claude Code renews it as it does for the figures. **Settings → Agents → Show its cloud sessions** turns it off.

**Codex's are off until you turn them on**, because they cannot be had the way everything else of Codex's is. Codex on this computer has no way to list them (its `codex cloud` command went in 0.175, and its app-server knows only the threads that are here), so the list is asked of the service Codex's own cloud mode reads (`codex-cloud-backend.chatgpt.com/v1/threads`), and that wants Codex's sign-in. With the setting on, the access token is read from `%USERPROFILE%\.codex\auth.json` at the moment of each request, held for as long as the request takes, sent to that one host, and never written down or renewed: Codex renews it when it runs, and if it has not run for ten days or so the rows wait until it does. With the setting off, that file is never read. Three things are not as with Claude's:

- The service says only whether a thread is at work, waiting on you (for your permission, or for an answer), or neither. So a thread is called finished only when Telltale saw it working before, a failed turn reads as a finished one, and what it is asking is on its page and not on the row.
- A thread with no name goes by what it was first asked, or by its folder.
- A click opens the page of ChatGPT's that hands the thread to the Codex app.

Both lists come from services their makers have not documented. If one changes, its rows stop being brought up to date, and nothing else is affected.

## Plan usage

A limit is so much to use in so much time, and what matters is how the one stands against the other. So each limit has a bar, filled as far as what you have used, with a tick where an even pace would be by now: the pace that would use the whole window exactly at its reset.

```
 Claude  Max 5x                         Used  At this pace    Resets in
 5 hours       ▓░░░░░░░░░░░░░░░░░│░       5%  Reaches 5%            26m
 Week          ▓▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░│░      71%  Reaches 83%         1d 1h
 Week · Fable  ▓▓▓▓▓▓▓▓▓▓▓░░░░░░░│░      56%  Reaches 66%         1d 1h

 Codex  Plus
 5 hours       ░░░░░░░░░░░░░░░░░░░░       0%  Not started             –
 Week          ▓▓│░░░░░░░░░░░░░░░░░       9%  Just lasts         6d 10h
 ──────────────────────────────────────────────────────────────────────
 ● Home   What is listening on port 47615, and is…      Ready 4m     ◔
```

- **The bar** is what you have used. One that stops short of the tick is in hand; one that runs past it has been used ahead of an even pace.
- **At this pace** says where that leads. *Reaches 83%* is what will have been used by the reset. *Just lasts* is within a point or two of an even pace, either side. *Full in 42m* runs out before it resets, and *Limit reached* has. A window that has not begun says *Not started*, one in its first moments *Too soon to say*, and one whose reset has passed since it was last read *Has reset*.
- **Resets in** is how long until the limit starts again.
- **Colour says where a limit is heading**, not how full it is: amber when it runs out before it resets, red when it is at its limit, or at 90% or more and over the pace.
- **A limit that is reached holds the shorter ones**: with the week used up, the five hours read *Waits for the week*. A model's own limit and a spend limit are left out of this.

An agent with no figures yet is not listed.

**Claude's figures** are the same numbers as Claude Code's `/usage`: the 5-hour window, the weekly all-models window, and the weekly window for the top model (named by the API, e.g. *Fable*). An account with a monthly spend limit has a fourth, **Spend**, with what has been spent and of how much in place of where it is heading.

**Codex's figures** are those of its `/status`: the windows the plan has, known by their length (5-hour and weekly on most plans, monthly on some), and any further limits the service names.

**When a limit is nearly used up, Telltale says so**: a notification at 80% and at 95% of any of them, naming the agent when both have figures, with what is left and when it resets, each once per window. (A spend limit given no reset time is warned of once, and again only after it has been back under 80%.) And when a window you had nearly used up (90% or more) resets, another, which is when you can get back to work. An agent you have turned off sends neither. **Settings → Notifications → Notify about plan usage** turns these off.

**The icon by the clock says it too**: rest the pointer on the tray icon for the state and each agent's figures in a line, without opening anything. An agent's line ends with when the oldest of its figures was read, once that is more than a quarter of an hour ago.

**In Claude Code's own status line**, if you want them there: **Settings → Plan usage → Show usage in Claude Code's status line** puts Claude's figures and how full the session's context is on the line under the prompt (*5h 42% · Week 61% · context 37%*). It is off by default, and only for someone with no status line of their own.

See [Where the usage figures come from](#where-the-usage-figures-come-from).

## Moving it

Drag it by the lamp, open or shut, or at rest by the word beside it. The panel always opens towards the middle of the screen, so in the top-left corner it opens to the right and downwards, with the plate to its right. It lives only in the system tray (look in the hidden-icons overflow ^ menu), never in the taskbar or Alt-Tab. The icon there is the lamp too, in the same colours, for when a full-screen window covers the widget: drag it out of the overflow to keep it in sight.

## Install

Download **`Telltale-Setup-<version>.exe`** from the [latest release](https://github.com/alexjyang618-cloud/claude-stoplight/releases/latest) and run it. It installs per-user (no admin prompt) and starts with Windows by default. The installer is not code-signed, so Windows SmartScreen may stop it the first time; choose **More info → Run anyway**.

On first launch it sets up whichever agents it finds:

- **Claude Code**: its status hooks and its status line command go in your user-level settings (`%USERPROFILE%\.claude\settings.json`, or under `CLAUDE_CONFIG_DIR` if you have set that).
- **Codex**: its one hook goes in `%USERPROFILE%\.codex\hooks.json` (or under `CODEX_HOME`), and a notification says that Codex will ask you to trust it.

If the hooks cannot be put in at that first start (the file is not valid JSON, or another program is holding it), Telltale tries again until they are in: a minute later, then less and less often, up to once an hour. The same goes for hooks that are in but could not be brought up to date (after a change of port, say): until they can be, they go on as they were. A try that fails leaves nothing behind, not even its backup. Hooks you have removed are not put back.

Before either file is changed a timestamped backup is saved next to it (the newest ten are kept). Only Telltale's own entries are ever touched: a hook of yours stays as it is, even one in the same group as one of Telltale's. The file is replaced in one step, never written in place, so nothing can find it half-written. If the backup cannot be saved, or the file cannot be replaced (another program is holding it, say), it is left as it was and Telltale says so. Sessions already running show up in the widget right away.

### Coming from Clawd

Telltale is what Clawd became in 3.0, and an installed Clawd updates to it by itself. The update replaces the program and its shortcuts; "Start with Windows" carries over; the settings, the sessions, the usage figures and the books are copied from `%USERPROFILE%\.claude-stoplight\` to `%USERPROFILE%\.telltale\` the first time Telltale starts; and the hooks in Claude Code's settings are rewritten in place under the new name (old ones go on working meanwhile). The old folder is left as it was and can be deleted. A shortcut you had pinned to the taskbar may need pinning again.

## How it works (and how it stays out of the agents' way)

### Claude Code

Claude Code hooks fire on session events (prompt submitted, tool use, permission prompt, response finished…). Each hook is a one-line `curl.exe` call (built into Windows 10/11, no other software needed) that POSTs the event to the widget at `http://127.0.0.1:47615` and then **always exits 0**:

- output is fully suppressed, so nothing is ever injected into Claude's context,
- it decides nothing by itself. One hook, the one for permission prompts, stays open while a prompt is up so that it can pass on your answer if you give it in the panel; without a click it returns nothing, and Claude Code's own prompt is there all along. With that setting off, no hook returns anything,
- the hooks that fire on every tool call run in the background (`async`), so Claude never waits on them; the rest fire a few times per turn or per subagent and take well under 100 ms, capped at 1 s, with a 5 s hook timeout as a second safety net (the permission hook apart, which waits up to an hour),
- if the widget isn't running, the call fails instantly and silently, and Claude is unaffected.

It also reads Claude Code's own list of running processes (`%USERPROFILE%\.claude\sessions\`, one small file per process) so that sessions already running when the widget starts appear immediately, each is tied to its process and its name from the first moment, and a session disappears within about 20 s of its process exiting even if it never said it had ended.

### Codex

Codex writes each session down as it goes, in `%USERPROFILE%\.codex\sessions\`, and holds a lock on a small file for as long as the session is open. Telltale reads those, and nothing else is asked of Codex for it:

- **A session is there** while its lock is held, and gone within about 20 s of the lock being let go of. The program holding the lock is the one whose window a click goes to.
- **What it is doing** is read from the end of its file as it grows: the prompt, each call and its result, the tokens, the commands it leaves running and their end, the end of the turn or what stopped it. Only what the panel shows is kept, and only in memory. What is written down, to know the session by after a restart, is what is written of Claude's too: how it stood and since when, its folder, name, model and process, why its last turn stopped, and that a command was left running. No prompt, reply or command is.
- **Subagent threads** belong to the session that started them. Threads Codex opens for itself (to review a request, to compact a conversation) are not sessions.
- **A session that was not touched for six hours** when the widget starts is left alone until it is used.

The one thing the files do not say in time is that Codex is waiting for your permission: that is written only once you have answered. So there is one hook, for that: `PermissionRequest`, a line that runs a small script in Telltale's data folder, which POSTs the request to the widget with `curl.exe` and exits 0. The line itself never changes (the port is in the script), so Codex does not ask you to trust it twice. If the widget is not running the script returns at once with nothing, and Codex asks as it always did.

### Both

The widget listens, tracks each session's state, and draws the lamp. At rest it does next to nothing: while the panel is shut the only thing that moves is the light in the lamp, which breathes while an agent is working. It takes events only from local programs like curl: a request that carries a browser's `Origin` header, or is addressed to any host but `127.0.0.1` or `localhost`, is refused, so a web page can't feed it fake sessions. It stores its own data in `%USERPROFILE%\.telltale\`. Apart from looking for its own updates, it sends nothing anywhere, with three exceptions that are yours to turn off: Anthropic's usage service is asked for the figures only it has (see below), each agent's service is asked for your [cloud sessions](#cloud-sessions) (Codex's only if you turn that on), and notifications go to your phone if you have given an address for that.

## Where the usage figures come from

### Claude

**Claude Code's status line**, for the 5-hour and weekly figures. After every reply, Claude Code in a terminal runs one status line command and hands it the session's data, including the usage the API has just reported to it. The widget registers a command that passes that data on, the same way the hooks do: one `curl.exe` call to `127.0.0.1` that prints nothing, so your status line stays blank. This needs no sign-in token and makes no request to Anthropic.

- Only a terminal session has a status line. A session in the Claude desktop app runs the hooks, so the lamp follows it, but its replies bring no usage figures.
- If you already have a status line of your own, it is kept. Claude Code is pointed at a small PowerShell script in `%USERPROFILE%\.telltale\` instead, which forwards the data to the widget without waiting for it and then runs your command with the same input, through the same shell Claude Code would have used, passing its output and exit code straight through. Before `settings.json` is changed the widget tries the wrapper on stand-in data; if your status line does not run cleanly through it, yours is left exactly as it was.
- Turning off **Settings → Plan usage → Read Claude's usage from its status line**, or removing the hooks, takes the command out again and puts back the entry it wrapped, exactly. Your entry is written down before `settings.json` is changed, and if it cannot be, nothing is changed. Should that record be lost later, your command is read back from the copy beside the wrapper; with neither, the wrapper is left where it is rather than taken out, and the log says so. How full a session's context is then comes from its transcript, as for one in the Claude app.

**The usage service** (`api.anthropic.com/api/oauth/usage`, read with the Claude Code sign-in token from `.credentials.json`), for the top model's weekly figure, which the status line does not carry, and for the other two when the status line has not brought them. That service is undocumented and refuses anything that asks it often, so the widget asks rarely, and only at these times:

- When it starts (or Claude Code is turned on in Settings), and when the pointer comes onto the widget or the panel is opened: if the 5-hour or weekly figure is more than five minutes old, or the service's last answer more than a quarter of an hour old.
- When a turn ends: if that answer is more than a quarter of an hour old.
- Every ten minutes, and on waking from sleep, while a Claude Code session is on the widget: if the 5-hour or weekly figure, or that answer, is more than twenty minutes old.

Never twice within five minutes, whatever prompts it and however often the widget is restarted, and never with a token that has expired. After a refusal, or an answer with no figures in it, it waits ten minutes, doubling each time up to an hour, or as long as the service asks if that is longer (up to a day). A sign-in the service turns down (401 or 403) is tried again after half an hour. A dropped connection or a timeout costs no more than the five minutes. A wait survives a restart, and a renewed sign-in token does not shorten it. Only a wait for a sign-in the service turned down ends when the token changes.

**Claude Code's own saved answer.** Claude Code keeps the usage service's last answer to it in its config file (`cachedUsageUtilization` in `.claude.json`). At each of the times above (and every ten minutes whether or not anything is running), once the last answer the widget holds is more than five minutes old, it reads that file too and takes whatever there is newer than its own: no token, no request.

**If you work only in the Claude app**, the first two sources dry up: the app's sessions run no status line, and the sign-in token is renewed only when Claude Code itself makes a request from a terminal session. So when the token has expired and a figure is wanted, the widget has Claude Code renew it, by running what you would type at a terminal:

```
claude -p /usage --setting-sources local --strict-mcp-config --no-session-persistence
```

- `/usage` run this way is not a conversation: nothing is sent to a model, and it takes a second or two.
- The run is kept to itself: none of your settings are loaded, so none of your hooks fire for it; none of your MCP servers are started; no transcript is saved. It runs in `%USERPROFILE%\.telltale\usage-renewal\`, and by that folder the widget keeps it out of the sessions list.
- The widget never handles the sign-in's refresh token or writes Claude Code's credentials.
- It happens at most once in a quarter of an hour, and after a run that left the sign-in expired not again for half an hour, doubling up to six hours.
- **Settings → Plan usage → Keep Claude Code signed in** turns it off.

### Codex

**Its session files.** With every reply, Codex writes down the limits the service has just told it. While Codex is in use the figures are current for the reading.

**Codex itself**, when what the files say has grown old. Codex has a small server built in for the programs that drive it (`codex app-server`), and it answers the question in under a second with Codex's own sign-in, which Telltale never sees: `%USERPROFILE%\.codex\auth.json` is looked for, to know whether Codex is signed in, and not read for this. (It is read for one thing only, and only if you ask for it: [Codex's cloud sessions](#cloud-sessions).) It is asked when the widget starts or the panel is opened and the figures are more than five minutes old. A limit that is some model's own is in no session file unless the session runs under it, so while your plan has one the figures count as being as old as Codex's last answer, and it is asked at the same pace even while you work. While a Codex session is on the widget it is also asked unprompted once they are more than twenty minutes old, which is looked at every ten minutes and when a Claude turn ends (so usually every twenty to thirty minutes). It is never asked twice within five minutes, however often the widget is restarted. After a failure (Codex not answering, or not being found) it is left alone for ten minutes, doubling up to an hour, and a restart does not shorten that either.

### When a figure cannot be refreshed

Nothing is reported as an error. The figure stays up; once it is a quarter of an hour old it is drawn dim, and its agent's line says when it was read (a limit that is reached stays as it is until it resets, since an agent at its limit sends nothing newer; one with no reset time grows old like any other). When its reset time passes it returns to zero. What went wrong is noted in `%USERPROFILE%\.telltale\liveness.log`. The last figures are remembered across restarts.

With no figure at all for any agent, the panel says what would bring one.

## Where the activity figures come from

From the agents' own records on this computer: Claude Code's transcripts (the `.jsonl` files under `projects` in `%USERPROFILE%\.claude`) and Codex's session files, both of which record the usage the service reported for every reply. Nothing is asked of anyone for them, and no sign-in is used.

- **What is counted.** Every token a reply was billed for: what was sent, what came back, and what was written to and read from the prompt cache. Cache reads are most of the total, which is why a day's work runs to tens of millions.
- **Each reply once.** Replies are told apart by their ids and counted once, however many times a record repeats them.
- **The windows.** *24 hours* and *30 days* are counted back from now. *7 days* are today and the six days before it, as the day's work beside them is counted.
- **Sessions.** A session counts towards a window if any reply of its was sent in it. A subagent's record belongs to the session that started it.
- **What is read.** Only a reply's usage counts, its time, the model that gave it, the folder the session was in, and the ids that tell one reply and one session from the next. None of the text is kept. The widget keeps its own books of this (a line per reply) in `activity.json` in its data folder, so each file is read once and after that only from where the last reading stopped.
- **When.** A few seconds after the widget starts, and each time the panel opens (at most once in 20 seconds), and again when an agent is turned on or off.
- **What is not there.** Sessions that ran somewhere else: on another computer, or in the cloud.

**The day's work** (turns, time worked, waits) is counted by the widget itself as it watches the sessions, and kept as bare counts, a line a day, for today and the sixty days before it, in `stats.json` beside it.

## Tray menu & settings

Right-click the tray icon (or the widget itself): the sessions, each with what it is doing (click one to go to its window); **Settings**; snooze notifications; resume a session that has ended, or start one in a recent folder; reset sessions if the lamp gets stuck; toggle *Start with Windows*; install or remove each agent's hooks; check for updates; or quit. Drag the widget anywhere; where the lamp is, is remembered. Leave it against a screen edge and it stays docked to that edge: if you later hide, resize or move the taskbar, or change displays, it follows the edge.

Settings is one window with its groups down the side. Every change takes effect as you make it.

**Widget**

- **Size** (70–150%).
- **Appearance**: light or dark with Windows, or one of them always.
- **Dim when idle**: fades the lamp when it is green or unlit, unless a limit is at red.
- **Click through when idle**: when green or unlit, clicks pass straight through the lamp to whatever is beneath it. Hovering still opens the panel, and an open panel takes clicks as usual.
- **Hide over full-screen apps**: see above (off by default).
- **Start with Windows.**

**Agents**

- **Follow Claude Code**, and its hooks: installed or not, with a button for either. **Show its cloud sessions** (on by default).
- **Follow Codex**, and its hook: installed or not, and whether Codex has been told to trust it. **Show its cloud sessions** (off by default: see [Cloud sessions](#cloud-sessions)).
- **Their files**: the folders each keeps its settings in, opened for you.

An agent that is not on this computer cannot be turned on, and says so.

**Notifications**

- For a session that is waiting on you, and how long it waits first (default 30 s); for a long turn that finishes, or any that ends in an error; for a limit that is nearly used up or has reset; and whether they play the Windows notification sound (off by default).
- **Send them to your phone too**: an ntfy address, and a button that sends a test.

**Plan usage**

- **The lamp's ring shows**: the limit that binds first, or one limit of your choosing, of any agent you follow. A limit at red is said beside the resting lamp either way.
- Whether to read Claude's usage from Claude Code's status line, whether to show it there, and whether to have Claude Code renew its sign-in when it lapses (see above). Codex's needs no setting up.

**Sessions**

- **Go to whoever needs you**: the keys that do it. Click, then press others; Backspace for none.
- **Allow and deny from the panel**: see above (on by default).
- **Put away idle sessions after**: see above (0, never, by default).
- **Forget silent sessions after**: fallback for a silent session whose process could not be identified: how long it lingers before it's forgotten (default 6 h).
- **Port**: changing it restarts the listener and puts the new one where the hooks will find it.

**About**

- The version, and a look for a newer one; reset sessions; and the folder and the log Telltale keeps, opened for you.

## Auto-update

The installed app checks this repo's [GitHub Releases](https://github.com/alexjyang618-cloud/claude-stoplight/releases) for a new version at launch and once a day, and downloads it in the background. A notification says when it is ready; **Restart to install** is then in the tray menu, and otherwise it installs the next time Telltale quits. Nothing takes the keyboard from you. **Check for updates…** in the same menu looks at once.

Each release is tagged `v<version>` and carries the three files of one `npm run dist` build: the setup exe, its `.blockmap`, and `latest.yml`. The updater reads `latest.yml` to find the installer, so the three always travel together under the names the build gave them.

A fork that wants its own update channel sets `build.publish.owner` in `package.json` to its GitHub username before building.

## Uninstall

1. Right-click the tray icon → **Remove Claude Code hooks** (this also removes the status line command, and restores yours if you had one) and **Remove the Codex hook**, whichever are there.
2. Uninstall *Telltale* from Windows Settings → Apps.
3. Optionally delete `%USERPROFILE%\.telltale\`, and `%USERPROFILE%\.claude-stoplight\` if you came from Clawd. Do step 1 first: if Telltale wrapped a status line of your own, the wrapper lives in that folder, and so does the script Codex's hook runs.

## Building from source

```
npm install
npm start        # run in dev
npm test         # unit tests
npm run dist     # build dist/Telltale-Setup-<version>.exe
npm run release  # publish that build as GitHub release v<version>
```

`npm run release` publishes with the [GitHub CLI](https://cli.github.com) once the version's commit is pushed; the release notes are that version's section of `CHANGELOG.md`.

Every push is also built and tested on a Windows machine by GitHub Actions (`.github/workflows/build.yml`): the unit tests, the status line wrapper run for real through Git Bash and PowerShell, and a scripted run of the widget itself, from source and from the built app. A commit whose message contains `[release]` is then published as the release for its version, if everything before it passed.

The scripted run is also there to use by hand: start the app with `TELLTALE_SMOKE` set to a folder and it plays a short session of each agent at itself, saves a picture of each step there with `report.json`, and exits. It keeps to that folder: its own data, a stand-in for Claude Code's settings and a stand-in for Codex's home are all made inside it, so it touches nothing of yours.

To run a second copy beside an installed one, point `TELLTALE_DATA_DIR`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` at scratch folders and give it another port in its `config.json`.

If port `47615` clashes with something on your machine, pick a different port in Settings. The new one is listened on before anything is changed: if it cannot be had either, Telltale stays on the one it was using, and the page says so.

## License

[MIT](LICENSE). The Inter font files in `renderer/fonts` are under the SIL Open Font License (`renderer/fonts/OFL.txt`).
