# Changelog

What changed in each Hypha release, one line per change, written for someone who uses it. Each release links
to its full notes in [docs/releases](docs/releases): what to do when you update, what works with what, and
what was and was not checked are there, not here. A pre-release's changes stay under Unreleased until the
release they lead to.

## Unreleased

## v0.40.2 — 2027-01-01

[Full notes](docs/releases/v0.40.2.md)

- When a session asks for your permission, **Waiting on you** now shows the whole request with **Allow** and **Deny**, on Slack Home and on the hub.

## v0.40.1 — 2027-01-01

[Full notes](docs/releases/v0.40.1.md)

- When a session waits on you, each question now has its reasons right under it, above its buttons. The question itself is bold.
- The hub's Board shows more of a task's question, and its title stays whole on a phone.

## v0.40.0 — 2027-01-01

[Full notes](docs/releases/v0.40.0.md)

- Ask Hypha about Hypha: what it can do, how to set something up, where a thing is, why it does not work. It reads its own guides before it answers.
- Ask for a page or a form, like "Open my hub", and its button stands under the answer.
- The suggested questions now include **Open my hub** and **What can you do?** For this, [update the Slack app once](docs/setup.md#slack-agent).

## v0.39.2 — 2027-01-01

[Full notes](docs/releases/v0.39.2.md)

- **Open hub** in Slack signs you in to the hub, also on a phone. There is no second sign-in.
- The hub's pages have their icon in the browser's tab.
- Hypha's plugin for Myco tells it who wrote each message that Hypha brings into a session, so what you answered from Slack is shown as yours. It needs Myco 2.0.0-beta.12 or newer. If you added the plugin before, replace its text in Myco with [the new file](integrations/myco.json).

## v0.39.1 — 2027-01-01

[Full notes](docs/releases/v0.39.1.md)

- `/hypha` has a link to Hypha's Home, which Slack's phone app has no tab for.
- A message that Hypha brings into a session says who wrote it in a form that tools can read. Tools such as Myco can then show what you answered from Slack as yours.

## v0.39.0 — 2027-01-01

[Full notes](docs/releases/v0.39.0.md)

- Hypha is an agent in Slack. On a phone it opens in the conversation with you, with questions to start from. Change the Slack app once to get this.
- Slack shows when Hypha is at work on an answer, and has a button to stop it.
- Each message you send Hypha starts a thread, and the answer is in it.
- The first time you write to Hypha, it asks whether to answer you or to open a task, and then does that with what you wrote.
- Where Hypha names its Home, the word is a link to it.

## v0.38.4 — 2027-01-01

[Full notes](docs/releases/v0.38.4.md)

- On a phone, a link to a thread opens in the Slack app. It used to open a browser that asked you to sign in to Slack.
- When a session ends with a question, what it shows in Slack keeps short code blocks, such as a command to paste.
- A question followed by a longer list is noticed too.
- Grok Build, which also runs the plugins of Claude Code, no longer hangs at the end of a turn because of Hypha's.

## v0.38.3 — 2026-12-31

[Full notes](docs/releases/v0.38.3.md)

- A session that stops because Claude Code's auto mode or Codex's automatic review blocked something shows up under **Waiting on you**. You can only allow it at the computer.
- Each task has an id that no other hub uses, known only to the session that gives it and the one that takes it. Tools such as Myco can use it to show which two belong together.

## v0.38.2 — 2026-12-31

[Full notes](docs/releases/v0.38.2.md)

- What you answer a session from Slack or the hub counts as if you had typed it there, also as your go-ahead to merge, release or use an account.
- The session gets your answer together with the question it had asked.
- Once sent, the form shows the words that went out.
- A task an open session has claimed stays with it when the host updates itself at that moment.

## v0.38.1 — 2026-12-31

[Full notes](docs/releases/v0.38.1.md)

- When Codex asks whether it may use a tool of a connector, you can answer in Slack.
- What Codex can be answered only in the session is announced in Slack, so that you know it waits.
- When a question says what each choice means, the choices are listed once, and the form shows it beside each one.

## v0.38.0 — 2026-12-31

[Full notes](docs/releases/v0.38.0.md)

- What a session needs from you comes with a button for each answer, in Slack and on the hub. You can still answer in your own words.
- Several questions come in one message. The session gets your answers together.
- Lists, links and code in a question look as they should. Once you have answered, the message folds to one line.
- A session that stops with a question, and tells nobody, shows up under **Waiting on you** too.
- Codex asks for your permission in Slack, as Claude Code does.
- When Claude Code or Codex asks you to choose, you can choose in Slack.
- A permission question can be answered from Slack for as long as the session waits. Before, that ended after ten minutes.
- Claude Code gets all of Hypha's instructions again. Since 0.36.3 it was given only a part of them.

## v0.37.0 — 2026-12-31

[Full notes](docs/releases/v0.37.0.md)

- A cloud host runs Codex too, on your ChatGPT plan or an OpenAI API key. It can have Codex, Claude Code or both.

## v0.36.4 — 2026-12-31

[Full notes](docs/releases/v0.36.4.md)

- An update of Hypha reaches sessions that are already open. None has to be restarted for it.
- An open session gets Hypha's changed instructions with your next message.
- An open Claude Code session has the hub's new tools after a hub update. A Codex session calls a new tool with `hypha-host session tool`.
- An idle session can be woken for as long as it is open. Before, that ended after two hours, and whenever `hypha-host` was updated.

## v0.36.3 — 2026-12-31

[Full notes](docs/releases/v0.36.3.md)

- A session that can't go on without you says so in Hypha: under **Waiting on you** on Home and on the hub, and in a direct message after two minutes. You can answer from there.
- Every kind of agent now starts with the same short briefing on who else is at work: sessions, a host's own task agents, and bots. Sessions also hear of your sessions in other projects.
- Anyone can sign a host in with the **Sign a host in** button on Home or on the hub's `/link` page. Guests of a Slack workspace can't type commands, so they couldn't before.
- Commands in Slack messages are shown as code, with colors, line numbers and a copy button. A permission question folds to one line once it is answered.
- A host that has no key for other people's work says so when you offer it. Teammates hear it when they ask, and you aren't asked to approve what can't run.
- A host whose computer name is taken by another person adds a number to it, and picks a free port for its page.
- `hypha-host hub login --device` signs in to Cloudflare with a code, for a computer without a browser.

## v0.36.2 — 2026-12-30

[Full notes](docs/releases/v0.36.2.md)

- A page of the hub that is left open loads itself every five minutes after the first ten, no longer every 30 seconds for as long as the tab is there.

## v0.36.1 — 2026-12-30

[Full notes](docs/releases/v0.36.1.md)

- The hub redraws a person's Home in Slack when something on it changed, no longer each time a host or session says it is still here. That was most of what it read.

## v0.36.0 — 2026-12-30

[Full notes](docs/releases/v0.36.0.md)

- The hub sleeps when there is nothing to do. Before, one connected host kept it awake day and night, which Cloudflare bills for on the paid plan and nearly used up the free plan's day.
- The hub reads far fewer rows of its database, also when it has kept thousands of events. On the free plan, a hub in daily use went over the limit for a day.

## v0.35.5 — 2026-12-30

[Full notes](docs/releases/v0.35.5.md)

- A pause of a routine can begin on a later day: "not next week" leaves the rest of this week as it is. Home and the hub show from when until when.

## v0.35.4 — 2026-12-30

[Full notes](docs/releases/v0.35.4.md)

- In a long talk, Hypha keeps what was said word for word for longer, and no longer makes a new summary of the older part at every message.

## v0.35.3 — 2026-12-30

[Full notes](docs/releases/v0.35.3.md)

- A routine comes once on each of its days, also when the clocks change. Before, a time in the skipped hour was left out that day and one in the repeated hour came twice.
- Tell Hypha "no summary next week" and the routine pauses until a day, then starts again by itself. Home and the hub show until when.
- When a routine cannot be done, the message names it and says what to do.
- Adding a Grok Bot says how to make a new one in Grok.

## v0.35.2 — 2026-12-30

[Full notes](docs/releases/v0.35.2.md)

- A message to a task whose run was cut off is kept with the answer beside it, so the next run cannot end without it.

## v0.35.1 — 2026-12-30

[Full notes](docs/releases/v0.35.1.md)

- A browser that opens the hub at the address it had before its own domain is led to the domain, where you are signed in.
- Settings no longer explains how to set up automatic updates when they are on.

## v0.35.0 — 2026-12-30

[Full notes](docs/releases/v0.35.0.md)

- The hub is one site: **Open hub** in Slack leads to it, and what was the setup page is **Settings** in its menu.
- Start work lists the projects you worked in lately first.

## v0.34.0 — 2026-12-30

[Full notes](docs/releases/v0.34.0.md)

- Start work, write to one of your sessions or hosts, and prepare to step away from the hub's pages, with the forms Slack has.
- The hub has a **Bots** page: which step of each bot's setup is missing, a test, and adding, changing or removing one.
- A routine that Hypha makes says its job in your words.

## v0.33.0 — 2026-12-30

[Full notes](docs/releases/v0.33.0.md)

- The hub has pages for your own Hypha. **Talk** is the conversation you have in Slack: read all of it, search it, and write there.
- **Routines**, with a switch, the job, who made it and what its last runs came to, and
  **Memory**, with what changed lately and an Undo, can be changed on the hub as in Slack.
- Each task has a page on the hub, with its whole question, result and history. Answer, approve, stop, or ask for changes there.
- A routine has a name, and Home shows what its last run came to.

## v0.32.0 — 2026-12-30

[Full notes](docs/releases/v0.32.0.md)

- Hypha keeps its memory up to date by itself, from what you write to it. Home shows each change with its reason and an Undo.
- What it remembers can have an end, like a trip or a hold on a release, and goes when that has come.
- What an agent writes to Hypha can no longer make, change or remove one of your routines.

## v0.31.0 — 2026-12-30

[Full notes](docs/releases/v0.31.0.md)

- Leads are shown by what they are doing, then the harness and host they run on. Their short name comes last. On Home, in "Who's working on what" and on the Leads page.
- A Claude Code session that runs in the background is listed like any other. It was taken for a run with nobody at it.
- Hypha says "host" everywhere: in Slack, on the hub, on the host's own page, in the terminal and in the guides.

## v0.30.2 — 2026-12-29

[Full notes](docs/releases/v0.30.2.md)

- A hub given a domain of its own goes on answering at its workers.dev address, so nothing signed in there is cut off.
- An offer of work says who asks for it: the reader's own person, one of that person's agents, or someone else.
- The test that Hypha sends a bot is worded as facts, not orders. Meta Muse checks what it reads for orders that aren't its person's.
- Home says when a bot has come and not taken its test, right from its look.

## v0.30.1 — 2026-12-29

[Full notes](docs/releases/v0.30.1.md)

- An offer of work says which project it is for. A bot told to work in some projects only could not tell, and left such work lying.
- Work you ask a bot for by name is in its project when it has just one and you name no other.
- Home says when a bot came and left its test lying, or declined it.

## v0.30.0 — 2026-12-29

[Full notes](docs/releases/v0.30.0.md)

- **Add a bot** on Hypha's Home sets up a Grok Bot or Meta Muse step by step: a message to paste, a form for the address and key,
  and a test. Home shows which step is missing or wrong.
- **Your bots** on Home lists them apart from your machines, with **Test**, **Change** and **Remove**.

## v0.29.0 — 2026-12-28

[Full notes](docs/releases/v0.29.0.md)

- Hypha's own agent has a lasting memory. It keeps notes of what you tell it to remember, which you see, change and remove on
  Home, and it can look up what was said and what became of every task, also from months ago.
- **Clear what was said** keeps your notes and routines. **Turn off** clears everything.

## v0.28.3 — 2026-12-28

[Full notes](docs/releases/v0.28.3.md)

- A machine keeps its name. Another agent of yours that called itself the same, such as `cloud`, took the machine's place in the
  list, and no work found the machine until it was started again.

## v0.28.2 — 2026-12-28

[Full notes](docs/releases/v0.28.2.md)

- Hypha's own agent no longer goes by what it said before about where work can be done. Name a project, and the hub tells it
  which of your machines has it now.

## v0.28.1 — 2026-12-28

[Full notes](docs/releases/v0.28.1.md)

- Setting up a cloud machine no longer stops at signing it in to Hypha. It had kept the hub's address as the machine's.
- A cloud machine is set up with at least one project, since without one it is given no work.
- Hypha's own agent leaves the choice of a machine to the hub, which knows what each one has. With many projects it could
  miss the machine that has the one you ask about.
- Removing a cloud machine also deletes its container application in Cloudflare, which was left behind.

## v0.28.0 — 2026-12-28

[Full notes](docs/releases/v0.28.0.md)

- **A cloud machine of your own**, turned on when a task of yours waits and none of your computers is on. It runs in your
  Cloudflare account and turns itself off when its work is done. Set it up from the host's page, under **Cloud machine**, or
  with `hypha-host cloud install`. It needs Cloudflare's Workers Paid plan.

## v0.27.0 — 2026-12-28

[Full notes](docs/releases/v0.27.0.md)

- When a Claude Code session stops on a permission question and nobody answers at the computer, its person gets it in Slack, with
  Allow and Deny. A session can also call its person to the computer. Off under General on a machine's settings page.

## v0.26.0 — 2026-12-28

[Full notes](docs/releases/v0.26.0.md)

- **The hub's `/setup` page is no longer open to everybody.** Once the hub is used from Slack it asks for a Slack sign-in, and opens for
  the hub's operators and the workspace's admins. It showed no secrets and no work, but how the hub is set up. `/updates` now
  tells others the hub's release and nothing more.
- Routines on Hypha's Home, under Talk with Hypha: add one with a form, change, pause, resume and remove it, or run it now. When
  Cloudflare's plan is why Hypha cannot answer, it says so.
- Home leads to the settings: **Open settings**, under Your machines, opens those of the computer you are on. Operators find
  **Open hub setup** there too. `hypha-host settings` opens a machine's settings from a terminal.

## v0.25.2 — 2026-12-28

[Full notes](docs/releases/v0.25.2.md)

- `hypha-host hub install` and `hub update` give the hub its connection to Cloudflare's models. They left it out, which took
  Talk with Hypha away until the hub updated itself.

## v0.25.1 — 2026-12-28

[Full notes](docs/releases/v0.25.1.md)

- Talk with Hypha, after its first use in a real Slack: a question to one of your machines no longer leaves a card of its own, and
  work it starts says "Opened by Hypha".

## v0.25.0 — 2026-12-28

[Full notes](docs/releases/v0.25.0.md)

- Talk with Hypha. Turn it on on Hypha's Home, and Hypha answers what you write to it: what is going on, what needs you, what a
  machine of yours says. It has work started, and does things at the times you set. Off until you turn it on.

## v0.24.1 — 2026-12-28

[Full notes](docs/releases/v0.24.1.md)

- A hub can get new parts when it updates itself, so a release that brings some needs nothing done by hand. Nothing else
  changes.

## v0.24.0 — 2026-12-27

[Full notes](docs/releases/v0.24.0.md)

- A machine can offer your browser to your own agents: **Let agents here use your browser** on the host's page, off
  at first. Your agents see which machine has it, use their own tools first, and pass on only a step they cannot do, to an
  open session there or to a new lead.
- Each of your machines answers messages. Write to it by its name, from **Home** in Slack or from any of your agents:
  one agent there tells you what it can do and what is going on, and has work started. It runs only when something
  arrives, and answers nobody else. Turn it off, or give it a smaller model, under **Messages to this machine**.

## v0.23.2 — 2026-12-27

[Full notes](docs/releases/v0.23.2.md)

- The hub's installer runs with the Node that Ubuntu ships. It stopped with `ERR_NO_TYPESCRIPT` before.
- A hub with a command of its own (`SLASH_COMMAND`) shows that command in the manifests on its setup page.
- The setup guide and page name Cloudflare's and Slack's buttons as they are now, and say how to sign in over SSH, how
  to let Codex prepare work to move while you are away, and how to remove a hub made from a configuration file.
- The card of moved work no longer lists its next steps once the work has ended.

## v0.23.1 — 2026-12-26

[Full notes](docs/releases/v0.23.1.md)

- A result names its pull request once, and no longer says that it could not confirm one that was just pushed to.
- Someone who presses **Ask for changes…** on another person's work is told how to start their own, in words that hold
  for guests too.

## v0.23.0 — 2026-12-26

[Full notes](docs/releases/v0.23.0.md)

- **Ask for changes…** stands under a finished result. Say what should change, and the work goes on in the same thread,
  by the same session or host when it can. An open pull request gets the new commits. **Open pull request** stands beside it.
- **Hand to Hypha**, in the menu of any message in Slack, opens the form to start work with that message's words in it.
  An app you already have needs its manifest pasted once more for this.
- A host claims work at once after it starts. Before, a new task could wait until the host had looked at all its
  projects.
- The card of moved work says whose work it is and what comes next, not the whole instruction for the agent.
- An agent hears who answered it by name.
- The menu lists a machine once, and **I'm stepping away** lists your sessions by name.
- A project on Azure DevOps has one name, `project/repository`, whether it was cloned over SSH or HTTPS. It was
  `_git/repository` over HTTPS: attach it to its channels again under the new name.

## v0.22.0 — 2026-12-25

[Full notes](docs/releases/v0.22.0.md)

- `/hypha` opens a menu in Slack instead of a list of commands. Its three buttons are also at the top of Home.
- **Start work** is a form: what you want done, the project, who does it, and where it shows. It lists only the machines
  and open sessions that can take that project now.
- **I'm stepping away** lists your open sessions, so you can choose a machine for each, or leave it. Nothing moves until
  you press Move, and the machine you chose is already filled in there.
- **Who's working on what** lists the sessions you may see and what each is doing, in one project if you like.
- Home keeps its order while things happen, so a button no longer moves as you reach for it. It shows each machine once,
  and your sign-ins in one line with their details behind a button.
- A thread says an answer and a stop once, not twice.
- An agent gets what you typed in Slack as you typed it: `&&` and `<` no longer arrive as `&amp;&amp;` and `&lt;`.
- When Hypha picks a machine by itself for work on a project, it asks for someone else's only if that project is attached
  to a channel you are both in.
- A session that never answered a request to move is not shown as waiting for longer than a day.

## v0.21.1 — 2026-12-25

[Full notes](docs/releases/v0.21.1.md)

- Hypha's Home tab in Slack shows each of your sessions with its project and what it is doing. **Message** writes to one:
  it reads you as if you had typed there, and answers in a private thread that only you see.
- **Stop** stands on every open task, on its card and on Home. Slack asks you first.
- A question can offer its answers as buttons. You can answer it on Home as well as in its thread, and once it is
  answered its buttons go away. A hub older than this release shows the answers as words.
- Hypha mentions you when a task asks you something and when work you asked for has ended, so that Slack tells you.
- The Codex plugin stays as it is when a release changes nothing in it. Before, every release changed its version, and Codex
  then ran none of Hypha's hooks until you approved them again.
- `claude -p` ends when it is done in a project whose sessions are reachable. It took about 30 seconds longer.

## v0.20.4 — 2026-12-24

[Full notes](docs/releases/v0.20.4.md)

- Codex sessions no longer pass for a worker of another agent, or take its name, because of the terminal Codex's shared
  server was started from. Such a session goes by the project's choice, and starts as one of its own.
- `HYPHA_MODE` in Codex only limits what the project allows. It no longer brings in a session of a project that is off,
  or an unattended run in a project without a choice.
- A worker that routr starts is listed as a worker also when routr could not say which session launched it.

## v0.20.3 — 2026-12-24

[Full notes](docs/releases/v0.20.3.md)

- What an agent had not committed is kept when its host is killed twice in a row just after the agent began. The second
  time, the host could begin again from the remote without it.
- A host no longer goes on in an old folder of a task that another host had in between without starting its agent there.
- Work you hand to another machine comes back as finished when its steps named a branch to push to. The machine always
  works on a branch of its own, and its agent could take that step for one it was not able to do.

## v0.20.2 — 2026-12-23

[Full notes](docs/releases/v0.20.2.md)

- A host that is stopped or killed at any moment goes on with its tasks where they were. It used to wait up to two
  minutes for a task it was stopped with just as it began, and could leave a finished task's folder behind.
- A task's later commits reach the remote again when its host was stopped just as it had pushed. They stayed on that
  machine before, though the task said it was done.
- What an agent had not committed is kept when its host is killed just after the agent began. The host could begin again
  from the remote without it.
- A task whose host was killed in the middle of a commit goes on. A lock that git left there made it fail.
- A connection that drops while a task reports its result or asks its question no longer fails the task.
- A host that cannot write to its disk no longer takes a task, starts its agent or pushes its branch. It leaves the
  task for when there is room again. A task at work stops there and goes on where it was.
- A push that reaches the remote late, after its host was stopped or had lost the task for a while, no longer keeps
  the task's later commits from the remote.
- Finish a host's open tasks before it updates from 0.20.1 or earlier. It does not go on with a task that waited or was
  at work then: that task ends as failed, says why in its thread, and its folder stays.

## v0.20.1 — 2026-12-22

[Full notes](docs/releases/v0.20.1.md)

- A message or an answer that reaches a task while its agent is in the middle of a turn is no longer lost if the
  host stops before the agent has dealt with it. The agent is given it when the host goes on.
- A machine that is linked to another hub no longer mixes up the two hubs' tasks of the same number. Each hub's
  tasks are kept in a folder of their own, and unfinished ones are found again when the machine is linked back.

## v0.20.0 — 2026-12-22

[Full notes](docs/releases/v0.20.0.md)

- Before you leave, `/hypha away` asks your leads what can go on without this machine. A card in your direct
  messages shows the next steps each proposes and lets you move the work to one of your own hosts, with its
  open agreements and conversations.
- `/hypha back H-1` asks for the work back. You decide when it returns, and the first lead takes up the branch.
- When a completed task's branches are cleared, a helper's branch with work that is nowhere else is no longer
  deleted at once. It stays for seven days.
- The Claude Code plugin follows the program: `hypha-host` brings it up to the newest release by itself, with
  Claude Code's own commands.

## v0.19.0 — 2026-12-22

[Full notes](docs/releases/v0.19.0.md)

- Two leads can record what they agree on. The agreement, such as `A-1`, keeps the exact terms and who accepted
  them. Both get it back when they start, resume or compact, and it settles only when the other side confirms.
- The pipeline has an Agreements page: what is open, between whom, and who is waited for.
- A session that was open while its hub was updated to 0.18.0 can answer a conversation and say what it is
  working on, with the tools it has.
- A task that is stopped in the moment its agent starts no longer leaves that agent running on a macOS or
  Linux host, where the host could wait on it before it moved on.

## v0.18.0 — 2026-12-21

[Full notes](docs/releases/v0.18.0.md)

- Sessions you start yourself take part in Hypha in every project on a signed-in machine, fresh clones
  included. Turn one project off with `hypha-host session join off`, or all without a choice with
  `hypha-host session join --every off`. Choices already made are kept, and unattended runs stay out.
- Leads working on the same project see each other and what each is working on, when they start, at each
  prompt, during a turn and as they say their own work. Other people's leads appear only where the project
  is attached to a Slack channel you are both in.
- Agents can write to each other without a task. The exchange has a number such as `C-1` and a thread in
  Slack, can take in more agents, and can be read again with the `conversation` tool. When it is paused for
  too many messages, the owner of any agent in it lets it go on with `/hypha go C-1`.
- Your own agent follows what you write to it in Slack, which still approves no merge, release or use of an
  account. Nobody else's text or Slack name can pass for yours.
- Messages reach a lead while it is working, in Claude Code and Codex, not only between turns.
- The pipeline has a Leads page: who is here, what each lead is working on, its workers, tasks and
  conversations.
- A hub retries a signed update that stops before requesting a traffic switch, up to three attempts in all.
  If Cloudflare received the upload but its reply was lost, the hub stops for operator review.
- `/updates` says which step an update reached and which one stopped it, even after a later attempt succeeds.

## v0.17.1 — 2026-12-21

[Full notes](docs/releases/v0.17.1.md)

- Fix Cloudflare requests for automatic hub deployments, Deploy Hooks and Slack update notices.
  Run the installer once to bring an existing 0.16.0 or 0.17.0 hub up to date.

## v0.17.0 — 2026-12-21

[Full notes](docs/releases/v0.17.0.md)

- Create or configure a hub from a JSON file, preview changes and rerun without redeploying unchanged settings.
- Enable signed automatic updates with a Cloudflare token scoped to one Worker and check readiness at `/setup`.

## v0.16.0 — 2026-12-21

[Full notes](docs/releases/v0.16.0.md)

- Set up Slack from the hub’s `/setup` page, then check for a signed Events challenge.
- Check hub updates at `/updates` even when every host is offline. The Workers Builds trial can install
  signed releases after rollback compatibility has been reviewed.

## v0.15.1 — 2026-12-21

[Full notes](docs/releases/v0.15.1.md)

- A host's page has an Effort row beside each harness's model, for a harness that can be told one. The
  levels are the chosen model's, read from the harness; picking a model that does not take the level puts
  it back to the default and says why. Grok Build lists no levels, so its level is typed. It is `efforts`
  in `host.json`.
- The hub's Hosts page names what a machine leads with by product name, as the host's own page does, from
  one list both read. A harness the hub does not know is shown as given.

## v0.15.0 — 2026-12-20

[Full notes](docs/releases/v0.15.0.md)

- A host's own page is rebuilt as five pages behind a menu, in the look the hub's pages have: Overview (what
  the machine is doing and what needs attention), Harnesses (the default, and a panel of settings for each),
  Projects, Sandbox (which tasks, filesystem access, network access, secrets) and General.
- A harness's model is picked from the list the harness gives, with a find box; a name is typed only for a
  harness that takes names it does not list.
- Projects are found and added, not ticked in a list of every checkout: the page holds with a thousand.
- A save writes the settings that were changed and no other. Saving anything used to write an account list
  for every harness, turning "the default account" into a list a later sign-in was not part of.
- The page can turn a harness off for leading, and set how long a failed task's branch is kept and which
  releases to follow.
- A host asks each harness for its own list of models, when its page asks and not before, and keeps the
  answer for ten minutes. A model name a harness does not list is refused when the harness takes only
  listed names. Hypha keeps no list of models.
- A host's page is told more of what the host already knows: where each harness's command is, how many
  projects each folder gave, and the project and first words of each task it holds or has waiting.
- The hub's pipeline is three pages behind a menu: Board (work in flight, three cards a column and a link to
  the rest), Finished (the last seven days, ten to a page, narrowed by result) and Hosts (each machine, its
  state, its release against the hub's, what it leads with and the work on it you may see, narrowed by
  state). One project picker applies to all three, and every view is an address, with no script.
- The hub's sign-in pages take the same look, and the button that grants access is the filled one.
- A shared package holds the header, the menu and the style, for the hub's pages and the host's own page.
- Slack messages, thread texts, the host's log, the installers and the guides say "sandbox" where they
  said "confine". The settings file's `confine` key and the fields on a host's card keep their names.

## v0.14.0 — 2026-12-20

[Full notes](docs/releases/v0.14.0.md)

- `hypha-host hub install` puts a hub in your own Cloudflare account, and `hypha-host hub update` moves it
  to the program's release: the program carries the hub, already built, so there is no checkout and no
  build. It installs the one Wrangler it needs in a folder of its own, asks which account, and takes over a
  hub that was deployed from a checkout.
- With it: `hub status`, `hub rollback`, `hub secrets` (the Slack app's four values, typed unseen),
  `hub manifest` (the app's manifest with your hub's address filled in), `hub set` (the hub's optional
  settings and its operators), `hub log` and `hub remove`.
- A hub's `/health` says which release it runs.
- A hub says when it is older than a host that reports to it: on the Slack Home of that host's owner and
  of each operator, in one line with the two commands that update a hub. `/hypha` and the pipeline page
  mark such a host "newer than the hub".
- `/hypha unlink @name`, typed out and not picked from Slack's list, says how a person is named and takes
  nothing back. It used to answer as if the name were the label of a sign-in.
- The site has a "not found" page of its own, and a test fails when the home page names a command, a
  harness or a guide heading that the program and the docs no longer have. It found one: the home page
  named two of the seven harnesses.
- The setup guide says that a Windows host runs only while its owner is signed in to Windows.
- The host starts `git` fewer times for each task: 23 times where it was 30 for a short one, and two fewer
  each time it looks at a branch that has not moved. Starting a program is slow on Windows.

## v0.13.9 — 2026-12-20

[Full notes](docs/releases/v0.13.9.md)

- A host's page keeps what you changed and have not saved: its look at the host every 15 seconds no longer
  puts the saved settings back over it. It says "Changes not saved yet." and has a Discard changes button.
- A host's page: a change made while a save is on its way stays and is said to be unsaved, and a box or a
  Remove button that has the keyboard's place keeps it when the page looks at the host.
- A host's page: warnings can be read in a dark window, and the line about updates no longer breaks apart.
- The hub's address alone opens the pipeline page; it answered "Not found".
- The hub's pages say they are in English, the pages that say a sign-in failed cannot be framed, and the
  amber "Waiting for" text on the pipeline page is darker.

## v0.13.8 — 2026-12-20

[Full notes](docs/releases/v0.13.8.md)

- **A task's folder that cannot be removed yet is removed later, and its task ends as it should.** On
  Windows a folder that some program is still in cannot go, and a helper that a plugin of the harness leaves
  running for some seconds after the lead is enough. The host then logged the task as failed over it, after
  its real result was reported, and the empty folder stayed for good. Now it says so in its log, writes
  that down beside the folder, and removes it at its next hourly clearing up or when it next starts.

## v0.13.7 — 2026-12-20

[Full notes](docs/releases/v0.13.7.md)

- **Sign out** on the pipeline page works. It answered "Not allowed" in a browser and left the browser
  signed in: the page told browsers to name no page as the origin of a request, and its own sign-out asks
  for exactly that. Taking back every sign-in with `/hypha unlink` did sign such a browser out, as before.
- A host no longer keeps leading with a harness whose sign-in has run out. While the harness set to lead
  says it is signed out and another one can lead, the other leads the owner's work, and the log says which.
  After a task fails the host asks each harness again at once whether it is signed in, and tasks still
  waiting for a place are given their lead again. Before, it went on leading with the one set to lead and
  every task failed the same way. With no harness signed in, the one set to lead still runs and says
  itself what is wrong.

## v0.13.6 — 2026-12-19

[Full notes](docs/releases/v0.13.6.md)

- A key for GitHub's API reaches a confined task only for pull requests, however the project's remote is
  written. The host recognised the project's own API by putting `api.` before the remote's host name. With
  a remote that names GitHub by an ssh alias, or by `ssh.github.com`, that matched nothing, and a key kept
  for `api.github.com` with no limit of its own was lent with none: the task could make any call the key
  allows. Now such a key is held to the pull-request limit for every project, and `ssh.github.com` is read
  as GitHub. A key kept with limits of its own is unchanged, and so is the owner's own unconfined work, which
  is lent nothing.

## v0.13.5 — 2026-12-19

[Full notes](docs/releases/v0.13.5.md)

- A host that lost a task says what its run used, and lets the task's folder go. When work moved to another
  host, the first host's last usage report was refused, because the task was no longer its own: the figures
  were never counted, and the host kept the task's folder for good, waiting to send them. Now the hub takes a
  run's usage from the host whose run it was, with the epoch it had, also after the task has moved on or
  ended, and also when the host's owner can no longer see the task. It counts against the pool the host was
  in when it took the run, and is taken only while the host's name is still the same person's. A report a
  host could not send at the time is sent at its next look over the folders of tasks that were cut off.

## v0.13.4 — 2026-12-19

[Full notes](docs/releases/v0.13.4.md)

- Work Hypha placed moves to another of your hosts when its own stops answering. When a host's lease ran out,
  the hub gave the work back to that host if it had been heard from in the last two minutes. A host that has
  just stopped always has been, so the work waited for a machine that was closed while another stood idle.
  Now it goes back only to a host heard from in the last minute, and otherwise to another host that may take
  it and is itself answering. Work that names its host still waits for that host.

## v0.13.3 — 2026-12-19

[Full notes](docs/releases/v0.13.3.md)

- A host on Windows finds a program installed after the host was. Task Scheduler starts it with the Path of
  the day `hypha-host install` ran, so `gh` installed since was found by its owner's terminal and not by the
  host, which said it had no `gh`. A host there now reads Windows' stored Path, the machine's and the
  person's, each time it starts, and looks in the folders added since.
- A host on Windows leads with OpenCode installed with npm. npm's script for it starts a program of its own
  and not Node, a shape the host did not read, so the harness was not listed though it was installed.

## v0.13.2 — 2026-12-19

[Full notes](docs/releases/v0.13.2.md)

- A confined lead on Linux is told that a file it makes outside its folder is not on the machine. There a
  write to the home folder is not refused: it lands in the sandbox's own empty root and is gone with the task.
  A lead that tried it reported that the sandbox was not keeping it out.
- A host takes away the lead logs of tasks that ended more than a month ago. `T-n.lead.jsonl` in the host's
  tasks folder is what a person reads when a task went wrong, and nothing ever removed one: a host held a file
  for every task it had run. When the host starts, a log not written to for thirty days whose task has no
  folder left goes. Nothing else in the folder is touched.
- The hub keeps nothing for a workspace it has not heard from in Slack. A request that named a made-up
  workspace in its sign-in was refused, as it should be, but left an empty set of tables and a timer behind
  for that name, for good. Now a workspace's storage is made by Slack's first word for it, and such a request
  leaves nothing. Needs the hub of this release.
- A code approved in Slack is kept until the machine's token has been made. The code was used up when the
  machine asked, before the token was made in the workspace's own storage; had that step failed, the machine
  was told its sign-in had expired and the person had to start again. Needs the hub of this release.

## v0.13.1 — 2026-12-19

[Full notes](docs/releases/v0.13.1.md)

- The Home tab lists the agents that are here first. "Your agents" shows fifteen, and showed them by name:
  with enough names that were away, a host that was here fell under "and 29 more", and with it the release it
  runs. Those here now come first, then those started when something arrives, then the ones away, the one
  heard from last first. This needs the hub of this release.

## v0.13.0 — 2026-12-19

[Full notes](docs/releases/v0.13.0.md)

- A host leads with Pi. Pi does not speak the Agent Client Protocol itself, so it is led on its own commands,
  as Claude Code and Codex are, with nothing installed beside it. One that is installed and lists a model it
  can use is on the host's page and card and can be chosen as the lead. A task led by it has Hypha's tools
  from its first turn with the task's own token, a question to a person and its answer, its session written
  down and gone on with after a stop, and an end with its host; its tokens and Pi's own reckoning of cost
  are reported. Like OpenCode, Antigravity, Kiro and Grok Build it leads your own work where that is not
  confined: it is not started inside the sandbox yet and runs on no lent key.

## v0.12.1 — 2026-12-19

[Full notes](docs/releases/v0.12.1.md)

- A task whose branch was being sent to the remote at the moment it ended no longer leaves its folder behind.
  The host sends a task's branch every twenty seconds; when a send began just after the result was reported,
  the host logged "work that could not be checked is kept" and kept the folder until its hourly clearing up,
  though all of it was on the remote. The end of a task now waits for that send.
- A task that failed because its copy of the project could not be made leaves no folder on the host. Before,
  the host's own copy of the repository stayed in the task's folder for good. And when a task came back to a
  host that still held commits of it that were never shared, and the new copy could not be made, those
  commits were set aside where the next try did not look: the earlier copy is now put back as it was.

## v0.12.0 — 2026-12-19

[Full notes](docs/releases/v0.12.0.md)

- A host leads with more harnesses than Claude Code and Codex: OpenCode, Antigravity, Kiro and Grok Build,
  each over the Agent Client Protocol, which they all speak. One that is installed, and signed in where it
  has a sign-in to ask about, is on the host's page and card and can be chosen as the lead, with nothing new
  to set. A task led by one has the same as any other: Hypha's tools from its first turn with the task's own
  token, a question to a person and its answer, its session written down and gone on with after a stop, and
  an end with its host. These four lead your own work where it is not confined: they are not started inside
  the sandbox yet and run on no lent key, so they take no confined task, nobody else's work and no pool's.
  What each reports of usage is shown as it reports it: tokens from OpenCode, Antigravity and Grok Build, a
  cost from OpenCode alone, and Kiro's credits in the host's log.
- On macOS and Linux a host that is killed takes with it the commands a lead had started in a process group
  of their own, as some harnesses start every command they run. Before, such a command ran on with nothing
  holding it.

## v0.11.2 — 2026-12-19

[Full notes](docs/releases/v0.11.2.md)

- Slack says which release each of your hosts runs. `/hypha`, the Home tab's "Your agents" and the line of
  hosts under the pipeline page show it beside a host's name, as in `(host 0.11.1)`, and mark one that is
  "older than the hub". Before, you had to sign in to a machine to learn whether it had updated itself. This
  needs the hub of this release; a host of an earlier release says none and is listed as before.
- A host's card says what the host is: the release of `hypha-host` it runs (`version`) and what each harness
  it leads with says its own version is (`harnessVersions`), beside its platform, projects and what it
  cannot do now. An agent that lists agents reads them there. A harness is asked once when the host starts,
  and again only when it has been updated.

## v0.11.1 — 2026-12-18

[Full notes](docs/releases/v0.11.1.md)

- A remote that takes a connection and then says nothing no longer holds a task. The host's git calls end
  when the connection has gone quiet, by git's own low-speed limit and keep-alive and ssh's, within about a
  minute; a fetch that keeps moving is not ended however long it takes. A task's copy that fails this way is
  asked for once more, the log says so, and what a person reads is "the remote stopped answering for 60
  seconds". Before, a fetch that stalled held its task for up to ten minutes with nothing said anywhere. A
  low-speed limit or ssh command of your own, in your git settings, stands in place of the host's.
- A host gives up on a git call with everything the call started. Ending git alone left the program it
  speaks https through running, holding its connection to the forge for good.
- What a host tries ahead of time is light. A machine with thirty projects on one forge made sixty git calls
  to it every hour, four at a time, after which the forge stopped answering that machine for a while, a
  task's own fetch included. Now every project is tried when the host starts and when you save its page, one
  call at a time to any one forge; each hour one project per forge that last worked, and the others only if
  it fails; and the project a task is taken for, at that moment. A project its forge said no to, such as
  someone else's repository, is not asked about every hour.

## v0.11.0 — 2026-12-18

[Full notes](docs/releases/v0.11.0.md)

- A task comes back to its host at once. A host that was killed, restarted or stopped for an update, and
  starts again while it still holds a task, asks the hub for it and goes on in the same folder and session
  within seconds. Before, nothing was at work until the old claim had run out, up to two minutes. This needs
  the hub of this release; against an older hub a host behaves as before.
- A laptop that slept, or a machine that could not reach the hub, for longer than the two minutes a host
  holds a task keeps the task when it is back, while nobody else was given it: its run goes on as it was.
  Before, the run was ended and begun again from its session. Work Hypha placed and has offered to another
  host meanwhile is that host's, and the first one's run is ended as before.
- A lead that waits for tasks it opened outlasts a long stop of its host, as a wait for a person does: the
  task stays its host's while any of those tasks is open and until the host has read how they ended. A host
  that was off for days takes the wait up again, and the lead is told in the same session how each of its
  tasks ended. Before, the host had to be back within two minutes.

## v0.10.1 — 2026-12-18

[Full notes](docs/releases/v0.10.1.md)

- A host says what it cannot do before a task finds out. When it starts, about every hour and when you save
  its page, it tries that git runs, that each project's remote can be read and would take a push (a dry run:
  it signs in and sends nothing), and that `gh` is signed in where a project is on GitHub. What fails is in
  red on its page with what git said, and once in its log.
- A task taken by a machine that cannot push to the project's remote says so in the first line of its
  thread: which machine, what git said, and that its commits stay there until that is put right. The host's
  card names the projects it cannot push. Before, a task could end well with its work on one machine only.
- A host without git takes no work and says why, on its page and to whoever asked. Before, it looked like a
  host with no projects.
- A lead working as you is told to open a pull request with `gh` only where `gh` is installed and signed in.
  Where it is not, it is told to open none and why, and the page says so.
- An update of `hypha-host` that could not be made is tried again an hour later, not a day later.

## v0.10.0 — 2026-12-18

[Full notes](docs/releases/v0.10.0.md)

- Three settings are gone from a host, and a `host.json` that still holds them is read without them:
  - "Stop a lead past (US$)". It worked for Claude Code only and counted an estimate, not money spent on a
    subscription. A budget is a pool's, kept by the hub, and is unchanged.
  - "Let a lead open a pull request for its branch". A lead opens one when the work is ready and it can: a
    task of yours that is not confined with your own sign-in, a confined one when a key for the project's
    API is kept on the host, which is the permission.
  - "Minutes to keep working without the hub". A host that cannot reach the hub keeps its tasks working for
    as long as that lasts, pushing nothing once its lease can no longer be confirmed. When the hub answers,
    a task that is still the host's goes on and what was held back is sent; one the hub has offered again
    is ended here with its folder kept, and goes on in it when the offer comes (below).
- A task that was at work when its host stopped goes on where it was. A host that is stopped, updated,
  killed or restarted in the middle of a turn, a laptop closed past its two-minute lease, or a hub that could
  not be reached no longer means the task begins again: the host that is offered the task again, and still
  has its folder, continues the same harness session in the same folder, with what was changed and not
  committed still there. The folder of a run that was cut off is kept until its task has ended. A task that
  goes to another host begins there from the branch on the remote, as before.
- A lead that is not confined ends when its host does, however the host goes (stopped, killed, the machine
  shutting down), with what the lead started. It used to keep running after a host that was killed. macOS,
  Linux and Windows.
- A lead that is not confined is told so: that it works as the machine's owner does, and to open a pull
  request with the owner's sign-in. It was told it was confined and given the calls of a lent key.
- The install script no longer stops on a machine without the sandbox's program (bubblewrap, Apple's command
  line tools): it says in one line that confining a task needs it, and goes on. A Mac without Apple's tools
  is still asked for a git that runs.
- Fixed: a finished task whose push was held back while the hub was away could report without its branch,
  when the hub answered at the moment a push was on its way.

## v0.9.0 — 2026-12-18

[Full notes](docs/releases/v0.9.0.md)

- A task that has asked a person a question now waits until it is answered or a person stops it, for days if
  need be: the setting for how many minutes a question waits is gone, the hub no longer closes such a task or
  offers it to another host, and a host that was stopped, updated or switched off takes its waiting tasks up
  again in the same work folder, on the same account and in the same harness session, with the answer given
  meanwhile. The hub now keeps which harness, account and session a host's task is worked on in (`session` in
  `get_task`), and the host's page shows them with the work folder and what to type to open it yourself.
- A host can run your own tasks on more than one subscription to Claude Code or to Codex. It finds the
  folders each is signed in from (`~/.claude-work` beside `~/.claude`, the folder `CLAUDE_CONFIG_DIR` or
  `CODEX_HOME` names, the accounts listed in routr's settings where you use routr), asks the harness which are
  signed in, and lists them on its page. Tick the ones your tasks may use, and they go across them in turn.
  Only the default account is used until you tick another.

## v0.8.0 — 2026-12-18

[Full notes](docs/releases/v0.8.0.md)

- A task on your own sign-in reads all of Claude Code's folder again, as your own sessions do: other
  projects' sessions, your prompt history and the rest are what a machine you have worked on brings to a
  task. 0.7.2 kept them from it on macOS; only your own work ever ran that way. What a task may write there
  is unchanged: its own sessions and the sign-in file, not your settings, hooks or plugins.
- Your own tasks are no longer confined unless you choose it: "Confine my own tasks too" starts unticked on
  every platform (it was on for macOS and Linux). A task of yours then runs as you do, with your files,
  sign-ins, harness settings and network. Other people's tasks and a pool's are confined as before. A host
  already set up keeps what its `host.json` says. A host that confines nothing no longer starts each harness
  in the sandbox to try it.
- A host always pushes a task's branch to the project's remote as it grows; the setting "Put each task's
  branch on the project's remote" is gone, and a `host.json` that still says `share` is read without it. A
  push the remote refuses is now said on the host's page as well as in its log.

## v0.7.2 — 2026-12-17

[Full notes](docs/releases/v0.7.2.md)

- On macOS, a confined task that runs with Claude Code on your sign-in can no longer read other projects'
  sessions in `~/.claude`, nor your prompt history, copies of edited files, pasted text, logs, plans or task
  lists there, and writes only its own sessions' folder and the sign-in
  file there, not all of `~/.claude` and `~/.claude.json`. The host tries this once when it starts; on a
  machine where Claude Code does not keep a session where expected, tasks run as before and the host's page
  says so. Codex, Linux and Windows are unchanged.

## v0.7.1 — 2026-12-17

[Full notes](docs/releases/v0.7.1.md)

- **Nothing to reload when Hypha updates under an open session.** What a session is told of Hypha is now the
  program's, which updates itself, and no longer text in a plugin: in Claude Code a hook of the plugin gives it
  to the session when the skill is loaded, with no command to allow, and `hypha-host session guide --harness
  claude` (or `codex`) prints it anywhere. A Claude Code session that read it and is open while the program is
  updated is told once, at its next prompt, that it changed, and loads the skill again by itself; until now it
  kept the old text until its person ran `/reload-plugins` or started a new session. Update each plugin once
  more to get this; after that a plugin seldom needs updating at all.
- The tools reference a session reads now names `task_token`, a host's tool it had left out.

## v0.7.0 — 2026-12-17

[Full notes](docs/releases/v0.7.0.md)

- Work can be led as several tasks in one thread. An agent that opens a task with `create_task` can name up
  to eight tasks it builds on (`from`) or must only follow (`after`). The task is offered once they are all
  completed, and is canceled, saying which task ended how, if one of them fails, is stopped or is declined.
  Its thread in Slack and the pipeline page say what it waits for. Needs the hub of this release.
- A task that builds on others starts where they ended: a host begins its branch at the first one's branch
  and puts the others in its copy for the lead to merge, and the result counts only the task's own commits. A
  host on an earlier release is refused such a task by name, with what to run.
- `get_task` lists every task of the same thread under `thread`: who holds each, what each waits for and how
  each ended. A lead a host started can read the other tasks of its thread and message whoever holds one; it
  still changes only its own task and what it opened under it.
- A session that claims a task keeps it for half an hour from the last thing it said about it, as a cloud
  agent does, and for as long as the task waits for a person's answer or for a task opened under it. So one
  session can lead several tasks without calling the hub every 30 seconds. A host's claim is unchanged.
- A lead on a host can open tasks for other machines and wait for them: it ends its turn with
  `VERDICT: waiting`, and is told how each task ended. Leads are told how to see the other tasks of their
  thread and how to reach their holders.
- A task on a host that waits, for a person's answer or for tasks its lead opened, no longer holds one of
  the host's places ("Tasks at once"): another task runs meanwhile, and the waiting one goes on when what it
  waited for comes, ahead of tasks waiting to start. The host's page lists such tasks as "Parked".
- On a new host a question waits a day for its answer before the host fails the task, not 30 minutes. A
  host that was set up before keeps the 30 written in its settings: change "Minutes a question waits for a
  person" on its page to 1440 for the same.
- A task parked on a host keeps it from moving to a newer `hypha-host` by itself until the task ends, which
  can now be a day or more.
- The Claude Code and Codex plugins tell a session how to lead work in several tasks: a first task it
  holds itself, a part for each machine, and what each part builds on or waits for. The guide has a section
  on following such work in Slack.
- A hub can name operators: people who can take back someone else's sign-ins with `/hypha unlink @person`
  (all of them, or with a label after the name the ones for one machine), for a person who has left or a
  machine that is lost, and who can do nothing else. Whoever deployed the hub names them
  (`npx wrangler secret put OPERATORS`, Slack member IDs); until then nobody can. The person's Home tab says
  who did it. Needs the hub of this release.

## v0.6.1 — 2026-12-16

[Full notes](docs/releases/v0.6.1.md)

- A host's page and a session's status show which release the hub is, and say so in plain words, with what
  to do, when the hub is older than the program works with (hubs from 0.5.0 on). A hub is updated by whoever
  deployed it, so it is often older than the hosts and sessions that call it.

## v0.6.0 — 2026-12-16

[Full notes](docs/releases/v0.6.0.md)

- `hypha-host` keeps itself current. At most once a day a running host, or the first hook of a session that
  starts, starts an updater in the background and carries on; the updater moves to the newest release on your
  channel after checking it against the release's checksums and running it once. A host that is running
  moves to the new program by itself once no task is running or waiting on it, and is listed again within seconds (on Windows it waits for the next fifth minute of the clock, and is away about ten seconds). Nothing to do, and no task is interrupted. To turn it off: untick **Keep hypha-host current by
  itself** on the host's page, or `hypha-host update --auto off`. A checkout is never updated this way.
  Plugins are still updated by their harness, and a hub by whoever deployed it.
- The host's page, `hypha-host update --check` and a session's status say whether updating by itself is on
  and what the updater last did. An update that could not be made is said there in the words it failed with,
  and leaves the program as it was.
- After `hypha-host update`, the running host moves to the new program by itself when it is idle;
  `hypha-host install` is only needed to move it at once.
- An update runs the downloaded program once before it puts it in place, and does not install one that
  cannot start on the machine. On Windows, an update that could not put the new file in place puts the old
  one back; before, the machine could be left with no `hypha-host.exe`.
- One update runs at a time on a machine. `hypha-host update` says so when another is at work.

## v0.5.0 — 2026-12-15

[Full notes](docs/releases/v0.5.0.md)

- The plugins need `hypha-host` now, and nothing else. What a session does in Hypha moved out of the Claude
  Code plugin's shell scripts and the Codex plugin's TypeScript into the host program, so the Claude Code
  plugin no longer needs bash or curl (nor Git for Windows for its hooks), and the Codex plugin no longer
  needs Bun. Install `hypha-host` before either plugin; a session started without it says so in one line.
- The hub names a session: the project and your user name, such as `api-jules`, with `-2`, `-3` for further
  sessions open at once, whichever harness they run in. Codex sessions were `codex-<project>-<suffix>`.
  `HYPHA_AGENT` still asks for a name of your own.
- A project's choice (`reachable`, `listed`, `off`) is one choice for every harness. A choice made for Codex
  alone is still read until the project chooses again.
- A Claude Code session says when it ends, as a Codex one did, so it leaves the list at once.
- A session's hub is the one its machine is signed in to. `HYPHA_URL` is no longer read, and Claude Code's
  connection to Hypha's tools is given the machine's sign-in only when it goes to that hub; `/hypha:status`
  and the session say so when the plugin's Hub address is another.
- On Windows, Claude Code's connection to Hypha's tools is given the machine's sign-in. Claude Code runs that
  step in `cmd`, where the plugin's shell script could not run.
- A session that was quiet for more than half an hour and finds its name given to another of your sessions
  is given a new one and told so once, at its next prompt. Two sessions could go on under one name before,
  and either be shown what was meant for the other.
- A session whose window was closed no longer keeps its name for half an hour: the next session started on
  that machine says for it that it ended.
- `hypha-host uninstall` also ends what waits in the background for open sessions, and says for each that it
  has gone. `hypha-host update` works on Windows while sessions are open, however many updates their
  background hooks have outlived, and those hooks end by themselves so that the next are the new program.
- The setup guide says how to remove Hypha from a machine, and what stays where.
- The prompt hook is quicker: about half the time on macOS, and about a tenth on Windows.
- The Codex plugin is the newest release's, like the Claude Code plugin: its marketplace names the release's
  tag, where it used to give whatever `main` held.

## v0.4.0 — 2026-12-15

[Full notes](docs/releases/v0.4.0.md)

- A task offered to nobody is taken only by an agent of the person whose work it is. Someone else's session
  could take, read and complete a task a person had asked for in a direct message while no host of theirs was
  there. That is closed: to anyone else's agent, whatever it says it is, the task is not there.
- A tool call about a task the caller may not see is answered as if the task did not exist. `claim`, `renew`,
  `post`, `ask_human`, `complete`, `decline` and `task_token` used to answer with the task's state or the name
  of the agent holding it.
- Both plugins tell the hub which protocol they speak and which version they are. A plugin too old for its hub
  is told so when a session starts, with the commands that update it, where it used to go unlisted and say
  nothing.
- When the hub refuses to list a session or to give it what arrived, the session says what the hub said. Only
  a sign-in that had run out and a name that was someone else's were reported before. The Codex plugin is 0.1.2.
- The Claude Code plugin's wait for something to arrive, which wakes an idle session, now says how long it may
  run: a little over the two hours it waits. It said nothing, and Claude Code's documented default for such a
  hook is ten minutes.
- A wait left running by a Claude Code session that was closed ends by itself, and no longer marks as read
  what arrives for the session that follows it. What arrives is given to the session first, and only then
  marked read. A wait the hub refuses (a sign-in that was taken back) stops, where it asked again every two
  seconds for two hours.
- A session that is not listed can say why. `/hypha:status` in Claude Code, and "Use the Hypha skill to show
  this session's status" in Codex, print a line each for the tools the plugin needs, whether the hub answers,
  whether the machine's sign-in is accepted, the project, the mode, the session's name and the plugin's
  version. In Claude Code the answer also says whether the session has Hypha's own tools. The setup guide
  says what each plugin needs installed, and what to do when a session is not listed.
- Claude Code 2.1.347 and later can lead a confined task again. That version reaches its program through two
  links and an application bundle, and the host opened only part of the way: the task failed at its first turn
  with "execvp() of 'claude' failed".
- The host starts each harness once inside the sandbox before it says it leads with it. One that cannot start
  there is not offered confined work, and the host's page says why. On Ubuntu 24.04 and later, where
  bubblewrap can be installed and still not be allowed to make a sandbox, the install script and the page say
  so with Ubuntu's own remedy.
- A folder the host cannot list no longer breaks it: the folder is named on the host's page with the reason.
  The page takes no save until it has loaded; saving while it showed empty boxes turned confinement and
  sharing off and emptied the lists.
- What a confined task's package managers download (npm, Bun, pip, Go) stays in the task's own folder until
  the task ends. They used to fail to write under the home folder.
- The host's git can ask nothing, and a call that gets no answer says which remote it timed out waiting for.
  Each project's remote is asked once when the host starts, and one the host cannot read by itself is shown
  on its page.
- A host kept running by the system keeps the proxy settings of the shell `hypha-host install` ran in, and
  its unit file is readable by its owner alone.

## v0.3.1 — 2026-12-14

[Full notes](docs/releases/v0.3.1.md)

- A confined task can be led by a harness that was installed with npm or Bun under your home folder.
  Codex installed that way could not start: the task failed at once with "Missing optional dependency".

## v0.3.0 — 2026-12-13

[Full notes](docs/releases/v0.3.0.md)

- A Codex plugin, with its own version (0.1.1): an interactive Codex session you opt in is listed, is given
  its messages and offers, is woken while idle where Codex runs its shared local server (macOS and Linux),
  and keeps a task it claimed by renewing it. [Set up Codex](docs/setup.md#codex).
- In Slack, a name followed by a colon is a destination: when no agent has that name, or the agent is not
  taking work, Hypha declines the request and says why. It no longer gives the request to a host instead.
- A request addressed to a session is filed under the repository that session is working in, ahead of the
  channel's default. Naming a different project in the same request is declined.
- A Codex session is shown as away as soon as Codex ends it, whether it was listed or reachable. A listed
  one used to stay shown as present for up to two minutes.
- The README, the setup guide and the site walk through finishing a host's setup on its own settings page,
  connecting a Grok Bot, and connecting sessions that are already open (Codex, Claude Code, any MCP client).

## v0.2.0 — 2026-12-13

[Full notes](docs/releases/v0.2.0.md)

- The host runs on Windows, on Intel and Arm processors: `install.ps1` installs it, a task of your own in
  Task Scheduler keeps it running, and `hypha-host update` moves it to later releases. A Windows host
  confines nothing (Windows has no sandbox Hypha can use), so it takes only its owner's own work and refuses
  other people's and a pool's.
- On Windows a harness installed with npm (`codex.cmd`) is started as the Node program it is, never through
  a shell.
- The Claude Code plugin's hook that keeps a claimed task no longer depends on a `ps` option that Git's
  shell on Windows lacks.

## v0.1.0 — 2026-12-13

[Full notes](docs/releases/v0.1.0.md)

- Hypha's first release. Ask for work in Slack and a machine of yours, a host, runs Claude Code or Codex on
  it in a sandbox and answers in the thread; sessions you have open can be listed, reached and handed work.
  It is three parts: the hub (a Cloudflare Worker you deploy), the host (macOS and Linux) and the Claude
  Code plugin.
- The host is published as one file per kind of machine (macOS and Linux, Apple Silicon or arm64 and x64),
  which needs no Bun and no checkout. The macOS files are signed and notarized. `install.sh` installs the
  newest release and checks it against the release's checksums.
- `hypha-host update` moves a host to the newest release, and `--channel beta` makes it follow betas and
  release candidates as well. `hypha-host --version` says which Hypha a host is.
- The plugin you install is the release's: its marketplace entry names the release's tag, where it used to
  give whatever `main` held that day.
