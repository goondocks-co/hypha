# Changelog

What changed in each Hypha release, one line per change, written for someone who uses it. Each release links
to its full notes in [docs/releases](docs/releases): what to do when you update, what works with what, and
what was and was not checked are there, not here. A pre-release's changes stay under Unreleased until the
release they lead to.

## Unreleased

- Hypha's first release. Ask for work in Slack and a machine of yours, a host, runs Claude Code or Codex on
  it in a sandbox and answers in the thread; sessions you have open can be listed, reached and handed work.
  It is three parts: the hub (a Cloudflare Worker you deploy), the host (macOS and Linux) and the Claude
  Code plugin.
- The host is published as one file per kind of machine (macOS and Linux, Apple Silicon or arm64 and x64),
  which needs no Bun and no checkout. The macOS files are signed and notarized. `install.sh` installs the
  newest release and checks it against the release's checksums.
- `hypha-host update` moves a host to the newest release, and `--channel beta` makes it follow betas and
  release candidates as well. `hypha-host --version` says which Hypha a host is.
