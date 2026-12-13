# Changelog

What changed in each Hypha release, one line per change, written for someone who uses it. Each release links
to its full notes in [docs/releases](docs/releases): what to do when you update, what works with what, and
what was and was not checked are there, not here. A pre-release's changes stay under Unreleased until the
release they lead to.

## Unreleased

- Slack rejects unknown or unavailable destinations addressed with a colon. A named session uses its
  registered repository ahead of the channel default and rejects a conflicting known project.
- Codex plugin 0.1.1 reports both listed and reachable sessions away on SessionEnd with an updated hub.

- The Codex plugin registers opted-in sessions, delivers messages and offers, wakes idle threads on
  the shared local Unix app server and renews claimed tasks. [Set up Codex](docs/setup.md#codex).

## v0.2.0 — 2026-12-13

[Full notes](docs/releases/v0.2.0.md)

- The host runs on Windows, on Intel and Arm processors: `install.ps1` installs it, a task of your own in
  Task Scheduler keeps it running, and `hypha-host update` moves it to later releases. A Windows host
  confines nothing (Windows has no sandbox Hypha can use), so it takes only its owner's own work and refuses
  other people's and a pool's.
- On Windows a harness installed with npm (`codex.cmd`) is started as the Node program it is, never through
  a shell.
- The Claude Code plugin's hook that keeps a claimed task no longer depends on a `ps` option that Git's
  shell on Windows lacks.

## v0.1.0 — 2026-12-13

[Full notes](docs/releases/v0.1.0.md)

- Hypha's first release. Ask for work in Slack and a machine of yours, a host, runs Claude Code or Codex on
  it in a sandbox and answers in the thread; sessions you have open can be listed, reached and handed work.
  It is three parts: the hub (a Cloudflare Worker you deploy), the host (macOS and Linux) and the Claude
  Code plugin.
- The host is published as one file per kind of machine (macOS and Linux, Apple Silicon or arm64 and x64),
  which needs no Bun and no checkout. The macOS files are signed and notarized. `install.sh` installs the
  newest release and checks it against the release's checksums.
- `hypha-host update` moves a host to the newest release, and `--channel beta` makes it follow betas and
  release candidates as well. `hypha-host --version` says which Hypha a host is.
- The plugin you install is the release's: its marketplace entry names the release's tag, where it used to
  give whatever `main` held that day.
