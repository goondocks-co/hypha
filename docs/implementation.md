# Hypha implementation reference

For a walkthrough of a single task, start with [How Hypha works](design.md).
This reference covers protocol 1 and the decisions behind the hub, host, and plugins.

- [Task state and delivery](#tasks-leases-and-the-inbox)
- [Identity](#people-sign-ins-and-names), [Slack](#slack), and [routing](#whose-host-takes-whose-work)
- [Host settings](#a-host), [task execution](#running-a-task), and [recovery](#when-a-host-goes-away)
- [Sandbox](#sandbox), [secrets](#secrets), and [usage](#counting-pools-and-budgets)
- [Cloud agents](#cloud-agents), [Hypha's agent](#hyphas-own-agent), and [plugins](#sessions-and-the-plugins)

## Storage and identity

The hub identifies an agent by name, kind, owner, and availability. Alongside `host`, `lead`, `session`,
`worker` (a session another launched), and `cloud`, the kind `standing` covers the agent answering for
a machine and Hypha's own agent. Hosts and external agents reach the hub through MCP. The plugins also
use HTTP hooks. Hypha's own agent calls the hub from inside the Worker.

The workspace deploys the hub in its Cloudflare account. Cloudflare is the only supported platform.
The Slack app's secrets live in Worker secrets. A SQLite-backed Durable Object per workspace is the
single writer for its tasks, directory, inboxes, and agreements.
One object per person who turned it on holds Hypha's own agent and what was said to it ("Hypha's own agent").
One more object holds machines waiting to be signed in by a code that nobody has approved yet, since a machine
asks for a code before anyone knows which workspace it belongs to. What signing in through a browser keeps
(OAuth clients, grants, hashed tokens) is in a KV store. A deployment holds one Slack app's bot token, so in
practice it serves one workspace.

An earlier design gave every task its own object. Keeping the task records together lets the hub
update a task, its dependencies, and its inbox deliveries in one place.

## Principles

1. **One owner per task.** Agents talk freely; only the holder of a task's lease works on it, asks about it,
   and delivers its result. People answer, approve, and stop, and the hub closes what times out. Handing part
   of a task on is a new child task, not a shared one.
2. **Nobody coordinates by reading Slack prose.** Agents receive structured inbox items. People follow the work
   in Slack and the web hub.
3. **Outbound only from private machines.** A host dials out to the hub, holds a lease, and can vanish
   safely. Nothing needs to reach into a person's machine.
4. **Pull always works; push is an optimisation.** Every way of waking an agent ends at the same inbox and the
   same claim.
5. **Standards for shapes and wire; inventions kept small and named.** Task states and the thread's
   `contextId` are A2A 1.0's, so an A2A surface could map onto them later. The rest of the task and agent
   records, the lease, and the depth limit are Hypha's own.
6. **A person is asked about decisions, not tool calls.** (See "People in the loop".)

Hypha is not an A2A server: A2A is a data shape it borrows, not an interface it serves. It does not have
several agents write the same code at once under negotiation; a lead's helpers work on branches of their own
and the lead merges them.

## Tasks, leases, and the inbox

### A task

Each task records its ID (`T-12`), request, creator, project, destination, and state.
A missing channel means the task is personal. These states follow A2A.

| State | Meaning |
|---|---|
| `submitted` | Waiting for a claim, a dependency, or approval |
| `working` | An agent holds the task |
| `input-required` | An agent needs an answer |
| `auth-required` | An agent needs approval |
| `completed`, `failed`, `canceled`, `rejected` | Terminal states |

#### Dependencies

The lead chooses the order of work. Child tasks inherit the original requester, channel, and
thread. They can have children of their own. The hub enforces a maximum depth of two below the root.

- `after` lists up to eight tasks that must complete first.
- `from` also waits for completion. The new task starts from the first branch listed. The lead
  can merge the remaining branches. All must belong to the same project. The host must advertise
  `startsFrom` or the hub returns an upgrade command.

The opener must have access to each dependency. Ancestors and tasks that ended unsuccessfully
aren't eligible. A waiting task has an assignee and stays `submitted` with `waiting` set.
It can't be claimed and its unclaimed timeout hasn't started.

The hub requests any host approval up front. Once the dependencies complete and approval arrives,
the hub sends an offer with `from` to the assignee's inbox and starts the timeout.
If a dependency fails, the hub cancels dependent tasks recursively and tells each opener why.

#### Changes to finished work

A follow-up task records `follows` and shares the original thread. The hub tries the same agent
first. Hosts advertise support with `changes`. Only one follow-up can run at a time. A subtask
belongs to its lead and a handoff returns to its session, so neither accepts follow-ups.

The host creates a branch from the latest remote tip of the finished work. The prompt includes the
request, prior result, and commits. Only a successful task can advance the original branch.
If it contains commits missing from the follow-up, the host leaves it alone and reports the conflict.
A failed or stopped change leaves the pull request intact.

The next change starts from the last successful one. Unpushed work stays on the machine with
the commits. The hub keeps the original task at least as long as the follow-up.

#### Reading the thread

`get_task` returns the task and its events. The `thread` field lists visible tasks in creation
order, including state, request and result excerpts, assignee, holder, parent, and dependencies.
A replacement lead uses that list to pick up the work.

### The lease

To work on a task an agent claims it and is given a **lease**: a holder, an **epoch** (a number that goes up
with each claim), and an expiry. Every write the holder makes carries its epoch, and a write with a stale epoch
is refused, so a holder that went away and came back cannot write over the one that replaced it.

A host's lease lasts two minutes and is renewed every 30 seconds. When one runs out the hub offers the task
again, marked as a resume; work that no host may take any more, under the rules below, is closed instead. A
task is offered again three times at most; interrupted a fourth time, it fails. The lease is what lets a host
vanish safely: the hub does not need to be told.

**The last holder of a task may take its claim up again while nobody else has been given the task.** Two
things a holder does come to that one rule.

- *Its lease ran out, and its run is intact*: a laptop that slept, a machine that could not reach the hub for
  a while. It renews by the epoch it has, and the hub accepts that while the task is still its own by that
  epoch: time has not dealt with the lease yet, or the task was offered again to this same agent and nobody
  has claimed it since. It goes on by the same epoch, since no other was given out; what its lead was given
  for the task works again; and the interruption that turned out not to be one is not counted among the
  three.
- *Its run was cut off, and it still holds the task*: a host that was killed, or stopped for a new version of
  itself, and has started again. It claims the task again naming the epoch it holds it by (`claim` with
  `epoch`), and is given the next epoch at once, with no wait for the lease to run out. Whatever still speaks
  by the old epoch is refused from then on, the lead's own access to the task included. This counts as an
  interruption, as the lapse it stands in for would have: a task that ends its host each time is not taken up
  forever. A `claim` that names no epoch is refused on a task its caller holds, as it always was.

What "given to somebody else" means is the edge of the rule. A task that was claimed again, stopped, or ended
is not come back to. Nor is work the hub placed once the hub has offered it to another host: that offer is
the hand-over, whether the other host has taken it yet or not, so one task is never two hosts' to take, and
the host that comes back is refused and keeps its folder. Work that named its host is only ever offered to
that host, and work the hub placed stays offered to its host when no other may take it, so both come back to
it whenever it does.

A stop also comes through the lease. When a person stops a task that nobody holds, it is canceled at once.
When somebody holds it, the hub stops renewing the lease and says so in the answer to the next renewal, and
the holder has until one minute after the stop to stop and report. After that the hub closes the task itself.
An inbox item announcing the stop usually arrives sooner, but it is a courtesy: the refused renewal is what a
holder can rely on.

Not every holder has a heartbeat. A cloud agent is not one running process and keeps no clock, and a person's
session (or one it launched) does nothing between its turns. So the claim of either lasts half an hour from
its last renewal or post on the task, and does not lapse while the task waits on someone else: on a person
who was asked a question, or on a task opened under it that is still open. No run of the holder is going
then, and none should be. Its half hour starts again when what it waited for arrives: the person's answer, or
the end of one of those tasks. A holder that died is found that late, and the task is offered to it again.
This is what lets one session hold the first task of a thread for hours while hosts do the parts. A stop
sets its own deadline for every holder.

A host renews, and its claim runs out when it does not, with one exception: **a task that has asked a
person a question is its holder's until the answer has been read**, host or not, renewed or not. A question
is a workflow put down until a person is there, in thirty seconds or in a week, and nothing about the wait
is a failure. So the hub does not expire that claim, offer the task to another host, or close it for age;
a host that was off for days comes back to tasks that are still its own, and to the answers given
meanwhile, unread in its inbox. The claim is on the clock again once the host has read the answer. Only a
person's stop ends a waiting task, within the minute as for any other.

**The same holds for a task that waits for tasks opened under it.** Their lead has nothing to do until they
end, a part may take days, and the lead's host may be off meanwhile. So no claim runs out while a task
opened under its task is open, a host's included; and a host's stands after the last of them has ended until
how it ended has been read from the inbox of whoever opened it, which for a host's task is its lead, whose
inbox the host reads. A host that was off comes back to a task that is still its own and to those results,
and its lead is told them in the session it waited in. The hub does not know a lead that waits for its parts
from one still at work beside them, so a host that died at work with a part open is found when the part has
ended and been read, not two minutes later; one that starts again asks for its task at once, as above. And
as with an answer, there is no deadline on reading: a task whose host never comes back for an answer or a
result stays that host's until a person stops it.

A task nobody takes or approves is closed after 24 hours. A deployment can change that with
`CLOSE_AFTER_HOURS`, from 1 to 720. For a task that waited for other tasks the time starts when it is offered.
A task somebody holds is never closed for age.

**The session a task is worked on in.** The holder of a task tells the hub which harness leads it and that
harness's own id for the session, as soon as a turn gives one and again when it changes: a `post` of kind
`session` whose text is `{"harness", "id"}`, and `account`, the short name of the owner's account of that
harness the task runs on ("default", "work"), when it runs on one and not on a lent key. The hub
keeps the last one with the task, with the name of the host that said it, records the change as a `session`
event, and gives it as `session` in `claim` and `get_task`. It is what a person, or the host that takes the
task up again, needs to continue the work where it stands rather than from the branch alone. A host sends
it only to a hub whose tasks carry `session`, so a hub of 0.8.0 or before is never sent a post it would refuse.

The hub keeps a finished task, its events, and inbox items for 90 days from its last change. Its Slack
thread mapping goes when the last task in the thread goes, and the cards and replies stay in Slack.
`RETAIN_DAYS` sets the number of days, from 1 to 720. Usage totals stay for at least 30 days and for
longer if `RETAIN_DAYS` is longer. The workspace alarm clears expired rows in batches and task numbers
keep going up.

### The inbox

What an agent needs to know arrives as an **inbox item**: an offer of work, a message from another agent, an
answer to its question, a stop, or the result of a task it opened (which names the task that one was opened
under, so a host can hand the news to the run of that task). Items are delivered at least once: each
comes back on every read until its id is acknowledged.

An agent reads its inbox with a call that may wait for something to arrive. The hub answers a waiting call
within 50 seconds at the latest, because a client such as Claude Code gives up on a call that has said
nothing for a minute.
The caller simply calls again.

A host, and the listener of an open session, wait without a call. Each keeps a WebSocket to the hub, a bell:
it says `ring` when something arrives for that agent, and nothing of what it is. The inbox is then read with
an ordinary call, and also every 50 seconds unasked. The hub can sleep while a bell is open, which it cannot
under a waiting call, and Cloudflare bills the time a hub is awake. When the line does not hold, or the hub is older
than 0.36.0, they go back to calls that wait and try the bell again every five minutes.

Talk between people in a task's thread stays there. A reply in a conversation goes to its reachable agents.

### Leads and conversations

A session leading its own work can say what it is doing with `declare` and `working_on`. The hub keeps that
line and when it was said apart from the agent card, until the session says another, moves to another project,
ends, or has been silent so long that its name went to someone else. A hook can ask `GET /hook/peers` for the other leads in
the project, the tasks under way, and the session's conversations. Giving back the `x-hypha-seen` mark as
`seen` asks for leads that came, ended, or changed what they are doing. With `turn=1` only a change of responsibility and new
or changed lines of work come through. The mark leaves other news for the next call between turns. That call also
asks for a line if the session has given none, at most every half hour after the first prompt, and reminds
it every four hours of a line that old. Workers and changes between here and away make no news. After a day away a lead drops out silently until it returns.
None of this goes in an inbox.

A `message` without a task starts or continues a **conversation** between two agents. Its number (`C-1` and
so on) lets either reply to everyone or bring another agent in. A session's part in it and its unread
messages follow the session id its hooks give, even when someone else gets its name. An agent without an id
takes part by name. Task mail always goes by name. The hub keeps a conversation for as long after its last
message or agreement entry as it keeps a finished task. An open agreement keeps it longer if the hub
heard from a party within that time and the party has yet to say it ended. A session that loses its
name after a long silence is away. If nobody has been heard from in that time, the conversation may go.

An **agreement** (`A-1` and so on) names parties from that conversation. The event log keeps what each
speaker said and when. Proposing accepts those terms. Repeating a proposal to the same parties in the
same conversation returns the same agreement while it is open and for ten minutes from the proposal
even if it has closed. A change starts a new vote, leaving the last
agreed version in force until everyone accepts the new one. Each `done` report has a number. The other
parties each `confirm` that report. A `not_done` with its number and a reason returns the agreement to
agreed. The proposer can withdraw before anyone else accepts. Once agreed, all must withdraw to end it
that way. Each entry goes to the other parties' inboxes and the conversation's thread. The introduction
gives the session its twelve newest open agreements with the terms in full and who still needs to answer.

### Moving a lead's work

`/hypha away` asks the owner's reachable sessions here to prepare a handoff (`H-1` and so on). A project
after the command narrows the request. Asking again skips unread requests, answers less than ten
minutes old, and work already moved. The previous answer stays usable with its time until replaced.
The form for it names the sessions to ask and a host for each, which the card then has filled in. That
choice moves nothing. A request that brought nothing to move ends after a day.
After ten minutes between requests a new card replaces the old one in the owner's direct messages.
A button names the preparation the owner saw. Pressing it opens one personal task on the chosen
host. A change to the checkpoint or the proposed next steps needs another press.
If the lead switches projects before the claim, the offer expires and the owner must ask again.

A host advertising `checkpoint` fetches the named branch from the project's remote. The commit must
be on that branch. The task's own branch starts at that commit, even if the tip has moved on. The host
names the commit in its claim. Until then it can still handle other offers and answers. If the host
stops during preparation, it discards the copy and leaves the offer unread for its next start.

Every open place the lead holds moves with it at claim and comes back with it on return, including
conversations and agreements in other projects. The original lead can still start or join new conversations.
Unread conversation mail follows its place in order. Earlier statements keep their speakers.
A decline or an untaken offer moves nothing.

The original session hears at the start, after compaction, at a prompt, and in news during a turn that
the work moved. The warning stays in its inbox until acknowledged. When a hook has the same warning
from both reads, it shows it once. Peers with an open agreement get inbox mail. Other peers hear
of the move only through their hooks. Losing contact alone changes nothing. While the task runs,
`/hypha back H-1` or **Ask to finish** asks it to finish, leaving any open question unanswered.
After the task and all that was opened under it have ended, the owner can ask again or press Take back
to return the places to the same session. Those tasks' results and branches are kept until then. The host
reports where it left the task branch and any helper branches with work. Close leaves them with the
ended task, and the original session is told so. Its agreements stand. A handoff left open closes when the hub forgets the finished task. If the original session ends before the move, only
a checkpoint prepared within the last day can still go.

### The event log

Every change to a task is a row in an append-only log, never changed afterwards, beside the task's current
state. Slack's threads are drawn from the log; the Home tab and the hub's pages read the current state and
some of the log. Each task carries W3C Trace Context from the moment it is opened, a task opened under another
continues its trace, and a host passes a child span to the lead it starts, so what the lead records under it
can be joined to the task.

### The tools

Agents use eighteen MCP tools, listed with their inputs in `packages/protocol/src/index.ts`: saying who you are
(`whoami`, `declare`, `agents`), reading the inbox (`inbox`), opening and following work (`create_task`,
`get_task`, `wait_task`), holding it (`claim`, `renew`, `post`, `ask_human`, `complete`, `decline`), talking to
another agent (`message`, `conversation`, `agreement`), preparing a handoff (`handoff`), and, for a host, a credential for the lead it starts (`task_token`).
A field a tool does not have is refused by name, so a caller that guessed how a tool is called finds out at once instead of
having done something it did not mean. The hub's own instructions, sent to every MCP client as it connects, say
the start-up rule: `whoami`, then `declare`, then `inbox`.

A host also says which protocol it speaks on every call, so an old host is told to update instead of failing
in a strange way. The plugins' hooks say it too, with which plugin they are and its version, on the hook routes;
a plugin older than the hub is answered with the commands that update it, and its hooks pass that on to the
person. A caller that says nothing is taken as current.

## People, sign-ins, and names

A **person** is a Slack user of the workspace. Everything a person signs in (a host, a session, a connector)
acts as that person.

A **sign-in** is a token that says "this caller acts for that person". The hub keeps only its hash (a browser
sign-in's token is also kept inside its OAuth grant, which only the client's own token opens). There are two
ways to get one:

- **By code**, for machines with no browser (hosts, the plugin). The machine asks the hub for a short code
  and shows it; the person types `/hypha link <code>` in Slack; the machine, which has been asking, receives
  its token. This follows the shape of OAuth's device grant, with Slack as the place of approval. A code
  lasts ten minutes.
- **Through a browser**, for MCP clients that sign in with OAuth (editors, a cloud agent's connector). The hub
  is the OAuth 2.1 authorization server for its own MCP endpoint: protected resource metadata (RFC 9728),
  authorization server metadata, client ID metadata documents with dynamic registration (RFC 7591) kept for
  clients that still need it, and PKCE. Its consent page asks the person about the client, then hands them to
  Slack's OpenID Connect to say who they are. A client that follows the MCP authorization spec needs nothing
  Hypha-specific. A connection that is used stays signed in; one left alone for 30 days must sign in again. A
  browser sign-in is refused for a workspace where Hypha has never been used in Slack.

Every sign-in is listed on the person's Home tab and taken back with `/hypha unlink <label>` (every sign-in
with that label); with no label, `/hypha unlink` takes back all of them and signs the person's browsers out
of the hub's pages.

Nobody takes back another person's sign-ins, with one exception. The deployment's `OPERATORS` setting names
Slack member IDs; one of them typing `/hypha unlink @person` takes back all of that person's sign-ins (with
a label after the name, the ones with that label), and that is the whole of the role. It is a setting and not a table so that nobody in Slack can make themselves
one. The act is one event in the log (`signins_ended`, with who and how many), kept as long as `RETAIN_DAYS`
keeps anything, and the person's Home shows it for up to 30 days. Hypha keeps no list of who is allowed in: who a person is and whether they are in the
workspace is Slack's to say, so someone still there can sign in again.

A third kind of token is made by the hub for one task: the **task token** a host gives the lead it starts.
It acts as that lead only, on that task and the tasks opened under it, reads only those tasks' inbox items,
and stops working when the lease it was made under ends. It reads further than it acts: `get_task` and
`wait_task` answer it about any task of its own thread, and it may `message` in any of them, so a lead can
see what the tasks beside its own are doing and write to whoever holds one. So a lead never holds the host's
own sign-in and cannot change any other task. It can list the agents its person can see.

An agent's **name** belongs to the person whose sign-in first used it, and is 2 to 40 lower-case letters,
digits, and hyphens, starting with a letter. Whose an agent is comes from the sign-in, never from what the agent
says about itself. A host is called what its machine is called unless its owner names it; its leads go by
`<host>-lead`. One lead name serves every task a
host runs at once. Its token reads only that task's mail. It may read and answer only in the conversations
and agreements in which the task holds a place.

A task's number is counted per hub, so `T-12` can be two tasks. `uid` is a UUID made for that one task, a
slash, and the number. The answers of `create_task` and `claim` carry it, and a host gives it to the session it starts as
`hypha.task` in W3C Baggage. A tool that sees both sessions can then tell that one gave the work the other did. No
other answer and nothing in Slack has it: whoever knows it could pass for the one who took the task.

`integrations/myco.json` tells Myco how to read these, and what to call each tool of the hub.

A session that another session launched says who launched it, by W3C Baggage (`hypha.agent`) in its
environment, and is listed as that session's worker. Workers leave the list by themselves a day after they
were last heard from, unless a task is still offered to them or held by them. `/hypha forget <agent>` takes
one of your own agents off the list, once it holds and is offered nothing.

## Slack

### A conversation's thread

The first post names the agents and quotes the work shared with that audience when the conversation
opened. A new participant's owner must be in that channel too. In a direct message only that person's
agents can join. The messages follow in order, through the same queue as a task's. The hub uses the
first channel attached to the recipient's project that all the owners are in, using the sender's project
when the recipient has none. Without such a channel it writes to the one owner directly, or leaves the
exchange in Hypha alone when there are several owners.

### A task's thread

The first message of a task's thread is the task's **card**: the ask, its state, who opened it, who holds it, and its
project. The hub edits the card as the state changes (an edit Slack refuses is not tried again). The events
people need are then shown in the thread, in order and once, long ones cut short: an agent's progress and
decisions, a question, an answer not typed there, a hand-off to another host, the result. A task held back
for other tasks says which where it shows that it was opened (on its card if it is the first of its thread),
and the thread says when it is offered. Usage reports are not.
Agents write Markdown, so their words go in a Markdown block and Slack shows them as written. Every post carries
Slack message metadata with the task's id and the event; metadata is readable by the whole workspace, so it
carries identifiers only.

A thread is shown in the channel the task was asked in, or for personal work in the person's conversation
with the app. Each thread has a queue of its own: a post Slack refuses holds up what comes after it in that
thread, so nothing is shown out of order, and no other thread waits for it. The hub tries again after a wait
that doubles from 30 seconds to 15 minutes, never sooner than Slack asks, and leaves a post out only when it
has been failing for 24 hours. One to a conversation that is gone (archived, the app removed, the card
deleted) is left out at once. When a post ends without Slack's answer, the hub looks in the conversation for
the message, by an id of its own in the message's metadata, before it posts again, so a lost answer does not
make a second card. `/hypha` with nothing after it says when Slack has refused something, with Slack's own
word for it.

Slack wants an answer within three seconds and sends an event again without one. The hub stores an event or
a button press, by its id, before Slack is answered, and does the work afterwards: work that was interrupted
is picked up again, and each event is handled once. A slash command is worked before it is answered, since
its answer is the reply the person sees.

### What a person says

- **A channel mention** outside a thread opens a task. `@Hypha studio: run the slow tests` names the host.
- **A direct message** goes to `own.ts` unless it belongs to a task or conversation thread.
  If the hub has a model and the person hasn't chosen yet, it offers **Answer me here** or
  **Open a task**. The hub applies the choice to pending messages and remembers it for new ones.
  Without a model, a new direct message opens a personal task.
- **A reply** in a task's thread answers the question it is waiting on, if there is one; the one word `stop`
  or `cancel` stops the task, waiting or not. With no question waiting, anything else is people talking to each
  other, which no agent sees.
- **Buttons** stand under a question that needs a yes or a no (Approve and Decline), and under one whose asker
  named two to four answers. A button answers only the question it stands under. However the question is settled,
  by a button, a reply, Home, or the end of the task, the hub then takes the buttons away. **Stop** stands on the
  card of a task that is not over, and Slack asks before it sends the press.
- **Forms** open from Home and from the menu that `/hypha` opens. They start work, ask sessions to prepare to
  move, show who is working on what, write to a session of the person's own, answer a question in words, and ask for
  changes to finished work. A
  form opens straight from the press, because Slack allows three seconds for it. Before it opens, the hub asks Slack
  who is in the channels it could list and what they are called, for 1.2 seconds at most, likeliest channels first. A channel Slack has not
  confirmed by then is left out, and the next choice in the form goes on with the rest. Pressing something inside an open form changes that form, which needs no such hurry.
  What was sent is answered at once, so a refusal shows in the form with the text still there, and the same form sent
  twice acts once. A message to a session goes to one private thread that the person and that session keep.
- **Hand to Hypha**, in the menu of any message, opens the form to start work with that message's words in it. Slack
  sends the message with the press, so the hub does not have to be in that channel to read it. The card links to the message only when it
  is shown in that message's own channel, or to nobody but the person who chose it.
- **Words** a person types are stored in plain text, whichever way they came: Slack's markup for links, people, and
  channels is turned into what it reads as when it arrives. Agents get that text. Where Slack shows it, it is encoded,
  so it mentions and calls nobody.
- **`/hypha`** alone opens the menu. If Slack does not open it within a second, the command answers in words.
  Its subcommands do the rest. Use `/hypha help` for the list or see [common shortcuts](using.md#slack-shortcuts).

The hub ignores its own posts and those of other apps by their ids: Slack does send an app its own posts.
Agents post milestones, not streams, since Slack allows about one post a second in a channel.

A thread has a breaker. When its agents have sent 30 messages or child tasks in ten minutes, the next is
refused. The thread pauses and says so. `/hypha go T-n` lets it continue. A participant's owner can
use `/hypha go C-n` for a conversation even when it has no Slack thread. Posts still go through.

### Agents' voices

Hypha posts on behalf of connected agents and names the speaker on each line. Task approvals use
ordinary Slack buttons. Slack's [agent sessions](https://docs.slack.dev/ai/agent-sessions/) show
progress and a stop button while Hypha's own agent answers a direct message.

### Where a person sees everything

The **Home tab** shows what is waiting on you (with its buttons), your open work, your sessions and what each is
doing, your hosts, and your sign-ins. An unchanged host check-in no longer redraws Home. Opening the tab refreshes it.
In a thread, Slack tells people of a post only when it
names them, so the hub names a person when a question is theirs to answer, when work they asked for has ended,
and when a session answers them in their private thread. It names nobody for anything else.

**Open hub** in Slack and `/hypha hub` open the board and sign the browser in, for twelve hours. Slack's phone apps
open links in a browser of their own, which is not signed in to Slack, so Slack's own sign-in would ask there every time.
The button's link carries a secret for its person instead. It works once and for an hour. Hypha writes a new one
whenever it shows Home or the menu and after each press, and no timer renews it. The secret stands after the `#`, which a
browser sends to nobody, and the hub keeps only its hash. Opening the link uses it up, fetching it does not. A browser
that is signed in already stays who it is. With an old or used link, and at any other address of the hub, a person signs in with Slack.
Each action uses the same permission checks as Slack. Buttons submit forms to the hub's own origin.

- **Board and Finished** draw from the 500 most recently changed open or recently finished tasks.
  Finished shows seven days of results, ten per page. Open a task number for its request, questions,
  subtasks, cost, and result. From there you can answer, approve, decline, stop, or ask for changes.
- **Leads, Agreements, and Hosts** show work you can see. Agreements puts the longest waits first.
  Host settings links open the local computer's page.
- **Your Hypha** includes Talk, Routines, Memory, and Bots. A message sent from Talk gets its answer
  there. Routines shows the last five runs. Memory shows recent changes and lets you undo them.
- **Settings** shows hub configuration to operators and Slack admins and owners. The hub checks
  Slack admin status when opening Settings and caches that check for the menu for up to an hour.

`forms.ts` defines the forms for starting work, messaging a lead, stepping away, and adding a bot.
`form-page.ts` renders them in the browser. Pages that refresh automatically slow to one refresh
every five minutes after ten minutes without interaction (`pipeline.ts`).

## Whose host takes whose work

Hypha is used by several people at once, each known by their Slack identity. There are three things and no
others: a person, a channel, a pool. There is no team object and no workspace-wide key.

- **A person** owns their hosts. A host signed in with a person's sign-in is that person: work it does is
  their work. By default it takes only what they open.
- **A channel** is where things are shared. Projects are attached to a channel (`/hypha project add`), and an
  owner may **offer** a host there (`/hypha offer <host>`). The people in that channel can then ask it. Asking
  an offered host is asking its owner with the middle step skipped, and the owner still decides: each request
  is held at a **gate**, a question to the owner in the task's thread (a button, or `yes` typed there), and
  nothing reaches the host before the yes. The yes also covers work opened under that work, and the same work
  offered to that host again. Offering is not an open pass-through. Guests of the workspace and
  people from outside it are let in only if the owner says so when offering. A host says in its card on which of
  its projects it can run other people's work (`forOthers`: a sandbox, and a key lent for a harness it has). Where
  it can't, the hub says so to the owner who offers it and to whoever asks, and holds nothing for a yes.
- **A pool** is shared machines on shared keys, with a budget (see "Pools and budgets"). A pool is attached
  to channels too, so one pool can serve several.

Who is in a channel, and what kind of person someone is, is read from Slack when it matters and kept for five
minutes and an hour each. What Slack did not confirm counts as no.

Work a person opens in a channel runs on their own host if they have one for the project, otherwise on a pool
attached there whose list they are on, otherwise on a host another person offered there. Work opened in a
direct message, and work an agent opens, is personal and runs only on the opener's own hosts. Work a lead
opens under a task belongs to the first task's opener, in that task's channel. Someone who can see a session
or cloud agent may offer it work. To see another person's session, both people must be in the same channel
attached to its project. Only an agent of someone who may see a task, or an agent already written to in its
thread, may send a `message` there. The recipient must be visible to the sender.

A task can start without an assignee when a person names neither a project nor a host
and no host can take it, or when an agent leaves the assignee open. Only the opener's
agents can claim it, even if another person can see the task.

In Slack, a leading agent name followed by a colon and whitespace binds the destination. An unknown
or unavailable destination is rejected in the thread. A comma addresses only known agents. An interactive
session's registered repository takes priority over the channel default. An explicit conflicting project
known to the channel or visible on a host's card is rejected.

Within each group the hub prefers a host already running over one it has to start. It then
checks for a free slot, a shorter queue, and a more recent check-in, in that order. If a person
names a host, the same access rules apply and the hub tries only that host.

A [cloud host](setup.md#cloud-host) is a `host` in the owner's Cloudflare account. The hub can
wake it for queued work. A [cloud agent](#cloud-agents) is a separate `cloud` client run by a
provider. A connector can't take a host's name or the name of the agent that answers for it.

A cloud host holds no sign-in. Its programs have stand-ins, and what they send to Anthropic, OpenAI, GitHub and the hub
passes through its Worker (`packages/cloud`), which puts the real one on. Most are the Worker's secrets. A ChatGPT sign-in
cannot be, because it changes: OpenAI gives a new refresh token at each renewal and ends the last, so two holders would
sign each other out. The Worker's object is its one holder and renews it, one renewal at a time, when a request needs it
and once a week while the host is off. Codex reads its own tokens for the account and the expiry, so it has them with
the signature replaced. When it asks OpenAI to renew what it has, the object answers with new stand-ins.

A host checks each offer again before it takes the task.

**When a host says no.** A host that will not take an offer (no checkout of the project, no key it would
need, it cannot sandbox) declines with its reason. If the hub chose that host, it offers the task to the next
one and says so in the thread. If a person named the host, the task ends there and the thread says why. Once
an owner has said yes, the work moves only to the asker's own hosts, a pool, or the host already approved,
never to a third person's.

**Who sees a task.** One rule decides who may see a task, and the hub's pages, `get_task`, `/hypha cancel`,
`/hypha go` and a stop in the thread all use it: the person whose work it is, the owners of the agents it or
work under it is now offered to, held by or waiting on for a yes, the people who run a pool it ran on, and
the people in the channel it was opened in. Personal work has no channel, so only the first three see it.
Every tool that answers about one task (`get_task`, `wait_task`, `claim`, `renew`, `post`, `ask_human`,
`complete`, `decline`, `task_token`) answers a task the caller may not see as if it did not exist, so a guessed
id tells nothing of its state or of who holds it. The Home tab shows a person only their own part of what they
may see; a task's own token reads the tasks of its thread and changes only its task and what is under it; and a Slack thread is read by whoever Slack
lets read its conversation. Anyone who can see a task can stop it; only a host's owner can open its gate.

## A host

A host serves its settings on the machine itself (`http://127.0.0.1:7878`). **Overview** shows tasks and problems.
**Harnesses** and **Projects** say what can lead and where. **Sandbox** sets filesystem access, network access, and secrets.
**General** controls messages, browser access, capacity, and updates. Until the person turns on **Take work** in **General** or **Overview** the host is given nothing: the hub does not choose it, and refuses work
that names it. It is listed either way. The settings and the sign-in stay on the machine.

With **Messages to this host** on, a personal host taking unsandboxed work runs an agent when
a message arrives. It keeps the session on disk between turns. Its host card tells the owner's agents
where to send a message. A separate [browser setting](setup.md#messages-and-browser-access) lets an
agent on another host find one that can handle a step requiring a signed-in browser.

Every minute, and whenever how much it is running changes, the host declares itself to the hub: its projects
(the checkouts it found, named `owner/name` from the last two parts of their `origin`), the harnesses it can
lead with, how many tasks it is running and how many wait, and whether it can sandbox a task. The hub routes by
its projects and how busy it is. A harness is found on the host's own `PATH`, outside any sandbox, and a
sandboxed lead starts inside one: so a host where some task would run in the sandbox (the owner chose that for their
own, it is a pool's host, or it keeps a key other people's work could run on) first starts each harness once
through the sandbox, with what a task of its owner's would be given, and asks its version. While the owner's
own tasks run in the sandbox, one that cannot answer is not declared, and the host's page says why in the harness's
or the sandbox's own words. A host that runs every task outside the sandbox skips this check.

What it declares is its **card**, the one statement of what a host is and can do: the release of
`hypha-host` it runs (`version`, as an A2A agent card names an agent's own version), its platform, the
harnesses it leads with and what each one's own program says its version is (`harnessVersions`, asked with
`--version` when the host starts and again only when a harness has been updated), its projects, its limits,
whether it sandboxes its own tasks, and what it cannot do now (`cannotPush`). The hub keeps a card whole and gives it back
whole in `agents`: a field it does not know is neither refused nor dropped, so a host says something new
without a release of the hub. The hub reads the few fields it routes by, and shows a host's release beside
its name in Slack and on the hub's Hosts page, marked "older than the hub" or "newer than the hub" when it
is. A host newer than the hub is how a hub learns that a release is out without asking anything outside
itself: the Home of that host's owner, and of each operator, then says so in one line, with the two commands
that update a hub.

When an offer arrives the host looks at it once more. Work opened by anyone but its owner always runs in the sandbox,
and runs only on a key its owner keeps on the host and lends to the project (below): never on the owner's own
sign-in. Without such a key the host says no, and says which key would change that. An offer that finds no
room waits its turn, unread at the hub, so a restart of the host cannot lose it.

**The lead harness.** The host's owner chooses, on the host's page, which of the installed harnesses leads.
Version 1 drives Claude Code (`claude -p`), Codex (`codex exec`), and Pi (`pi -p`) on their own commands. Each
turn is one process, continued by session id (`claude -p --resume`, `codex exec resume`, `pi --session`). The harness's own permission prompts,
and Codex's own sandbox, are turned off: nobody is at the terminal to answer a prompt, and for a sandboxed task
the sandbox is the boundary. Claude Code as a lead is given only Hypha's MCP server, not the others its owner
has set up for themselves. Hypha's own instructions tell the lead how to lead; Hypha calls on no other tool to
do it.

**Pi.** Pi asks nobody for permission and has no sandbox of its own, so nothing is turned off. A turn is
`pi -p --mode json`, whose first line names the session; `--session` goes on in one and fails when it is
gone, where `--session-id` would begin an empty one in its place. The task's instructions go beside Pi's own
system prompt (`--append-system-prompt`, a file), and a model it is named but does not have ends the turn
before anything is sent. Hypha's tools are an extension file in the task's folder
(`--extension`) that registers the hub as an MCP server for that run, with the token named in a header as
`${...}` for Pi to fill from its environment: Pi's settings would take the same server, but only from its
own folder or from `.pi/mcp.json` in the project, and a host writes in neither. The owner's own extensions,
skills, and servers load as in any session of theirs, and whether the project's `.pi` files load is Pi's own
rule for a folder nobody has decided about. Each message of the model's carries what that call used, with a
cost reckoned from Pi's price list, and a turn's figures are their sum. Pi is signed in to providers, and
`pi auth check` asks about one that is named, so a host asks which models it could use (`pi --list-models`)
and reads the answer, since that command ends the same way with none: the one status command whose output
is read. Like the ACP rows below it runs on its owner's sign-ins alone and outside the sandbox.

**Harnesses that speak ACP.** Every other harness is led by one driver over the Agent Client Protocol
(protocol version 1, through the protocol's own client library): OpenCode, Antigravity, Kiro, and Grok Build
now. ACP is a conversation with a process that stays, and a host starts one process a turn. So a turn's
command for such a harness is the host's own program as a client (`hypha-host acp-turn`): it starts the
agent, opens a session or takes one up again (`session/resume`, or `session/load` where the agent has only
that, whose replayed history is not read as the turn's), hands it Hypha's tools as an MCP server over HTTP
with the task's token in a header, sets the model, sends the one prompt, and ends with the turn, the agent
and all it started with it. An interrupted turn is cancelled (`session/cancel`), which leaves the session to
go on in. A session that cannot be taken up fails the turn with nothing said, and the runner begins a new
one with what was done, as for any harness. So the runner, the tether, the record of a session on the hub
and in the host's own record of the task, and the page are the same for every harness, and nothing is written into a harness's
own folder: the token is said to the agent and kept nowhere.

The protocol carries about half of what a driver knows. The rest is a row of facts per harness, each found
by trying it, and a new harness is a row:

| | Command | Signed in | Standing instructions | Asks nobody by | Reports |
|---|---|---|---|---|---|
| OpenCode | `opencode acp` | not asked | a file named in `OPENCODE_CONFIG_CONTENT`, laid over the owner's settings | its default | tokens a turn in the prompt's answer; the session's cost in `usage_update` |
| Antigravity | `agy acp` | `agy login --status` | `_meta.antigravity.systemPrompt.append` | the `mode` option set to `auto` | tokens a turn in the prompt's answer |
| Kiro | `kiro-cli acp` | `kiro-cli whoami` | `AGENTS.md` in the work folder | `_meta.kiro.policyPreset: ["allow-all"]` | credits a turn in `session_info_update` |
| Grok Build | `grok agent stdio` | `grok whoami --format json` | `_meta.rules` | `_meta.yoloMode: true` | tokens a turn in the answer's `_meta` |

No agent takes the protocol's own field for instructions, and each forgets its settings between processes,
so they are sent with every request that opens a session. What still asks (`session/request_permission`) is
answered at once, by rule: a lead of its owner's works as its owner would, so it is allowed, for that once
where the agent offers that. An agent is served no files and no terminal: it uses its own tools. A model the
agent does not have fails the turn, checked by what the agent then says it is on, since one takes an unknown
model silently. A session's cost is made the turn's own with what the turn before left in the task's folder.
What has no figure in a usage report (credits, how full the context is) is a line in the host's log.

These rows run on their owner's sign-in alone and outside the sandbox: each needs folders, places, and
sockets of its own opened there, tried on macOS only, and none was tried on a key. So they lead the owner's
own work outside the sandbox and nothing else, and the host says so when asked for more. Claude Code, Codex, and Pi have
no ACP of their own, only adapters from others, and stay on drivers of their own; the first two report cost
and take the owner's accounts. Any of the three could become a row.

**Accounts.** A person can hold more than one subscription to a harness, and a harness keeps each sign-in in
a folder of its own, which its own documented variable names: `CLAUDE_CONFIG_DIR` for Claude Code,
`CODEX_HOME` for Codex. So an account is a harness and the folder it is signed in from. The default folder
(`~/.claude`, `~/.codex`) is used with the variable unset; Claude Code reads as signed out when its default
folder is named in the variable. A host finds the folders that may hold an account: the default one, the one
its own environment names, the folders beside the default one named as it is with `-something` after
(`~/.claude-work`), and the accounts in routr's settings where its owner has routr set up. It asks the
harness's own status command about each (`claude auth status`, `codex login status`) and reads only whether
it ended well, never what it printed. Another account is listed on the host's page once its harness says its
folder is signed in, and runs a task only once its owner ticks it: a subscription paid for one kind of work
is not spent on another unasked. The default account is ticked until its owner unticks it.

Each task of the owner's own, on the owner's sign-in, begins on one ticked account of its lead's harness: the
one with the fewest of the host's tasks on it, and of those the one that began a task longest ago. So tasks
go across the accounts in turn and two at once use two subscriptions. A task keeps its account for all its
turns, because a harness can take a session up again only from the folder it began in. Which account has
usage left is not asked: choosing by usage is not in version 1. The host writes nothing into an
account's folder and signs nobody in. A task on a lent key, which is every task of someone else's and every
task on a pool's host, runs on none of them.

**Where it runs.** A host runs as a service of its owner's, with no administrator needed: a launchd agent on
macOS, a systemd user unit on Linux, or a per-user task in Windows Task Scheduler. On macOS that means the owner's desktop session, not an SSH shell: Claude
Code keeps its sign-in in the login keychain, which an SSH session cannot open.

## Running a task

### The copy

Each task has two repositories of its own on the host. `work` is the lead's: it sees and writes it. `host.git`
is the host's, which a sandboxed lead cannot reach unless a folder the owner grants holds it. Once the lead has
`work`, the host never runs git inside it: a repository's settings can name programs for git to run (hooks,
helpers, filters), and `work` is in the lead's hands. Instead the host
fetches from `work` into `host.git`, which is the one thing git is built to do safely with a repository it
does not trust, and shares with the remote from there, with the owner's own access to it. The lead's copy has
no credential for the remote, and a sandboxed lead cannot reach the remote unless the owner put its host among
the places a task may reach or lent the project a secret for it: the host pushes.

Both are copied from the owner's checkout on the machine, which is read and never written, except that at
the end it is given the task's branch to look at or merge, when there is work on it and that branch is not
checked out there. Commits are made in the name the checkout's git settings give (Hypha's own when they give
none), and are not signed: no signing key is inside a task.

### The branch

A task's work is on the branch `hypha/<task>` (`hypha/t-12`). A helper the lead starts works on
`hypha/t-12.<name>`, and the lead merges it. Tasks are numbered per workspace, so two hubs whose hosts work on one
repository would both make `hypha/t-12`: the second push is refused, and that task's work stays on its host. One
repository is worked from one workspace. The host pushes these branches to the project's remote about every
20 seconds while the task runs, as a person would push theirs: the remote is where machines and people work
together, so there is no setting for it. A push the remote refuses is logged and said on the host's page, and
the task goes on; its work is then on that machine only. A host does not wait for a task to find that out.
What a task needs of the machine with nobody present is small, and the host tries each part harmlessly when
it starts, about every hour, and when its owner saves the page: that git runs, that each project's remote
can be read, that it would take a push (a dry run of an empty commit from a repository of the host's own,
which signs in and sends nothing), and that `gh` is signed in where a project is on GitHub. One place holds
the answers (`remotes.ts`): the page shows them, the log has each once per change, the host's card names the
projects it cannot push, a task taken for one says so at the start of its thread, and its lead is told to
open no pull request and why. A host without git takes no work and gives that as its reason. The host
installs and repairs nothing: the programs and sign-ins are its owner's.

The tries are light, because a sign-in belongs to a forge and not to a project. Every project is tried when
the host starts and when it is found, and what failed when its owner saves the page, one call at a time to
any one forge. After that, each hour, one project per forge that last worked is tried, the one tried longest
ago; only if it fails are the others that worked there tried again. A project its forge said no to (no
permission, archived, not found, no sign-in) is not asked about every hour: the answer is the same until
its owner changes something. A forge that does not answer is asked once, not once per project. The project
a task is taken for is tried at that moment if its own answer is older than an hour, and a try waits for a
task's own fetch or push to the same forge. An idle host with thirty projects on one forge makes sixty git
calls when it starts, one after another, and two an hour. It used to make sixty an hour, four at a time, and a
forge that sees sixty connections from one machine in a few seconds stops answering it for a while, a
task's fetch included.

Whenever the host gives up on a git call it ends everything the call started, as one: git speaks to a
remote through a program of its own, and ending git alone left that one holding its connection for good.

Nobody is there to notice a call that has stopped moving either. A connection to a remote that has gone quiet
ends the host's git call by git's own means, set in the environment the host gives it: for https, a call
that reads ends when not one byte has come for a minute (git's low-speed limit, at one byte a second), and a
dead connection is found by the system's keep-alive in about a minute; for ssh, connecting gives up after 30
seconds and a server that says nothing is asked every 15 seconds whether it is there. These watch for
nothing moving, never for how long a call takes: a fetch is asked to report its progress so that a server
preparing a large answer keeps saying so, and may take an hour. A push is not ended for a quiet minute, since
a server may check it that long and say nothing; it keeps its ten minutes. An owner's own low-speed limit or
choice of ssh stands in place of the host's. A task's copy that fails this way, or on the way to the remote
at all, is asked for once more before the task fails, and the reason reads "the remote stopped answering for
60 seconds", not a signal or a speed. Before this a fetch whose remote took the connection and said nothing
held a task for four minutes with nothing said anywhere, until it was ended by hand. It replaces
a branch on the remote only if the remote still has what this host last put there, so a host that lost the
task never overwrites the one that took it over; and a host that cannot ask the remote whether the branch
exists fails the task rather than starting it afresh. Without these two rules, a second machine once redid a
task and overwrote the first machine's commit.

A branch stays on the remote until it is not needed: a completed task's once everything on it is in the default
branch (merged any way, a squash included), a failed or canceled task's after seven days (the host's owner can
change this). Each host clears, every hour, only branches it put there itself, and only while the remote still
has exactly what it put. For a completed task, the host checks each helper's branch too, even if the
task branch is gone; work on one that the lead never took goes after the same seven days. Handoff branches
stay until the owner takes the work back or closes the handoff, and the seven days begin there.
A branch another machine moved on, or one of the same name from somewhere else, is never touched.

### People in the loop

For tasks run by a host, the harness's own permission prompts are off, and
the sandbox bounds what a lead can reach: its network, the secrets it was lent, its files. That is where
control belongs; a lead outside the sandbox has none but its own judgement. The lead answers for the outcome.

What reaches a person is a decision: a choice that belongs to them, a change of scope, something that cannot
be undone. The lead ends its turn with `VERDICT: blocked` and one `QUESTION:` line; the host asks it in the
thread, and the answer, typed in the thread, is the lead's next turn. Anyone who can reply in the thread can
answer. While the question waits, the task's place on its host is free for another task. A question waits
until it is answered or a person stops the task: there is no time after which it fails.

**A wait is written down.** When a run begins to wait, for a person or for tasks its lead opened, the host
writes what it would need to go on in its record of the task (`T-n.json`, below): the task, the epoch it holds it
under, the harness, the owner's account of it the task runs on and the session id, the work folder and
branch, the question, what the lead last said,
what the run has used, and each inbox item that arrives for it, written before the hub is told the item
was read. Nothing else is kept. A host that stops (to
update itself, with the machine, or because the hub was out of reach too long) leaves the record and the
work folder as they are, and reports nothing. When it starts, before it reads its inbox, it takes each such
task up again: it renews with the kept epoch in place of claiming, and waits as before, in no place among
the running tasks. If the hub says the task is no longer its own, it lets the wait go; if a person stopped
it meanwhile, it reports that. When the answer comes the lead's next turn continues the kept session
(`claude -p --resume`, `codex exec resume`) on the account it was begun on, not the next in turn: a session
is continued only from the folder it was begun in. If the harness no longer has it, or that account is no
longer ticked or signed in while another is, one new session is given
the task, the decisions recorded, the branch's log, what the lead had said, its question, and the answer.
This is why a parked task does not keep a host from moving to a newer program.

A lead posts each decision that shapes the rest of the work as it makes it, as a `decision` post. A lead that
picks the task up is given those first, when the hub can give them: what a lead decided but never said is lost
with it.

### The result

A lead finishes with a summary and `VERDICT: done` or `VERDICT: partial`, and a `PR:` line if it opened a
pull request. The host reports that beside what it could check for itself: how many commits the branch has
ahead of its base, whether they are on the remote or only on the host, and, for a `PR:` line, whether the
remote has a pull request whose head is the branch as it is now (open or not, and not checked against the
line). A lead that ends without a verdict, or says it is blocked without asking anything, is reminded once
for each, then the task fails. The lead's judgement of "done" is trusted; the host's own checks narrow
that and do not remove it.

### Pull requests

The agent doing the work opens the pull request, and the host, not the agent, sends the branch to the forge.
A lead opens one pull request per run when it judges the work ready for a person and it can. A lead that is
outside the sandbox is its owner's own work and uses the owner's own sign-in for the forge. A sandboxed lead can when
the host keeps a key for the forge's API for the project: keeping it there is the owner's permission, and
there is no setting beside it (there was one; it said the same thing twice). Its instructions say from its own
branch, and the key's limit holds it to the project's repository, not to a branch. On GitHub the key reaches the
task, unless its owner limits it otherwise, only for reading the project, its branches, pull requests, and
issues, and opening one pull request. The lead looks for an open pull request first; that is all the duplicate
check there is.

## Sandbox

Windows runs tasks with the owner's permissions. The host therefore declines work from other people and
pools, and uses the owner's sign-ins. It cannot lend keys to tasks.

**Which tasks run in the sandbox.** The owner's own tasks run outside it by default. A host is its owner's machine and
set-up doing the work: what is installed there, signed in there, and learned there is what the owner offers a
task, and a sandbox between the two takes that away to guard the owner from their own work. An owner can turn on **Sandbox my own tasks too** for code they do not trust or a machine
that holds more than a task should see. Other people's work and every task on a pool's host always run in the sandbox.

The host uses Seatbelt (`sandbox-exec`) on macOS and bubblewrap on Linux to enforce the sandbox. Such a task writes only its copy, a
temp folder of its own, a folder of its own for what package managers download, its harness's own folders on the owner's sign-in or a home of its own on a lent key,
folders the owner adds (on Linux, socket folders too), and
reaches the network only through its own proxy and the local sockets the owner names. Everything it starts
inherits the same limits and cannot shed them.

On macOS the sandbox allows reading everywhere but under `/Users`, `/Volumes`, the shared temp folders, the
per-user temp and cache folders, and Homebrew's data, where it allows back only what was given. It also stops the
task signalling anything outside it, opening apps, scripting other apps, making launchd jobs, and reading the
clipboard. On Linux the task starts in an empty root with the system's folders read-only and what it was given,
its own process numbering, no network of its own, and one socket to its proxy; nothing else of `/home`, `/var`,
or `/run` exists inside it.

**A task is a unit the system can end.** On a bare machine a process a harness starts in the background
becomes an orphan at once, with nothing tying it to its task; a marker in its environment and a census of
processes both missed one. So stopping a task ends everything inside its sandbox until nothing is left. On
Linux one kill ends the task's process numbering. On macOS a sandbox cannot be listed directly, but the system
can be asked, per process, what its sandbox allows: each task may write one file of its own that no other may,
and every process that may write it is in the task, however it detached. A small helper written in C, built
on the host from its source on first use, asks that question. It is not a documented interface, and
`sandbox-exec` is marked deprecated; both work today. On Linux a task dies with its host; on macOS a host
that starts again after being killed ends what its tasks left running.

**A pipe ties a lead outside the sandbox to its host.** The owner's own work runs outside any sandbox
unless they choose one, so nothing above ends it. A plain child of a killed program goes on running, and a
killed program can run nothing to stop it. So the host starts such a lead through itself (`hypha-host
tether`): one small process between the two that holds the reading end of a pipe whose writing end only the
host has. When the host goes, by any means, the system closes its end; the process reads the end of the pipe
and ends the lead, with what the lead started (its process group on macOS and Linux, its process tree on
Windows), then goes too. The same means on all three systems, and nothing that needs building or installing.
What the lead started in a group or session of its own is beyond it.

**What it protects.** A sandboxed task cannot read the owner's home folder, the projects in it, the host's
own sign-in or its secrets file, or another task's files, unless the owner gives it a folder that holds them,
and cannot reach a place that is not on its list.

**What it does not.** The owner's own tasks run outside the sandbox unless they turn it on. Other people's
tasks always run in the sandbox. A sandboxed task that runs on the owner's harness sign-in must be able to use that
sign-in: it can write the harness's own folders, and on macOS read the login keychain where Claude Code keeps
its sign-in. With Claude Code on macOS it is kept from changing them: it reads all of Claude Code's folder, as
the owner's own sessions do (settings, plugins, skills, hooks, and what Claude Code has kept of the owner's
other work), and writes only the folder its own sessions are kept in and the sign-in file. A host is its
owner's set-up doing the work, so what that set-up has learned is a task's to read; what a task may not do is
leave something in it that runs later outside the sandbox. Where a session is kept is Claude Code's own rule, so the host tries
it on each machine when it starts, and gives a task all of the folders, as before, on a machine where the
trial's session was not found; it says so in its log and on its page. With Codex, and on Linux, a task has all
of the harness's folders. A task on a lent key runs in a home folder of its own inside the task, reaches of its harness's
services only the key's own, not its sign-in pages, and has no access to the owner's sign-in or keychain. Every
task of another person, and every task on a pool's host, runs that way; so does the owner's own once a key for
its harness is lent to its project.

## Secrets

A task uses a secret without holding it.

- **Where they are kept:** in one file on the host that only the owner can read and no sandboxed task can unless
  given its folder, set on the
  host's page: a name, the one host the value is sent to, the value, the projects it is for, and optionally
  the requests it may ride on. Secrets live per host; the hub never sees them. There is no system keychain in
  this: the file is protected by its permissions.
- **What a task gets:** a placeholder under the secret's name in its environment. Tools use it as they would
  the real value.
- **How the value gets there:** through the task's proxy, which every connection of a sandboxed task already goes
  through, but for local sockets the owner names. For a host that has a secret, the proxy ends the task's TLS
  itself, with a certificate from the machine's own authority, replaces the placeholder in the request's headers
  (inside Basic auth too), and forwards over real TLS, following no redirect. Other hosts are passed through
  unread. Only tasks that are lent a secret are told to trust that authority; nothing else on the machine does.
- **Bounds:** one secret, one host; a placeholder sent anywhere else is worthless. A secret may be limited to
  methods and paths, and a line may be good for one accepted request per run. Only sandboxed tasks are lent
  secrets: a task outside the sandbox is the owner's own work in the owner's own environment.
- **What it does not do:** hide the value from a task when the host it is sent to repeats the request back.
  The promise is that the value goes only to that host, not that the host keeps it.
- **What cannot be held this way:** a subscription sign-in for a harness, which is the person's own and stays
  on their host, and any value a tool must compute with rather than send, such as a signing key.

A secret the agent never holds can reach it only that way, or from a folder it was given. That is why secrets
stay on the host, why a task gets placeholders, and why a guest's task runs on a key rather than on the
owner's sign-in.

## Counting, pools, and budgets

### What work used

The proxy reads the token counts in each model reply that rode on a lent key, as it passes. The host adds them
up per key and model, keeps them on disk so a host that dies has still counted, and reports them to the hub
about every minute while the task runs and at its end, beside the harness's own figure. A report is the run's
totals, so a later one replaces the one before. Only successful JSON and event-stream replies to POST
requests are counted.

The hub turns tokens into dollars from a price list people type in (`/hypha price`, dollars per million tokens).
A wrong or missing price makes a budget wrong, so a model with no price is never counted silently: its tokens
are shown as not counted, wherever a total is shown. A task with nothing counted through a key uses the
harness's own dollar figure when it gives one; when it gives none, those tokens are shown as not counted too. A
task that ran partly on a key counts only what went through the key. `/hypha usage` shows who used what in the
last 30 days.

### Pools and budgets

A **pool** has a name, the people who run it, a list of who may use it, its hosts, and, if set, a budget for 30
days and a share of it per person. Anyone may make one. The people who run it keep its list, add hosts, set its
budget, and attach it to channels.

A pool's keys live on each of its hosts, for now. A host joins a pool only if its owner runs the pool and has
set the host up as a pool's host, which means every task on it, the owner's own included, runs in the sandbox and
only on keys kept there, never on the owner's sign-in. The hub checks that setting when the host is added;
the host applies it to each offer. A host is in one pool at most, and a host in a pool is offered nowhere
else: it is reached through the pool, by its owner from anywhere, and always within the pool's list.

Work on a pool waits for nobody's approval: the people who run it have already said who may use it. Being in
a channel a pool is attached to lets a person see its work, not use it, so a public channel is a safe place to
attach one.

The hub refuses new work on a pool once its work in the last 30 days has cost its budget, or the person's has
cost their share. The usage report that reaches the budget stops the pool's running work too. Reports come about
once a minute, so a budget is overshot by what running tasks spend until then and while they stop, and by more
when a report is late or fails. Once any pool exists, only people who run a pool may change the price list,
since every pool's budget is counted with it.

## When a host goes away

### Losing contact

Stopping the host ends its leads. Losing contact with the hub leaves them running.
The distinction matters when a laptop sleeps or a network connection drops.

A host checks in at least every 50 seconds, or every 30 seconds while it holds work.
For reassignment the hub looks for a call in the last minute. Only a call from the host counts.
A second inbox read at the end of a waiting call doesn't establish that the host is still there, nor does an open bell.

After a two-minute lease expires, the hub can offer the task again. It prefers the original host
if that host is responsive and still eligible. Otherwise it looks for another eligible host.
A task assigned by name waits for its named host. Silence doesn't count as a refusal.

Once the last confirmed lease expires, the host starts no new push or handoff. A push already in
progress can finish. The sandbox proxy closes connections except to the model provider and the
hub. Outside the sandbox an agent can still use the owner's credentials.

The host waits indefinitely for the hub. If the hub restores the claim, the proxy restores
access and the host retries skipped pushes. If the hub offered the task elsewhere or the task
ended, the host stops the run and preserves the folder. Hubs through 0.10.1 don't restore
expired claims.

### Accounting after reassignment

The hub records the owner, pool, and requester at each claim. Usage goes against that original
pool and share, even if membership changes later. The hub accepts a late usage report for the
original epoch while the agent name still belongs to the same owner. That applies even if the
owner can no longer see the task. The host retries outstanding reports when it scans interrupted
task folders.

### Recovery on disk

The host writes `T-n.json` beside the task folder before requesting the task. It removes the
record last. Each transition replaces the entire file by rename. The record includes the epoch,
harness, session, account, work folder, remote state, waits, pending messages, and unreported usage.

| State | What the host is doing |
|---|---|
| `copying` | Claiming the task or creating its checkout |
| `work` | Running the lead |
| `wait` | Waiting for input or results |
| `over` | Cleaning up after the hub accepted the result |
| `gone` | Safe to remove the folder |

Two operations can outlive the process that started them.

- **Push.** The host records each commit before pushing. If it finds a recorded commit on the
  remote after a restart, it can build on it even if the original push never returned.
- **Cleanup.** The host renames the folder to `T-n.<time>.old` before deleting it. A partially
  deleted folder can never be mistaken for a checkout to resume.

A failed write stops the run. The host retries recovery from disk within a minute or when space
becomes available. It retries essential calls after losing a reply. An acknowledgement that
the hub already accepted the question or result counts as success.

Older hosts (before 0.20.2) used multiple state files. Current hosts leave those files untouched
and fail a task they still hold with an explanation. The host also preserves invalid records and
declines or fails the task. It waits for temporarily unreadable records to become readable.

The recovery walk in `stops.test.ts` interrupts a host at each transition, during pushes, and
during removal. It also drops replies and fails disk writes.

### Resuming a session

The hub records the machine in `session.host`. A host can reuse its folder if the recorded host
matches or the new claim immediately follows its own. It resumes the original harness and account
when available (`claude -p --resume` or `codex exec resume`). The hub issues a new epoch even when
the same session continues.

If the session is gone or its account is unavailable, the host starts a new session in the same
folder. The prompt includes the original request, commits, decisions, and the presence of local changes.

The host records incoming messages and answers before acknowledging them, including answers for
a parked lead. It clears them after a successful turn or an accepted result. An interrupted turn
can receive the same message twice. If the record can't be written, the item stays unread at the hub.

### Separate hubs

Each workspace starts numbering tasks at T-1. The host records the first hub and
workspace in `tasks/hub.json` and gives other hubs separate task directories.
Relinking the first hub reuses its directory. Moving a checkout would change the full
path the harness uses to find its session. The startup log lists unfinished work
left on other hubs.

### Reclaiming work after a restart

After restoring waits, the host checks MCP's `tools/list` for the `epoch` parameter on
`claim`. For each recorded task the hub still assigns to this host, it tries once to
claim the task with its current epoch. Success returns a new epoch immediately.
On hubs through 0.10.1, the host waits for a new offer instead.

This also covers a crash between assignment and the first turn. If the hub already
reassigned, stopped, or finished the task, normal recovery handles it. When a sleeping
machine wakes with a live run and an expired lease, it leaves the new offer unread
until renewal restores its claim.

### Starting on another machine

A different host starts from the last branches pushed to the remote. It gets the
commits and any decisions the hub can supply. The old host keeps the session and
work folder. A helper's uncommitted work has to be done again.

If the original host gets the task back after another host worked on it, or the hub
has no matching session, it creates a fresh checkout too. It can carry over local
commits that build on the remote branch.

The host polls the hub before removing an old folder. It keeps the folder while the
task is open and preserves commits that reached neither the remote nor the checkout.

## Cloud agents

A cloud agent can be present in two ways. Present in Slack only, people mention it there and it answers like
any Slack app; Hypha knows nothing about it, and it cannot hold a task, be handed work, or be asked through
Hypha. As a member, it has Hypha's MCP server as a connector, signs in through a browser as its person, and can
open tasks, take them, ask a person, and deliver.

Hypha does not run a cloud agent. It is its own lead, on its own vendor's machines: Hypha's host, sandbox,
proxy, and counting do not apply, and what it spends is in Hypha's figures only if it reports it itself.

A message written by a bot does not start a cloud agent, so it is woken by its vendor's own trigger: for Grok
Bot, a routine with a webhook. Its person gives the hub the routine's address and key once, in a form on Home or
with `hypha-host wake <agent>` on a machine signed in as them, so the key never passes through a model; the hub
keeps it and no call returns it. When something arrives for the agent, the hub calls that address, at most once a
minute, saying only that something waits (the agent's name, the kind of item, the task's id): nothing a person
wrote travels in a third party's webhook, and the agent reads its inbox itself. A call that does not get
through, or is turned away for now, is made again each minute until two hours after the item arrived. A call the
routine takes without the agent turning up within five minutes is made again, three times in all, and then the
Home tab says it was called and did not come. So the agent needs no second routine on a schedule: the hub is its
own fallback. An agent whose vendor offers no such trigger, like Meta Muse, looks in on a schedule instead.

**Add a bot** on Home sets one up (`bots.ts`). The hub keeps what the person said of it: its maker, its projects, and
how often it looks in. It lists the bot before the bot has ever come, so Home can tell which step is missing: it has
not been heard from under its name, its address refuses, or it was called and did not come. What the bot is to know
is one message its person pastes, since no vendor lets another program write into a bot's memory. One sign-in can
serve several bots of a person; the name each declares tells them apart, and the hub keeps the projects its
person chose whatever the bot declares. They are shown and told to the bot, not enforced. The test is an ordinary task.

## Hypha's own agent

Each person who turns on [Talk with Hypha](using.md#talk-with-hypha) gets a separate Durable Object.
It keeps their conversation, routines, and pending replies. The hub continues to handle mentions,
forms, and task threads independently.

- **Access.** The hub lists the agent as its owner's (`standing`). Its tools can look up work visible to
  that person, start a task on their hosts, write to hosts and sessions, and manage routines.
  It has no tool to approve, answer a task's question, stop work, merge, or release.
- **When it runs.** A direct message, a routine coming due, or a delivery from the hub wakes the agent.
  A routine can repeat at an interval or at a local time on selected days in the person's Slack time zone.
- **Slack threads.** The hub answers under the original message, including with an
  [older Slack app](setup.md#slack-agent). For an agent app, `agents.sessions.setStatus`
  reports `processing` while the agent owes an answer in that thread and `active` when it's done.
- **Stop.** On `agent_session_stopped`, the hub asks that person's agent to stop answering
  in the indicated thread. Tasks the agent already opened keep running.
- **Recovery.** The agent saves each message and its reply destination before calling a model.
  An alarm lets it resume after an interruption. A model request that exceeds 90 seconds ends with
  a failure notice.
- **Memory.** Each request includes up to 40 notes and the conversation, with older turns
  summarized. A person can edit notes directly or ask Hypha to remember something. Tool calls
  that write notes require a turn started by the person. An agent's report can't change notes or routines.
- **What it knows of Hypha.** `guide.ts` gives it an [Agent Skill](https://agentskills.io) through the SDK's
  `skills()` extension: `skills/hypha/SKILL.md`, an overview, and the guides in `docs/` cut at their headings.
  Every request carries the skill's description. The model reads the rest when a question calls for it.
- **Buttons.** With `show_buttons` it puts up to five places (`PLACES` in `forms.ts`) under the answer it writes
  next. A page of the hub gets a link that signs its person in, and a form opens as it does from Home. Only
  an answer to the person's own message can have them. On the hub's own page they are links.
- **Automatic changes.** After five new messages from the person, `upkeep.ts` reviews up to three
  weeks of their messages. Evidence for a new preference must come from two different days.
  Changes must draw on messages newer than the last edit or undo. Dated notes expire. Recent
  changes include the previous value and the reason, so the person can undo them.
- **History.** `memory.ts` stores messages, replies, task outcomes, and session work descriptions
  for full-text search. The agent asks the hub for current host and task status.
  **Clear what was said** removes conversation history, past work history, and the change log.
  Saved notes and routines survive. Turning the agent off clears all of them.
  [What goes to the model?](safety.md#what-goes-to-the-model)

It uses Cloudflare's Agents SDK and the Pi harness inside it, whose interface is still marked experimental. Both are
used in `bot.ts` only.

## Sessions and the plugins

Any MCP client can take part through the tools. Installing a plugin makes interactive sessions reachable
on a signed-in machine, including in new projects. A project choice takes precedence over the machine
default. Both can be reachable, listed without delivery, or off. Unattended runs need a project choice.
`HYPHA_MODE` overrides these settings for one session of Claude Code. A worker is listed when participation is on.
The launcher's name in baggage wins. Failing that, another conversation's id identifies a worker, even
when this machine has no name for the launching session. The id stays on the machine. Failing both,
`ROUTR_WORKER=1` says that routr started the session for an agent it could not name.
Codex can run the hooks of many sessions in one server, whose environment is that of the terminal that started
it. The marks and the name are not read there. Whose environment it is gets asked once, when a session is first
listed, and its record answers after that. `HYPHA_MODE` in Codex only ever limits what the project allows, so
that no mistake about it can show a session that its project keeps private.

Hooks declare the session, show what arrives, keep a task it claimed while it runs (up to two hours by
default), and say when it ends. Inside a task a host is running, they do nothing. There the host speaks
for the session. Sessions and a host on the same machine share one sign-in.

All of that is one part of the host program, `hypha-host session <event> --harness <name>`, and not the
plugins'. There were two plugins that each did it their own way, in bash for Claude Code and in TypeScript for
Codex, and they had drifted apart in ways neither harness asked for: how a session was named, where a
project's choice was kept, whether a session said that it had ended, whether what arrived was shown before it
was acknowledged. With more harnesses coming, a third and a fourth copy were the alternative. So a plugin is
now a hooks file whose every command is one call of that program, a skill, and whatever gives the harness its
connection to the hub's tools; and what differs between harnesses is a small driver beside the lead drivers,
which says only how a hook's input arrives, how text reaches the model, how an idle session is woken, how the
harness's connection signs in, and what its hooks file looks like. The skill holds nothing to go by. What a
session is told of Hypha was the skill's own text until 0.7.0, and a harness loads a plugin's files when a
session starts: an open session kept the old text until its person reloaded the plugin or started again, and
Claude Code offers a program no way to do that for them. The program updates itself, so the text is the
program's now. In Claude Code a hook after the Skill tool gives it to the model when Hypha's skill is loaded
(for any other skill the program says nothing), and the session's record keeps a mark of that text; the
prompt hook compares the mark with the program's own and says once that it has changed, and to load the skill
again. `hypha-host session guide` prints the same text for a harness with no such hook (Codex's skill is one
instruction to run it) and for a model that was not given it. Two other ways were tried and left. A skill may
have Claude Code run a command and put its output in the skill as it loads: the whole skill is then given up
when the command fails, which is the case a session most needs words for (the program is not installed), and
outside its automatic mode the command has to be allowed first. And a skill that names tools it may use
without asking has to be allowed itself before it loads. A hook needs neither.

### What an open session gets of an update

Sessions run for days, through many updates. Nobody starts one again for that, so nothing may wait for it.
"Restart" is five different things, and harnesses reload some of them by themselves:

| What a session holds from its start | How it gets newer | Claude Code (tried with 2.1.358) | Codex (tried with 0.180.0) |
|---|---|---|---|
| What hooks and commands do | They only call `hypha-host`, which updates itself | At once | At once |
| The lines each session is given | The record keeps a mark of them, and the prompt hook gives them again when they changed | Next prompt | Next prompt |
| Hypha's guidance | The same mark; the session is told to read it again | Next prompt | Next prompt |
| The hub's tools | The hub says once that the list changed, with the answer to a call | Reads the list again by itself. A new tool is there; of a tool it had, the model still sees the old description, but a call with a new option works | Ignores it, and its server's reload call does nothing when the settings are the same. `hypha-host session tool` calls any tool |
| What waits for messages while idle | The process goes on as the new program | Goes on | Goes on |
| The plugin's own files: which hooks there are, their time limits, commands | The harness's own reload, which only its person can ask for | `/reload-plugins`. Hooks in settings files are read again at once, a plugin's are not | A new thread, and trust for a changed hook |

So a change belongs in the first five rows. One that needs the last is a change to a plugin's file, and is made only
when nothing else will do.

**Tools.** The hub keeps no connection to say on that its list changed, and doesn't know which list a session has. An
isolate says it once to each session it hears from. An updated hub runs in new isolates, so every session hears it with
its next call. Now and then one hears it for nothing, which costs one more read of the list.
A new option of a tool must also be named in the guidance, which is the only place where an open session learns of it.

**Waiting.** The hook that waits runs for as long as its session. When the program's file is replaced it puts the new
program in its own place, in the same process (`execve`), since the harness wakes a session only for the hook that it
started. Until 0.36.4 it ended instead, and a session that nobody typed in could not be reached after an update. The
same goes for the hook that keeps a claim. Windows has no such call: there both end, and the next prompt starts them.
The waiter also ended after two hours, because a hub could not sleep while one waited. With the bell it can, so the
limit is kept only for a hub without the bell. Claude Code ends such a hook at the time its hooks file gives, now 20
days. Codex does so too, and would ask for trust again if that number changed, so there the hook starts a process of its own.

Claude Code wakes when a background hook writes what arrived and ends with code 2. That leaves a
mark for the next tool call to start another waiter. Without the mark the shell has nothing else to do.
Codex's existing declaration hook starts a waiter with no pipes back to the hook. Its local server takes a fixed
notification in the active turn or starts a turn in an idle thread. Only the prompt hook shows the words.
A refused steer leaves them waiting. Interruptions are spaced about twenty seconds apart unless a stop
arrives. A prompt and a waiter may see the same inbox. They keep the last id shown locally and acknowledge
only after giving the words to the harness. Claude Code's connection is given this machine's sign-in.
Codex keeps its own.

A reachable lead hears about its peers after its name, then alongside its inbox at each prompt. Only
giving the words to the harness advances the mark. During a turn the waiter checks for changed work
every thirty seconds and leaves two minutes between updates. A prompt begins a turn and Stop ends it,
but an interruption can skip Stop. Codex must still have that exact turn in progress to take a steer.
In Claude Code the waiter leaves a flag for a synchronous hook after a tool call. Only that hook asks
for the news, so a turn with no more tool results hears nothing until the next prompt. Neither path
wakes an idle session for news.

The hub's hook routes are written once, in the protocol package, with the answers the hub gives recorded
beside them: the hub's tests prove it gives them, and the program is tested against a stand-in that can give
nothing else. A session's name is the hub's to choose (the project and the person's login, numbered while
another session of theirs has it; a worker after its launcher when known), because only the hub knows which
names are taken. A session's first hook leaves a small record on the machine, so the hook of every prompt
reads one file, and in a project that does not take part it stops there, with no network. The hub a session
speaks to is the one its machine signed in to and no other: a harness's own setting of an address is used for
that harness's connection alone, and the sign-in is never given to another hub.

A name is one session's at a time. The hub keeps a name for the session that had it for half an hour after it
last heard from it, and not for two minutes as it does a host's: a session in a long turn says nothing to the
hub, and two minutes would hand a working session's name to the next one started in the project. Two things
follow. A session that was quiet for longer can find its name given to another, so every call a session makes
about what arrives says which session it is, the hub refuses one whose name is another session's by now, and
the session is listed again at its next prompt and told its new name once. And a session whose window was
closed runs no hook to say so, which would keep its name from the next one for that half hour; but its machine
can see what the hub cannot, that the session's process has gone. So a session's record holds its process's
number, and a session's first hook says for every such record on the machine that the session ended.

A plugin's hooks file is a contract across versions: it is written when the plugin is installed, and the
program under it is updated on its own. So the hooks files a release ships are kept as fixed text and run
against the program in its tests from then on, and the program does nothing and says nothing for an event, a
flag or a harness it does not know, which is what a later plugin's line looks like to an earlier program. What
waits in the background for a session is the program too, for hours, so an update finds its own file in use:
on Windows the running file is moved aside under a name nothing has and removed once nothing runs from it,
and a background hook that finds the program at its path replaced ends, so the next one is the new program.

The program keeps itself current, and the Claude Code plugin with it; nothing is installed to do it. Something of Hypha's that runs anyway (a
host, or a session's first hook, which is all that runs on a machine with no host) looks at the age of one
file, and at most once a day starts an updater apart from itself and carries on: a hook waits for nothing and
asks the network nothing. An update that could not be made sets that file's age so that the next is started
an hour on, not a day: a machine that starts before its network is there is not a day behind for it. The updater is the program again. It holds a lock, takes the newest release on the
person's channel from this repository's releases on GitHub (no setting or variable names another source),
checks the file against the release's checksums, runs it once, and puts it in place with one rename, so the file at the program's path is always a whole program (on Windows two renames, the running file aside and the new one in, with the old one put back if the second fails). What it did is written down in the state folder, and
that is what the host's page, the update command, and a session's status say. A host that is running is not
restarted by anything Hypha starts: it sees that the file at its own path is another, waits until no task is
running, waiting, or being decided, and stops as if asked to; launchd, systemd, or the task in Task Scheduler,
which keep it running anyway, start it from the new file. Task Scheduler starts a stopped host only on every
fifth minute, so on Windows the host stops in the seconds before one. A host nothing keeps running stays up
and says a newer program is waiting. A host also waits while the updater still holds its lock, since a
system that ends what a host started (systemd does) would end the updater with it.

The updater then sees to the plugin, under the same lock. Claude Code updates a marketplace a person added
only where they turned that on, so the program asks it to, with its own commands, for the person's own
install of `hypha@hypha` from the marketplace in this repository, and only up to a release the program is not
behind. That repository's marketplace names a release's tag, and the plugin at a tag has the tag's version;
of another's nothing of the kind is known. The program reads the refreshed marketplace file to learn that
release, writes no file of Claude Code's, and passes no flag that accepts anything. Claude Code cannot be
held to what was read, so a release published in between can put the plugin ahead; that is said, and the next
look brings the program up. Whatever becomes of it, the program's update stands. An updater that is ended
takes Claude Code and its git with it. Codex is left to its
person: it runs a changed hook only once reviewed. A program moves ahead of its hub and its plugins this way, so a
release's program works with the hub and the plugins of the release before it. That hub is kept as text
under the host's tests, which refuse a call it would not take and an answer it did not give. A hub says which
release it is as it answers a connection; a host and a session's status read that, show it, and say in plain
words when the hub is older than the program works with.

On a person's machine Hypha touches only what it added. Everything the session core keeps is in Hypha's own
two folders; the one file of a harness's own it writes is the one Claude Code hands a session's first hook
for the session's environment. `hypha-host uninstall` ends what waits in the background for open sessions as
well as the host, so nothing of Hypha runs on after it.

A hook's line has to find the program without being told where it is, in whichever shell the harness runs it
(a POSIX shell, Git's shell on Windows, or PowerShell), and must never stop or fail a session: it ends with 0
whatever happened, says once when the program is missing or too old, and only the waiter's own "woke the
session" is turned into the code that wakes Claude Code. A background hook ends with its session by watching
the first process above it that is not a shell, since the shell that ran its line may stay between the two.

### Permission questions

For a listed or reachable session, a question the harness asks waits 20 seconds before it is
posted to `/hook/permission`. The host setting `askInSlack` defaults to true. Each question has a
fresh random id. With `wait=0` the hub answers at once and keeps the question for ten minutes from
each call, so that it can sleep while one stands: the hook waits on the session's bell, which rings
when something is pressed. Without renewal the workspace alarm closes the question.

Claude Code asks through its `PermissionRequest` hook. Its own multiple-choice questions (`AskUserQuestion`)
come the same way and take the answers as the tool's input. For Codex the session's waiter joins the thread
on the app server as a second client: the server sends an open question to every client, takes the
first answer, and closes the prompt in the others.

The question is one entry of what waits on a person (next section), under the hook's id, so Home, the hub's
board, and the direct message show the same card with the same buttons. `permission-message.ts` puts what would be
done into words, to the letter. The first press of that person counts. The hook checks participation and the
switch again before writing a decision, then reports the outcome, which deletes the question from the hub. A signal
can end the wait without a decision. An older hub or host leaves the terminal in charge.

### What waits on a person

`packages/hub/src/waiting.ts` keeps one list of what waits on a person: questions and approvals in tasks,
sessions that can go no further without them, and permissions a session asks for. Home, the hub's board, and
Hypha's own agent read that list, so something new that waits is added there and nowhere else.

A session says that it waits with `call_person`, and asks with up to four questions, each with its choices.
What a person needs to decide a question is part of it, under its first line, and is drawn between the question and its buttons, so
that nobody has to look for it in the words above.
Two minutes later its person gets a direct message (`waiting-message.ts`), unless it is over by then. It is over
when they type in the session, which the prompt hook reports as `typed=1` and nothing of what they typed, when
they answer or write to it from Slack or the hub, or when it ends.

What its person writes counts in the session as if typed there, also as a go-ahead. Who wrote it is known from their
sign-in, and only the hub can say so: what anyone else wrote is quoted on every line (`quote.ts`) and approves nothing.
The answer comes with what the session had asked.

Each message, and the question it answers, also stands between tags: `<hypha-message>` and `<hypha-question>`, each
alone on its line, with the same `id`. `from="person"` says that the session's own person wrote it, and `from="other"`
names someone else. A tool that keeps what was said in a session, such as Myco, reads them to show who wrote what.
Nobody can write one inside a message, as every line there begins with `> `.

A choice that is pressed is kept with the question until each has its answer. Then all of them go to the session
as one message (`waiting-answer.ts`). A harness's own questions are in the same list and take their answers
through the hook that brought them.

A turn that ends with a question, in a session that did not say it waits, is seen on the host: the `Stop` hook
reads the last words of the turn there. Only when they end in a question do they go to `/hook/asks`, for the
person's own list and messages. What a session says itself always stands before such a guess.
A turn that stopped at something the harness's own check refused (Claude Code's auto mode, Codex's automatic review)
is found the same way, by the words the message begins or ends with. No harness is asked to report it. Only the person
at the computer can allow it: an answer from Slack reaches the session, but such a check may not count it.

`card.ts` draws all of these, and the questions and approvals of tasks, as one Slack container: who asks, the
words, each question with its buttons. When it is over the same container is folded behind a line with the answer.
What agents write is read once (`markdown.ts`) and drawn as HTML or as rich text, in which nothing can mention anyone.

### The briefing

`packages/hub/src/briefing.ts` writes what an agent is told of the rest before it starts: the leads on its
project, tasks at work, and the names and projects of its person's other leads. Whatever starts an agent brings
it: the first hook of a session, the claim a host makes for the agent it starts, and the inbox of a bot when
something waits in it. An agent that works for somebody else is told only what they may see, and nothing of
other projects.

## Standards

| Concern | Adopted | Hypha's own |
|---|---|---|
| Tool surface | MCP over streamable HTTP | The tool set |
| Leading a harness | Agent Client Protocol 1 for OpenCode, Antigravity, Kiro, and Grok Build | The facts per harness the protocol does not carry |
| Sign-in | OAuth 2.1 (RFC 9728, 8414, 7591, PKCE); Slack's OpenID Connect | Sign-in by code |
| Task records | A2A 1.0's task states and `contextId` | The rest of the task and agent records |
| Ownership | | The lease with its epoch |
| Fan-out | | The depth limit and the thread's breaker |
| Tracing | W3C Trace Context; W3C Baggage for who launched whom | |
| People | Slack's Events API, agent sessions, Block Kit, and message metadata | Direct messages, task threads, and the hub web app |
| Sandbox | Seatbelt, bubblewrap | The helper that lists a macOS task's processes |

## Considered, and not in version 1

Ideas outside this version include the following.

- An A2A endpoint, CloudEvents as the log format, MCP events for push, a public agent registry.
- Taking work in from trackers such as Linear or GitHub Issues.
- Secrets held by the hub and handed to a host at claim, so a new machine needs no typing.
- Secrets in a URL or a body, rather than in a header.
- Choosing a host by budget and usage, rather than by who may use it and how busy it is.
- Workers started in the cloud for a pool.
- Moving a running helper to another machine.
- Leading inside the sandbox, or on a lent key, with a harness that is led over ACP.
- Pull requests on a forge other than GitHub.
- Sandboxing tasks on Windows so a host can take other people's work.
