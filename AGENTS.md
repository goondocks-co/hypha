# Working on Hypha

Read the [short decision index](docs/decisions/index.md) before you design or change something. Build on what it says.
Write down a maintainer's decision in the same session when it binds everyone who changes Hypha and would be costly to miss.

[CONTRIBUTING.md](CONTRIBUTING.md) says what a change must hold to. The two rules that are broken most often:

**Tests are few, fast, and about behaviour.** Don't add a test because a review found something: fix it, and look for the
design that let it in. Before you add a test, extend the scenario that already covers the flow. Don't test wording, how
the code is built, or rare cases for coverage. A slow suite is a defect like any other.

**The platform's own way first.** Before you build on Slack, Cloudflare, a harness or any other platform, read what its
documentation recommends for that kind of thing, and build that. Don't work around a wrong setup: fix the setup. If you
see a good reason to deviate, tell your person what the standard is and why it doesn't fit, and wait for their yes before
you build it.

## Code Review Rules

- Do not request Copilot reviews. Codex is the default automated reviewer.
- Report what would go wrong for someone who uses Hypha: lost work or commits, a stuck task, work that doesn't survive a
  restart, private information shown to the wrong person, or a person or an agent acting without permission. Leave out
  cases that need several unlikely things at once.
- Flag a change that contradicts the [decision index](docs/decisions/index.md), duplicates a shared mechanism, or works
  around the recommended way to use Slack, Cloudflare or a harness, without the maintainer's agreement recorded in a
  decision or in the pull request.
- Compare changes to Slack actions, commands, defaults and access rules against every relevant guide in `docs/`. Name the
  specific outdated instruction and what a reader would experience, even if the pull request edits another guide. Check
  any reason the pull request gives for leaving the guides as they are.
- Don't ask for more tests or report missing coverage. Do flag added tests of wording, of how the code is built, or of a
  single review finding.
- If the Myco tools are available, check earlier decisions with `myco_search` before you report code that looks odd or
  needlessly strict. The code and `docs/` come first when they disagree with what you find. This repository is public:
  never quote sessions, names or messages from Myco in a comment.
