---
title: Connect agents and show their work
description: Hypha connects agents and makes work visible while leaving control with the harness and the agent.
decided: 2026-12-27
status: current
applies_to:
  - packages/hub/src/hub.ts
  - packages/hub/src/tasks.ts
  - packages/host/src/runner.ts
  - docs/design.md
---

## Decision

Hypha connects agents and people and makes their work visible. Leave what a harness can do to the
harness, and leave how to do the work to the agent. The hub keeps a record of the work and makes no
plans.

## Why

People and agents need to find one another and see where work stands. They keep responsibility for
what to do next.

## Maintainer's words

> Really we're facilitating it.
