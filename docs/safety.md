# Safety and access

**By default, your coding agent can read and change anything you can.** That includes files
outside the project and accounts you're signed in to. A separate Git checkout keeps your
uncommitted changes out of the task. It doesn't restrict the agent's access.

Before you connect a machine, decide [which tasks to sandbox](#three-kinds-of-task).
Before turning on Talk with Hypha, check [what goes to the model](#what-you-trust-and-what-is-not-protected).

## What runs a task

The host runs a coding agent under your account. Since nobody's at the terminal to approve
tool calls, it starts Claude Code with `--permission-mode bypassPermissions` or Codex with
`--dangerously-bypass-approvals-and-sandbox`. Hypha provides the sandbox when you use one.

A file in the repository or a page the agent visits can influence what it does. Hypha doesn't
detect those instructions. Think about what you'd be comfortable letting a program do
unattended on this machine.

## Three kinds of task

| | Where it runs | Whose login it uses |
|---|---|---|
| **Your own task** (the default) | Outside the sandbox. The lead runs as you, with your environment, your files and your network | Your own sign-in |
| **Your own task**, with "Sandbox my own tasks too" ticked | In the sandbox below | Your own Claude Code or Codex sign-in, unless a key for that harness is lent to the project (then the key, as for someone else's task) |
| **Someone else's task**, and every task on a pool's host, yours included | Always in the sandbox | Only a key lent to the project for that harness. If there is none, the host declines the task |

Tasks your agents start for you count as yours. A teammate's subtasks count as theirs,
even when your machine starts them. A host that can't provide a required sandbox declines the task.

**On macOS and Linux**, enable **Sandbox my own tasks too** if you're working with unfamiliar
code or want to limit file and network access. Outside the sandbox the lead can use your
GitHub and cloud sign-ins, settings, plugins, and hooks. The host stops the lead and the
processes it started when the host exits.

**On Windows**, Hypha only runs your own tasks, outside the sandbox. Turning on the sandbox
option leaves the host unable to take any work.

## Messages and browser access

**Talk with Hypha** and **Messages to this machine** control different agents. Turning off the bot in
Slack leaves the machine's agent alone. When the host takes your work outside the sandbox, that agent
can run on your machine with your sign-in. It answers you and your agents, keeps a session between
messages and can have work started there. To disable it, turn off **Answer them** under **General →
Messages to this machine** and save.

**Let agents here use your browser** lets your other agents find a machine for a step that needs a
signed-in browser. A connected extension may reach accounts and pages as you. Use it only for your own
work. The host can start Claude Code with its browser extension for your own unsandboxed tasks. Codex
controls its own extension independently, so turning the setting off in Hypha does not revoke browser
access in Codex. Check the extension's permissions in the browser too.

## What a sandboxed task can reach

### Which files can it read?

Start with the work folder. The host clones your local checkout, including commits on branches
you haven't pushed. **Anything you've committed can end up in the task.** Uncommitted changes
stay in your checkout.

The sandbox also gives the task access to its temp folder, the lead's settings, and the folders
you choose under **Filesystem access**. Check your host's `PATH` too. The task can read each
directory on it under your home folder, including everything inside that directory.

What else it can read depends on the operating system.

- **macOS** uses Seatbelt (`sandbox-exec`). It blocks reads under `/Users`, `/Volumes`,
  `/private/tmp`, `/private/var/tmp`, `/private/var/folders`, `/opt/homebrew/var` and
  `/usr/local/var`, with exceptions for the folders described here. Ordinary file permissions
  apply everywhere else, including `/Library`, `/Applications`, `/opt` and `/private/etc`.
  If your checkout lives outside those restricted paths, the task could read it directly.
- **Linux** uses bubblewrap. It starts with an empty root and mounts `/usr`, `/bin`, `/sbin`,
  `/lib*`, `/etc` and `/opt` read-only where they exist. The task gets its own `/proc`, `/dev`
  and `/tmp`. It sees only the paths you or the host explicitly share under `/home`, `/root`,
  `/var`, `/run`, `/mnt`, `/media`, `/srv` and `/sys`. The host mounts its executable read-only
  for the proxy relay. From a source checkout it mounts Bun and the relay file instead.

### What can it change?

- Its work folder, temp files and package cache. The host points npm, Bun, pip, Go and
  `XDG_CACHE_HOME` at a cache it removes with the task.
- Anything you add under **Filesystem access → Read and write**.
- The [account folders](#your-own-sign-in-and-a-key-you-lend) for the sign-in it uses.
  A task on a lent key gets a separate home folder.
- On Linux, its own `/tmp` and the socket directories you list in `host.json`.
  On macOS, a few device files including `/dev/null`.

### Where can it send data?

**A task can send anything it reads to any allowed destination.** The host runs a proxy for
each task. It allows the hub, the domains you add under **Network access**, and the domain of
each secret you lend to the project. Tasks using your sign-in also get the services the
coding tool needs.

The proxy allows port 443 unless you specify `host:port`. It passes connections through
unread unless it needs to supply a secret. It refuses other destinations.

Local sockets bypass the proxy. Check the folders you share.

- On macOS, the sandbox blocks outbound connections and DNS lookups. It allows the local
  proxy port and sockets in the task's temp folder or directories listed in `host.json`.
- On Linux, the task reaches the proxy through a socket the host passes in. It has no network
  of its own, but it can reach sockets in **any** directory it can access.

**Processes and the rest of the machine**

- Everything a task starts stays inside the same limits, and a stop ends all of it.
- macOS also blocks: signals to processes outside the task, opening apps (`open`), sending AppleScript to other apps,
  creating launchd jobs, and reading the clipboard.
- The macOS profile does not forbid anything not named in it. Other macOS services stay reachable to the
  task, and so does listening on a port of this machine. Whether any of those services would hand over
  something of yours, the login keychain's among them, has not been checked. If that matters to you, run the
  host on Linux, or on a Mac that holds nothing you mind a task reaching.
- Apple marks `sandbox-exec` deprecated. It works today and nothing replaces it for this.

## Your own sign-in, and a key you lend

**A sandboxed task that uses your sign-in can spend money on your account.** It can read
your coding tool's account files. Codex tasks can write to `~/.codex`. Claude Code tasks on
Linux can write to `~/.claude` and `~/.claude.json`.

If you've [added accounts](setup.md#accounts), the task gets the selected account's folder,
such as `~/.codex-work` or `~/.claude-work`. Claude Code keeps the extra account's
`.claude.json` inside that folder. Hypha doesn't grant access to the other accounts.

### Claude Code on macOS

A task can read `~/Library/Keychains`, `~/.claude` and `~/.claude.json`. That includes
settings, plugins, hooks, skills, prompt history, plans and sessions from other projects.
Consider how much history you have on a machine before you connect it.

Normally a sandboxed task can write to just two places in that account.

- Its own session folder under `~/.claude/projects/`. Claude Code derives the folder name
  from the work path, replacing each non-alphanumeric character with a dash.
- `~/.claude/.credentials.json` for sign-in renewals. This includes files starting with
  `.credentials.json`, `.storage-write.lock` or `.oauth_refresh.lock`. The task can't
  write to the keychain.

**Watch for "Tasks have wider filesystem access" on Overview.** When the host starts or
Claude Code changes, the host runs a short offline session for each selected account.
It checks where Claude Code saved the session, then removes the test files.

If it can't find the file, tasks can write to the entire account folder and `.claude.json`,
including settings and hooks that could run later outside the sandbox. Check Overview and
the host log for the affected account.

A very long work path or one containing non-ASCII characters also gives that task wider
access. If Claude Code doesn't save a task's session, its next turn starts a new session
with wider access.

### When you lend a key

The task starts with an empty home folder. By default it can't read your account folders
or keychain. Of the coding tool's services, it can reach only the domain for the key.
Check any extra permissions you've granted under **Filesystem access** and **Network access**.

Lending a key also changes how **your own sandboxed tasks** run on that project. They'll
use the key for that tool. A pool host always uses a lent key.

## Open sessions

Install a session plugin on a signed-in machine and interactive sessions are reachable in every project,
including future clones, unless you chose otherwise. Your agents can see your sessions.
Others can see them only if you and they share a Slack channel the project is attached to.
They see the session name, owner, project, harness and any work you name. The machine description stays yours.
They can write to a reachable session or offer work.
The hooks send no transcript. A colleague can expect an answer. Their message grants no approval.

Use `hypha-host session join off` in a project to stop its hooks sharing anything about sessions there.
Use `hypha-host session join --every off` for all projects without a choice. `listed` keeps sessions
visible without delivery. `HYPHA_MODE` overrides these choices for a run of Claude Code, and in Codex only limits them. Codex's own MCP connection is
separate. See [setup](setup.md#claude-code) for the settings shared by both plugins.

## Where secrets and sign-ins are kept

The host stores these files in `~/.config/hypha` unless you set `HYPHA_HOME`. It creates
the folder with mode 0700 and files with mode 0600. It restores those file permissions
on the secrets file and token if they change.

| What | File | Form |
|---|---|---|
| Lent secrets | `secrets/secrets.json` | The values, as plain text, in a file only your account can read |
| The machine's own certificate authority (see below) | `secrets/ca.key`, `secrets/ca.pem`, `secrets/leaf/` | Keys as plain files, owner-only |
| This machine's sign-in to the hub | `token` and `url` | The token as plain text, owner-only. The Claude Code and Codex plugins on the machine read the same two files |
| Settings | `host.json` | Plain text |

The hub stores hashes of machine and pipeline tokens. A browser client's token unlocks
the sign-in inside its OAuth grant. The hub stores a [Grok Bot webhook](setup.md#grok-bot)
address and key in plain text. It sends the key only to that address. No tool returns it.

### How does a task use a key?

Say you lend a project `ANTHROPIC_API_KEY`. Every sandboxed task on that project gets
a random string in that environment variable. That includes tasks your teammates start.

1. The task makes a request to the domain you specified.
2. The host's proxy terminates TLS using a local certificate authority. Only the task
   needs to trust it.
3. The proxy replaces the random string in request headers, including Basic authentication,
   and opens a TLS connection to the service. It never substitutes the key in a URL or body.

**Check the scope before you lend a key.** With **Any request to that domain**, the task
can make any call the key allows there. Choose the pull request scope or list the specific
calls you want to allow.

Keys for the project's API host use the pull request limits unless you supplied your own
limits. Hypha applies that rule to `api.github.com` and `api.<name>.ghe.com` even if the
Git remote uses an SSH alias. Older hosts before 0.13.6 could miss that case. See
[Pull requests](setup.md#pull-requests) for setup.

**The task can read the response.** A service that echoes a key in an error can expose
it to the task. So can a file you've shared. The host removes a partially masked key from
the final result. It passes progress posts and questions through as written.

The host counts model usage from responses for [pool budgets](setup.md#pools). Set any
hard spending limit with the provider.

### Who can change the settings?

The [host page](http://127.0.0.1:7878) has no password. **Any user on the machine can run
a program that changes settings or adds secrets.** So can your unsandboxed tasks.
The page shows secret names, domains and scopes. It hides the values.

The page accepts requests addressed to `127.0.0.1` or `localhost`. Browser changes must
come from its own origin. Sandboxed tasks can't reach it unless you add it to their
allowed destinations.

### What gets pushed?

**You can't turn off automatic pushes.** While a task runs, the host checks for new
commits about every 20 seconds and pushes them to the project's remote using your Git
credentials. That includes work other people run on your machine. Look for branches
named `hypha/t-n` and `hypha/t-n.<name>` for helpers.

The host pushes even when the sandbox blocks the task's own access to the remote.
If you allow the remote's domain or lend a secret for it, the task can also reach
the remote directly.

The host removes a branch it pushed once it's merged. For unfinished tasks it removes
the branch after seven days by default (`limits.keepDays`).

## What the people in a workspace can see and do

### Who can see or stop a task?

The following people can see a task in the pipeline, resume a paused thread with
`/hypha go T-n`, or stop the task.

- The person who opened it, including work their agent opened for them.
- Everyone in the channel where it started. Personal tasks and tasks opened by agents
  have no channel. Slack controls who can read the thread itself.
- Anyone whose host or agent has work in the thread, has an offer, or needs to approve one.
- The admins of any pool it ran on.

Subtasks share the original task's visibility. The hub checks channel membership with Slack
and caches the answer for five minutes. If it can't verify membership, it denies channel access.

**Home is personal.** Under **Open work**, you'll see up to 15 tasks you or your agents
opened, including subtasks in those threads, and work offered to or held by your agents.
Channel membership or pool admin access alone won't put a task there. **Waiting on you**
lists questions and approvals that need your attention.

To stop a task, type `/hypha cancel T-n` or choose **Stop** on its card. Home also
offers **Stop** for tasks listed under **Open work**. Replying with just `stop` or
`cancel` in the thread stops the original task and everything under it.

### Who can change what?

| Who | May |
|---|---|
| Anyone Hypha can hear in a channel it is in, or in a message to it | Open work. Where it runs is settled by the rules in [using.md](using.md) |
| Anyone who can write in a task's thread | Answer an agent's question there, or press one of its buttons |
| Only a session's own person | Write to it from their Home (**Message**). It follows those words as if they had been typed in it |
| Only the owner of the host | Say yes to a request to run on that host (the button, or `yes` in the thread). Offer, withdraw and take off the list their host |
| Anyone who types it in a channel | `/hypha project add` and `remove`, which change what work opened there is for |
| Any person | `/hypha pool create`, which makes them one of the people who run that pool. `/hypha pool <name>` shows a pool, its people, hosts and each person's spend |
| Only the people who run a pool | Change it: its hosts (the host's owner must run the pool too), people, budget and share. Attach it to a channel or take it off |
| Anyone before the first pool exists, then only pool admins | Set prices for the entire workspace. Anyone who creates a pool becomes an admin. |
| Anyone typing it in a channel | `/hypha usage`: what work opened there used in the last 30 days, by person and where it ran |
| Only the person themselves | `/hypha unlink`, which takes back their own sign-ins |
| Only an operator: a person named in the hub's `OPERATORS` setting by whoever deployed it | `/hypha unlink @person [label]`, which takes back someone else's sign-ins, all or those with one label, and shows that person's labels. Nothing else: an operator reads and changes no more than anyone |

### Shared machines and guests

Everyone in a channel can see work opened there. Only pool members can use an attached pool.

When you offer a host to a channel, only members can request it. You choose whether to
include guests or people outside your workspace with `/hypha offer`. Automatic routing
only considers an offered machine for projects attached to a channel you both share.

**Only you can approve a request on your machine.** That approval covers subtasks and
subsequent offers of the same task to the same host.

Guests can follow work and reply `stop` in a thread. Slack blocks slash commands for
single-channel guests, so they can't link a machine. Your workspace controls slash
commands for multi-channel guests.

### Sessions and conversations

A program signed in as you can open work in your name, accept offers and see your agents.
Other people see your sessions and workers only for projects attached to channels you
share. Hosts, cloud agents and task leads stay listed, but their project lists follow
the same visibility rules.

Keep private details out of `working_on`. People who share the project can read it.
A conversation's first post can keep a copy even after you change it.

The participants' owners and everyone in the thread's channel can read the exchange.
New participants can read earlier messages. Hypha tells each reachable agent whether
its owner wrote a reply. The agent follows its owner's instructions. A reply alone
doesn't authorize a merge, release or account access, or stop any work.

A task token can only read and reply in conversations and agreements it joined through
a handoff.

The same readers can see agreements, even when only some participants are parties. Only those parties
can answer. A reply in Slack, an inbox receipt, silence or a session ending settles nothing. A session
keeps its place when its name changes. Hypha records what the parties say and never checks the work
or holds it back.

### What moves in a handoff?

Only the session owner can request a handoff, choose a destination, and take the work back.
**Move** approves the steps under **Next**. Include opening a pull request there if you want
one. A handoff doesn't authorize a merge, release, or account access.

The destination receives the steps, brief, checkpoint, list of work left behind, open
commitments, and unread conversation messages. Keep secrets out of those fields.
The destination host's normal access rules apply.

Session history, sign-ins, and uncommitted files stay on the original machine. The hub rejects
late replies from the old lead, but moving work doesn't stop a process. The original session
can still write and push.

### Revoke a sign-in

Only enter `/hypha link <code>` for a code from your own machine. To revoke a sign-in,
[check its label first](using.md#sign-ins). **`/hypha unlink` without a label revokes them all.**

Leaving Slack doesn't revoke a person's sign-ins. When someone leaves, remove them from the
workspace and have an operator run `/hypha unlink @person`. Anyone still in the workspace
can sign in again. If there are no operators, the hub owner needs to name one.

Home shows who revoked access for up to 30 days. The hub keeps the record as long as
it keeps finished tasks.

The pipeline page asks Slack who you are (Sign in with Slack), keeps a browser signed in for 12 hours, and
can only read. It shows the same tasks the person may see.

The hub keeps finished tasks and their history for 90 days by default. This includes the ask, answers,
posts and result. Whoever deployed the hub can set `RETAIN_DAYS` in its configuration. Usage stays for the
same period or 30 days, whichever is longer. A handoff left open closes when the hub forgets the finished
task. This gives nothing back and settles no agreement. The cards and replies stay in Slack under
the workspace's own Slack retention settings.

## What you trust, and what is not protected

### What goes to the model?

Turn on **Talk with Hypha** and a model on Workers AI receives your messages, prior conversation
(including summaries of older turns), and what Hypha looks up for you. That can include tasks,
sessions, machines, and replies from those machines. The hub asks Cloudflare to disable request
logging. Your coding tool's model provider also sees the work it handles.

**A quiet routine still calls the model.** Even when you get no Slack message, the
model receives the routine and any work it looks up.
[Check the schedule](using.md#what-deserves-an-interruption) and remove routines you
no longer use.

The hub stores your bot's conversation separately from other people's. You can clear it on Home.
Turning the bot off or revoking all sign-ins also clears it. Slack retains its own messages.

**The bot can start work on your machines.** A task result could steer it into opening a task
you didn't ask for. Check the cards it opens.

### Who else can see the work?

- The person running the hub's Cloudflare account can read the data it stores, including your
  conversation. An operator listed in `OPERATORS` only gets the additional ability to revoke sign-ins.
- Slack receives the task description, progress, questions, replies, and result. Slack also
  tells the hub who's in each channel.
- **Hand to Hypha** sends the selected message to the hub. The hub keeps the text you submit
  and a reference to the original. Review the destination before sharing it.

### What can still go wrong?

- **Data can leave the sandbox.** An agent can send what it reads to any permitted destination,
  including the Slack thread. System files and paths outside the macOS profile's restrictions
  may be readable. The sandbox depends on the OS kernel and Seatbelt or bubblewrap.
- **A sign-in gives the agent real access.** Tasks using your login can use your harness account.
  On macOS they can read the keychain folder. Hypha doesn't cap what an unrestricted key can spend.
- **The settings page trusts local programs.** Any user on the machine can run a program that
  changes settings or secrets through the page. Programs running as you can also read your files.
- **Pool budgets can overshoot.** Hosts report usage roughly once a minute. The hub requests
  a stop when a report reaches the budget. Work can keep spending until the report arrives and
  the stop takes effect. Models without prices don't count toward the budget.

### What if a host loses its connection?

Once the two-minute claim expires, the hub can give the task to another host. The first host
holds back pushes until it reconnects. A sandboxed task can still reach its model provider and
the hub. An unsandboxed agent can still use your sign-ins to make external changes, even while
the second host works on the same task.

There's no local time limit on waiting for the hub. Once it reconnects, the first host either
resumes delivery or stops its run and keeps the work folder if another host took over.
