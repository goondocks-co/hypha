---
description: Choose whether sessions in this project take part in Hypha (reachable, listed, or off)
argument-hint: "[reachable|listed|off]"
allowed-tools: Bash
---
The person is choosing whether sessions in this project take part in their team's Hypha.

If `$ARGUMENTS` is one of `reachable`, `listed` or `off`, run
`hypha-host session join --harness claude $ARGUMENTS` and report its output.

Otherwise run `hypha-host session join --harness claude` to show the current choice, then ask which they want:

- **reachable**: sessions here are listed, and people and agents can message them or offer them work.
- **listed**: sessions here are listed with what they are, and nothing is delivered to them.
- **off**: nothing about sessions here leaves this machine.

Run it with their answer. The choice is stored on this machine only, holds for every harness whose sessions
work in this project, and applies to sessions started afterwards.

If the shell does not find `hypha-host`, run it from where its installer puts it: `~/.local/bin/hypha-host`
(`%USERPROFILE%\.local\bin\hypha-host.exe` on Windows). If it is not there either, it is not installed: say so,
and that https://hypha.build shows how to install it.
