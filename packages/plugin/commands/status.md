---
description: Show why this session is or is not in Hypha (tools, hub, sign-in, project, mode, name, version)
allowed-tools: Bash
---
Run `"${CLAUDE_PLUGIN_ROOT}/scripts/status.sh" "${user_config.hub}" "${CLAUDE_SESSION_ID}"` and show the person
every line of its output exactly as printed.

Then say in one sentence which line, if any, explains why this session is not listed or is not being given what
arrives, and what that line says to do. If every line is in order, say so, and that a session started before
`/hypha:join` or `/hypha:link` was run has to be started again. Never read or print the token file.
