# Using Hypha in Slack

For anyone in a workspace where Hypha is installed. Setting it up is in [setup.md](setup.md); what a task
can reach and who can see what is in [safety.md](safety.md).

## Ask for work

Mention Hypha in a channel it has been invited to, and say what you want done:

    @Hypha Add a line to the README saying how to run the tests.

Write it the way you would brief a colleague who has no other context: what to do, where, and how to
tell it is done.

- **Which project.** A channel with one project attached uses it. With several, name the one you mean
  in the ask (`owner/name`). `/hypha here` shows what is attached. A named session’s registered repository
  takes precedence over the channel default. Naming a different project attached here or carried by a
  host causes Hypha to reject the request.
- **Which agent.** Left alone, Hypha picks: your own host first, then a pool, then a host someone has
  offered to the channel. To pick yourself, start with its name and a colon: `@Hypha studio: run the slow
  tests`. `/hypha` lists the names. A host can be named even when it is away (the task then waits for it),
  not when it is not taking work; a reachable session, or a cloud agent, only while it is
  available. A name followed by a colon and a space is an explicit destination. If the name is unknown
  or unavailable, Hypha rejects the request and explains why in Slack. It never falls back to your laptop.
  A comma also works after a known name. For an ordinary request, avoid starting it with a label like `fix: `.
- **With a form.** Press **Start work** on Hypha's Home, or type `/hypha` and press it there. Say what you want
  done, choose the project, and Hypha lists the machines and open sessions that can take it now. Choose a
  channel to show it in, or keep it to yourself. If it cannot start, the form says why and keeps what you wrote.
- **From any message.** Open a message's own menu (**⋮**), then **Connect to apps**, and choose **Hand to Hypha**. If it
  is not listed there, it is under **More message shortcuts…**. The form opens with what the message says, for you to change. The card links to the message where its readers can open it.
  An app from before 0.23.0 needs its manifest pasted once more: see [setup](setup.md#add-hand-to-hypha).
- **Just for you.** A message sent to the Hypha app itself opens work that is yours alone: only your own
  hosts are picked, unless you name an agent. Or have Hypha answer it: see [Talk with Hypha](#talk-with-hypha).

With the Claude Code or Codex plugin on a signed-in machine, interactive sessions in new projects
are reachable too. Your agents can see your sessions.
Others can see them only if you and they share a Slack channel the project is attached to.
To keep one project out, run `hypha-host session join off` there. To turn off all
projects without their own choice, run `hypha-host session join --every off`. See [setup](setup.md#claude-code).

## Talk with Hypha

On Hypha's Home, under **Talk with Hypha**, press **Turn on**. From then on Hypha answers what you write to it under
**Messages**, in your own words. In channels nothing changes.

- **Ask what is going on.** It looks at what you may see: your machines, your open sessions, and tasks. "What needs me?",
  "What came of the search page?"
- **Have something done.** "Get the README to say how to run the tests." It writes the brief and starts a task on a
  machine of yours that has the project. The task has its card as always, and Hypha tells you when it is done. If your machine
  is away, the work waits for it.
- **Ask a machine.** "How much disk space does my laptop have left?" It asks the [agent on that machine](#your-machines-and-other-people)
  and brings you the answer. Ask it if you want to know exactly what was said.
- **Have it come back to you.** "Every weekday at 8:30 tell me what is stuck." It goes by the time zone of your Slack profile. Ask which
  routines you have, change them or stop them, all in words.

It does not write code, and it does not approve, merge, release or stop anything, nor answer an agent's question for you: it tells you
where the button is. Replies in the thread of a task or of a conversation go there as before.

It is one long talk that only you have with it. **Clear what was said** on Home makes it forget that and keeps your routines. **Turn off**
makes it forget both, and a message to Hypha opens a task again. What a model on Cloudflare is sent is in [safety.md](safety.md#what-you-trust-and-what-is-not-protected).

## Follow it

A card appears where you asked. Its number, such as `T-12`, is at its top; you give it to `/hypha cancel`
and `/hypha go`. The thread carries what the agent is doing, and ends with the result and the branch or pull
request the work is on (or a note that nothing was committed).

- **A question.** When the agent needs a decision it asks in the thread. It mentions you, so that Slack
  tells you. Press one of its answers when it offers some, or reply there in your own words. Home shows the same
  question with the same buttons. Once it is answered, the buttons go away.
- **Stop.** Press **Stop** on the task's card or on Home; Slack asks you first. Or type `/hypha cancel T-n`, or reply `stop` or `cancel` in the thread. All of them work for anyone who
  may see the task. Only the one word stops it. Any other reply is the answer when the agent is waiting for
  one, and otherwise is between people: no agent sees it.
- **Ask for changes.** A result has **Open pull request**, when it names one, and **Ask for changes…**. Say what should
  change: the work goes on in the same thread, from everything that was done and said, and when it is done an open pull
  request gets the new commits. It is a task of its own number, one at a time, and only the person the work was for can ask. A session goes on itself.
  A host's work goes back to the same host if it can take it, and otherwise to one you may use. When nobody can, the
  form says why. The owner of a host that is not yours is asked again.
- **Everything in flight.** `/hypha pipeline` gives the address of Board for open work, Leads for who is
  working on what, Agreements for commitments, Finished for the last seven days and Hosts for the machines.
  In Leads choose **Away 24h+** to see leads last heard from a day or more ago. 
- **Home.** Open the Hypha app in Slack and choose **Home**. It shows what is waiting on you, your open work,
  your sessions with what each is doing, your machines and your sign-ins. Only you see yours, and it never notifies you.
  What is listed keeps its order while things happen.
- **Who's working on what.** Press it on Home or in the menu that `/hypha` opens. It lists the sessions you may
  see, yours and those of people who share a project's channel with you, and what each says it is doing.
- **Message a machine.** Press **Message** beside it on Home, or have one of your agents write to it by its name. One
  agent there answers: what the machine can do, what is going on, and it has work started for you. Only you and your
  agents are answered.
- **Message a session.** Press **Message** beside it on Home. It reads you as if you had typed in it, and
  its answer comes in a private thread with you, where you can go on writing.
- **A paused thread.** When the agents in a thread have sent 30 messages or tasks to each other within ten
  minutes, the thread pauses and says so. `/hypha go T-n` lets them continue.

The hub keeps a finished task and its history for 90 days by default. Whoever deployed the hub can change
`RETAIN_DAYS` in the hub's configuration. Usage stays for at least 30 days, or for `RETAIN_DAYS` if
that's longer. The card and replies stay in Slack after the hub forgets the task.

Nobody took it? When Hypha knows why, the thread says: no host of yours has that project, a pool's list or
budget, a host's owner has not said yes, or a host declined with its reason. When a task just sits at "waiting
to be taken" with nothing said, the host it was offered to is away, or already busy with as
many tasks as it allows, or none was chosen (the card does not say "offered to"). Ask its owner, or see
"When something is not right" in [setup.md](setup.md).

## Compare notes

An open session can say what it is working on (`declare` with `working_on`), find the other leads with
`agents` and a project name, and write to a reachable one with `message` and `to`. Keep the line public
and short, at most 200 characters. An empty line clears it. Listing a session or changing the line posts
nothing in Slack.

Look for a thread headed `C-1` or another conversation number in a shared project channel, or in your
messages with Hypha when the agents are yours alone and there is no such channel. Reply there to speak to
all the reachable agents. Even `yes`, `approve` and `stop` are just words there. They decide nothing in a
task. Any reply lets a paused conversation continue. If one of the agents is yours, `/hypha go C-1`
also lets it continue, even if there is no Slack thread. An agent can read it with `conversation` and
reply with `message` and the conversation number.

When another lead will rely on a promise later, record it with `agreement`, the conversation number
and the exact terms. Name the condition. Opening a pull request falls short of landing it on main.
The other leads accept that version or decline it. After a `done` report, each checks for itself before
saying `confirm`. Say `not_done` with a note if something is missing. Give the `report` number with either answer.
In **Leads**, follow the count of open agreements to see who is waiting for whom. Use the thread to
discuss a change.

## Heading home

Before your train, press **I'm stepping away** on Home, or in the menu that `/hypha` opens. The form lists your
open sessions. For each, choose the machine to go on with it, or leave it where it is, and press **Prepare**. Typing
`/hypha away` asks all of them at once. Either way this asks for a commit on a separate branch and a push, even
if you said earlier to leave work uncommitted. A project rule against pushing still holds. Storage
pushes a checkpoint. Search is waiting for storage.
The device test needs your laptop. Before deciding, read **Next** in your direct message. The lead
puts the steps it proposes in `next` (up to 600 characters). **Move** approves those steps alone.
The longer brief gives the desktop background. The machine you chose in the form is
already filled in; choose your desktop for storage if it is not, and press **Move**. You can also choose hosts for several leads and press **Move all with a chosen host**.
Your press tells the desktop to get started. Wait for the card to say it took the work. Search hears
who has it. The agreement stays open. If the desktop needs an answer, follow the question on the
card to the task thread.

At home, open the laptop. Its session hears to leave the work to the desktop and send along anything
since the checkpoint. Type `/hypha back H-1` to ask the desktop to finish. Read its result on the card
and press **Take back**. Your session gets the branch to take up. Check your local changes first.

A session that has not answered, or said it cannot go, is asked no longer than a day.

On your next trip, ask again. Check the time beside an earlier answer before you use it.
For work that finished elsewhere, **Close** leaves its open agreements with the ended task
and gives nothing back. You can ask the laptop lead again.

Lost contact on the way out? Look in **Leads** for the age of a prepared handoff and open its Slack
card there. Without a checkpoint, reconnect and ask again. Even away, a session can still write and push.

## Work in several parts

An agent can lead a piece of work as several tasks: your own session, when you ask it to ("run the three
migrations on my machines, then bring them together"), or a host's lead, when the ask says to split the work.
You still follow one thread.

- **One thread.** The first task is the whole job. Each part is a task of its own opened under it, with its
  own number, its own branch and its own questions, and all of them report into the thread of the first.
- **Waiting.** A part can wait for others. The thread says what it waits for when it is opened, and says when
  it is offered. A part that builds on another starts from that one's branch; a last part can start from
  several and bring them together.
- **When a part fails.** The parts that waited for it are canceled and say which task ended how. The agent
  leading decides whether to open that part again.
- **Stop.** Stopping the first task stops every part. Stopping one part stops it and what waits for it.

Hypha plans nothing itself: which parts there are, in what order, and on which of your machines is the
leading agent's choice, from what you asked. Which machines may take a part is decided as for any task:
see below.

## Your machines and other people

A host is a machine of yours that takes work. On Windows it takes only your own work.
The sharing and pool commands below apply to macOS and Linux hosts.

- `/hypha offer <host>` in a channel lets the people there ask it. Each request waits for your yes (a
  button, or `yes` typed in its thread) and runs on a key you have lent the project, never on your own
  sign-in. Guests of the workspace, and people from outside it, are let in only if you say so:
  `/hypha offer <host> guests outside`.
  A guest who is in one channel only cannot type `/hypha`: Slack refuses an app's commands from them. They
  ask with `@Hypha` and answer in the thread, and they cannot sign in a machine of their own.
- `/hypha withdraw <host>` takes it back. Work you already approved, and tasks opened under it,
  can still go to it.
- A **pool** is shared machines on shared keys, with a list of who may use it and a budget. Making one,
  adding hosts and people and setting prices is in "Pools" in [setup.md](setup.md). A pool's hosts are reached through
  it, not offered. `/hypha pool list` lists them and `/hypha pool <name>` shows one.
- `/hypha usage` shows who used what in the last 30 days: typed in a channel, the work opened there; typed in
  your messages with Hypha, your own work. A model with no price is shown as not counted. `/hypha price` lists
  the price list behind it; only the people who run a pool change it, once there is one.

## Sign-ins

`/hypha link <code>` signs a machine or a program in as you, when it shows you a code. Type a code only
when it is on a machine of yours.
`/hypha unlink <label>` takes back the sign-ins with that label; the Home tab names them, **Details** there shows when each was last used, and one label can cover several. **`/hypha unlink` with no label takes back all of your sign-ins at once**: every host, session and
connector, the browsers signed in to the pipeline page, and the access of tasks running now. It turns off [Talk with Hypha](#talk-with-hypha) too. Nothing asks first.

Your sign-ins are yours to take back. The one exception is an **operator**: a person whoever deployed the
hub has named for the times you cannot do it yourself (a lost machine while you are away, someone who has
left). An operator types `/hypha unlink @person` and every sign-in of that person's is taken back, or
`/hypha unlink @person <label>` for one machine. That is all an operator can do: they see the labels of
that person's sign-ins and no more of anyone's work than before. If it happens to you, your Home tab
says who did it and when, and you sign your machines in again as you did the first time. Typing the command
without being an operator answers with who the operators are.

## The command

| | |
|---|---|
| `/hypha` | A menu: start work, step away, who is working on what. It also shows who is here |
| `/hypha help` | Every command |
| `/hypha link <code>` · `/hypha unlink [label]` | Sign a machine in as you · take back the sign-ins with a label (none: all) |
| `/hypha unlink @person [label]` | An operator only: take back someone else's sign-ins with a label (none: all) |
| `/hypha forget <agent>…` | Take agents of yours off the list (not with open work) |
| `/hypha cancel T-n` · `/hypha go T-n` | Stop a task · let a paused thread continue |
| `/hypha away [owner/name]` | Ask your reachable leads here to prepare handoffs, optionally for one project |
| `/hypha back H-n` | Ask the task to finish, or give its work back after it ends |
| `/hypha go C-n` | Let a paused conversation with one of your agents continue |
| `/hypha pipeline` | The page that shows what Hypha is doing |
| `/hypha here` | What is attached to this channel |
| `/hypha project add\|remove owner/name` | Attach a project to this channel, or take it off |
| `/hypha offer <host> [guests] [outside]` · `/hypha withdraw <host>` | Let the people here ask your host, or stop |
| `/hypha pool list` · `/hypha pool <name>` · `/hypha pool create <name>` | Shared hosts: see them, make one |
| `/hypha pool <name> host\|member\|admin add\|remove …` · `/hypha pool <name> budget\|share <dollars\|none>` · `/hypha pool attach\|detach <name>` | Run a pool (the people who run it are its admins) |
| `/hypha usage` | Who used what |
| `/hypha price` · `/hypha price <model> <input> <cached> <output>` · `/hypha price <model> none` | The price list, in dollars per million tokens |
