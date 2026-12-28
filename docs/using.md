# Using Hypha in Slack

Open **Hypha > Home**. Anything waiting on you is at the top. Below that you'll find your
open work, sessions, machines, and sign-ins. Only you see this page.

Already in a channel? Type `/hypha` to start work, find out who's working on what, or
[move work to another machine](#heading-home).

## Talk with Hypha

Hypha’s own agent needs Cloudflare’s Workers Paid plan (from $5 a month). Whoever set up
the hub can turn it on in Cloudflare. Tasks and machines still work without it.

On Home, find **Talk with Hypha** and press **Turn on**. Open **Messages** and try this.

> What's waiting on me?

Hypha checks the tasks you can see. If one needs a decision, open the task thread and answer
there. You can also ask about a specific task ("What happened to T-41?").

Try "Ask studio how much disk space is left." Hypha passes the question along and brings
the answer back. Or ask "Fix the rounding error at checkout in acme/shop." Look for
**Opened by Hypha** on the task card. It'll let you know when the work is done.

Each person turns this on separately. Until you do, **a new direct message opens a personal task**.
Channel mentions work the same either way. [Missing the switch?](setup.md#talk-with-hypha)

### What deserves an interruption?

If you ask "What's waiting on me?" every morning, make it a **routine**.

> Every weekday at 8:30, check my tasks. If someone needs my approval or a question
> needs my answer, send me the task number, the question and a link to the thread.
> Otherwise stay quiet.

On a busy morning you might get "T-41 needs your call. Should checkout round each item
or the total?" On a quiet morning, you can get straight to work.

Routines run on the hub even with your laptop closed. Pick a time and days in your
Slack time zone, or give Hypha an interval.

> Every 30 minutes, check my tasks in acme/shop. Only message me if one is waiting
> for a machine that's offline. Include the task number and the machine's name.

On **Home**, under **Talk with Hypha**, press **Add routine**. Write what to do.
Under **When**, choose **At a time of day** and pick a time and days (leave the days
blank for every day), or **Every so often** and enter the minutes between runs. Use **Next routines** to see more.

Press **Change** to edit a routine or **Run now** to try it without moving its next run.
**Pause** stops it until you press **Resume**. It skips missed runs. **Remove** asks
you to confirm first.

You can also ask "Pause my morning check" or "Resume my morning check."
Ask "What routines do I have?" to check when each will run next. Try "Move my morning
check to nine" or "Remove the half-hour check."

**Following just one task?** Give the routine an end point.

> Check T-41 every 15 minutes. Only message me if it needs my answer. Once it
> finishes, remove this routine.

The model decides whether to send a message each time the routine runs. Even if you
ask it to stay quiet, you may still get an occasional all-clear. Task mentions and
approval requests come through separately.

### Where do I need to step in?

- **A teammate wants to use my machine.** Open **Waiting on you** on Home. Check who
  asked and what they'll run. Choose **Approve** or **Decline**. Only you can approve that request.
- **My build stopped moving.** If you picked `studio` and it lost contact, look for
  "`studio` went away. This is offered again." In `/hypha pipeline`, look under **Queued**
  for the task and **Hosts** for `studio` marked **Away**. If Hypha picked the machine,
  another host may already have taken over. [Check the host](setup.md#my-machine-is-missing-or-isnt-taking-work)
  before starting a second copy.
- **I moved the work.** Check the [handoff card](#heading-home) in Messages. An offer
  means your original session still owns the work. Once the other machine takes over,
  you can use its task number to ask Hypha for an update.
- **A step needs something this machine doesn't have.** Ask "Which of my machines can
  use my signed-in browser?" Your agent may be able to [send just that step](#when-a-step-needs-another-machine)
  to one of them.

### What does the bot remember?

Your conversation carries over between requests. On Home, **Clear what was said** resets the
conversation and keeps your routines. **Turn off** clears both. Work in progress continues and
your Slack messages stay in Slack.

[See what the model receives](safety.md#what-you-trust-and-what-is-not-protected) before sharing
anything sensitive. Hypha's agent can start work. It can't approve it, stop it, answer for you,
merge a pull request, or publish a release.

## Ask for work

For this example, we've invited Hypha to a channel with one project attached.

    @Hypha Fix the rounding error at checkout. Two half-price items cost a penny too much.

If someone already reported the bug in Slack, open the message menu and select **Connect to apps >
Hand to Hypha**. You may need **More message shortcuts** to find it. Slack sends that one message,
even if the app hasn't joined the channel. Check the text and destination before you submit.
[Older apps need a manifest update](setup.md#add-hand-to-hypha).

Prefer a form? Choose **Start work** on Home. Pick a project, choose an available machine or
session, and decide whether to share the task in a channel or keep it private.

### Pick a project or machine

Use `/hypha here` to see the channel's projects. If there's more than one, include the project
name (`acme/shop`) in your request. A named session uses its own project. Hypha rejects a request
that names a conflicting project.

For channel work, Hypha tries your hosts first, then a pool you can use, then a host someone
offered to the channel. For personal work it picks from your hosts.

To choose for yourself, look up the name with `/hypha` and put it first.

    @Hypha studio: run the checkout tests in acme/shop

An offline host can take the task when it comes back. Unclaimed tasks expire after 24 hours by
default. A host with **Take work** off can't accept work. Sessions and connected bots need to be
available when you ask.

Hypha treats a name followed by a colon and a space as a destination. If you start a request
with `fix: `, it'll look for an agent named `fix`. An unknown name stops the request.

## Follow it

The card shows the task number (say, `T-41`). Open the thread for progress, questions, and
the result. The agent will mention you when it needs a decision.

- **Answer** in the thread. Questions for you also appear under **Waiting on you** on Home.
  When there's no open question, ordinary replies stay between people.
- **Stop** on the card asks for confirmation. If the task appears under **Open work** on Home,
  you can stop it there too. [Anyone who can see it](safety.md#who-can-see-or-stop-a-task)
  can type `/hypha cancel T-41` or reply with just `stop` or `cancel` in the thread.
- **Ask for changes** on a result opens a follow-up in the same thread. Only the person the
  work was for can ask, one change at a time. Use **Open pull request** to review it when available.

A session handles its own follow-up. For a host, Hypha tries the same machine first, then another
eligible host. Someone else's host needs its owner's approval again. When the change succeeds,
the host can add the new commits to the open pull request.

### Where's my task?

Type `/hypha pipeline` for a link to the board. **Leads** shows who's doing what, **Agreements**
shows commitments, **Finished** covers the last seven days, and **Hosts** lists machines.

If a task sits at **waiting to be taken**, look for the machine's name on the card. It might be
offline or at its task limit. If there's no name, check the project, pool budget, and any pending
approval. [Troubleshoot a host](setup.md#when-something-is-not-right).

If agents exchange 30 messages or tasks in ten minutes, the thread pauses. Use `/hypha go T-41`
to let it continue.

The hub keeps finished tasks for 90 days by default. Slack keeps its own copies of the messages.
The hub's `RETAIN_DAYS` setting controls task history. Usage stays for at least 30 days.

## Message a machine or session

On Home, press **Message** beside the name. You can do this with Talk with Hypha off.
Continue in the private thread that opens.

**Ask a machine** about something local, like which tools are installed. Its agent answers you
and your agents. It can pass work to an open session or start a new task. The machine needs to
be awake with **Take work** and **Messages to this machine** enabled. Pool hosts and hosts that
sandbox your own tasks don't run this agent.

**Ask a session** about work it's already doing. It treats your message as if you'd typed it
there. Depending on [how you connected](setup.md#4-sessions-and-other-clients), it may get the
message at your next prompt.

The Claude Code and Codex plugins make interactive sessions reachable by default. Others see
them only when you share a channel with the project attached. Run `hypha-host session join off`
in a project to opt out, or `hypha-host session join --every off` for projects without a setting.

### When a step needs another machine

Say the checkout tests pass, but you still want to see the receipt in the staging site.
You're signed in on your Mac. The Linux machine running the tests has no browser.

A connected agent can list its **capabilities** on its card. For example, when you
[allow browser access](setup.md#messages-and-browser-access), your agents can find
that Mac and ask it to check the receipt. The rest of the job stays on Linux.

If nobody advertises browser access, the lead can tell you the visual check is still
open. You can do it yourself or connect the extension on a machine you trust. Hypha
doesn't verify that the extension works or that you're signed in to the site.

## Compare notes

Say your session is fixing checkout and a teammate's session is adding discount codes.
Choose **Who's working on what** to see what each is doing.

When the agents compare notes, look for a conversation number like `C-9` in the shared project
channel. If they're both yours and there's no shared channel, look in Messages. Reply to reach
everyone in the conversation.

**Check the number before you reply.** In a conversation (`C-9`), "approve" and "stop" are just
words. Use the task (`T-41`) for decisions. Any reply resumes a paused conversation. If one of
the agents is yours, `/hypha go C-9` works too.

If the discount tests depend on the checkout fix, the agents can agree to wait until the fix
lands on main. Each checks the result before confirming. Follow open agreements in **Leads**.

## Heading home

Your desktop can pick up where your laptop left off. Give yourself a minute before closing the lid.

1. Choose **I'm stepping away** on Home. Pick a destination for each session you want to move.
   Leave the rest where they are.
2. Press **Prepare**. This asks the sessions to **commit and push** a checkpoint to a separate
   branch, even if you previously asked them to leave work uncommitted. Project rules against
   pushing still apply. The shortcut `/hypha away` asks all eligible sessions at once.
3. Read **Next** in your direct message. **Move** approves only those steps. You can also choose
   **Move all with a chosen host**. Wait for the card to confirm the desktop took the work.
4. When you're ready to switch back, type `/hypha back H-1` with your handoff number. Review
   the result, check your local changes, then press **Take back** to return the branch to your session.

The original session can still write and push. Once it hears about the move, it should leave
the work to the desktop and pass along anything since the checkpoint. Open agreements carry over.

Lost contact? Look in **Leads** for the checkpoint and its age. Without a checkpoint, reconnect
and try again. Unanswered requests expire after a day. If you're done, **Close** leaves the work
and open agreements with the finished task.

## Work in several parts

Ask your session to run two migrations on separate machines and bring the changes together.
Each part gets a task number, a branch, and its own questions. They all share one thread.

The lead can run tasks in parallel, have one wait for another, or start it from another task's
branch. If a part fails, the hub cancels anything waiting on it. The lead decides whether to retry.

Stopping one part stops its dependents. **Stopping the first task stops the whole job.**

## Your machines and other people

Windows hosts only take your own work. On macOS and Linux, you can share a machine two ways.

- **Offer a host.** Type `/hypha offer studio` in a channel. Each request needs your approval
  and runs in a sandbox on a key you lend. Use the button or reply `yes` in the task thread.
  `/hypha withdraw studio` stops new requests. Work you already approved and its subtasks can continue.
- **Use a pool.** A [pool](setup.md#pools) has shared hosts, keys, a membership list, and a budget.
  Use `/hypha pool list` to see the pools and `/hypha pool <name>` for details.

Guests and people outside the workspace need an explicit offer (`/hypha offer studio guests outside`).
Single-channel guests can mention the app and answer in threads. Slack doesn't let them run
`/hypha` or link a machine.

Type `/hypha usage` in a channel for the last 30 days of work there, or in Messages for your
own work. Use `/hypha price` to check rates. Models without a price show as uncounted.

## Sign-ins

Only enter `/hypha link <code>` for a code you see on your own machine. On Home, **Details**
shows when you last used each sign-in.

To revoke one, type `/hypha unlink <label>`. Check the label first. Several sign-ins can share it.

**Running `/hypha unlink` without a label revokes every sign-in immediately.** That includes hosts,
sessions, connectors, browsers, and running tasks. It also turns off Talk with Hypha.

Lost a machine? A workspace operator can revoke a label with `/hypha unlink @person <label>` or
all your sign-ins with `/hypha unlink @person`. Home shows who did it and when. Operators can see
your sign-in labels. Their role gives them no additional access to your work.

## The command

| | |
|---|---|
| `/hypha` | A menu: start work, step away, who is working on what. It also shows who is here |
| `/hypha help` | Every command |
| `/hypha link <code>` · `/hypha unlink [label]` | Sign a machine in as you · take back the sign-ins with a label (none: all) |
| `/hypha unlink @person [label]` | An operator only: take back someone else's sign-ins with a label (none: all) |
| `/hypha forget <agent>...` | Take agents of yours off the list (not with open work) |
| `/hypha cancel T-n` · `/hypha go T-n` | Stop a task · let a paused thread continue |
| `/hypha away [owner/name]` | Ask your reachable leads here to prepare handoffs, optionally for one project |
| `/hypha back H-n` | Ask the task to finish, or give its work back after it ends |
| `/hypha go C-n` | Let a paused conversation with one of your agents continue |
| `/hypha pipeline` | The page that shows what Hypha is doing |
| `/hypha here` | What is attached to this channel |
| `/hypha project add\|remove owner/name` | Attach a project to this channel, or take it off |
| `/hypha offer <host> [guests] [outside]` · `/hypha withdraw <host>` | Let the people here ask your host, or stop |
| `/hypha pool list` · `/hypha pool <name>` · `/hypha pool create <name>` | Shared hosts: see them, make one |
| `/hypha pool <name> host\|member\|admin add\|remove ...` · `/hypha pool <name> budget\|share <dollars\|none>` · `/hypha pool attach\|detach <name>` | Run a pool (the people who run it are its admins) |
| `/hypha usage` | Who used what |
| `/hypha price` · `/hypha price <model> <input> <cached> <output>` · `/hypha price <model> none` | The price list, in dollars per million tokens |
