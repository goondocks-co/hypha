---
title: Keep sessions running
description: Deliver new capabilities to open sessions without requiring a restart.
decided: 2026-12-31
status: current
applies_to:
  - packages/host/src/drivers/session
  - packages/host/src/session
  - packages/hub/src/bot.ts
  - docs/setup.md
---

## Decision

Never require a session to restart. Deliver new capabilities to sessions and bots while they are open.
When a reload is truly needed, name the layer that must reload and the harness that needs it.

## Why

People leave sessions and bots running for days. An update needs to reach the work they already have
open.

## Maintainer's words

> most agents and bots are forever-running sessions so asking for session restarts or requiring those isn't going to be a thing.
