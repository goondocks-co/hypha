---
name: hypha
description: Show or change this project's visibility in Hypha (/hypha:join) or the machine default (--every), or show why a session is not listed. Handle Hypha inbox messages, work offers, and handoffs through Slack.
---

# Hypha for Codex

What to do in Hypha is not written in this file. `hypha-host`, the program this plugin's hooks call, keeps it,
so that it changes when that program updates itself and never waits for a plugin to be loaded again. Before the
first thing you do in Hypha in this thread (joining a project, showing why a session is not listed, answering
what arrived, handing work over), run:

    hypha-host session guide --harness codex

and go by what it prints: it is the rest of this skill. Once in a thread is enough.

- If the shell does not find `hypha-host`, run it from where its installer puts it: `~/.local/bin/hypha-host`
  (`%USERPROFILE%\.local\bin\hypha-host.exe` on Windows). If it is not there either, it is not installed, and
  that is why no session here is in Hypha: say so in one line, and that https://hypha.build/#session shows how
  to set it up.
- If it prints nothing, the program is older than this plugin, and `hypha-host update` brings the newest. Until
  then each tool of the `hypha` MCP server says what it takes.
