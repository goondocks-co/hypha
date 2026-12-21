---
description: Show or change how sessions take part in this project or by default on this machine
argument-hint: "[--every] [reachable|listed|off]"
allowed-tools: Bash
---
If `$ARGUMENTS` is exactly `reachable`, `listed` or `off`, optionally preceded by `--every`, run
`hypha-host session join --harness claude $ARGUMENTS` and report its output.

Otherwise run `hypha-host session join --harness claude` to show the project choice and machine default.
Offer these choices for the project or, with `--every`, all projects without their own choice.

- **reachable** is the initial default. Your agents can see your sessions.
  Others can see them only in projects attached to a Slack channel they belong to. They can write or offer work.
- **listed** keeps sessions visible without delivery.
- **off** keeps the hooks from sharing anything about sessions.

Apply only the person's explicit choice. Both plugins use it on this machine. Start a new session after a change.

If the shell does not find `hypha-host`, run it from where its installer puts it: `~/.local/bin/hypha-host`
(`%USERPROFILE%\.local\bin\hypha-host.exe` on Windows). If it is not there either, it is not installed: say so,
and that https://hypha.build shows how to install it.
