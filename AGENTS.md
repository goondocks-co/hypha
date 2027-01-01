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
