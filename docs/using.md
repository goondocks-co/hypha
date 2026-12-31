# Using Hypha in Slack

Open **Hypha → Home** to see what's waiting on you. Only you see this page.

- To [start a task](#ask-for-work), mention `@Hypha` in a project channel.
- To ask questions or [set a routine](#what-deserves-an-interruption), turn on
  **Talk with Hypha** first. Otherwise a new direct message opens a personal task.

## Talk with Hypha

Ask whoever runs your hub to enable Cloudflare's [Workers Paid plan](setup.md#what-you-need)
for Hypha's own agent. You can run tasks on your own computer without it.

On Home, find **Talk with Hypha** and press **Turn on**. Each person chooses for
themselves. [Missing the switch?](setup.md#talk-with-hypha)

Open **Messages** and try one of these. Or type `/hypha hub` and open **Talk**.
It's the same conversation. If you write in the browser, Hypha answers there.
Routine reports and requests for your attention still go to Slack.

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

On **Home**, choose **Talk with Hypha → Add routine**. Enter the job and pick
**At a time of day** or **Every so often**. **Run now** lets you try it without
moving the next check. In the hub, **Routines** shows the last five runs.

Taking a week off? Tell Hypha when the pause should start and end.

> Pause my morning check next Monday through Friday. Start again the following Monday.

Check the dates on Home or under **Routines**. Hypha skips the checks you missed.

Following just one task? Tell Hypha when to stop checking.

> Check T-41 every 15 minutes. Only message me if it needs my answer. Once it
> finishes, remove this routine.

Ask "What routines do I have?" to see when each runs next. Try "Move my morning
check to nine" or "Remove the half-hour check."

The model decides when to stay quiet. You might still get an occasional all-clear.
Task mentions and approval requests come through separately.

### What does the bot remember?

On Home, **Clear what was said** erases your conversation and the history Hypha
keeps of task outcomes and session activity. Saved preferences and routines stay.
**Turn off** also erases those preferences and routines. Work already running
continues. Slack keeps its own messages.

To save a preference, add it under **Memory** on Home or in the hub, or tell Hypha directly.

> Remember that we don't release after 3 pm on a Friday.

Hypha can also pick up a preference you've expressed on different days. A one-off
exception doesn't change it. Only your own messages count. On Home or the hub's **Memory** page,
you can see what changed and why, then press **Undo**. A temporary preference like "I'm travelling
until Friday" can expire on its own.

For a question about past work, ask "What did we do on acme/shop last week?"
Hypha can search your conversation, reports from agents, what sessions were
working on and how tasks ended. [See what the model receives](safety.md#what-goes-to-the-model).

## Ask for work

In a channel where you've invited Hypha and attached a project, try this.

> `@Hypha` Fix the rounding error at checkout. Two half-price items cost a penny too much.

Already have a bug report in Slack? Open the message menu and choose **Connect to apps →
Hand to Hypha**. Look under **More message shortcuts** if needed. Slack sends that
one message even if Hypha hasn't joined the channel. Check the text and destination
before you submit. [Older apps need a manifest update](setup.md#add-hand-to-hypha).

Prefer a form? Choose **Start work** on Home, or on the hub's board. Pick a project and decide
whether to share the task in a channel or keep it private. In the hub, choose **Show who can**
if you want to pick a host or session yourself.

### Pick a project or host

Run `/hypha here` to see the channel's projects. If there's more than one, include
the project name. To pick a host, put its name first.

> `@Hypha studio:` run the checkout tests in acme/shop

This waits for `studio` if it's offline. Unclaimed tasks expire after 24 hours by
default. A session or connected bot needs to be available when you ask. A named
session uses its own project.

Leave out the name and Hypha tries your hosts first, including a
[cloud host](setup.md#cloud-host) it can start for you. In a channel, it can then
try a shared pool or a host offered there. Personal tasks use your own hosts.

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

Press **Open hub** on Home or type `/hypha hub`. Open a task number on the
**Board** to read the full question, answer it, approve a request or stop the
work. **Finished** covers the last seven days.

Left the board open? After ten minutes it refreshes every five minutes.
Click a link to resume the usual refresh rate.

- **Waiting to be taken?** Check **Queued** and **Hosts**. The host might be
  busy or offline. If there's no host listed, [check the project, approvals and pool budget](setup.md#the-card-says-waiting-to-be-taken).
- **The build stopped moving?** Look for "`studio` went away. This is offered again."
  If you named `studio`, you'll see it marked **Away**. If Hypha picked the host,
  another host may already have taken over. Check before starting a second copy.
- **Thread paused?** If the agents hit the message limit, use `/hypha go T-41` to
  let them continue.

## Answer Claude Code from Slack

By default, when a Claude Code session waits 20 seconds for permission, you get a direct
message with the session or worker, project, host and proposed tool call.
Press **Allow** for that call alone or **Deny**. You can still answer at the
computer. The message loses its buttons when the wait ends.

Answer at the computer if the call is too long to show in full, Claude Code has
a question for you or a plan is ready. A lead can also send you a short note
when a worker needs you there, for example to review whether to trust a folder.

To keep permission questions on the host, open **General** on the host's
page and turn off **Ask me in Slack when a session needs my permission**.

## Message a host or session

Press **Message** beside the name on Home, or under **Hosts** or **Leads** in the
hub. The reply comes to a private Slack thread even if **Talk with Hypha** is off.

- **Ask a host** about something local, like which tools are installed. Its agent
  can start a task or pass work to an open session. [Check the host's settings](setup.md#messages-and-browser-access)
  if the button is missing.
- **Ask a session** about work it's already doing. It treats your message as if
  you'd typed it there. Depending on [how you connected](setup.md#sessions-and-other-clients),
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

On the computer you want to change, run `hypha-host settings` or choose **Your hosts →
Open settings** on Home. The link opens the local settings page on the computer
you're using. To manage a [cloud host](setup.md#cloud-host), use the computer you set it up from.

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
