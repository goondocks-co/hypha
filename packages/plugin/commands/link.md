---
description: Sign this machine in to Hypha with a code you approve in Slack
argument-hint: "[--replace]"
allowed-tools: Bash
---
Run `"${CLAUDE_PLUGIN_ROOT}/scripts/link.sh" "${user_config.hub}"` in the background, adding `--replace` after the
address only if `$ARGUMENTS` is `--replace`. Read its first line of
output, which is a Slack command containing a short code, and show that line to the person exactly as printed.
When the script finishes, tell them whether it signed in. Never read or print the token file.
