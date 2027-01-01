---
title: One shared path for each mechanism
description: Share the code for briefings, what waits on a person, and forms.
decided: 2026-12-31
status: current
applies_to:
  - packages/hub/src/briefing.ts
  - packages/hub/src/waiting.ts
  - packages/hub/src/forms.ts
  - packages/hub/src/api.ts
  - packages/hub/src/slack.ts
  - packages/hub/src/hub.ts
---

## Decision

Give the briefing, what waits on a person, and forms one shared module each. Use those modules for
sessions, task agents, bots, Slack, and the hub wherever they use the mechanism. Give a reason when a
kind of agent or a place a person works is left out.

## Why

The same rule should hold wherever people or agents use it. One shared path makes that rule easier
to find and change.

## Maintainer's words

> our abstractions that we're building ensure that we have shared code paths and clear code organization for these mechanisms that Hypha is providing
