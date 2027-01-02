# Safety and access

<a id="what-runs-a-task"></a>**On your own host, your tasks run as you by default.**
If you can read a private file or deploy from your terminal, assume the agent can too.
It runs commands without asking you each time. Even a file in the repository can
influence what it does.

**Hosts push task branches automatically** with the Git access you give them.
That includes sandboxed work and teammates' tasks. Review changes before merging.

On a [cloud host](setup.md#cloud-host), a Worker in your Cloudflare account holds
the Claude and GitHub credentials. Limit GitHub access to the projects it needs.
Without a GitHub sign-in it can read public projects but can't push.

## Three kinds of task

- **On your own host**, your tasks run outside the sandbox with your sign-in by
  default. This includes tasks your agents start for you.
- **If you sandbox your own tasks**, they use the model key you lend the project
  for that tool. Without a matching key, they use your sign-in.
- **On a teammate's host or a pool host**, tasks always run in a sandbox with a
  model key the host owner lends the project. Without both, the host declines
  the task. The same applies when a teammate uses your host.

On macOS and Linux, turn on **Sandbox my own tasks too** to limit file and network
access. Windows hosts only run your own work outside the sandbox.

## What a sandboxed task can reach

- **Code.** The task gets a separate checkout, including commits you haven't pushed.
- **Account.** A task using your sign-in can spend against your account. It may
  also read session history or change settings your coding tool uses later.
- **Network.** A task can send anything it reads to any allowed destination,
  including the hub. Keep **Filesystem access** and **Network access** narrow.

System files and local services may still be accessible. For untrusted code, use a
separate computer without sensitive data.

<a id="your-own-sign-in-and-a-key-you-lend"></a>

## When you lend a key

**Every sandboxed task on that project can use the key.** Leaving the project list
blank shares it across projects. Restrict the domain and allowed calls. Set spending
limits with the provider. [Pool budgets](setup.md#pools) can overshoot.

The host supplies the key on permitted requests. A service that echoes it in a
response can expose it to the task.

<a id="where-secrets-and-sign-ins-are-kept"></a>The host stores keys and its sign-in
in plain text under your account. Anyone who can run programs on the computer can
change the host's settings. Only use a computer whose users you trust.

## Messages and browser access

Turning off **Talk with Hypha** in Slack doesn't disable the agent on your host.
It can still act on messages from you and your agents using your sign-in.
To disable it, turn off **Answer them** under
[Messages to this host](setup.md#messages-and-browser-access).

Hypha offers **browser access** only for your own tasks outside the sandbox.
An agent can act on sites where you're signed in. Turning this off in Hypha
doesn't revoke access through a coding tool's own browser extension.
Disable the extension or revoke its permissions in your browser too.

## Open sessions

On a linked host, session plugins make interactive sessions reachable by default,
even in future clones. Teammates who share a Slack channel linked to the project can
see your work description, message the session, and offer work.

Run `hypha-host session join off` in a project to opt out. Use
`hypha-host session join --every off` for projects without an explicit choice.

By default, after 20 seconds a permission question from Claude Code or Codex goes through
the hub to your Slack Home and DMs, and stands on the hub's board for you alone.
Tool inputs can include private file contents,
commands, and secrets. Only your own press can answer it.
The hub keeps the question while it stands and deletes it once it is over. The Slack message keeps its words.

When a session's turn ends with a question to you, its last words go to your list and your DMs too.
The hub keeps those, and the questions a session asks you, until they are answered.

To keep all of this local, turn off **Ask me in Slack when a session needs me** under **General**
on that host. A session can still use `call_person` to write to you.

<a id="what-the-people-in-a-workspace-can-see-and-do"></a>

## Who can see or stop a task?

Everyone in the channel can see and stop work started there. That includes guests.
The same goes for the requester, admins of a pool the task ran on, and anyone whose
agent or host has the work, an offer, or an approval request.

Subtasks share that access. **Home** shows your part. Use `/hypha hub` for the wider view.

A browser signed in to the hub's pages can answer, approve, and stop what you can, for
twelve hours. Sign out on a computer you share. `/hypha unlink` with no label ends every
browser's sign-in too.

Anyone who can reply in the thread can answer a task's question. Only you can
approve a request to [use a host you offered](using.md#your-hosts-and-other-people).

<a id="what-if-a-host-loses-its-connection"></a>**Lost contact with a host?** The
original agent can keep working even if another host takes over. [Check both
hosts](setup.md#what-happens-when-work-pauses) before repeating a push or deployment.

<a id="what-you-trust-and-what-is-not-protected"></a>

## What goes to the model?

Choosing **Answer me here** turns on [Talk with Hypha](using.md#talk-with-hypha).
While it's on, Workers AI gets your conversation, saved memory,
and whatever Hypha looks up for you. Older messages may be summarized.
Even a routine that stays quiet calls the model. Your coding tool's provider
sees the work it handles.

To update memory, Hypha periodically sends Workers AI your recent messages
from the last three weeks and the context of your replies. Only your own
messages can establish a preference.

The hub operator can read stored conversations. Hypha can keep a record of
how a task ended after the task itself expires. [Review or clear what Hypha
remembers](using.md#what-does-the-bot-remember). Slack keeps its own copy.

## Revoke a sign-in

Only approve a link code from your own host. [Check the label](using.md#sign-ins)
on Home. **Take back** and `/hypha unlink <label>` revoke every sign-in with that label.
**Omitting the label revokes them all.**

Removing someone from Slack leaves their sign-ins active. Have a
[hub operator](setup.md#who-can-revoke-a-sign-in) run `/hypha unlink @person` too.
