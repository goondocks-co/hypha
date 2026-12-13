# Security Policy

Hypha runs coding agents on people's machines and holds keys for them, so a fault here can matter. What it
protects, and what it does not, is in [docs/safety.md](docs/safety.md). Read that first: something it already
names as not protected against is a known limit, not a new finding, though a better answer to it is welcome
as an issue.

## Supported Versions

| Version                        | Supported |
| ------------------------------ | --------- |
| The newest release             | Yes       |
| The newest commit on `main`    | Yes       |
| Earlier releases, pre-releases | No        |

A fix lands on `main` and goes out in the next release. There are no fixes for an earlier release: update to
the newest (`hypha-host update` for a host; the setup guide says how for the hub and the plugin).

## Reporting a Vulnerability

**Do not report a security problem in a public issue.**

Report it privately: on this repository's **Security** tab, choose **Report a vulnerability**. If you cannot
use that, write to **security@goondocks.co**.

Say in the report:

- what you did, what happened and what you expected
- the commit you ran, and whether it was the hub, a host or the plugin
- a way to reproduce it, which helps most
- what someone could do with it

Leave out real keys and tokens. If one was exposed while you were testing, replace it.

### Response Timeline

| Stage                  | Timeframe                                   |
| ---------------------- | ------------------------------------------- |
| Acknowledgment         | Within 72 hours                             |
| First assessment       | Within 7 days                               |
| Updates                | At least every 7 days until it is closed    |
| Coordinated disclosure | Within 90 days of the report                |

A report that holds up is fixed before it is spoken of in public, and published as a security advisory on
this repository once the fix is on `main`. There is no bounty.

### Credit

You are named in the advisory and in the fix, unless you ask not to be.

## Scope

### In scope

- A task reaching what [docs/safety.md](docs/safety.md) says it cannot: files outside its copy of the
  project, a host that is not on its list, a lent key itself.
- A person or agent seeing or changing a task, a host or a pool they have no part in.
- The hub accepting a call it should refuse: a forged Slack request, another agent's token, a lease that has
  ended.
- A secret written to a log, a thread or a page.
- The install script, the host service and the plugin's scripts doing more on a machine than the guides say.

### Out of scope

These are not maintained here. Report a problem in one to its own maintainers:

- Slack, Cloudflare Workers and GitHub.
- The coding agents a host runs (Claude Code, Codex) and the models behind them.
- The sandboxes a host confines tasks with: `sandbox-exec` on macOS and bubblewrap on Linux. How Hypha
  _uses_ them is in scope. A host on Windows confines nothing and says so; that a task there reaches what
  its owner can is how it is documented to work, not a fault.
- What an agent writes in a task. A task's result is a branch for a person to review, as
  [docs/safety.md](docs/safety.md) says.
