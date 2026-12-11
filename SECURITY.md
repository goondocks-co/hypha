# Security

Hypha runs coding agents on people's machines and holds keys for them, so a fault here can matter. What it
protects, and what it does not, is in [docs/safety.md](docs/safety.md). Read that first: something it already
names as not protected against is a known limit, not a new finding, though a better answer to it is welcome
as an issue.

## Reporting a problem

Report it privately: on this repository's **Security** tab, choose **Report a vulnerability**. Do not open a
public issue for it.

Say what you did, what happened and what you expected, with the commit you ran and whether it was the hub,
a host or the plugin. A way to reproduce it helps most. Leave out real keys and tokens; if one was exposed
while you were testing, replace it.

You will get an answer within a week. This is a small project with one maintainer: there is no bounty, and
no promised time to a fix, but a report that holds up is fixed before it is spoken of in public, and you are
named in the fix if you want to be.

## What counts

- A task reaching what [docs/safety.md](docs/safety.md) says it cannot: files outside its copy of the
  project, a host that is not on its list, a lent key itself.
- A person or agent seeing or changing a task, a host or a pool they have no part in.
- The hub accepting a call it should refuse: a forged Slack request, another agent's token, a lease that has
  ended.
- A secret written to a log, a thread or a page.

Only the newest commit on `main` is supported.
