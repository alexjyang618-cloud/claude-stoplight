# Changelog

## 3.4.1 (2027-01-01)

**Some of the last fixes in 3.4.0 were themselves wrong**, and went out read by nobody but their writer. Two reviewers read them after the release; this puts right what they found, and each change here has been read by someone other than whoever wrote it.

**Fixed: what you are asked to allow**

- **A request could go unmentioned when two were asked for the same file or address at once.** Two changes to one file, or two fetches of one page, waiting behind another request, were taken for one request asked twice: when the first was answered, the second was still up in Claude Code with the lamp back at Working. Where they are not held for the panel (*Allow and deny from the panel* is off), each is now kept until it is itself answered. (Where both are held, as they are by default, the result of the first can still end the second, wherever the first was answered, as in 3.3.0: that is next.)
- **A Codex request found again after a restart could be named for the wrong command, or not found.** It is found while any call of its turn may be its own, and named only when it is known which; where it is not, it reads *Allow Shell?* and says that Codex is asking in its own window.
- **With the clock put back, a Codex request nobody had answered could be taken down**, when another conversation in the same app started a command. Which came first is told by the order things were seen in.

**Fixed: what counts as seen**

- **A result could be marked as seen that nobody had seen.** Opening the panel, a row in view, or a click on a cloud session marked the session, and where it had finished again in the moment between, or stopped on an error while the browser was starting, the new result lost its mark; for a cloud session, for good. Each now says which result it saw, and only that one is marked.
- **When the shortcut cannot bring a window forward, the panel opens to say so, and that opening counted as having looked at everything finished.** It no longer does. A cloud session whose page cannot be opened from the shortcut now says so.

**Fixed: the status line**

- **Trying the status line's wrapper could go on for hours**, with the clock put back while it was being tried, or with Windows slow to end a status line that had hung; and meanwhile the status line could be neither installed nor taken out. Every wait in the trial has a limit of its own.
- **Ending a status line that had hung could, in a rare moment, have ended another program** that had been given its process number. It is ended in the same breath as it is found to be running.
- **A port that was taken at the start and was had while the wrapper was being tried** has the wrapper tried again.

**Fixed: limits**

- **A spending cap that was warned of before it had a reset time** says that it has reset when it has, and not at the next look.

## 3.4.0 (2027-01-01)

**The lamp's one light divides into the sessions' lights as the panel opens, and a limit that is used up becomes a small timer beside the lamp once you have seen it.** *Finished* beside the lamp goes once you have opened the panel on it. And every part of the program was read again for faults and for work done for nothing, after the large additions of 3.2 and 3.3.

**The light divides**

- **Opening the panel, the one light becomes the many as a cell divides**: it stretches, narrows to a waist and parts, and the lights take their own shapes as they part and their own colours once they have. (One session alone has the same light in the same place, and nothing moves.) Before, the one light was cut to the many, the only step of the opening that was not drawn. Two lights part like an hourglass, three to six like a clover, more as a cluster budding, for any number of sessions; past eighteen, the eighteen the lamp has room for.
- **It takes as long as the lamp's own movement**, 0.38 s, and leaves nothing running behind it. A light that is at work breathes through it. Shutting the panel is as quick as it was, and where Windows asks for less motion nothing moves.

**The wait for a limit's reset is a timer once you have seen it**

- **That a limit is used up is still said in full first**, beside the lamp: *Codex 5-hour limit used up for 2h 14m*. Open the panel on that line, and from when it shuts the lamp has a small timer beside it and no line (for a limit whose window has a known length, which all but a spending cap have): a ring as long as the share of the limit's window that is still to wait, with a hand to its end, which winds back to nothing as the reset comes. It is amber beside the dial's red: the dial says the limit is used up, the timer how long there is to wait.
- **When the panel opens the timer slides in behind the lamp**, as a lesser gauge is put away behind the main one, and comes out again when the panel shuts.
- **The next window that is used up is said in full again.** That a line has been looked at is kept with the window it was said of, so a restart does not say it twice. With two limits used up, the one you have not seen yet is said, and once you have seen both, the timer is for the one that resets first. Only the wait for a reset gives way to the timer: *Needs you*, *Stopped*, *Finished*, *full in 42m* and a limit with no reset time are said as they were (though, as before, a limit that is only nearly full is not said while another is used up). To a screen reader the lamp still says the line.

**Finished goes once you have seen it**

- **Opening the panel on *Finished* is having seen it.** With *Finished* or *2 finished* beside the lamp, open the panel, by the pointer, from the tray icon or with the shortcut, and every turn the word counted has been seen: when the panel shuts the word has gone, however briefly it was open, and so has the notification of a long turn. Before, a turn was seen only once its own row had been in view for most of a second, so a glance at the panel left the word standing, and a row that was out of sight kept it there until it had been scrolled to.
- **While the panel is open the rows are as they stood.** The turns that had finished stay in bold and in their places until it shuts, so that you can still tell which they were, unless the session does something more meanwhile. The next time they are plain.
- **A turn that finishes while the panel is open** was not what you opened it on. It is marked until its row has been in view for a moment, as before, and one that never was is still *Finished* when the panel has shut.
- ***Needs you* and *Stopped* stay until they are dealt with**, as before. With a limit used up behind *Finished*, that limit's line is what stands beside the lamp next, in full: it has not been looked at yet.
- **A cloud session you have seen here stays seen.** Claude's service goes on calling a finished turn unread until the session is opened on its page, and Telltale took its word each time it met the session afresh: at every start the turn was new again, and the only way to be rid of *Finished* for good was to open the session in a browser. What you have seen on the widget is now kept with what is known of the session. The service's word is gone by only for something the session has finished since, which is new as it is for any session. Nothing is kept of a session the service no longer lists, the service is told nothing, and it is asked no more often.

**Fixed: what Codex asks you to allow**

- **Restarting Telltale while Codex waited for permission left the lamp on Working**, with Codex still waiting in its own window. The request is found again when Telltale starts, where its call still has no result. It is answered in Codex: it has no buttons here by then. (A command you allowed while Telltale was shut reads as still asked until it has its result.)
- **With several Codex subagents at work, a command one of them ran could take another's request off the lamp** while it was still unanswered.
- **A Codex request on the panel lost its Allow and Deny** when a different command of the same session reported that it was still running.
- **A Codex command allowed within a moment of being asked about could leave the lamp on Needs you** for as long as the command ran.
- **After a change of port that could not be written at once, Codex's requests went to the old port** until a restart.

**Fixed: Codex sessions**

- **Restarting could mark a Codex result you had already looked at as new again**, and count it twice in the day's work, when the session had used subagents.
- **A thread closed in the desktop app and taken up again in a terminal while Telltale was shut** could open the desktop app's window when you went to it.
- **A session could stay off the panel after being taken up again**, when its earlier file had been archived. One that opened, and asked for permission, while Telltale was still reading the others at its start could vanish.
- **Removing a Codex session's row could be undone a second later** by something the session had done just before you removed it.
- **A web search showed as still running, with a clock, after it had finished.** A thread renamed while it sat idle kept its old name.
- **A subagent from an older version of Codex counted as a session of its own** in the day's work, with its tokens under *Unknown*.

**Fixed: Claude Code's sessions**

- **When two tool calls of one reply both asked for leave, answering one could put the lamp back to Working** while Claude Code still waited for the other. Each request stays up until it is itself answered, and one that can be answered on the panel is shown before one that cannot.
- **A background subagent's prompt that was up when Telltale was restarted stayed as Needs you** after it was answered, and after the subagent had finished.
- **A session taken off the list while it worked came back by itself** when its turn ended with a command left running; and an idle one did when /config was opened in it.
- **A session resumed from the tray menu and then closed could drop out of Resume a session**, if Telltale had been restarted in between.
- **Turning Claude Code off in Settings while two of its requests were held for the panel stopped half way**: its cloud sessions went on being asked about, and the sessions were not saved.
- **A clock put forward after a session began dropped that session as dead**, and a clock put back left one reading Working for as long as it was put back by.
- **A session started under a process id that another program had used not long before could drop off the panel a moment after it appeared**, and come back as one Telltale no longer knew the window of.
- **A session was marked as seen when its window had been found but Windows had not brought it to the front.** The row now says so when the window would not come forward.

**Fixed: cloud sessions**

- **A cloud session went on reading Working while the network was down.** After an hour with no answer from the service it is no longer said to be at work, and twelve hours after anything last happened in it, it leaves the list.
- **A Claude cloud session waiting for your permission was announced again**, and counted as another wait, each time anything else happened in it; and one you had hidden while it waited came back.
- **A cloud session you hid while it worked came back by itself** after the computer had been off for the night. One you hid and then gave new work, after twelve quiet hours, stayed hidden through the whole turn.
- **Signing in to another account left the first account's cloud sessions on the widget.**
- **A Claude cloud session that its service reports as failed vanished.** It is shown as stopped.
- **Turning cloud sessions off and on again while the list was being asked for brought back the answer that was on its way.** A cloud turn was counted twice in the day's work when Telltale was started again within a minute of its ending.
- **After signing in to another account and restarting, sessions of the new account that had been waiting for hours could be announced as new.**
- **Codex's cloud sessions could not be turned on in an open Settings window** until it was opened again, after you had signed in.

**Fixed: usage**

- **An older terminal session could put a usage window that had ended back over the current one**, which showed as *0%, Has reset*.
- **99.6% of a week read as used up**, turned the lamp red and showed the five hours as waiting for the week. A limit is used up only when all of it is.
- **A wait the usage service had asked for ended when Claude Code renewed its sign-in**. Only a wait for a sign-in the service turned down ends with a new token.
- **A Codex limit that is one model's own stayed at what it last read**, or stayed on the panel after the plan no longer had it, for as long as you went on working. A limit your plan no longer has was still announced as having reset.
- **A spending cap at 100% with no reset time kept the lamp red for as long as it was remembered.** It grows old like any other figure.
- **Codex's figures were not asked for again until a restart** after a failure to make the folder Codex is run in.
- **After the computer's clock was put back, the usage services could be asked again before their five minutes were up.**
- **The tray icon's tooltip and Claude Code's status line gave an old figure as if it were new.** The tooltip says when the oldest of an agent's figures was read, once that is a quarter of an hour ago, and the status line how old its figure is, from half an hour.

**Fixed: settings, the window and start-up**

- **A change in Settings that could not be saved was shown as made**, and was gone at the next start. Settings says so, and leaves everything as it was.
- **A settings file that could not be read cost you your settings without a trace**, put back hooks you had removed and turned *Start with Windows* on again. A copy is kept beside it, and it is not taken for a first start.
- **A port that was taken when Telltale started was never tried again**, and a dialog about it held the whole widget still until somebody closed it. It is tried every half minute, and a notification says so, as Settings does for as long as it lasts. A port that could not be opened for another reason is told of in the same way; before, only the log said so.
- **After the panel was closed with Esc, what you typed went nowhere.** The keyboard goes back to the window you were in, or to the one behind the widget.
- **Your own status line could go blank for a moment when Telltale started**, and one that hung while the wrapper was being tried was left running.
- **Changing the widget's size while a monitor was unplugged moved the lamp off that monitor for good.**
- **The phone test said Sent when a redirect had lost the notification.**
- **The settings window could reach below a display it was moved to**, and showed a size of 73% as 75%.
- **The panel did not open under a pointer that had stayed on the lamp** while its page was being loaded again.
- **Deleting Claude Code's sessions folder, or Codex's lock folder, while Telltale ran kept a processor busy** for as long as it stayed open, and the folder was never watched again.

**Fixed: the panel**

- **A session's plate lost its scrollbar from under the pointer each second** while the session waited. What is scrolled stays put, and only the figure that counts changes.
- **Delete on a button of a session that is asking left the keyboard on nothing.** It stays on the session's row, where Enter takes the session back. And when an agent is turned off while the keyboard is on its usage, the keyboard moves to what is next to it.
- **In a Windows contrast theme the housing vanished once you had been waited on for five minutes**, and only its words were left. It is red, as it is elsewhere.
- **Where Windows asks for less motion, a turn that finished while the panel was open could send a ring out from the lamp much later**, when motion was allowed again.

**Does less**

- **While a Codex request waits unanswered**, the processes under it are looked at every 700 ms for two minutes and every five seconds after that. Counted over eight hours on the computer it was written on, that is some 48 seconds of processor time where it was 332.
- **While your agents work**, `state.json` is written about a ninth as often (83 times where it was 706, in a trial of ten minutes' work by two agents); a status line that says what it said before no longer has the list sent and drawn again; a transcript that has not changed is not read again; and with only Codex in use, the processes of the whole computer are no longer listed every ten minutes.
- **While the panel is open**, each second's redraw is a fifth to a third of the work it was, and a seventh with an agent's plate beside it (timed with made-up sessions: 0.14 to 0.21 ms where it was 0.6 to 0.77, and 0.28 where it was about 2): the page had been asking Windows how to write a time some twenty times a second. The light that is hidden while the panel is open no longer goes on breathing behind the others. Shut, the page no longer sets out the panel at each tick of the clock, nor draws anything when the activity figures arrive.
- **While the screen is locked**, the pointer is looked for every two seconds and not eight times in one.
- **At its start**, looking for updates waits ten seconds, so that the lamp is not kept waiting for it. (Asked for from the menu, it is looked for at once.)
- **What was waiting to be saved is saved when Windows shuts down or you sign out.** It was not.
- **Less of it is in one file.** Where the window goes, what sessions are called and what a setting may be are now in modules of their own, with tests; the same thing written twice (the walk of PATH, the reading of a service's *Retry-After*, the clipping of a prompt) is written once; and what nothing used is gone.

## 3.3.0 (2026-12-31)

**Sessions that run in the cloud are on the panel**, beside those on this computer: Claude Code on the web, and Codex Cloud. And a long list of faults is put right.

**Cloud sessions**

- **Each is a row like any other**: its title, what it is doing or asking where the service says, and whether it is working, waiting on you or finished. Its plate has the repository and branch. A click opens its page in the browser, which is where it is answered.
- **Its mark is hollow**, on its row and among the lamp's lights: round for Claude's and square for Codex's as ever, in its state's colour, but not filled, since the session is not here.
- **The lamp and the notifications take it as any session.** What was already so when Telltale started is shown as it stands, and is not announced as news.
- **It is listed while it works, and for twelve hours after anything last happened in it.** Hide takes it off sooner.
- **The services are asked seldom**, since neither says how often it may be: one request for the whole list, every 3 minutes while a cloud session works, every 10 while one waits or has just finished, every 30 when there is none; when the panel is opened and the list is 2 minutes old; never twice within a minute, and a restart is no way round that. A refusal is waited out for as long as the service says, and for a day after it the widget asks half as often.
- **Claude Code's are shown by default**, asked of Anthropic with the Claude Code sign-in the usage figures are asked for with. **Settings → Agents → Show its cloud sessions** turns it off.
- **Codex's are off until you turn them on.** Codex on this computer cannot list them, so its cloud service is asked, with Codex's own sign-in, which Telltale reads for nothing else and never while the setting is off. That service says only whether a thread is at work, waiting or neither, so one is called finished only when Telltale saw it working.
- Not listed: Remote Control sessions that run on a computer of yours, the runs of scheduled tasks, archived sessions.

**Codex sessions that another program runs are shown.** T3 Code starts the Codex thread of each agent it runs marked as a subagent's, with nothing above it. Such a thread was taken for one of Codex's own helpers, so none of them appeared.

**Fixed: what you are asked to allow**

- **An edit too long to show in full had Allow and Deny all the same.** A request with anything left out has no buttons. Edits of up to 16,000 characters can still be read in full on the plate, and answered.
- **A Codex request too long to show was held for the panel with no buttons to answer it**, while Codex showed nothing.
- **The 20 seconds a Codex request is held began only after every Codex file had been read.** They run from when Codex asks, and only the asking thread's file is read.
- **The result of another call made alongside cleared a Codex request nobody had answered.**
- **A finished edit to one file cleared the request for another file of the same name.**
- **A status Claude Code wrote before a request came could clear that request.**
- **A prompt put away with Esc as soon as it came up could leave the lamp red.** A status from before an answer given on the panel could turn it red again for a moment.
- **A request that could not be answered from the panel had only its first line on the plate.** Every request has all of it there, wherever it is to be answered.

**Fixed: sessions**

- **A prompt that was waiting when the widget started could be put away unseen**, when idle sessions are set to put themselves away.
- **A tool call's last event, heard after its session had closed, brought the session back**, working, for up to six hours.
- **A session that had ended could drop out of Resume a session**, when the widget looked at Claude Code's list before the process had left it. A plan waiting for review came back from a restart as a plain request for permission.
- **A session resumed in a new process before the widget looked again lost its prompt and its buttons.**
- **After a restart, a session whose subagent was quietly at work was called finished after eight seconds.**
- **A session with a command left running could be put away as idle** after a restart, or when it was found already running. Codex's commands left running are now said to be, as Claude's are.
- **A hidden session that ended never reached Resume a session**, and left its figures behind. Undoing Hide on a Codex session brought it back as it was when hidden, not as it is. A hidden Codex thread taken up again with a new prompt could stay hidden.
- **Runs in a script were listed under Resume a session.**
- **The shortcut skipped a result**: going to one marked it seen, and the round began again.
- **A session brought back at startup had no model or context** until its next event; and with the status line turned off, a session's context stayed at the last figure the status line gave.
- **"Running now" on the plate was cut at 200 characters and went on timing a call that had ended.** It has the whole of the call, and only while it runs.
- **Compacting by hand between turns read "Working 3h"** under a green lamp.
- **A finished turn stayed bold however long it was looked at**, until the panel was shut.
- **A click could bring forward any window with the folder's name in its title and count the result as seen.** A window found only by its title is still brought forward, and the result stays unread.
- **Reset sessions dropped a Codex session that was open but had been quiet for six hours.**
- **A Codex thread that went on in a later file (after a rewind) was not followed there.** A subagent's own subagent became a session of its own. One failed look at Codex's lock folder ended every Codex session.

**Fixed: usage**

- **A restart got round the five minutes between two requests to the usage service**, for Claude and for Codex. What is owed is written down before a request goes out. The README now says exactly when each is asked.
- **A Codex model's own limit, used up, switched off the warning for the plan's 5-hour limit**, which read *Waits for…* with no colour.
- **The lamp's ring could not be set to a Codex model's limit**, though Settings offered it; and such a limit's two windows read alike. Its name lost its capital.
- **With no limit reached or running out, the ring could show a less full limit in place of the fullest.**
- **An idle session's status line pulled a newer figure of the same window back down.** An older saved answer brought back a model limit that a newer one had dropped; limits of an older Codex plan came back under a new one.
- **A monthly spend figure was dropped after eight days.**
- **A limit was said to have reset, and to be 95% used, in one breath**, when its reset time was revised by a minute. A reset was announced for an agent that had been turned off. A spend limit with no reset time got no warning at all.
- **The tray icon went on saying *Week 96%* after the week had reset.**
- **An open Settings window did not get a newly arrived limit to choose for the ring.** In a notification, a model's 5-hour limit and its week went by one name.
- **Tokens were counted wrongly in four cases**: a reply dated in the future counted as today's; a transcript written anew at a greater length kept replies that were gone; a Codex file that changed how it records usage lost its earlier replies; archiving a Codex fork moved the original's tokens to the fork's project. *7 days* is the same seven days for tokens as for the day's work.
- **A session's tokens and branch on its plate stayed as they were** after the books were read again. An agent turned off while the books were being read kept its tokens on the lamp's plate.

**Fixed: what Telltale writes into other programs' files**

- **A settings file could be written in place, and left half-written**, when it could not be replaced in one step; and changed although its backup had failed. Now it is left as it was, and the page says so.
- **Removing the hooks could remove a hook of your own** that merely named Telltale's script; a status line command of your own that merely contained its route was taken for Telltale's and replaced.
- **Your own status line could be lost** when saving the record of it failed before it was wrapped.
- **Choosing a port that was in use disconnected the hooks**: the new port was saved and the hooks rewritten before it was known the port could be had. The old one is kept.
- **Codex's hook was reported installed when its script could not be written**, and a first setup that failed was never tried again. It is now, a minute later and then less and less often; and so are hooks that could not be brought up to date when the port was changed.
- **Settings said Codex trusted the hook because a call was once heard**, after the hook had been moved or the trust withdrawn.
- **A port change while the status line wrapper was being tried left it posting to the old port.**
- **A renewal run that did not finish left Claude Code running** behind the shell that was ended, and so did a Codex that did not answer.
- **Putting the hooks in or taking them out from the tray menu left an open Settings window saying the opposite.**

**Fixed: the rest**

- **One unreadable row in a saved file stopped the widget from starting.**
- **Changing any setting undid *Start with Windows* as just set from the tray.** A number typed in Settings was lost when the window was closed before the field was left.
- **Resume a session opened nothing when Windows Terminal started and at once gave up**; the plain console is tried.
- **A panel left open by a resting pointer stayed over a full-screen app** with *Hide over full-screen apps* on.
- **A failed *Restart to install* left the widget unable to keep its window**, and said nothing. It says so now, and the update is installed at the next quit.
- **With the clock put back, the tray icon and the rows stopped answering** until it caught up.
- **The list of sessions did not scroll a whole row at a time**, and could show one session's buttons beside another's name.
- **An agent installed just after a look took up to two minutes to be picked up.**
- The lamp's spoken label named failures already looked at. `C:\Users\Public` was taken for your own folder.
- The README said more than was so in a few places (how many limits, lights and subagents are shown, which notifications go to the phone, what is kept of a Codex session): it says what is so.

**For those who build it**: a scripted run keeps to its own folder whatever it inherits from the environment, and a copy given its own data folder keeps its Electron profile there too, so two copies no longer share one lock. The checker no longer passes on a report an earlier run left behind.

## 3.2.0 (2026-12-31)

**The lamp's ring can be set to one limit of your choosing.** Left to itself it shows the limit that binds first, as before. **Settings → Plan usage → The lamp's ring shows** has every limit of every agent you follow (*Claude: 5 hours*, *Claude: Week*, *Claude: Week · Fable*, *Codex: 5 hours*, *Codex: Week*, and whatever else your plan has), and the ring then shows that one, in its own colour, whatever the others are doing.

- **A limit at red is still said beside the resting lamp**, whichever limit the ring is set to, and the plate on the lamp still says which one the ring shows.
- **While the chosen limit has no figure** (its agent has not replied yet, or is no longer followed), the ring shows the limit that binds first, and the choice is kept.

## 3.1.0 (2026-12-31)

**The opened panel and its plates are redrawn, so that what wants your attention can be picked out at a look.** The panel is narrower, each limit is a plain bar, sessions go one to a row, and the detail stands beside the panel instead of over it.

**Usage**

- **Each limit is a bar**, filled as far as what you have used, with a tick where an even pace would be by now. The scale, with its blocks and its needle, is gone. Each limit is named for what it is (*5 hours*, *Week*, *Week · Fable*), and how long until it resets is said in two units (*1d 1h*).
- **At this pace** says where a limit is heading, in place of how far over or under the pace it is. *Reaches 83%* is what will have been used by the reset. *Just lasts* is within a point or two of an even pace, either side of it, which counts as on it. *Full in 42m* runs out before it resets, and *Limit reached* has. A window that has not begun says *Not started*, one in its first moments *Too soon to say*, and one whose reset has passed with nothing newer *Has reset*.
- **Colour follows where a limit is heading**, not how full it is: amber when it runs out before it resets, red when it is at its limit, or at 90% or more and over the pace. One that lasts is not coloured, however full it is.
- **A limit that is reached holds the shorter ones.** With the week used up, what is left of the five hours cannot be used, so that row reads *Waits for the week*, without colour. A model's own limit and a spend limit are measured by something else, and are left out of this.
- **Old figures are dim**, and their age is said once, on the agent's line: *Max 5x · as of 2:14 PM*.

**Sessions**

- **One to a row**, across the panel, the most urgent nearest the lamp. Each has its name, what it is about (the call it is on while it works, else the start of what you last asked it), and at the end how it stands and since when: *Ready 4m*, *Working 40s*, *Needs you 1m*, *Finished 12m ago*.
- **A session in your own user folder is called Home.** It used to take the folder's name, which is your user name and says nothing of the session.
- **Hide** takes the place of the time on the row under the pointer, where a cross used to be. The row keeps its place until the panel shuts, and a click takes it back.
- **Subagents are called subagents** (*2 subagents at work*), an agent being Claude or Codex.

**The lamp**

- **It is one thing, shut and open**: a light, or a light for each session, inside a ring that is open at the bottom.
- **The ring shows the limit that binds first**: one already reached, else the one that runs out soonest, else the fullest. It takes amber or red with that limit, and is never green, which is a session's colour.
- **While an agent works, its light breathes.** The hand and the bead that went round the lamp are gone.
- **A limit at red is said beside the resting lamp** (*Week full in 42m*, *Claude week used up for 1d 1h*) when there is nothing to say of your sessions, and the lamp is not dimmed meanwhile. *Done* there now reads *Finished*.

**The plates**

- **Beside the panel**, in one column and level with what they describe.
- **On an agent's usage**: when each limit resets, by the clock; where an even pace would be by now and, for a limit that runs out first, at what time; tokens and sessions as a table; each model with a bar for its share; and the day chart across the whole width, with its peak named. Point at a day to read it.
- **On a session**: how it stands, whose it is, its model, folder and branch, what you asked and what was said, what is running now, and how full its context is, with a bar.
- **On the lamp**: *Today*, which opens with what the ring shows, then the day's and the week's figures, and the agents and projects with a bar each.

**The keyboard** goes through the whole panel: Up and Down move through each agent's usage, the sessions and the lamp, in the order they lie on screen, and PageUp and PageDown scroll a plate that is taller than it has room for.

**Fixed**

- **The usage plate cut off its chart's title and its models' names**, broke *24 hours* over two lines, and hid a model behind a scrollbar.
- **A model with next to nothing of the week's tokens read 0%.** It reads *<1%*.
- **A limit that was reached went dim after a quarter of an hour**, as though its figure could not be trusted.
- **In a bottom corner, the mark that shows where you are in a long list of sessions sat at the top** while the list was at its bottom.
- **A session ending could take the keyboard off another's row.**

**For those who build it**: `scripts/picture/` takes a picture of the widget's page with made-up data, with no port, no hooks and nothing of yours behind it, so that a change can be looked at in every state without staging each one in the running app. The header of `picture.js` says how.

## 3.0.0 (2026-12-31)

**Clawd is now Telltale, and follows Codex as well as Claude Code.** Both at once, or whichever of them you use: an agent that is not on the computer is simply not there, and one installed later is picked up within a minute. **Settings → Agents** turns either off.

**Codex**

- **Its sessions are on the panel**, in a terminal or in the desktop app: what each is doing, the call it is on, its subagents, its model and how full its context is, its tokens. A click goes to its window; the tray menu resumes one that has ended (`codex resume …`) or starts one in a recent folder.
- **Nothing is installed to follow them.** Codex writes each session down as it goes, and holds a lock on a small file while the session is open. Telltale reads those.
- **One hook, for permission prompts**, which is the one thing the files do not say in time. Codex asks you to trust it the next time it starts; until you do, everything works but the red lamp while Codex waits for your permission. Settings says how the hook stands.
- **Allow and Deny from the panel** for a Codex request too, for its first 20 seconds and only while you are away from that session's window. Codex shows its own prompt only once its hook has answered, so a request is never held longer than that, and never while you are sitting at it.
- **Its usage** beside Claude's: the windows your plan has (5-hour and weekly on most), read from its session files and, when those have grown old, asked of Codex itself. Its sign-in is never read.
- **Its tokens** in the activity figures, by agent, by model and by project, from the same files.

**A new panel.** It is wider and lower, and lies along the edge of the screen.

- **Usage on a scale.** Each limit is a track the length of its window, in blocks (the hours of five, the days of a week), slid along until the present moment is under one needle that every track shares. What you have used is filled in from the start: short of the needle is in hand, past it is ahead of an even pace, in amber. One look down the needle says how every limit of both agents stands. Beside each: used, how far over or under the pace, and how long until it resets.
- **Sessions two abreast**, the most urgent nearest the lamp. One that is waiting on you has the whole width, with what it is asking and the buttons under it.
- **The plate stands over the panel** (under it, at the top of the screen), in columns, and keeps to what it shows while the pointer is on its way there.
- **Round is Claude's, square is Codex's**: the marks beside the usage, on each session, and in the lamp.
- **The lamp, opened, has a light for each session**, and a bead goes round it while anything is working. A ring goes out from it when a long turn finishes.
- The lamp at rest is as it was.

**Clawd, the character, is gone.** The lamp says what he said.

**The icon by the clock** says the state and each agent's usage when the pointer rests on it.

**Coming from Clawd**

- An installed Clawd updates to Telltale by itself. This one update is a full download.
- Settings, sessions, usage figures and the books are copied from `%USERPROFILE%\.claude-stoplight\` to `%USERPROFILE%\.telltale\` the first time Telltale starts. The old folder is left as it was and can be deleted.
- "Start with Windows" carries over. The hooks in Claude Code's settings are rewritten under the new name; hooks and a status line command left from Clawd go on working until then.
- A desktop shortcut you had deleted stays deleted. One pinned to the taskbar may need pinning again.
- Uninstalling now also removes the "Start with Windows" entry.

**Fixed**

- **The list of sessions is cut off between two sessions**, never through one, when there are more than fit.
- **A session's name is level with the state beside the lamp.**
- A limit's reset time is shown however old its figure is; the figure's age is on its plate.
- Half a point over an even pace and half a point under are both a point.

**For those who build it**: the scripted run is started with `TELLTALE_SMOKE`, and keeps to the folder it is given (its own data, a stand-in for Claude Code's settings, a stand-in for Codex's home). `TELLTALE_DATA_DIR`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` move the three for a second copy under test.

## 2.0.0 (2026-12-30)

**Always allow.** When Claude Code has a rule to offer for what it is asking ("Yes, and don't ask again for…"), the row has **Always allow** between **Allow** and **Deny**. It allows the request and adds that rule, where Claude Code would keep it. The plate says what the rule is and how far it reaches before you press it. Only a rule that allows something is ever offered; a change of mode is still chosen in the session's own window.

**More on the plate beside a session**

- **What you asked it, and what Claude said.** Two sessions in one project used to read alike. Now each has the start of your last prompt, and once it has finished, the start of the reply.
- **The call it is on, in full, and how long that call has taken.**
- **Its figures**: the tokens it has used; in a terminal, what Claude Code says it has cost and how many lines it has changed; its permission mode when that is not the usual one; and the branch its folder is on.
- **Compacting the conversation** is said on the row while it is happening.

**More on the usage plate**: a bar for each of the last fourteen days, and which models the week's tokens went to.

**The day's work, beside the foot.** Point at the state in the panel's foot: turns finished today, how long Claude worked on them, how often it waited for you and for how long, the tokens; the same for the last seven days; and the projects the week's tokens went to.

**News of the limits.** A notification when a limit reaches 80% and 95%, with what is left and when it resets; and one when a window you had nearly used up resets, which is when you can get back to work. An account with a monthly spend limit has that as a fourth figure.

**Notifications on your phone.** Give Clawd the address of an ntfy topic and each notification is posted there too. Off until you do. Snoozing is now for half an hour, an hour, four hours, or until tomorrow morning.

**Resume a session that has ended**, from the tray menu: a terminal opens in its folder with Claude Code resuming it. A session's right-click menu opens its folder, copies its path, or copies the command that resumes it. The tray menu lists the sessions, with what each is doing, and **Start a session in** opens a new one in a folder Claude Code has lately been used in.

**Idle sessions can put themselves away.** Set a number of hours in **Settings → Sessions**, and a session nobody has used for that long leaves the list until it is used again. For the sessions the Claude app keeps open long after you are done with them. Off by default.

**The usage figures in Claude Code's own status line**, if you want them there (*5h 42% · Week 61% · context 37%*). Off by default, and only when you have no status line of your own.

**Hide over full-screen apps.** The widget keeps out of the way of a film or a game, and comes back the moment Claude needs you. Off by default.

**Light or dark by choice**, as well as with Windows.

**A new settings window**, with its groups down the side, so all of it fits a small display. **About** has the version, a look for updates, the hooks, and the folders and the log.

**Fixed**

- **A click could allow another session's request.** With two prompts up and the pointer on one, answering it elsewhere moved the other's buttons under the pointer, already armed. Buttons that have moved wait again.
- **A hook of your own could be deleted.** One added to the same group as one of Clawd's went with it the next time the hooks were rewritten or removed. Only Clawd's own hooks are touched now.
- **A session with a dev server running could stick on amber.** Claude Code's word for "idle, with a command in the background" was read as work.
- **Another call of the same tool ended a permission wait**: the lamp went amber, and the buttons went, with Claude still blocked.
- **Allow was offered for requests that were not shown in full**: one too big to take in, or a tool whose other settings were left out. What cannot all be read has no buttons.
- **The plate shut as the pointer went to it**, and the panel with it, unless the gap was crossed quickly.
- **Alt+F4 with the keyboard on the panel closed the widget for good**, until Clawd was quit from the tray. It shuts the panel.
- **Undoing a removal brought back buttons that did nothing**, and hid the next request behind them.
- **A session resumed within two minutes of its terminal closing** was never followed by its process again.
- **A turn was called finished while a subagent was still at work**, after the widget restarted or a second subagent started within seconds of the first ending.
- **A removed session did not come back on a tool call**, as it should have.
- **Old usage figures could pass for new**: from an idle terminal's status line, from a session waiting at a prompt, or from one just found.
- **A clock put back** (a computer that starts with the wrong time) stopped usage and activity from refreshing until Clawd was restarted.
- **Opening the panel from the tray or the shortcut** did not bring the usage figures up to date.
- **A model limit the service no longer reports** stayed on the panel for a week.
- **Arrow keys could put the keyboard on a row out of sight**, at larger sizes; and rows changing places could take the keyboard off a row.
- **A long question could not be read in full**, and a tool's name that did not fit its row was shown nowhere.
- **100% and Sonnet did not fit their columns** in the usage figures.
- **Under a Windows contrast theme** the settings' boxes all looked unticked, and the usage bars were gone.
- **`npm run release` could publish an installer built before the last change.** The build now writes down which sources it is of, and the release checks.
- What was changed in the last half second before quitting is no longer lost. Backups of `settings.json` are kept to the newest ten.

## 1.8.3 (2026-12-26)

- **The lamp can no longer come away from its corner and stop answering the pointer.** Ctrl and − (or +), pressed while the panel had the keyboard, zoomed the widget's page, as in a browser. The lamp was then drawn towards the middle of the screen, while the pointer was looked for where it had been. The zoom was kept through restarts and reinstalling. Those keys no longer do anything to Clawd, and a zoom left from before is undone when it starts.

## 1.8.2 (2026-12-23)

- **Clicks and scrolling near the lamp work again.** The widget's window is as large as the open panel and the plate beside it, and nearly all of it is invisible. Since 1.6.0 that invisible part could keep clicks and the wheel from whatever was beneath: always on Windows 11 22H2 and later, and now and then on earlier ones. It now takes the mouse only while the pointer is on the lamp or the open panel.
- **"Click through when idle" no longer listens to every move of the mouse** on the computer, which could hold the pointer up while Clawd was busy.

## 1.8.1 (2026-12-22)

- **The bottom bar is in line with the list above it.** The lamp now ends where the times do, the state and the time are one size, and there is room between the time and the lamp. The resting lamp stays where it was, and glides into place as the panel opens.
- **The hand goes round the lamp smoothly** while Claude works. It moved five times a second, which looked like a stutter.

## 1.8.0 (2026-12-22)

**Allow and deny from the panel.** When Claude asks for permission, its row has **Allow** and **Deny** under the command. Claude Code's own prompt stays up as well, and the first answer counts.

- Allow is for that one request. Deny tells Claude you said no, and it carries on without it.
- The plate beside the row has the whole command, or the lines an edit changes, before you allow it.
- The buttons do nothing until they have been in sight for a moment, so a stray click allows nothing.
- Questions and plans are still answered in their own window, and a `claude -p` run in a script is never held up.
- **Settings → Sessions → Allow and deny from the panel** turns it off.

**Colour is back in the usage bars.** How you stand against an even pace is on the row itself: **−18%** in green is in hand, **+18%** in amber is over. The part of a bar past the pace line is amber, the whole bar is amber from 75% if you are over, and red from 90%.

**A new icon**: the widget's own lamp, with the hand going round it.

**Fixed**

- **The cross and the right-click menu did nothing with "Click through when idle" on.** The panel opened and showed its buttons, but clicks went to the window beneath. Now only the lamp lets clicks through; an open panel takes them.
- **A right-click on the panel's foot could show no menu**, because it was asked for twice.
- A prompt answered in its own window clears from the panel at once.

## 1.7.0 (2026-12-22)

**Go to whoever needs you.** Press **Ctrl + Alt + J** anywhere and the window of the session that has waited longest comes to the front. Press it again for the next, then for those that stopped or finished. With nobody waiting, it opens the panel. Change the keys in Settings.

- **The right window is found.** Clawd used to look for the folder's name in window titles, so a session in `app` could bring up WhatsApp. It now follows the session's own process to the terminal window, editor or app it is running in, and tells one Windows Terminal window from another. In the Claude app it brings the app forward; it cannot pick the session.
- **It is instant.** Each click used to start PowerShell and compile a small program. Windows is now asked directly.
- **It says when it cannot.** With no window to be found, the row says so, where nothing used to happen.

**Better alerts**

- **A long turn that finishes is notified**, with the start of what Claude said, and so is any turn that ends in an error. Not when its window is already in front of you.
- **The tray icon is the lamp**, in the same colours and a shape for each state, for when a full-screen window covers the widget.
- **Snooze notifications for an hour**, from the tray menu.

**How full each session's context is**, beside its model, when you point at the session. From 80% the row itself says so. It works for sessions in the Claude app as well as in a terminal.

**Removing a session no longer shuts the panel.** Point at a session and click the cross on its row. Everything stays where it is, and a click on the row takes it back. The right-click menu is short now, opens beside the pointer, and the panel waits for it.

**The lamp opens on Clawd.** The light spreads into the ring while its middle opens like an iris, and closes over him again. The wait time beside it stays exactly where it was.

**`tasklist` is no longer run at all.**

## 1.6.0 (2026-12-22)

**The lamp says what is really happening**

- **Subagents are part of their session.** When Claude launched subagents and stopped to wait for them, the lamp went green, then amber at a subagent's next tool call, then green again. The session now counts as working from your prompt until the last subagent has reported back and Claude has finished with the results, and only then as finished.
- **Point at a session to see its subagents**: each one's task, what it is doing and for how long. They leave as they finish.
- **A turn that ends in an error says so.** A rate limit or an API error left the lamp amber and could end as *finished*. The lamp is now red with *Stopped* beside it until you have looked, and the session says why.
- **Compacting a conversation in the middle of a turn** no longer turns the lamp green.
- **A subagent's permission prompt** is no longer taken for answered when another subagent makes a tool call.
- **Allowing something within two seconds** turns the lamp back at once; it used to wait for the next event.
- **A turn you stop with Esc** is not marked finished, and is noticed even if you press Esc just after a tool call.
- **Finished turns you have not seen stay marked.** Opening the panel used to clear them all, including those behind *+2 more*.
- **A session already waiting on you when the widget starts** is red at once, a session Claude Code lists without a status is ready rather than working, and a menu of your own (`/config`) no longer counts as work.
- **The wait timer counts every second.** It counted in twos.

**A new design**

- **One flat panel in place of the quarter-disc**, in light or dark with Windows: usage, sessions, and a foot with the state. Colour now means one thing, what Claude is doing; the usage figures are in black and white.
- **What needs you is the thing you read.** The command or question is shown in full, up to three lines, instead of cut off in the smallest type.
- **Rows are all the same width, and meet without overlapping.** With four or more sessions they overlapped by 2 px. Only what can be pointed at reacts, and nothing swells or springs.
- **A plate beside the panel holds the detail** (subagents, background commands, the folder, the pace and the activity figures), so nothing is covered or moved. It replaces the tooltips and the activity tile.
- **Every session can be reached.** The list scrolls, and always opens on the most urgent.
- **The tray icon opens the panel**, for the keyboard too: ↑ ↓, Enter, Esc. It used to do nothing you could see.
- **Settings take effect as you change them**, in a window as tall as its contents.

**Lighter**

- **About a twentieth of the processor time when idle, and a seventh while Claude works.** Clawd went on moving inside the shut tray, redrawing sixty times a second.
- **Processes are checked without starting one.** `tasklist` ran every 20 seconds and at every change of state; now it runs every ten minutes, and when a new session appears.
- **Claude Code's `settings.json` is replaced in one step**, so neither a crash nor Claude Code reading at the wrong moment can find half a file. A backup is now saved before the hooks are removed, too.
- **Updates are looked for daily**, not only at launch, and no longer interrupt with a dialog.
- **Electron 45**, from 33, which had stopped getting security fixes.

## 1.5.0 (2026-11-29)

**The lamp moves the widget when the tray is open too.** The tray opens the moment the pointer reaches the lamp, so pressing the lamp nearly always meant pressing the opened one, which only made Clawd wiggle: to move the widget you had to go and press a tile instead. Now the lamp is what the widget is dragged by, open or shut. Petting him (press and hold the lamp) is gone with it: a part of the window that drags it cannot also take a press.

**A session can be removed from the widget.** Right-click a session and choose **Remove “its name”**; right-click the *+2 more* line for the sessions it stands for. A session in the Claude app reads *ready* for as long as the app keeps it open, however long ago you finished with it, and this takes it off the card and out of the lamp's count. It stays off until it is put to use again (a new prompt, a tool call, or Claude waiting on you). **Reset sessions** brings back any that are still running.

**The status pill opens into a tile of recent activity.** Rest the pointer on the pill that reads, say, *Ready 5m*, and it opens upwards over the sessions card into three rows: the tokens Claude Code has used over the last 24 hours, 7 days and 30 days, and how many sessions used them.

- **It springs open and shut.** The tile runs a little past its full height and settles; shutting, the pill lands a little small and settles. With Windows' animation effects switched off it is simply there, and then not.
- **Easy to leave.** It opens only once the pointer has rested on the pill for a fifth of a second, so a pointer crossing the pill on its way to the gauges does not set it off. Open, it covers the lower part of the card only: there is card above it and above the lamp to move off onto, and it shuts as soon as the pointer does, with the tray still open.
- **Where the figures come from.** Claude Code's own transcripts on this computer, which record the usage of every reply. No sign-in, no request to Anthropic, and none of a transcript's text is kept. Every token billed is counted, cache reads included, which is most of the total; each row's tooltip gives the exact count and its parts. Sessions that ran on another computer or in the cloud are not on this computer and are not counted.

**Each usage gauge shows how you stand against an even pace.** An even pace is the one that would use exactly 100% of a window by the time it resets: halfway through the week, 50%.

- **A pace mark on each gauge.** A short line across the gauge shows where an even pace would have it by now. A gauge that stops short of the mark has that much in reserve. What has been used past the mark is drawn a step warmer than the rest (yellow, or red on a gauge that is already yellow).
- **The figure, on the usage tile.** Rest the pointer on the usage tile and each reset time gives way to it: **+3%** is 3% over an even pace, **−6%** is 6% under it. Move off the tile and the reset times are back.
- **In words, in the tooltip.** A row's tooltip reads, say, *3% over an even pace: at this rate it runs out in 4d 6h*, or *6% under an even pace: at this rate it lasts until the reset*.
- A window that has not begun (the 5-hour gauge at 0% with no reset time) has no mark.

**An empty gauge no longer shows a dot at its far end.** A gauge at 0% sometimes had a small dot beside its legend row, depending on the widget's size and the display's scaling: on one gauge at one size, on another at the next. An empty gauge is now drawn with nothing on it at every size.

## 1.4.3 (2026-11-25)

**A lone session's name is smaller.** With one session in the card, its name was set at 14 px, the largest text on the tray after the status pill's time. It is now 12.5 px, half a pixel above a row's among others, and the line under it is 11 px.

## 1.4.2 (2026-11-24)

Three changes to how the opened tray looks and moves.

- **The sessions card is black.** It was the one white tile on the tray. It now takes the same black as the usage tile and the status pill, with session names in white and the times and second lines in grey.
- **The tray opens out of the lamp.** It used to fade in while it grew from 30% of its size, so it was nearly full size before it could be seen. Now the lamp's circle widens from the corner and uncovers the tray as it goes, and the tray closes back into the lamp the same way, faster.
- **Tiles swell under the pointer.** The usage tile, the sessions card, each session row, the status pill and the lamp grow by a pixel or two at each edge while the pointer is on them, and settle back when it leaves. Clawd stays the size he is; the lamp's bezel and ring grow round him. With Windows' animation effects switched off, the tray only fades and nothing swells.

## 1.4.1 (2026-11-24)

**Plan usage now fills in when you work only in the Claude app.** Sessions there send no usage figures (only Claude Code in a terminal runs the status line they come from), and the usage service needs Claude Code's sign-in, which only a terminal session renewed. With neither, the tile stayed on "Usage appears with Claude's next reply" however often Claude replied.

- **The sign-in is kept renewed.** When it has expired and a figure is wanted, Clawd runs `claude -p /usage` out of sight, so Claude Code renews its own sign-in. Nothing is sent to a model; none of your hooks or MCP servers run for it; it does not appear in the sessions list. At most once in a quarter of an hour, and less often while it does not help. **Settings → Plan usage → Keep Claude Code's sign-in renewed** turns it off.
- **Claude Code's own saved figures are read.** Claude Code keeps the usage service's last answer in its config file. Clawd takes it when it is newer than what it holds, which is also how the figures arrive after a renewal, without a second request to the service.
- **The empty tile says what is true.** It reads *Usage appears when Claude replies in a terminal*, which is what brings figures when Claude Code is not installed or was never signed in on this computer.

## 1.4.0 (2026-11-24)

A new design. The widget is now a single 36 px lamp in a corner of your screen. Hover it and a quarter-disc tray opens out of the corner, with four tiles: plan usage, your sessions, a status pill, and the lamp with Clawd inside.

**What changed**

- **At rest it is just the lamp**: green, amber with an arc circling it while Claude works, red with the wait time beside it when Claude needs you. A blue badge counts turns that finished while you were away.
- **The tray opens away from whichever corner the lamp is in.** Drag the widget across the screen and it turns round to match.
- **Plan usage no longer shows "sign-in expired" or "rate limited".** The 5-hour and weekly figures now come from Claude Code itself, through its status line, with every reply. The usage service is only asked for the top model's weekly figure, rarely, and never with an expired token. A figure that could not be refreshed is drawn dim with its age.
- **Clawd lives inside the lamp** and shows while the tray is open, in the same poses as before. Press and hold the lamp to pet him. After a few idle minutes he sleeps there.
- **Size** now runs from 70% to 150%, and 100% is the new design's natural size.

**Removed**

- Grabbing Clawd and flinging him across the desktop, his walk to a session's window when you click its row, and his bedtime walk. The full-screen overlay window they needed is gone with them.
- The Helvetica Neue font files. The widget now ships Inter, under the SIL Open Font License.

**The status line**

On first launch after updating, Clawd registers a status line command in Claude Code's `settings.json` (a timestamped backup is saved first). It prints nothing, so your status line stays blank. If you already have a status line of your own, it is kept: Clawd wraps it, tries the wrapper, and only uses it if your status line still runs cleanly; otherwise yours is left untouched. You can turn all of this off under **Settings → Plan usage**, which puts your entry back exactly as it was.
