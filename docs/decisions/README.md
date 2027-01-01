# Decision records

Read the [index](index.md) before designing or changing Hypha. Build on the decisions there. The newest
decision on a subject outranks anything another document says about it.

Most decisions stay in the pull request that carries them out or in project memory. Write a record when the
maintainer makes a decision that binds everyone who changes Hypha and would be costly to get wrong without
knowing it. Write it in the same session as the decision. Use the maintainer's words from that session if
they add something. Do not write a record later from memory.

Name the file `YYYY-MM-DD-<slug>.md`, using the day the decision was made. Put YAML between two `---` lines
at the top. Give each field its own line.

- `title` is a short name.
- `description` says in one plain line what was decided.
- `decided` is the date in the filename.
- `status` is `current` or `superseded`.
- `superseded_by` is the replacement's filename, including `.md`. Use it only when the status is `superseded`.
- `applies_to` lists the files or folders that carry out the decision. Use paths from the repository root
  with forward slashes. Git must track each file or at least one file in each folder.

Write `## Decision` and `## Why` in plain words. Add `## Maintainer's words`, `## Rejected` or
`## Premises` when there is something to say. Leave empty sections out.

To replace a decision, write a new record. In the old record, change only `status` and add `superseded_by`.
Run `bun scripts/decisions.ts index` and include the generated index with your change.
`bun run check` checks the records and the index.

This repository is public. Keep out private details, names of people, customers and other projects, secrets,
account IDs, IDs from memory tools, and details of how or where the maintainer works. Call the person who
makes the decision “the maintainer.” Include enough context to use the record from this repository alone.
