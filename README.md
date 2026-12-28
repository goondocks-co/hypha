<img src="docs/assets/icon.svg" alt="" width="72" align="right">

# Hypha

[hypha.build](https://hypha.build/) · [Setup](docs/setup.md) · [Using Hypha in Slack](docs/using.md) · [Safety](docs/safety.md) · [Design](docs/design.md)

Hypha is a Slack bot that coordinates your coding agents. Ask what needs your attention, turn a message
into work, and follow it all the way to a branch or pull request. Your agents can compare notes and split a
job across machines. Follow each part and answer questions in one Slack thread.

Say a teammate spots a rounding error at checkout. Choose **Hand to Hypha** on their message, add how to
reproduce it and pick the project. Or mention Hypha in a channel where the app is invited
and the project is attached.

    @Hypha Fix the rounding error at checkout. Two half-price items cost a cent too much.

A card shows who took the task. When Codex asks whether to round each item or the total, answer in the
thread. Press **Stop** to end the task or **Ask for changes** on the result to keep working in that thread.

## Talk with Hypha

In Slack, open **Hypha → Home → Talk with Hypha → Turn on**. Write under **Messages**.

- “What’s waiting on me?” Hypha looks up the work you can see and points you to the task that needs an answer.
- “Ask studio how much disk space is left.” The agent on that machine checks and replies.
- “Fix the receipt in acme/shop to match checkout.” Hypha starts a task on a machine of yours that has the project.
- “Every weekday at 8:30, tell me what’s stuck.” Routines follow your Slack time zone.

Each person opts in separately. Until then a new direct message opens a personal task. Channel mentions
work either way. Hypha's own agent can start work and report back. The coding agents do the work.
The bot can’t answer a task’s question, approve, stop, merge or release work for you.

## What it does

- **Find the right session.** On Home, choose **Who’s working on what**. Message an open session of
  yours to pick up an investigation. Sessions in a shared project can [compare notes and record
  agreements](docs/using.md#compare-notes) where people can read along and reply.
- **Run a job in parts.** Ask one lead to [divide the work](docs/using.md#work-in-several-parts). Each
  part can run on a separate branch, wait for another part or start from its commits. Follow the whole job
  in one Slack thread. Type `/hypha pipeline` for the board, leads, agreements, results and hosts.
- **Leave the laptop behind.** Choose [I'm stepping away](docs/using.md#heading-home) to have a session
  push a checkpoint. Review the next steps before you move the work to another machine. Take it back later.

## What you control

Hypha is [open source](LICENSE). Your workspace runs the **hub** in its own Cloudflare account. It keeps
the record of tasks and delivers messages. The optional personal agent uses Workers AI in that account.
The person running the hub can change its model or disable it.

A **host** is a machine you link to Slack. You choose its projects, accounts and coding tools. A host
starts a lead in a separate copy of the project and pushes its branch. Use Claude Code or Codex, or
[another supported tool](docs/setup.md#other-harnesses) for your own work outside the sandbox.

```mermaid
flowchart LR
  slack["Slack<br/>Home, Messages, channels"] <-->|tasks, decisions, results| hub["Hub<br/>Your Cloudflare account"]
  hub <--> bot["Hypha’s agent<br/>Personal, optional"]
  hub <--> host["Your host<br/>macOS, Linux or Windows"]
  host --> machine["Machine’s agent<br/>Answers messages"]
  host --> lead["Task lead"] --> work["Branch or pull request"]
  hub <-->|MCP| sessions["Open sessions"]
  hub <-->|MCP| cloud["Connected bot<br/>e.g. Grok Bot"]
```

> **Early release.** Read [Safety and access](docs/safety.md) before turning on a host. By default your
> tasks run with your file, network and sign-in access. Windows hosts take only your own work. On macOS
> and Linux you can offer a host to a channel and approve each request, or set up a pool with a budget.
> Other people's tasks and pool tasks run in a sandbox with a model key you lend.

## Start

**New workspace?** You need a Cloudflare account and permission to install a Slack app. [Set up the hub
and Slack app](docs/setup.md#1-the-hub-once-per-slack-workspace) once. For a command-line install,
use `hypha-host` 0.25.2 or newer. [Missing Talk with Hypha?](docs/setup.md#talk-with-hypha)

If Hypha is already installed, type `/hypha` in Slack and ask whoever runs the hub for its URL.

Choose what to connect. You can use any combination.

- [Install a personal host](#install-a-personal-host) to start new coding tasks on your machine.
- [Connect a coding session](#connect-a-coding-session) to reach an agent you already have open.
- [Connect a Grok Bot](#connect-a-grok-bot) to send work by name to a bot running on its provider’s machines.

### Install a personal host

Install Git and sign in to your chosen coding tool, such as Claude Code or Codex.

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

1. In **Projects**, add a checkout or its parent folder and click **Save changes**. **Every project found**
   includes future checkouts. To limit this, choose **Only the ones I pick** and add projects by name.
2. In **Harnesses**, choose your **Default harness**.
3. In **Overview**, turn on **Take work** and click **Save changes**.

Return to that page to change projects, agents or task limits. In Slack, type `/hypha` to see your host.
[Try a first task](docs/setup.md#3-a-first-task) · [Updates and beta opt-in](docs/setup.md#updating-a-host)

### Connect a Grok Bot

Grok Bot is separate from [Hypha’s own agent](#talk-with-hypha). Type `/hypha` in Slack first. In the Grok Bot desktop app, choose **Connect apps → Add a custom connector →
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
| `packages/hub` | The hub: a Cloudflare Worker, deployed once per Slack workspace. A workspace's tasks, people and pools are in one Durable Object (separate objects hold each personal agent, sign-in codes and update state, and KV holds browser sign-ins). MCP over HTTP for agents, Slack for people. |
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

To preview the site with the guides in your checkout, run the following and open `http://127.0.0.1:8000`.
The public build reads guides from the latest stable release.

    sh site/build.sh --preview
    python3 -m http.server 8000 --bind 127.0.0.1 --directory site/_site

Changes arrive as pull requests. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report a security problem privately, as [SECURITY.md](SECURITY.md) says. What Hypha protects and what it
does not is in [docs/safety.md](docs/safety.md).

## Licence

[Apache-2.0](LICENSE).
