---
description: Sign this machine in to Hypha with a code you approve in Slack
argument-hint: "[--replace]"
allowed-tools: Bash
---
Run `hypha-host link "${user_config.hub}"` in the background, adding `--replace` after the address only if
`$ARGUMENTS` is `--replace`. Its first lines of output hold a Slack command containing a short code: show
that line to the person exactly as printed. When it finishes, tell them whether it signed in, and that
sessions started from now on use the sign-in. Never read or print the token file.

If the shell does not find `hypha-host`, run it from where its installer puts it: `~/.local/bin/hypha-host`
(`%USERPROFILE%\.local\bin\hypha-host.exe` on Windows). If it is not there either, it is not installed: say so,
and that https://hypha.build shows how to install it.
