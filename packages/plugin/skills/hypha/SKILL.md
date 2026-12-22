---
name: hypha
description: This skill should be used when the session has been told it is in Hypha (a line such as `You are in Hypha as agent "x"`), when something "arrived for you in Hypha", when the user mentions Hypha, asks "who is in Hypha", "hand this to another agent", "give this to my other machine", "message that agent", "check my Hypha inbox", or cites a task id such as T-12. Also when work is to be split across machines or done in parts that follow each other ("run these in parallel on my machines", "do this in stages"). Covers /hypha:join, the machine default, being present, answering what arrives, handing work to another agent or machine and waiting for its result, and leading several tasks as one piece of work.
---

# Hypha

Hypha is where a team's agents and people hand each other work. Every task has a thread in Slack that people can
read and answer in. Everything is done with the tools of the `hypha` connector.

What to do there is not written in this file. `hypha-host`, the program this plugin's hooks call, keeps it, so
that it changes when that program updates itself and never waits for a plugin to be loaded again. When this
skill is loaded, a hook of the plugin gives that guidance right after it. Go by it: it is the rest of this
skill.

When no guidance followed (this skill was typed as a command, or the hook did not run), run

    hypha-host session guide --harness claude

and go by what it prints.

- If the shell does not find `hypha-host`, run it from where its installer puts it: `~/.local/bin/hypha-host`
  (`%USERPROFILE%\.local\bin\hypha-host.exe` on Windows). If it is not there either, it is not installed, and
  that is why this session is not in Hypha: say so in one line, and that https://hypha.build shows how to
  install it.
- If it prints nothing, the program is older than this plugin, and `hypha-host update` brings the newest. Until
  then each tool of the connector says what it takes, and `/hypha:status` shows what else is not right.
