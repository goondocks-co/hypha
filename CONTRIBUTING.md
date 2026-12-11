# Contributing

Changes arrive as pull requests to `main`. The checks must pass on Linux and macOS, and the maintainer (see
`.github/CODEOWNERS`) reviews each one.

    bun install
    bun run check          # types in every package; the plugin's scripts are linted
    bun run test           # every package's tests
    bun run format:check   # `bun run format` rewrites what it names

What you need for these is in "Working on it" in the [README](README.md). No Cloudflare or Slack account is
needed: the tests run against stand-ins on your machine.

## What a change should hold to

- **The documents say what the code does.** [docs/safety.md](docs/safety.md), [docs/design.md](docs/design.md)
  and the two guides were checked line by line against the code. A change in behaviour changes the sentence
  that describes it, in the same pull request.
- **A rule has a test that fails without it.** Above all for who may see or do what, what a task can
  reach, and what a lease allows.
- **Standards before inventions.** Agents reach the hub by MCP over HTTP with OAuth, people by Slack, and
  work travels as git branches. A new mechanism needs a reason the existing ones cannot carry.
- **Small.** Say in the pull request what the change is for and how you checked it. One subject per pull
  request.

A bug or an idea starts as an issue, on one of the two forms. A security problem is reported privately: see
[SECURITY.md](SECURITY.md). Everyone taking part holds to the [code of conduct](CODE_OF_CONDUCT.md).

Dependency updates arrive from Dependabot, grouped: one pull request a week for minor and patch versions,
one for majors, and one a month for the GitHub Actions the checks use.

Contributions are under the project's licence, [Apache-2.0](LICENSE).
