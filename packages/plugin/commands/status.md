---
description: Show why this session is or is not in Hypha (program, hub, sign-in, connector, project, mode, name)
allowed-tools: Bash
---
Run `hypha-host session status --harness claude "${CLAUDE_SESSION_ID}" "${user_config.hub}"` and show the
person every line of its output exactly as printed.

Then say in one sentence which line, if any, explains why this session is not listed or is not being given what
arrives, and what that line says to do. If every line is in order, say so, and that a session started before
`/hypha:join` or `/hypha:link` was run has to be started again. Never read or print the token file.

The program cannot see this session's tools. So say last whether the Hypha connector's own tools (`whoami`,
`claim`, `complete` and the rest) are available to you in this session. If they are not, say so plainly: the
session can be listed and woken without them but cannot take or answer work, and `/mcp` shows whether the
connector failed or needs attention.

If the shell does not find `hypha-host`, run it from where its installer puts it: `~/.local/bin/hypha-host`
(`%USERPROFILE%\.local\bin\hypha-host.exe` on Windows). If it is not there either, it is not installed, and
that is why this session is not in Hypha: say so, and that https://hypha.build shows how to install it.
