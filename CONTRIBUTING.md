# Contributing

Changes arrive as pull requests to `main`. The checks must pass on Linux, macOS and Windows, and the maintainer (see
`.github/CODEOWNERS`) reviews each one.

    bun install
    bun run check          # types in every package
    bun run test           # every package's tests
    (cd packages/host && bun run test:stops)   # after a change to how a host runs tasks: it is killed after each step
    bun run format:check   # `bun run format` rewrites what it names

What you need for these is in "Working on it" in the [README](README.md). No Cloudflare or Slack account is
needed: the tests run against stand-ins on your machine.

To run a host from your checkout instead of from a release: `./install`, which checks for git, Bun and the
platform's tools and makes `hypha-host` a command that runs this checkout's source. Then `hypha-host link
<hub>` and `hypha-host install`, as [the setup guide](docs/setup.md) says. Update it with `git pull`,
`./install`, `hypha-host install`. Such a host says its version as `0.15.1+checkout`, and `hypha-host update`
leaves it alone. `scripts/build-host.sh <version> <outfile>` compiles the one file a release publishes.

## What a change should hold to

- **Read the [short decision index](docs/decisions/index.md).** Use the [record guide](docs/decisions/README.md)
  when the maintainer makes a decision that binds everyone who changes Hypha and would be costly to miss.
- **Keep the guides current.** When behaviour changes, update the [documentation](#documentation)
  in the same pull request.
- **Tests are few and fast, and follow what people do.** They cover the flows Hypha stands on: work starts, asks,
  is stopped, survives a restart and ends; no commit is lost; nobody sees or does what is not theirs. A test fails
  only when someone who uses Hypha would notice.
  - **A bug found in review gets a fix, not a test of its own.** Look for the design that let it in. When it breaks one
    of those flows, the scenario of that flow is made to cover it.
  - No tests of wording, of how the code is built, or of rare cases for the sake of coverage.
  - Whoever changes the code may replace or remove a test that is in the way of a better design. Say so in the pull
    request.
- **Standards before inventions.** Agents reach the hub by MCP over HTTP with OAuth, people by Slack, and
  work travels as git branches. A new mechanism needs a reason the existing ones cannot carry.
  - **On a platform, build what the platform recommends.** Slack, Cloudflare and each harness document a way to do most
    things. Read it before you design, and link it in the pull request.
  - **A fix that works around something is a sign of a wrong setup.** Look for the standard one and change to it.
  - **A deviation is agreed first.** Put the standard, the reason it does not fit and what you would do instead to the
    maintainer before you build it. Say so in the pull request too.
- **Small.** Say in the pull request what the change is for and how you checked it. One subject per pull
  request.

A bug or an idea starts as an issue, on one of the two forms. A security problem is reported privately: see
[SECURITY.md](SECURITY.md). Everyone taking part holds to the [code of conduct](CODE_OF_CONDUCT.md).

Dependency updates arrive from Dependabot, grouped: one pull request a week for minor and patch versions,
one for majors, and one a month for the GitHub Actions the checks use.

## Documentation

Edit the Markdown in `docs/`. The [setup](docs/setup.md), [Slack and the hub](docs/using.md),
[safety](docs/safety.md), and [design](docs/design.md) guides also appear on hypha.build.
Hypha's own agent answers from these four guides too, so what is missing there it does not know. When Hypha
gains something new, add it to the overview in `packages/hub/skills/hypha/SKILL.md` as well.
Keep protocol details in the [implementation reference](docs/implementation.md) on GitHub.
The site publishes the Markdown from `main` as soon as your guide changes merge.
Describe the workflow a reader can use. Include a version only when it changes what
they need to install or do. Keep release announcements and timelines off the site.
The release workflow publishes `docs/releases/<tag>.md` to GitHub Releases. Link
there for release history.

Use `sh site/build.sh` for the public build. Add `--preview` to include the implementation
reference locally. Both builds check local links, heading anchors, and assets.

The Documentation workflow checks pull requests and pushes to main. If you change product code,
update the relevant guide in the same pull request. When the guides already describe the behaviour,
explain why in the PR description on a line like this one.

    Docs: This fixes a retry so the host follows the recovery steps already in the setup guide.

Reviewers should check the actual flow against the guide. A passing link check can't tell
whether a button moved or a default changed.

## Releasing

Merging to `main` runs the checks unless the same files passed in the pull request.
**Pushing a version tag publishes a software release.**

    git tag v0.2.0 && git push origin v0.2.0                  # a release
    git tag v0.2.0-beta.1 && git push origin v0.2.0-beta.1    # a pre-release: -alpha.N, -beta.N or -rc.N

`.github/workflows/release.yml` then checks the tag, runs every check a pull request passes on the tagged
commit unless exactly these files have passed them already (and the dependency audit, which a pull request may fail and a release may not), builds the host's six files (each Linux and Windows one on a runner with that processor; the macOS ones signed
with the maintainer's Developer ID under the hardened runtime and notarized by Apple; the Windows ones not signed), and publishes the
GitHub release: the files, `SHA256SUMS`, the install and update commands, the notes written for the release,
and a list of every commit subject since the release before. Write a commit subject a user can read: it
becomes a line of that list. The signing secrets are in the repository's `release` environment, which only a
`v*` tag can use; without them the release fails and never carries an unsigned macOS file.

**Channels.** A release (`vX.Y.Z`) is marked latest: the install script installs it, and every `hypha-host`
moves to it by itself within a day, unless its owner turned that off. A `-beta.N` or `-rc.N` is a
pre-release: it reaches the hosts whose owners chose the beta channel, the same way, so publishing one is
shipping to them and gets the same review and notes. An
`-alpha.N` reaches nobody: it is installed only by naming it in `HYPHA_VERSION`. The Claude Code plugin has no beta
channel. To try a pre-release's plugin, start Claude Code with `--plugin-dir` on `packages/plugin` in a
checkout of its tag.

**Before any tag**, merge `docs/releases/<tag>.md` (for example `docs/releases/v0.2.0-beta.1.md`): what the
release is for someone who installs it, what to do when updating (and say so when nothing needs doing), what
works with what when the protocol or a stored format changed, and what was not checked. The workflow puts
it on the release's page as written. It does not infer any of this from commit titles, and refuses a tag
without it.

**Before a release tag**, the same pull request also:

1. sets the new version in `package.json` and `packages/plugin/.claude-plugin/plugin.json`. The versions kept
   in the repository name the newest release; a pre-release changes none of them, which is why it does not move
   the plugins (a harness gives a plugin's users a new copy only when its version changes);
2. sets the tag as the Claude Code plugin's `ref` in `.claude-plugin/marketplace.json`, so the plugin people
   install is the release's and not whatever `main` holds that day. **The Codex plugin stays where it is** unless
   one of its own files changed: after any change in it, its version included, Codex runs none of its hooks until
   the person approves them again. When it did change, set the version in
   `packages/codex/.codex-plugin/plugin.json` and the `ref` in `.agents/plugins/marketplace.json` too, and say so
   in the notes. A test and the release refuse a mismatch. Tag as soon as that pull request is merged: until the tag exists, a new install of
   a plugin finds no such ref;
3. moves the lines under Unreleased in `CHANGELOG.md` into a new `## vX.Y.Z — YYYY-MM-DD` section that links
   the notes file, and leaves an empty Unreleased above it.

The workflow refuses a release tag when any of the three is missing, and a test holds the changelog's
headings, the three versions and the two refs to that shape. A pull request with a change a user would notice adds one line
for it under Unreleased, written for that user.

Enable **Immutable releases** in the GitHub repository settings before tagging. Protect the `release`
environment with reviewer approval and restrict it to reviewed version tags. Keep `HYPHA_HUB_SIGNING_KEY`
there as an Ed25519 PKCS8 PEM. The matching public key in `deploy/hub/public-key.json` is a JSON string
containing base64 SPKI DER.
The signing job refuses a missing or mismatched key. Each release includes the same `hub.bundle` carried
by every host, its `hub.json` manifest and `hub.sig`, the signature over the manifest including its final newline.
In `scripts/hub-manifest.ts`, name the new version in `reviewed`, with the list of source versions
tested for that upgrade. Use versions without the leading v. Include a source only after proving its Worker
can still read and write data left by the target. An empty list allows fresh installs and manual review only.

A new class of objects goes into `exports` in both `packages/hub/wrangler.jsonc` and `deploy/hub/wrangler.json`. Give it no
binding and reach it with `ctx.exports`: the hub updates itself by uploading a version first, and one that is only uploaded
cannot have a binding to a class that is new. Release the class empty before the release that uses it. Cloudflare refuses
to go back to a version without a class the hub has, so that empty release is the one to go back to. The code has to do
without the class and without `ai` too: a hub from before 0.24.1 gets them one update later.

Test the standalone installer with `npm ci` and `npm test` in `deploy/hub`. Keep its lockfile and
Wrangler version together. Exercise create, settings changes and unchanged reruns on a separate Worker.
Before adding a rollback source, run both bundles against the same persisted storage in upgrade and
rollback order. Check reads and writes on both sides and review changes to the update journal.
The release signing key belongs only to the publisher. Each operator supplies their own deployment
token to their Worker.

The workflow stages all files in a draft. If publication stops, inspect and remove only the unpublished draft
before retrying. A published release cannot be replaced.

A tag is never moved or reused. If a release is wrong, the next version fixes it.

**Hosts, hubs and plugins can update in any order.** A new hub still has to serve older hosts. A release's
`hypha-host` must work with the hub and plugins of the release before it. A change that needs a newer hub ships in
the hub first, and the program uses it only where the hub has it. The hooks files of earlier releases are
held by a test for the same reason.

The hub's side of that is held by tests too. `HUB_FROM` in `packages/host/src/hub.ts` names the oldest hub
release the program works with, and `packages/host/test/hub-0.5` keeps that hub as text: what each tool
takes, what a host was answered through one task, and the hook routes' exchanges. Every stand-in hub in the
host's tests asks that text about each call it is given, so a call that hub would refuse, or an answer it
did not give, fails the test that made it; `hub-contract.test.ts` runs a whole task on those answers. A host
or a session that meets a hub older than `HUB_FROM` says so in plain words, on the host's page and in the
session's status. When the program is to rely on something a later hub release added, that release must be
out first: keep its answers as `packages/hub/test/held.test.ts` says how, and move `HUB_FROM` with them.

Contributions are under the project's licence, [Apache-2.0](LICENSE).

## Checking the Codex plugin

The Codex marketplace at `.agents/plugins/marketplace.json` serves the plugin from the tag of the release
that last changed it, and the plugin carries that release's version. To try the plugin of a checkout, change
its entry's `source` there to `{ "source": "local", "path": "./packages/codex" }` (and do not commit that),
then give `codex plugin marketplace add` the checkout's absolute path. Review the new hooks in `/hooks`.

Neither plugin holds anything that runs. Their hooks files, and the Claude Code plugin's `.mcp.json`, are
what `hypha-host session hooks --harness <name>` and `hypha-host session connector --harness claude` print,
and a test in each plugin holds the file to that: after changing a session driver
(`packages/host/src/drivers/session`), write them again with those commands. To try a plugin against the
program of your checkout, put a `hypha-host` that runs it first on the PATH the harness is started with.

For live acceptance, use a test Slack channel and the [Codex setup](docs/setup.md#codex). Record the
Codex version, OS, revision and observed result for each step. Omit private messages and credentials.

1. Check that an unjoined checkout stays private. Join as listed and check the session is visible but
   cannot receive work. Join as reachable and start two fresh sessions with a prompt in each.
2. Find their distinct names with `/hypha`. Leave both idle on the shared local server. Address one by
   name from Slack. Confirm only that thread wakes and the offer appears once without a typed prompt.
3. Have the session claim a harmless task and keep it for longer than two minutes. Confirm the same
   claim stays active, the reply appears in Slack and completion stops renewal.
4. Close the session. Check that the name stops taking offers when Codex unloads the thread. Address
   that name and a listed session in Slack. Check neither request reaches a host. In a channel with a
   different default project, verify the session’s project wins and an explicit conflict is rejected.
5. In an isolated test environment without the shared Unix socket, check next-prompt delivery.
   Restore the project choice to off.
