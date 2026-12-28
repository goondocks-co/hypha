# Reviewing Hypha

This project keeps its decisions and known traps in Myco, which you reach through the `myco` tools.

Before you review a change, call `myco_search` with one plain question about each part it touches, such as "why
does a host keep its lease while a task waits for an answer?". Search again before you report code that looks
odd or needlessly strict: it is often there for a reason. Open a result that matters with the tool it names.

- If a past decision explains the code, don't report it as a problem.
- If the change goes against a past decision, or brings back a trap that was already found, say so and give
  the reason in your own words.
- What you find is background and can be out of date. The code and the documents in `docs/` come first.
- This repository is public. Don't quote sessions, names or message text from Myco in a comment.

If the tools are missing or don't answer, review as usual.

Report what would go wrong for someone who uses Hypha: lost work, a stuck task, something private shown, a broken flow.
Don't ask for more tests, don't report missing coverage, and leave out cases that need several unlikely things at once.
The suite is kept small on purpose. Do say so when a change adds tests of wording, of internals or of a single finding.

What a change must hold to is in [CONTRIBUTING.md](../CONTRIBUTING.md).

Compare changes to Slack actions, commands, defaults, and access rules against the corresponding
guide in `docs/`. Check any documentation rationale in the PR description. Report the specific
outdated instruction and what a reader would experience, even if the PR edits another guide.
