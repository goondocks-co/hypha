# Using Hypha in Slack

Open **Hypha → Home** to see what's waiting on you. Only you see this page.

- To [start a task](#ask-for-work), mention `@Hypha` in a project channel.
- To ask questions or [set a routine](#what-deserves-an-interruption), turn on
  **Talk with Hypha** first. Otherwise a new direct message opens a personal task.

## Talk with Hypha

Hypha's own agent needs Cloudflare's Workers Paid plan (from $5 a month), which whoever set up
the hub turns on in Cloudflare. Tasks and hosts work without it.

On Home, find **Talk with Hypha** and press **Turn on**. Each person chooses for
themselves. [Missing the switch?](setup.md#talk-with-hypha)

Open **Messages** and try one of these.

- **"What's waiting on me?"** Hypha checks the tasks you can see. Open the task
  thread to answer a question or approve a request.
- **"Ask studio how much disk space is left."** The agent on that host checks.
  Hypha brings you the answer.
- **"Fix the rounding error at checkout in acme/shop."** Look for **Opened by Hypha**
  on the task card. Hypha lets you know when the work is done.

Hypha can start work on your hosts. It can't approve a request, answer for you,
stop a task, merge a pull request or publish a release.

### What deserves an interruption?

If you ask "What's waiting on me?" every morning, make it a **routine**.

> Every weekday at 8:30, check my tasks. If one needs my approval or an answer,
> send me the question and a link to the thread. Otherwise stay quiet.

You might get "T-41 needs your call. Should checkout round each item or the total?"

Routines run on the hub even with your laptop closed. Use your Slack time zone
for a daily check or pick an interval.

> Every 30 minutes, check my tasks in acme/shop. Only message me if one is waiting
> for a host that's offline. Include the task number and the host's name.

On **Home**, under **Talk with Hypha**, press **Add routine** to fill one in: what to do, and
**At a time of day** or **Every so often**. Each routine there has **Change**, **Pause**,
**Run now** and **Remove**, and shows what its last run came to. A run you start does not move the next one, and a routine you
resume does not catch up on what it missed.

Away for a while? Say until when, and the routine starts again by itself.

> I'm on holiday next week. No summary then, please.

For more room, press **Open in the hub** there. The hub's **Routines** page has a
switch for each routine, the job in full, who made it, and its last five runs.

Following just one task? Tell Hypha when to stop checking.

> Check T-41 every 15 minutes. Only message me if it needs my answer. Once it
> finishes, remove this routine.

Ask "What routines do I have?" to see when each runs next. Try "Move my morning
check to nine" or "Remove the half-hour check."

The model decides when to stay quiet. You might still get an occasional all-clear.
Task mentions and approval requests come through separately.

### What does the bot remember?

Tell it what to keep in mind.

> Remember that we don't release after 3 pm on a Friday.

That goes into its **memory**, which Hypha reads with every message. You find it on
**Home** under **Talk with Hypha**, where you can add, change or remove a line. Only
what you say gets in. An agent that asks for it is refused.

You don't have to keep it tidy. After every few messages of yours, Hypha checks whether
its memory still fits. Tell it on two different days that you only want to hear about
failures, and it remembers that. It merges what says the same, and drops what is over
("I'm travelling until Friday"). An exception on one day changes nothing.

Home shows what it changed lately and why, each with **Undo**. So does the hub's
**Memory** page, which also sets apart what is only for now. What you undo or write
yourself stays until you say something new about it.

You can also ask about the past.

> What did we do on acme/shop in the first week of November?

Hypha looks through what you said to each other, what your agents wrote to it, what
your sessions said they were working on and how your tasks ended. It keeps these for
longer than the hub keeps a task.

The hub's **Talk** page (`/hypha hub`) shows the whole conversation and searches it.
You can write to Hypha there as well. It is the same conversation as in Slack, and what
you write on the page is answered on the page.

On Home, **Clear what was said** empties the conversation and that history. Its memory
and your routines stay. **Turn off** clears everything. Work in progress continues and Slack
keeps its own messages.
[See what the model receives](safety.md#what-you-trust-and-what-is-not-protected).

## Ask for work

In a channel where you've invited Hypha and attached a project, try this.

> `@Hypha` Fix the rounding error at checkout. Two half-price items cost a penny too much.

Already have a bug report in Slack? Open the message menu and choose **Connect to apps →
Hand to Hypha**. Look under **More message shortcuts** if needed. Slack sends that
one message even if Hypha hasn't joined the channel. Check the text and destination
before you submit. [Older apps need a manifest update](setup.md#add-hand-to-hypha).

Prefer a form? Choose **Start work** on Home, or on the hub's board. Pick a project and decide whether to
share the task in a channel or keep it private.

### Pick a project or host

Run `/hypha here` to see the channel's projects. If there's more than one, include
the project name. To pick a host, put its name first.

> `@Hypha studio:` run the checkout tests in acme/shop

This waits for `studio` if it's offline. Unclaimed tasks expire after 24 hours by
default. A session or connected bot needs to be available when you ask. A named
session uses its own project.

Leave out the name and Hypha tries your hosts first, then an eligible pool, then a
host offered to the channel. Personal tasks use your own hosts.

**Watch the colon.** If you start with `fix: `, Hypha looks for an agent named
`fix`. An unknown name stops the request.

## Follow it

<a id="where-do-i-need-to-step-in"></a>Hypha mentions you when it needs a decision.
If Codex asks how to round prices on `T-41`, reply "Round the total. Match the printed
receipt."

- **Answer** in the task thread or under **Waiting on you** on Home. When there's no
  open question, ordinary replies stay between people.
- **Stop** on the card asks for confirmation. To stop the whole job, reply with
  just `stop` or `cancel` in the thread. This works for guests too.
  [Anyone who can see the task](safety.md#who-can-see-or-stop-a-task) can also
  use `/hypha cancel T-41` if Slack allows them to use slash commands.
- **Open pull request** takes you to the review when one is available. If the work
  was for you, choose **Ask for changes** to continue in the same thread. A successful
  follow-up can add commits to the same pull request. Using a teammate's host again
  needs a fresh approval.

### Where's my task?

Press **Open hub** on Hypha's Home, or type `/hypha hub`. It opens on the board. **Finished** shows the last seven days. Open a
task's number for its own page: what was asked, its result, and what happened. You can
answer, approve or stop it there, as in its thread.

- **Waiting to be taken?** Check **Queued** and **Hosts**. The host might be
  busy or offline. If there's no host listed, [check the project, approvals and pool budget](setup.md#the-card-says-waiting-to-be-taken).
- **The build stopped moving?** Look for "`studio` went away. This is offered again."
  If you named `studio`, you'll see it marked **Away**. If Hypha picked the host,
  another host may already have taken over. Check before starting a second copy.
- **Thread paused?** If the agents hit the message limit, use `/hypha go T-41` to
  let them continue.

## Answer Claude Code from Slack

When a session in Hypha has waited 20 seconds for permission, you get a direct
message with the session or worker, project, host and proposed tool call.
Press **Allow** for that call alone or **Deny**. You can still answer at the
computer. The message loses its buttons when the wait ends.

Answer at the computer if the call is too long to show in full, Claude Code has
a question for you or a plan is ready. A lead can also send you a short note
when a worker needs you there, for example to review whether to trust a folder.

To keep permission questions on the host, open **General** on the host's
page and turn off **Ask me in Slack when a session needs my permission**.

## Message a host or session

On Home, press **Message** beside the name. This opens a private thread even if
**Talk with Hypha** is off.

- **Ask a host** about something local, like which tools are installed. Its agent
  can start a task or pass work to an open session. [Check the host's settings](setup.md#messages-and-browser-access)
  if the button is missing.
- **Ask a session** about work it's already doing. It treats your message as if
  you'd typed it there. Depending on [how you connected](setup.md#4-sessions-and-other-clients),
  it may get the message at your next prompt. [Check who can reach your session](safety.md#open-sessions).

### When a step needs another host

The checkout tests passed on Linux. Now you want to check the receipt on staging,
where you're signed in on your Mac.

> Which of my hosts can use my signed-in browser?

Agents can list their **capabilities**. If you've [allowed browser access](safety.md#messages-and-browser-access)
on your Mac, your agent can ask it to check the receipt while the rest of the job
stays on Linux. Hypha can't verify the extension or your sign-in. If no host
can do the check, the lead can tell you what's left.

## Compare notes

Say one session is fixing checkout and another is adding discount codes.
Choose **Who's working on what** to find them. The agents can agree to wait
for the checkout fix to land before updating the discount tests. Follow that
commitment under **Agreements** in `/hypha hub`.

Look for a conversation like `C-9` in the shared project channel. If both agents
are yours and there's no shared channel, check Messages.

**Check the number before you reply.** In `C-9`, everyone in the conversation
hears you. "Approve" and "stop" are just words there. Use the task (`T-41`) for
decisions. Any reply resumes a paused conversation.

## Heading home

Your desktop can pick up where your laptop left off. Give yourself a minute
before closing the lid.

1. Choose **I'm stepping away** on Home, or on the hub's **Leads** page. Pick a destination for each session
   you want to move.
2. Press **Prepare**. This asks those sessions to **commit and push** a checkpoint
   to a separate branch, even if you previously asked them to leave work uncommitted.
   Project rules against pushing still apply. `/hypha away` asks all eligible sessions.
3. Read **Next** in Messages. **Move** approves only those steps. Your original
   session stays responsible until the card confirms the desktop took over.
4. To switch back, type `/hypha back H-1` with your handoff number. Review the result
   and your local changes, then press **Take back**. Open agreements come back too.

The original session can still write and push. Avoid working on both copies.
If you lost contact, check **Leads** for the checkpoint. Without one, reconnect
and try again. Unanswered requests expire after a day.

## Work in several parts

Ask your lead to fix checkout and update the receipt tests. It can run the parts
in parallel or start the tests from the checkout branch. Each part gets a task
number, a branch and its own questions. You follow everything in one thread.

If a part fails or stops, Hypha cancels the parts waiting on it.
**Stopping the first task stops the whole job.**

## Your hosts and other people

On macOS or Linux, type `/hypha offer studio` in a channel to let teammates
request your host. Under **Waiting on you**, check who asked and what they'll
run. Only you can choose **Approve** or **Decline**. The work runs in a sandbox
with [a key you lend](setup.md#other-people).

- `/hypha withdraw studio` stops new requests. Approved work and its subtasks can continue.
- `/hypha offer studio guests outside` includes guests and people outside the workspace.
- For shared hosts with a membership list and budget, [set up a pool](setup.md#pools).

## Change a host's settings

Projects, harnesses, secrets and updates are set on the host itself. On Home, under
**Your hosts**, **Open settings** opens the settings of the computer you are on. For another
host, open `http://127.0.0.1:7878` in a browser there.

## Sign-ins

Only enter `/hypha link <code>` for a code you see on your own host. On Home,
**Details** shows when you last used each sign-in. Check the label before you
run `/hypha unlink <label>`. Several sign-ins can share it.

**Without a label, `/hypha unlink` immediately revokes every sign-in.** Running
tasks lose access too, and Talk with Hypha turns off. If you lost a host,
[a hub operator](setup.md#who-can-revoke-a-sign-in) can revoke access for you.

<a id="the-command"></a>

## Slack shortcuts

Type `/hypha` for the menu or `/hypha help` for more commands.

| To do this | Type this in Slack |
|---|---|
| See the channel's projects, pools and hosts | `/hypha here` |
| Attach a project to this channel | `/hypha project add acme/shop` |
| Open the hub in your browser | `/hypha hub` |
| Resume a paused conversation with one of your agents | `/hypha go C-9` |
| See 30 days of usage for this channel, or your own in Messages | `/hypha usage` |
| Check model rates | `/hypha price` |
