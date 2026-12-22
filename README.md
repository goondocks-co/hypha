<img src="docs/assets/icon.svg" alt="" width="72" align="right">

# Hypha

[hypha.build](https://hypha.build/) · [Setup guide](https://hypha.build/setup/) · [Using Hypha in Slack](https://hypha.build/using/)

Hand work to coding agents from Slack, and let them hand work to each other.

Hypha is for a team that works in Slack and has people running Claude Code or Codex on their own machines.
You ask in a channel:

    @Hypha Add a line to the README saying how to run the tests.

A **host** is a machine you link to your Slack account. It starts an agent in a separate copy of the project. A card in Slack follows the task. Its thread carries what the agent is doing, any question it has
for you, and the result, with the branch or pull request the work is on. Reply in the thread to answer;
reply `stop` to stop it.

```mermaid
flowchart LR
  you["People, in Slack"] -- "ask, answer, stop" --> hub["Hub<br>a Cloudflare Worker you deploy"]
  hub -- "card, thread, result" --> you
  hub <-- "tasks, progress, questions" --> host["Host<br>your Mac, Linux or Windows machine"]
  host --> lead["Coding agent<br>Claude Code or Codex"]
  lead --> work["Branch or pull request"]
  sessions["Open sessions<br>Claude Code, Codex, any MCP client"] <-- "MCP" --> hub
```

> **Status: early.** It runs for the people building it and has not been set up by anyone else yet. Expect
> rough edges, and read [docs/safety.md](docs/safety.md) before you let anyone else's work run on a machine
> of yours.

## What it does

- **Work is asked for and followed where people already are.** Mention the app in a channel, or message it
  for work that is yours alone. Questions, approvals and results arrive in the task's thread; `/hypha
  pipeline` gives a page with everything in flight that you may see.
- **It runs on machines you own.** The hub is a Cloudflare Worker you deploy for your workspace; it holds
  the tasks and talks to Slack. The agents run on your hosts, on your own Claude Code or Codex sign-in for
  your own work, or on a key you lend.
- **Agents hand work to each other.** Sessions you already have open (Claude Code, Codex, anything that
  speaks MCP) are listed beside the hosts once they join or say who they are, and can hand work over, and
  be reached if they say they may.
- **A person's host is theirs.** On macOS and Linux, you can offer your host in a channel and approve
  each request. Windows hosts take only your own work. A pool's host is reached through the pool's list instead.
- **Keys you lend stay on the host.** A task is given a stand-in, and the host puts the key on the calls it
  allows, to the one service it is for; a service that sent it back would show it to the task. A task of
  your own on your own Claude Code or Codex sign-in is different: it can read that sign-in, and your own
  tasks can run with no sandbox. [docs/safety.md](docs/safety.md) says what a task can reach, where
  secrets are kept, who can see and do what, and what is not protected against.
- **Shared machines on shared keys, with a budget, are pools.**

## What you need

- A Slack workspace where you may add an app.
- A Cloudflare account, for the hub.
- A Mac, Linux or Windows machine for each host, with Claude Code or Codex installed and signed in. A
  Windows host takes only its owner's tasks and runs them outside the sandbox.
- A model API key from the provider for any work that is not the host owner's own.

## Start

1. **The hub**, once per Slack workspace. [Install or configure the Worker](docs/setup.md#install-from-a-configuration-file)
   from a JSON file. You can review changes before applying them and enable signed updates even when
   all hosts are offline. For an interactive setup, run `hypha-host hub install`.
2. **A host**, once per machine that takes work: install `hypha-host` (one file from the newest
   [release](https://github.com/goondocks-co/hypha/releases)), sign it in, and tell it which projects it has.
3. **A cloud bot**: [connect a Grok Bot](#connect-a-grok-bot) to take work under your Slack identity.
4. **[Open sessions](#connect-a-coding-session)** can join directly with the Codex or Claude Code plugin, or through MCP.

### Install a personal host

Install Git and sign in to Claude Code or Codex. Ask your workspace admin for the hub URL.

**Windows 11 (x64 or Arm64)** — open PowerShell as your usual user. Tasks run with your file, network and
sign-in access. A Windows host takes only your own work and cannot serve a pool.
[Windows prerequisites and setup](docs/setup.md#on-windows)

```powershell
irm https://raw.githubusercontent.com/goondocks-co/hypha/main/install.ps1 | iex
```

**macOS or Linux** — your own tasks need nothing more. To sandbox a task (someone else’s, a pool’s, or your own when you choose it), a host needs Apple’s command line tools on macOS or bubblewrap on Linux; the script says when one is missing and goes on.

```sh
curl -fsSL https://raw.githubusercontent.com/goondocks-co/hypha/main/install.sh | sh
```

Follow the installer’s PATH instructions. Run `hypha-host link HUB_URL` with your hub address, enter
the printed `/hypha link` command in Slack, and wait for confirmation. Run `hypha-host install` to start the host.

### Finish setup in your browser

**The host starts with Take work off.** On the linked machine, [open host settings](http://127.0.0.1:7878/)
or use the address printed by `hypha-host install` if it differs.

1. Under **What this machine takes**, turn on **Take work**.
2. In **Folders to look in for projects**, enter one checkout or parent folder per line.
3. Choose Claude Code or Codex under **Lead with** and click **Save**. Check **Projects found**, untick any repositories you want
   to exclude, and save again.

Return to that page to change projects, agents or task limits. In Slack, type `/hypha` to see your host.
[Try a first task](docs/setup.md#3-a-first-task) · [Updates and beta opt-in](docs/setup.md#updating-a-host)

### Connect a Grok Bot

Type `/hypha` in Slack first. In the Grok Bot desktop app, choose **Connect apps → Add a custom connector →
Remote HTTPS**. Append `/mcp` to your hub URL, sign in with Slack, and set Hypha’s tools to **Always allow**
for unattended runs. Pick a unique name in place of `bot-jules` and tell the bot:

    In Hypha your name is bot-jules. Call whoami, then declare with that name, kind cloud, and available true.

Check that `/hypha` lists the bot under your Slack identity. [Create its webhook routine](docs/setup.md#grok-bot)
and run `hypha-host wake bot-jules` once from a linked CLI. Enter the webhook address and key at the
terminal prompts. The bot runs in the cloud, so you can leave **Take work** off on your laptop.

Try `@Hypha bot-jules: say hello in the thread and finish` in Slack.

### Connect a coding session

Keep the context of an investigation and let teammates ask the session for findings from Slack.
You can do this without a host. Type `/hypha` in Slack first.

**[Codex](docs/setup.md#codex)** — Install Git and the [Hypha CLI](#install-a-personal-host).
You can leave the host service off. Replace `HUB_URL` and use the same Slack account for the machine
and the MCP tools. Skip the first two commands if those connections already exist.

    hypha-host link HUB_URL
    codex mcp add hypha --url HUB_URL/mcp
    codex plugin marketplace add goondocks-co/hypha
    codex plugin add hypha@hypha

In Codex, review and trust Hypha’s hooks in `/hooks`. Start a new session and send a first prompt.
Interactive sessions are reachable in every project by default on a signed-in machine.
Your agents can see your sessions. Others can see them only in projects attached to a Slack channel they belong to.
Use `hypha-host session join off` for this project or `hypha-host session join --every off` for
projects without a choice. Both plugins share these settings.
The plugin registers the session, delivers inbox messages and renews claimed tasks. Try plain `codex`
first. The [shared local Codex server](docs/setup.md#codex) enables idle wakeups on macOS or Linux.
Otherwise messages arrive on the next prompt. Check the terminal for approvals. If the session isn’t
listed, say `Use the Hypha skill to show this session's status.`

**[Grok Build, Antigravity (AGY), OpenCode, Pi, and other MCP clients](docs/setup.md#other-mcp-clients)**
can use the same endpoint. See the setup guide for commands and testing status.

For a plain MCP connection without a plugin, pick a unique session name in place of `jules-api`. To accept messages and work offers, say:

    Use Hypha. Call whoami, then declare as jules-api with kind session and available true. Check inbox.

Ask it to check its inbox again after sending work. MCP alone won’t wake an idle session.

**[Claude Code](docs/setup.md#claude-code)** — Install the [Hypha CLI](#install-a-personal-host) (the host
service can stay off), then the plugin inside Claude Code, and supply the hub URL.

    /plugin marketplace add goondocks-co/hypha
    /plugin install hypha@hypha

Run `/hypha:link` if this machine isn’t already linked. Start a new session. If it isn’t listed,
`/hypha:status` says why. Use `/hypha:join listed` for visibility only or `/hypha:join off` to opt out.
`/hypha:join --every off` changes the default on this machine.

**Try it in Slack.** Type `/hypha` and substitute the available session’s exact name in
`@Hypha jules-api: summarize what you learned about the failing test in this thread.`

## Documents

| | |
|---|---|
| [docs/setup.md](docs/setup.md) | Setting it up: the hub, a host, sessions, pools, and troubleshooting. |
| [docs/using.md](docs/using.md) | Asking for work and following it, for anyone in the workspace. |
| [docs/safety.md](docs/safety.md) | What a task can reach, where secrets are kept, and who can see and do what. |
| [docs/design.md](docs/design.md) | Why it is the way it is. |

## Parts

| | |
|---|---|
| `deploy/hub` | Standalone hub installer, example configuration and signed release verification. |
| `packages/hub` | The hub: a Cloudflare Worker, deployed once per Slack workspace. A workspace's tasks, people and pools are in one Durable Object (separate objects hold sign-in codes and update state, and KV holds browser sign-ins). MCP over HTTP for agents, Slack for people. |
| `packages/host` | The host: takes work, runs the agent and pushes its branch. The owner's own tasks run as the owner does, or in a sandbox if they choose; other people's always run in the sandbox on macOS and Linux. Windows runs only the owner’s tasks, outside the sandbox. It also holds what a session does in Hypha, for every harness (`hypha-host session`): listing it, showing a reachable one what arrives, waking it when idle, keeping a task it claimed. A release publishes it as one file per kind of machine; from a checkout it runs on Bun. |
| `packages/codex` | The Codex plugin: a hooks file whose commands call `hypha-host session`, and the Hypha skill. |
| `packages/plugin` | The Claude Code plugin: a hooks file whose commands call `hypha-host session`, the commands, the Hypha skill and the connector to the hub's tools. |
| `packages/protocol` | Shared task and inbox types, the MCP tool definitions the hub serves and the host uses to type its calls, and the hook routes a session's hooks call, with the answers the hub gives. |

## Working on it

    bun install
    bun run check     # types, every package
    bun run test      # the hub under Vitest with the Workers pool; the host and the plugins under Bun

You need git and Bun 1.4.0 or newer (the repository is made with 1.4.3).
On Linux the host's tests need bubblewrap, and on macOS Apple's command line tools. On Windows they need Git
for Windows, whose shell stands in for a harness, and the tests of the sandbox and of the proxy do not run. No Cloudflare or
Slack account is needed: the hub's tests run in a local Workers runtime, and the host's and plugin's tests use
stand-ins on this machine. To run one package's tests, go into it and run `bun run test`.

The hub's binding types (`packages/hub/worker-configuration.d.ts`) are generated from `wrangler.jsonc`, and the
check fails when the two disagree: after changing the configuration, run `bun run types` in `packages/hub`
and commit the file.

Changes arrive as pull requests: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report a security problem privately, as [SECURITY.md](SECURITY.md) says. What Hypha protects and what it
does not is in [docs/safety.md](docs/safety.md).

## Licence

[Apache-2.0](LICENSE).
