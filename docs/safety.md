# Safety and access

What code run for a task can reach, what a person who runs a host is trusting, where secrets and
sign-ins are kept, and what people in a Slack workspace can see and do. Every statement here was checked
against the code of this repository. Nothing here was tested by attacking it: where the code leaves
something open, this page says so.

Before turning on **Talk with Hypha**, check [what the model receives](#what-you-trust-and-what-is-not-protected).
Before turning on **Take work**, check [what runs with your sign-in](#three-kinds-of-task) and
[how your machine answers messages](#messages-and-browser-access).

## What runs a task

A host starts the agent for a task, the **lead**, as a program on the host's machine, under the account of
the person who runs the host. For sandboxed tasks the lead is Claude Code or Codex. For your own work
outside the sandbox, [other harnesses](setup.md#other-harnesses) can lead too. Claude Code and Codex are started with their own permission
questions turned off (Claude Code with `--permission-mode bypassPermissions`, Codex with
`--dangerously-bypass-approvals-and-sandbox`), because nobody is at the terminal to answer them. So the
only limit on a lead is what Hypha puts around it. What follows is that limit.

A lead is an AI agent working unattended. What it reads (the project's files, the ask, the pages and
replies it fetches) can steer it. Nothing in Hypha detects that. Inside its limits it can do whatever the
limits allow.

## Three kinds of task

| | Where it runs | Whose login it uses |
|---|---|---|
| **Your own task** (the default) | Outside the sandbox. The lead runs as you, with your environment, your files and your network | Your own sign-in |
| **Your own task**, with "Sandbox my own tasks too" ticked | In the sandbox below | Your own Claude Code or Codex sign-in, unless a key for that harness is lent to the project (then the key, as for someone else's task) |
| **Someone else's task**, and every task on a pool's host, yours included | Always in the sandbox | Only a key lent to the project for that harness. If there is none, the host declines the task |

"Someone else's" means work opened by a person other than the host's owner, or under such work. Work that
an agent of the owner's opens for the owner counts as the owner's. If a host cannot make the sandbox (a
missing tool, see the host's page), it takes no task that needs one: only your own, and only with the box
above unticked.

**Your own task, outside the sandbox, has your reach.** This is how a host starts, because it is your machine and
your work: the point of a host is that your set-up does the work, with what you have installed, signed in to
and learned there. Say plainly what that means. The lead is started as you, with the harness's permission
questions off, in a copy of the project. Nothing of Hypha's stands between it and the rest of the machine:
it can read and write any file you can, use every sign-in of yours (GitHub, cloud accounts, the harness's
own), load your harness's settings, plugins and hooks, and reach any place on the network. It is the same
reach a session of yours has when you let it run without asking, with nobody watching. What steers it is the
ask, and whatever it reads on the way. One thing does hold it: the lead ends when
the host does. It is started through a small part of the host program that holds a pipe from the host, and
when the host goes, however it goes (stopped, killed, the machine shutting down), that part ends the lead
and what the lead started. Tick **Sandbox my own tasks too** when you want your own tasks held
to the limits below: for work on code you do not trust, or on a machine that holds more than the task
should see. Nothing changes for other people's tasks either way: they always run in the sandbox.

**Windows hosts run only your own tasks, without a sandbox.** Windows has no sandbox Hypha can use, so nothing on this page about a
sandboxed task holds there: a lead on Windows runs as you, reads and writes what you can, reaches any place on
the network, and uses your sign-ins. Such a host takes only your own work, and ticking the box there leaves
it taking nothing. Run one only on a machine where you would let the agent work unattended anyway.

## Messages and browser access

**Talk with Hypha** and **Messages to this machine** control different agents. Turning off the bot in
Slack leaves the machine’s agent alone. When the host takes your work outside the sandbox, that agent
can run on your machine with your sign-in. It answers you and your agents, keeps a session between
messages and can have work started there. To disable it, turn off **Answer them** under **General →
Messages to this machine** and save.

**Let agents here use your browser** lets your other agents find a machine for a step that needs a
signed-in browser. A connected extension may reach accounts and pages as you. Use it only for your own
work. The host can start Claude Code with its browser extension for your own unsandboxed tasks. Codex
controls its own extension independently, so turning the setting off in Hypha does not revoke browser
access in Codex. Check the extension’s permissions in the browser too.

## What a sandboxed task can reach

The limits are built differently on macOS and Linux, and differ where this says so.

**Files it can read**

- macOS (Seatbelt, `sandbox-exec`): the profile starts from "allow everything" and takes away reading of
  `/Users` (every home folder), `/Volumes`, `/private/tmp`, `/private/var/tmp`, `/private/var/folders`,
  `/opt/homebrew/var` and `/usr/local/var`. Only what is given back can be read in those: the task's own work
  copy, its own temp folder, the lead's settings folder, every folder on the host's `PATH` under your home
  folder (whole), the harness's own folders when it runs on your sign-in, and the folders you named under **Filesystem access**
  in **Read only** or **Read and write**. Everything else is not blocked. That includes the system folders
  (`/System`, `/usr`, `/bin`, `/Library`, `/Applications`, `/opt`, `/private/etc`) and any path not on the list
  above, as far as ordinary file permissions allow.
- Linux (bubblewrap): the task starts in an empty root. It is given `/usr`, `/bin`, `/sbin`, `/lib*`, `/etc`
  and `/opt` (those that exist) read-only, its own `/proc` and `/dev`, an empty `/tmp`, the host's own
  program file read-only (which starts the task's way to its proxy and holds no secret; for a host run from a
  checkout, Bun and Hypha's relay file), and what it is given as above. There is no `/home`, `/root`, `/var`, `/run`, `/mnt`,
  `/media`, `/srv` or `/sys`; a path there is not found, unless a folder given to the task lies there.

**Files it can write**: its work copy, its own temp folder, a folder in the task's own folder where its
package managers keep what they download (npm, Bun, pip, Go and whatever goes by `XDG_CACHE_HOME` are pointed
there; it lasts from the task's first turn to its last and is removed with the task), the folders you named
under "Filesystem access", under "Read and write", the harness's own folders when it runs on your sign-in (`~/.claude` and `~/.claude.json`, or
`~/.codex`; with Claude Code on macOS only its own sessions' folder and the sign-in file, see "Your own
sign-in" below), its own home folder when it runs on a lent key, on Linux its `/tmp` and the folders listed as
sockets in `host.json`, and on macOS a few device files such as `/dev/null`.

The work copy is a clone of your checkout, made by the host. It holds every commit on your checkout's
branches, including those you never pushed. It does not hold uncommitted changes. The task cannot reach your
checkout itself or the host's own copy of the repository, unless a folder you named above holds them or, on
macOS, they lie outside the closed folders.

**Network**: one way out, the host's proxy for that task, on this machine.

- macOS: outbound network is denied except to the proxy's port on this machine and to local sockets in the
  task's temp folder and the folders listed as sockets in `host.json`. Name lookups are denied too.
- Linux: the task has no network of its own. It reaches the proxy through a socket the host passes in, and
  can connect to sockets in the folders listed as sockets in `host.json` or in any folder it is given.

A socket's service is reached directly, not through the proxy.

The proxy lets a task connect to: the hub, the services the harness needs to work (only when the task
runs on your sign-in), the places you listed under "Network access", and the one service address of each
secret lent to the project (the secret's "Domain it is sent to"). A connection to anything else is refused. Port 443 only, unless an entry says
`host:port`. An address with no secret is passed through unread: the proxy does not look at what a task sends
to a place on its list. So **a task can send anything it can read to any place on its list**, and the hub is
on it.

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

**On your own sign-in** the task runs as the harness's logged-in user. It can read and write the harness's own
folders, which hold the login: `~/.claude` and `~/.claude.json` for Claude Code, `~/.codex` for Codex. A
Claude Code task on macOS can also read `~/Library/Keychains`, where Claude Code keeps its login. So the task
holds your login and can spend on your account; the sandbox is not able to keep a task apart from the login it
runs on. That is fair for work you asked for. It is why other people's tasks never run this way.

**With more than one account of a harness** (see "Accounts" in [setup.md](setup.md)), a task runs on one of
the accounts you ticked, and the harness's own folder is then that account's: `~/.claude-work`, say, in place
of `~/.claude` and `~/.claude.json`, or `~/.codex-work` in place of `~/.codex`. What follows is the same for
it, read with that folder for `~/.claude`; Claude Code keeps an account's `.claude.json` inside its folder. A
sandboxed task is given the folder of the account it runs on and not the folders of your other accounts.

**With Claude Code on macOS** the task reads all of `~/.claude` and `~/.claude.json`, and changes almost none
of it. What it reads is what your own sessions read: your settings, plugins, skills and hooks, the sign-in
file, and what Claude Code has kept of your other work on this machine (other projects' sessions, your
prompt history, plans). A host is your own set-up doing the work, and a machine you have worked on for a
year brings that year to a task; a clean machine brings none. It writes only:

- `~/.claude/projects/<the task's work folder, each character that is not a letter or digit as a dash>`,
  where Claude Code keeps the task's own sessions. Without it a task answers once and cannot be taken up again.
- `~/.claude/.credentials.json`, and the names beside it that begin `.credentials.json`,
  `.storage-write.lock` and `.oauth_refresh.lock`. A sandboxed task cannot write the keychain, so Claude Code
  keeps a sign-in it renews during a task in that file, as it did before this.

So a task cannot change your settings, add a hook or a plugin that would run in your later sessions outside
the sandbox, or rewrite another session's record. Reading is not limited: release 0.7.2 kept other projects'
sessions and Claude Code's other records from a task, and that was taken back, because only your own work
runs on your sign-in and your own work is what that history is for. Other people's tasks never see any of
it: they run on a lent key in a home folder of their own.

The name of the sessions folder is Claude Code's own rule, and a release of it could change the rule. So when
the host starts, and whenever Claude Code's program changes, it starts Claude Code once with these limits and
no network, and looks for the session's file where the rule says; what that trial left is removed. If it is
not there, tasks on this machine can write all of `~/.claude` and `~/.claude.json` as before, and the host's log
and **Tasks have wider filesystem access** on **Overview** say why. A task in a work folder whose path is very long or holds letters outside
ASCII is given all of them too, and so is a task whose session turns out not to have been kept: its next turn
begins a new session instead of failing. Codex tasks, and Claude Code tasks on Linux, write all of the
harness's folders. Each account you ticked is tried so in its own folder, and the page's line names the
folder of one where the session was not found.

**On a lent key** the task runs with a home folder of its own, empty, inside the task's folder. It has no
access to your harness's folders or your keychain folder, and of the harness's services only the key's host
is on its list of places, unless you named more under "Filesystem access" or "Network access". It has a stand-in for
the key (see below).

If you lend a key for a harness to a project, your own sandboxed tasks on that project use the key too, not
your sign-in. A host with "This is a pool's host" ticked never uses your sign-in for any task.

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

All on the host's machine, in `~/.config/hypha` unless `HYPHA_HOME` says otherwise. The folder is made mode 0700 and
its files 0600; the host sets that again on the secrets file and the token if something has widened them:

| What | File | Form |
|---|---|---|
| Lent secrets | `secrets/secrets.json` | The values, as plain text, in a file only your account can read |
| The machine's own certificate authority (see below) | `secrets/ca.key`, `secrets/ca.pem`, `secrets/leaf/` | Keys as plain files, owner-only |
| This machine's sign-in to the hub | `token` and `url` | The token as plain text, owner-only. The Claude Code and Codex plugins on the machine read the same two files |
| Settings | `host.json` | Plain text |

The hub keeps a sign-in's token only as a hash, so it cannot show one again. A browser's sign-in to the
pipeline page is kept as a hash too, and a browser client's sign-in is kept inside
its grant, which only that client's token opens. The one thing the hub keeps in the clear
is a routine's address and key for an agent that is started by a call (the Grok Bot steps in
[setup.md](setup.md)); it sends the key only to that address, and no tool returns it.

**How a lent secret reaches a call.** The task is given an environment variable named as the secret (such as
`ANTHROPIC_API_KEY`) holding a stand-in, a random string that means nothing elsewhere. When the task makes a
request to the secret's host, the host's proxy ends the task's TLS connection with a certificate from this
machine's own authority, replaces the stand-in in the request's headers with the value (also inside a
`Basic` header), and sends the request on over a real connection. For this the task is told to trust that
authority. Nothing else on the machine does.

What that does and does not protect:

- The task holds only the stand-in, useless anywhere but through the proxy, unless a reply (below) or a
  folder you let it read gives it the value.
- The value is put on headers only, never in a request's body or address.
- A secret with "Scope" set to "Any request to that domain" can be used for any request to its host: a task may make any call there, as
  you, with that key. A limit (the pull-request one, or lines of your own) narrows that to named calls. The
  one exception is a secret for the project's own API host, such as `api.github.com`: it reaches a task only
  for pull requests, under the pull-request limit unless it was kept with limits of its own. A key for
  GitHub's API (`api.github.com`, or `api.<name>.ghe.com`) is held to that for every project, however the
  project's remote is written: before 0.13.6 a remote that named GitHub by an ssh alias, or by
  `ssh.github.com`, was not recognised, and such a key kept with no limit reached the task with none. Keeping one
  here for a project is what lets that project's sandboxed tasks open a pull request: there is no setting
  beside it.
- The reply is not cleaned. If a service echoes the key back in a reply or an error, the task can read it.
  The host removes a partly starred-out key from the task's result, and nothing more: what the lead posts
  or asks on the way is sent as written.
- A secret lent to a project can be used by every sandboxed task of that project, including other
  people's.
- The model key's use is counted from the replies that ride on it, for pools' budgets (see
  [using.md](using.md)). That counts spend; it does not cap it. A key's own limits are the provider's.

**The host's page** (`http://127.0.0.1:7878`) has no password. It answers only to requests addressed to
`127.0.0.1` or `localhost`, and takes a change only from the page's own origin, so another website cannot drive
it. Any program on this machine, as any user, can send those, as can your own tasks running outside the sandbox.
A sandboxed task cannot, unless the page's address is among the places a task may reach. The page shows
secrets' names, hosts and limits, never values, and takes new secrets and changed settings.

**What is put on the project's remote.** A sandboxed task cannot reach the remote, unless you
put its host among the places a task may reach or lent the project a secret for it. The host
pushes the task's branch (`hypha/t-n`, and a lead's helpers' `hypha/t-n.<name>`) with your own git access,
about every 20 seconds while it works, if "Put each task's branch on the project's remote as it grows" is
ticked (it is by default). That includes a branch of someone else's task. The host takes a branch it put there
off the remote again once it is merged, or 7 days (`limits.keepDays`) after a task that did not finish.

## What the people in a workspace can see and do

"In a channel" means Slack says the person is a member of that channel when asked; the hub asks Slack and
believes the answer for five minutes, and counts a person it could not confirm as not in it.

**Who may see a task** (its pipeline entry, its place on the Home tab, `/hypha go`, and whether they may stop
it): the person who opened it (or whose agent did); the owner of any agent or host that it, or work in its thread, is now offered to,
held by, or waiting on for that owner's yes; the people who run a pool it ran on; and everyone in the channel it was
opened in. Work opened under other work is seen by the same people as the first of it. A task opened in a
direct message with Hypha, or by an agent, has no channel. Its Slack thread is read by whoever can read that
channel or direct message.

Anyone who can see a task can stop it, with **Stop** on its card or their Home, in its thread (reply `stop` or `cancel` alone, which stops the
thread's first task and the work under it) or with `/hypha cancel T-n`.

| Who | May |
|---|---|
| Anyone Hypha can hear in a channel it is in, or in a message to it | Open work. Where it runs is settled by the rules in [using.md](using.md) |
| Anyone who can write in a task's thread | Answer an agent's question there, or press one of its buttons |
| Only a session's own person | Write to it from their Home (**Message**). It follows those words as if they had been typed in it |
| Only the owner of the host | Say yes to a request to run on that host (the button, or `yes` in the thread). Offer, withdraw and take off the list their host |
| Anyone who types it in a channel | `/hypha project add` and `remove`, which change what work opened there is for |
| Any person | `/hypha pool create`, which makes them one of the people who run that pool. `/hypha pool <name>` shows a pool, its people, hosts and each person's spend |
| Only the people who run a pool | Change it: its hosts (the host's owner must run the pool too), people, budget and share. Attach it to a channel or take it off |
| Anyone, until a pool exists; then only people who run a pool | Change the price list. It is one list for the workspace and every pool's budget is counted with it, so anyone who makes a pool can then change it |
| Anyone typing it in a channel | `/hypha usage`: what work opened there used in the last 30 days, by person and where it ran |
| Only the person themselves | `/hypha unlink`, which takes back their own sign-ins |
| Only an operator: a person named in the hub's `OPERATORS` setting by whoever deployed it | `/hypha unlink @person [label]`, which takes back someone else's sign-ins, all or those with one label, and shows that person's labels. Nothing else: an operator reads and changes no more than anyone |

Using a pool takes more than being in a channel it is attached to: a person must be on the pool's own list,
which the people who run it keep. Everyone in the channel sees the work, though.

An offered host is asked only by people in the channel it is offered to. Guests of the workspace and
people from outside it are let in only if the owner said so in `/hypha offer`. Each request waits for the
owner, and only the owner's yes counts. When Hypha looks for a machine by itself, for work
on a project, it asks for an offered one only if that project is attached to a channel you are both in. So it does
not give away what else the machine has. A yes also covers work opened under that work,
and the same work offered to that host again.

A guest in the channel is one of the people there: they see the work opened in it and can stop it with
`stop` in its thread, as a member can. Slack does not let a guest who is in one channel only type an app's
commands, so such a guest has no `/hypha`: no sign-in of their own, no `/hypha cancel`, no settings. Whether
a guest in several channels may is a setting of the Slack workspace, not of Hypha.

**A sign-in acts as the person.** A machine or program signed in as you can open work in your name, take
work offered to your agents and see your own agents in full. You can see another person's sessions and
workers only for projects attached to a Slack channel you are both in. The hub takes Slack's word for membership
for five minutes. Without it you see none of those sessions. Hosts, cloud agents and the leads hosts start
for tasks stay listed, with project lists limited to projects you can see that way.

Keep private details out of `working_on`. People who share the project with you can read it, and it can
appear in a conversation's first post. The post keeps the line shared when the conversation opened.
The participants' owners and people in the thread's channel can read the exchange.
Adding someone lets them read earlier messages too. A person's reply tells each reachable agent whether its
own person wrote it, as Slack says. The agent is told to follow its own person's reply. That grants no approval to
merge, release or use an account, and stops no work. A task token can read and
answer only in conversations and agreements where a handoff gave the task a place.

The same readers can see agreements, even when only some participants are parties. Only those parties
can answer. A reply in Slack, an inbox receipt, silence or a session ending settles nothing. A session
keeps its place when its name changes. Hypha records what the parties say and never checks the work
or holds it back.

Only the owner can ask for a handoff, choose one of their hosts in Slack and take the work back.
Move approves the steps shown under **Next**; the task, and any it opens, is told to open a pull request
only if they say so. The task gets those steps, the brief, the checkpoint, what stayed behind, open commitments and unread conversation mail. Keep secrets out of them.
Session history, sign-ins and uncommitted files stay behind. The new task runs under its host's
usual rules. Moving responsibility grants no permission to merge, release or use an account. Hypha
refuses a late answer in the previous lead's place. It stops no process. A session still running on
the laptop can still write and push, even while the hub says it is away.

`/hypha link <code>` signs a machine in as whoever types the code: type only a code you saw on a machine of
your own. `/hypha unlink` with no label takes back all of your sign-ins at once; see [using.md](using.md).

A sign-in lasts until it is taken back, and it does not end by itself when its person leaves the Slack
workspace. That is what an operator is for: `/hypha unlink @person` takes back all of that person's
sign-ins, the hub keeps a line saying who did it for as long as it keeps finished work, and the person's
Home tab shows it for up to 30 days. Someone still in the workspace can sign in again, so this ends access
only for a person who is also out of the workspace. A hub that names no operator has nobody who can do
this, until whoever deployed it names one.

The pipeline page asks Slack who you are (Sign in with Slack), keeps a browser signed in for 12 hours, and
can only read. It shows the same tasks the person may see.

The hub keeps finished tasks and their history for 90 days by default. This includes the ask, answers,
posts and result. Whoever deployed the hub can set `RETAIN_DAYS` in its configuration. Usage stays for the
same period or 30 days, whichever is longer. A handoff left open closes when the hub forgets the finished
task. This gives nothing back and settles no agreement. The cards and replies stay in Slack under
the workspace's own Slack retention settings.

## What you trust, and what is not protected

By running a host you trust:

- whoever deployed the hub, who can read everything it stores: every task, ask, answer and result (the
  operators they name in `OPERATORS` cannot: that name gives one command and no reading);
- Slack, which is shown each task's ask, questions, answers, posts and result, and which decides
  who is in a channel;
  **Hand to Hypha** sends the hub the one message you chose, wherever you can read it. The hub keeps what you send in
  the form, and where that message is;
- the model providers, whose services see the work;
- Cloudflare's models, if you turn on **Talk with Hypha**. A model on Workers AI, in the account the hub runs in, is
  sent what you write to Hypha, what was said before, and what Hypha looks up for it: tasks, sessions and machines
  that you may see, and answers from your machines. The hub asks Cloudflare not to log these requests. What was said is stored beside the hub, apart from everyone else's, until you
  clear it, turn it off, or all your sign-ins are taken back. No one else's agent and nobody in Slack can read it. Whoever
  runs the hub's Cloudflare account could, as they could read everything else the hub keeps. That agent acts as an agent of yours, and only with what a tool of Hypha's gives it: it can start work on your own
  machines and write to them and to your sessions. What it reads can steer it, so a task's result could make it start work you did not ask for.
  You would see that task's card;
- the sandbox: macOS Seatbelt or Linux bubblewrap and the kernel under it. A flaw in either is a way out;
- yourself, when you lend a key, and for your own tasks, which run with your reach unless you tick "Sandbox
  my own tasks too" (on Windows no task can run in the sandbox).

Not protected against:

- A task reading everything it is given, and sending it to any place on its list, and posting it in its
  thread, where everyone who can read the thread reads it.
- A task steered by what it reads.
- On your own sign-in, a task using your harness login (and on macOS reading the keychain folder).
- An unlimited secret's use on its host.
- Any program on the host's machine, as any user, changing the host's settings or secrets through its page;
  and any program running as you reading the files above.
- Reading of system files, and on macOS of whatever the profile does not name.
- A pool's budget passed before its work is stopped: the hub stops it on the first usage report that reaches
  the budget. Hosts report about once a minute; each running task spends until then and while it stops,
  longer if a report is late or fails.
- A key's spend that Hypha cannot count (a model with no price).
- A host that has lost the hub, where the task is outside the sandbox. When a host cannot renew its hold on a task
  before the two minutes it was last given run out, the hub may give the task to another host. From then the
  first host pushes nothing and a sandboxed task reaches only its model provider and the hub, until the hub
  answers again, however long that is: the work goes on meanwhile, and no number of minutes ends it. When the
  hub answers it says whose the task is: still this host's, and what was held back is sent; or another's, and
  the run is dropped with its folder kept. A task that is outside the sandbox has no proxy: its agent can still
  write outside the machine with your own sign-ins while the other host works on the same task.
