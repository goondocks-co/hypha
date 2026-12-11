---
description: Choose whether sessions in this project take part in Hypha (reachable, listed, or off)
argument-hint: "[reachable|listed|off]"
allowed-tools: Bash
---
The person is choosing whether Claude Code sessions in this project take part in their team's Hypha.

If `$ARGUMENTS` is one of `reachable`, `listed` or `off`, run
`"${CLAUDE_PLUGIN_ROOT}/scripts/join.sh" $ARGUMENTS` and report its output.

Otherwise run `"${CLAUDE_PLUGIN_ROOT}/scripts/join.sh"` to show the current choice, then ask which they want:

- **reachable**: sessions here are listed, and people and agents can message them or offer them work.
- **listed**: sessions here are listed with what they are, and nothing is delivered to them.
- **off**: nothing about sessions here leaves this machine.

Run the script with their answer. The choice is stored on this machine only and applies to sessions started
afterwards.
