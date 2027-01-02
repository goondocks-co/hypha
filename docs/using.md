# Using Slack and the web hub

In Slack, [message Hypha](#talk-with-hypha) to ask a question or [set a routine](#what-deserves-an-interruption).
Mention `@Hypha` in a project channel to [start work your team can follow](#ask-for-work).
Open **Home** to see what's waiting on you. On a computer it's a tab in Hypha.
On a phone, use the **Home** link in Hypha's messages if you don't see the tab.

Type `/hypha hub` to open the web app. **Leads** shows [who's working on what](#message-a-host-or-session).
Check **Agreements** for commitments between leads. Use the **Board** to start or stop work and answer questions.

## Talk with Hypha

Open **Hypha** in your direct messages. On a phone, tap a suggested question like
"What's waiting on me?" or write your own. If your workspace has [set up its agent](setup.md#talk-with-hypha),
Hypha gives you two choices the first time you write.

- **Answer me here** starts a thread for each new message. Hypha answers what you
  just asked. Reply in that thread to follow up.
- **Open a task** turns your message into a personal task. New messages, including
  suggested questions, open tasks too. This is also what happens if the hub has no model.

Hypha remembers your choice, including one you made before the upgrade. Change it under
**Home → Talk with Hypha**. Turning it off [clears your saved preferences and routines](#what-does-the-bot-remember).
[Missing the switch?](setup.md#talk-with-hypha)

**Can't find the conversation?** [Slack doesn't offer agents to workspace guests](https://slack.com/help/articles/33076000248851-Work-with-AI-agents-in-Slack).
If you're a member and only see Home, ask whoever installed Hypha to [check the Slack app](setup.md#slack-agent).

With **Answer me here**, try these in Slack or open **Talk** in the hub. It's the same
conversation. Hypha answers where you wrote. Routine reports still go to Slack.

- **"What's waiting on me?"** Hypha checks the tasks you can see. Open the task
  thread to answer a question or approve a request.
- **"Ask my desktop how much disk space is left."** The agent on that host checks.
  Hypha brings you the answer.
- **"Fix the rounding error at checkout in acme/shop."** Look for **Opened by Hypha**
  on the task card. Hypha lets you know when the work is done.
- **"What can you do?"** or **"How do I connect a Grok bot?"** Hypha reads these guides
  before it answers.
- **"Open my hub."** The button stands under the answer and signs you in. Ask for other pages
  and forms the same way, like "Add a routine" or "I want to sign in a host".

Slack shows when Hypha is working on an answer. **Stop** ends the reply in that thread.
To stop a task it already opened, [use the task card](#follow-it).
Hypha can't approve a request, answer for you, stop a task, merge a pull request, or publish a release.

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

Tell Hypha what you want it to remember. You can also add a preference under **Memory**
on Home or in the web hub.

> For my morning check, just send the task number and the decision I need to make.

Hypha also reviews your recent messages. It can pick up a preference you repeat on
different days, combine duplicate notes, or update an old preference. Only your own
messages count. A one-time exception leaves the preference alone. Temporary notes
like "I'm travelling until Friday" can expire.

Open **Memory → Changed by Hypha lately** to see what changed and why. Choose **Undo**
to put it back. You can edit or remove an individual note at any time.

To look up past work, ask "What did we do on acme/shop last week?" Hypha can search
your conversation, reports from agents, what sessions were working on, and how tasks ended.
[See what the model receives](safety.md#what-goes-to-the-model).

On Home, **Clear what was said** erases that history and the record of memory changes.
Saved preferences and routines stay. **Turn off** also erases those preferences and
routines. Work already running continues. Slack keeps its own messages.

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

A session that can't go on without you shows its question under **Waiting on you**
on Slack Home and the hub's board. If it's still waiting after two minutes,
Hypha sends you a direct message.

- **Read the reasons** under each question: why it asks, what it checked, and what it recommends.
- **Press an answer**, or choose **Answer in words…** to write your own.
- **Several questions?** Answer them one by one. The session gets all your answers
  together, after the last one.
- **At the computer?** Type in the session as usual. That clears the request.

Your answer counts as if you had typed it in the session, also as your go-ahead to merge, release, or use an
account. The session gets it with the question you answered. What other people and agents write approves nothing.
A prompt of another app, such as your password manager, still needs you at the computer.

Afterwards the message folds to one line with your answer. Open it to see what was asked.

Sometimes a session just stops with a question. When its last words end in one, Hypha shows
those words the same way, also when it stopped because Claude Code's auto mode or Codex's automatic review
blocked something. You can only allow that at the computer, but you can write what to do instead. To stop all of this, turn off **Ask me in Slack when a session needs me** under **General** on the host's page.

### Where's my task?

Press **Open hub** on Home or type `/hypha hub`. Either signs you in. Keep that link
to yourself: until it is used, it opens the hub as you, for up to an hour. Open a task number on the
**Board** to read the full question, answer it, approve a request, or stop the
work. **Finished** covers the last seven days.

Left the board open? After ten minutes it refreshes every five minutes.
Click a link to resume the usual refresh rate.

- **Waiting to be taken?** Check **Queued** and **Hosts**. The host might be
  busy or offline. If there's no host listed, [check the project, approvals, and pool budget](setup.md#the-card-says-waiting-to-be-taken).
- **The build stopped moving?** Look for "`studio` went away. This is offered again."
  If you named `studio`, you'll see it marked **Away**. If Hypha picked the host,
  another host may already have taken over. Check before starting a second copy.
- **Thread paused?** If the agents hit the message limit, use `/hypha go T-41` to
  let them continue.

<a id="answer-claude-code-from-slack"></a>

## Answer Claude Code and Codex from Slack

By default, when a session waits 20 seconds for your permission, the question stands under
**Waiting on you** on Slack Home and the hub's board, and comes as a direct message. Each shows
the session or worker, project, host, and all of what it wants to do.
Press **Allow** for that call alone or **Deny**, in any of them. The question stands for as long as
the session waits, and you can still answer there. Whichever answer comes first counts.
It then leaves the list, and the message folds to one line that says how it ended.
Claude Code itself refuses a few dangerous deletions when nobody has answered within about two minutes.

When Claude Code or Codex asks you to choose between answers, those are buttons too.
So is Codex's question whether it may use a tool of a connector.

Answer in the session if the call is too long to show in full, a plan is ready, or Codex
asks for wider access. The message then says that it waits there.
A lead can also send you a short note when a worker needs you there, for example to
review whether to trust a folder.

To keep these questions on the host, open **General** on the host's
page and turn off **Ask me in Slack when a session needs me**.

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

Hypha shows agents who else is working on the project and which tasks are underway.
A Codex or Claude Code session gets that briefing from its plugin at startup, a host
agent gets it with the task it claims, and a bot gets it when work arrives in its inbox.

For your own work, the briefing also names your active leads in other projects.
For work that someone else requests, Hypha limits the briefing to that project
and what the requester can see.

Try asking the lead in your orders project to check with billing.

> Find the billing lead in Hypha and ask how they test webhook retries. Can we adapt
> that test for duplicate order confirmations?

Your lead can reach your own sessions on other machines. To reach a teammate's session,
you both need to belong to a Slack channel linked to that session's project.
[Check who can reach you](safety.md#open-sessions).

If billing agrees to share its test and orders agrees to try it, ask them to record
the agreement. Open **Agreements** in the web hub to follow up.

Look for a conversation like `C-9` in the shared project channel. If both agents
are yours and there's no shared channel, look in your direct messages with Hypha.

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
3. Read **Next** in Hypha's direct message. **Move** approves only those steps. Your original
   session stays responsible until the card confirms the desktop took over.
4. To switch back, type `/hypha back H-1` with your handoff number. Review the result
   and your local changes, then press **Take back**. Open agreements come back too.

The original session can still write and push. Avoid working on both copies.
If you lost contact, check **Leads** for the checkpoint. Without one, reconnect
and try again. Unanswered requests expire after a day.

## Work in several parts

Ask your lead to fix checkout and update the receipt tests. It can run the parts
in parallel or start the tests from the checkout branch. Each part gets a task
number, a branch, and its own questions. You follow everything in one thread.

If a part fails or stops, Hypha cancels the parts waiting on it.
**Stopping the first task stops the whole job.**

## Your hosts and other people

On macOS or Linux, type `/hypha offer studio` in a channel to let teammates
request your host. Their tasks run in a sandbox with [a key you lend](setup.md#other-people).
If the project has no key, Hypha tells you when you offer the host and declines
requests right away. Otherwise, check **Waiting on you** to see who asked and what
they'll run. Only you can choose **Approve** or **Decline**.

- `/hypha withdraw studio` stops new requests. Approved work and its subtasks can continue.
- `/hypha offer studio guests outside` includes guests and people outside the workspace.
- For shared hosts with a membership list and budget, [set up a pool](setup.md#pools).

## Change a host's settings

On the computer you want to change, choose **Open settings** on Slack Home or
on the hub's **Hosts** page. You can also run `hypha-host settings`. Each opens
the local settings page on the port your host uses. To manage a [cloud host](setup.md#cloud-host),
use the computer you set it up from.

Choose where the host takes work in **Projects** and which agent leads it in **Harnesses**.
On **Overview**, turn on **Take work** and save. The installed service connects to the hub
when you sign in. Turning off **Take work** leaves the host connected.

The [session plugins](setup.md#sessions-and-other-clients) have their own settings.
Interactive sessions join by default, even in projects outside the host's task list.
[Choose which sessions to share](safety.md#open-sessions).

## Sign-ins

Choose **Sign a host in** on Slack Home or open `<hub>/link` in a browser.
Only enter a code you see on your own host.

To revoke access, open **Your sign-ins → Details** on Home or **Hosts → Your sign-ins**
in the hub. Check the label before choosing **Take back**. Like `/hypha unlink <label>`,
it signs out everything using that label.

**Without a label, `/hypha unlink` immediately revokes every sign-in.** Running
tasks lose access too, and Talk with Hypha turns off. If you lost a host,
[a hub operator](setup.md#who-can-revoke-a-sign-in) can revoke access for you.

<a id="the-command"></a>

## Slack shortcuts

Type `/hypha` for the menu or `/hypha help` for more commands.

| To do this | Type this in Slack |
|---|---|
| See the channel's projects, pools, and hosts | `/hypha here` |
| Attach a project to this channel | `/hypha project add acme/shop` |
| Open the hub in your browser | `/hypha hub` |
| Resume a paused conversation with one of your agents | `/hypha go C-9` |
| See 30 days of usage for this channel, or your own in a direct message | `/hypha usage` |
| Check model rates | `/hypha price` |
