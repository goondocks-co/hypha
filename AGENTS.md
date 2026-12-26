# Working on Hypha

[CONTRIBUTING.md](CONTRIBUTING.md) says what a change must hold to. The rule that is broken most often:

**Tests are few, fast, and about behaviour.** Don't add a test because a review found something: fix it, and look for the
design that let it in. Before you add a test, extend the scenario that already covers the flow. Don't test wording, how
the code is built, or rare cases for coverage. A slow suite is a defect like any other.
