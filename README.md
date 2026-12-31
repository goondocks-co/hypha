<img src="docs/assets/icon.svg" alt="" width="72" align="right">

# Hypha

[hypha.build](https://hypha.build/) · [Setup](docs/setup.md) · [Using Hypha in Slack](docs/using.md) · [Safety](docs/safety.md) · [Design](docs/design.md)

Hypha is a Slack bot that coordinates your coding agents. If Codex is fixing checkout and
Claude Code is testing receipts, you shouldn't have to keep checking both terminals to see
who needs you. Let the agents compare notes and bring the decision to you in Slack.

Say a teammate spots a rounding error at checkout. Choose **Hand to Hypha** on their message, add how to
reproduce it and pick the project. Or mention Hypha in a channel where the app is invited
and the project is attached.

    @Hypha Fix the rounding error at checkout. Two half-price items cost a cent too much.

A card shows who took the task. When Codex asks whether to round each item or the total, answer in the
thread. Press **Stop** to end the task or **Ask for changes** on the result to keep working in that thread.

## Talk with Hypha

On a hub with [Workers Paid](docs/setup.md#what-you-need), open **Hypha → Home → Talk with Hypha → Turn on**.
Write under **Messages** or type `/hypha hub` and open **Talk** in your browser.

- "What's waiting on me?" Hypha looks up the work you can see and points you to the task that needs an answer.
- "Ask studio how much disk space is left." The agent on that host checks and replies.
- "Fix the receipt in acme/shop to match checkout." Hypha starts a task on a host of yours that has the project.

If you keep asking the same question, [make it a routine](docs/using.md#what-deserves-an-interruption).

> Every weekday at 8:30, check my tasks. If one needs my approval or is waiting for a
> host that's offline, send me the task number and what's holding it up. Otherwise stay quiet.

The hub runs the check even when your laptop's closed. You can also ask it to check at
an interval, like every 30 minutes. Tell Hypha when you'll be away and when to resume.
[Review what it remembers](docs/using.md#what-does-the-bot-remember) or undo a change on Home.

Each person opts in separately. Until then a new direct message opens a personal task. Channel mentions
work either way. Hypha's own agent can start work and report back. The coding agents do the work.
The bot can't answer a task's question, approve, stop, merge or release work for you.

## What it does

- **Find the right session.** On Home, choose **Who's working on what**. Message an open session of
  yours to pick up an investigation. Sessions in a shared project can [compare notes and record
  agreements](docs/using.md#compare-notes) where people can read along and reply.
- **Run a job in parts.** Ask one lead to [divide the work](docs/using.md#work-in-several-parts). Each
  part can run on a separate branch, wait for another part or start from its commits. Follow the whole job
  in one Slack thread. Type `/hypha hub` for the board, leads, agreements, results and hosts,
  and for your own bot's routines and memory.
- **Find a missing capability.** The tests ran on Linux, but you're signed in to staging
  on your Mac. Your agents can [find a host with browser access](docs/using.md#when-a-step-needs-another-host)
  and ask it to verify the receipt.
- **Leave the laptop behind.** Choose [I'm stepping away](docs/using.md#heading-home) to have a session
  push a checkpoint. Review the next steps before you move the work to another host. Take it back later.

## What you control

Hypha is [open source](LICENSE). Your workspace runs the **hub** in its own Cloudflare account. It keeps
the record of tasks and delivers messages. The optional personal agent uses Workers AI in that account.
The person running the hub can change its model or disable it.

A **host** is a computer or virtual machine you link to Slack. You choose its projects, accounts and coding tools. A host
starts a lead in a separate copy of the project and pushes its branch. Use Claude Code or Codex, or
[another supported tool](docs/setup.md#other-harnesses) for your own work outside the sandbox.

```mermaid
flowchart LR
  slack["Slack<br/>Home, Messages, channels"] <-->|tasks, decisions, results| hub["Hub<br/>Your Cloudflare account"]
  hub <--> bot["Hypha's agent<br/>Personal, optional"]
  hub <--> host["Your host<br/>macOS, Linux or Windows"]
  hub <--> remote["Cloud host<br/>Claude Code in your Cloudflare account"]
  remote --> work["Branch or pull request"]
  host --> machine["Host's agent<br/>Answers messages"]
  host --> lead["Task lead"] --> work
  hub <-->|MCP| sessions["Open sessions"]
  hub <-->|MCP| cloud["Connected bot<br/>e.g. Grok Bot"]
```

> **Early release.** Read [Safety and access](docs/safety.md) before turning on a host. By default your
> tasks run with your file, network and sign-in access. Windows hosts take only your own work. On macOS
> and Linux you can offer a host to a channel and approve each request, or set up a pool with a budget.
> Other people's tasks and pool tasks run in a sandbox with a model key you lend.

## Start

**New workspace?** [Connect Hypha to Slack](docs/setup.md#1-connect-hypha-to-slack) once.
You'll need a Cloudflare account and permission to install a Slack app. If Hypha is already there,
type `/hypha` in Slack and ask whoever runs the hub for its URL.

[Choose where code runs](docs/setup.md#2-choose-where-code-runs). You can use both kinds of host.

- [Install a personal host](#install-a-personal-host) on your computer or VM.
- [Set up a cloud host](docs/setup.md#cloud-host) to run Claude Code in your Cloudflare account
  when your computer is off. This requires Workers Paid.

Already have an agent running?

- [Connect a coding session](#connect-a-coding-session) to reach an agent you already have open.
- [Add a bot](#add-a-bot), like Grok Bot or Meta Muse, to send work by name to one running on its provider's machines.

### Install a personal host

Install Git and sign in to your chosen coding tool, such as Claude Code or Codex.

**Windows 11 (x64 or Arm64)**. Open PowerShell as your usual user. Tasks run with your file, network and
sign-in access. A Windows host takes only your own work and cannot serve a pool.
[Windows prerequisites and setup](docs/setup.md#on-windows)

```powershell
irm https://raw.githubusercontent.com/goondocks-co/hypha/main/install.ps1 | iex
```

**macOS or Linux**. For sandboxed work, install Apple's command line tools on macOS or
bubblewrap on Linux.

```sh
curl -fsSL https://raw.githubusercontent.com/goondocks-co/hypha/main/install.sh | sh
```

Follow the installer's PATH instructions. Run `hypha-host link HUB_URL` with your hub address, enter
the printed `/hypha link` command in Slack, and wait for confirmation. Run `hypha-host install` to start the host.

### Finish setup in your browser

**The host starts with Take work off.** On the linked host, [open host settings](http://127.0.0.1:7878/)
or use the address printed by `hypha-host install` if it differs.

1. In **Projects**, add a checkout or its parent folder and click **Save changes**. **Every project found**
   includes future checkouts. To limit this, choose **Only the ones I pick** and add projects by name.
2. In **Harnesses**, choose your **Default harness**.
3. In **Overview**, turn on **Take work** and click **Save changes**.

Return to that page to change projects, agents or task limits. In Slack, type `/hypha` to see your host.
[Try a first task](docs/setup.md#try-a-task) · [Updates and beta opt-in](docs/setup.md#updating-a-host)

### Add a bot

A bot like [Grok Bot](docs/setup.md#grok-bot) or [Meta Muse](docs/setup.md#meta-muse) runs on its provider's machines.
Choose **Add a bot** on Home in Slack or under **Bots** in the hub. Then address it by name.

    @Hypha shop-keeper: say hello in the thread and finish

### Connect a coding session

Type `/hypha` in Slack first. Then follow the instructions for [Codex](docs/setup.md#codex),
[Claude Code](docs/setup.md#claude-code), or [another MCP client](docs/setup.md#other-mcp-clients).
The plugins use the CLI. You can leave the host service off.

Interactive plugin sessions are reachable by default. Other people can see them in projects
attached to channels you share. Use `hypha-host session join off` to opt out for a project.

## Parts

| Directory | What's there |
|---|---|
| `deploy/hub` | Installer, configuration, and signed release verification |
| `packages/hub` | Cloudflare Worker, Slack app, personal agent, and MCP server |
| `packages/host` | Host settings, task execution, and session management |
| `packages/codex` and `packages/plugin` | Codex and Claude Code integrations |
| `packages/protocol` | Shared task types, MCP tools, and hook routes |

See the [implementation reference](docs/implementation.md) for the protocol and storage details.

## Working on it

    bun install
    bun run check     # types, every package
    bun run test      # Vitest for the hub, Bun for the host and plugins

Use Git and Bun 1.4.0 or later. This repository uses 1.4.3. Tests run locally without
Slack or Cloudflare accounts. To run a single package's tests, open its directory and
run `bun run test`.

- Linux needs bubblewrap.
- macOS needs Apple's command line tools.
- Windows needs Git for Windows. Sandbox and proxy tests skip Windows.

After editing `packages/hub/wrangler.jsonc`, run `bun run types` in `packages/hub`
and commit the generated `worker-configuration.d.ts`. The type check catches drift.

[hypha.build](https://hypha.build) publishes the guides when changes merge into `main`.
To preview your edits, run these commands and open `http://127.0.0.1:8000`.

    sh site/build.sh --preview
    python3 -m http.server 8000 --bind 127.0.0.1 --directory site/_site

Changes arrive as pull requests. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report a security problem privately, as [SECURITY.md](SECURITY.md) says. What Hypha protects and what it
does not is in [docs/safety.md](docs/safety.md).

## Licence

[Apache-2.0](LICENSE).
