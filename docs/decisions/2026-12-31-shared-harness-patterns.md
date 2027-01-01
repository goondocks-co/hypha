---
title: Build around shared harness patterns
description: Add behaviour around a harness only when it is a pattern across harnesses.
decided: 2026-12-31
status: current
applies_to:
  - packages/host/src/drivers
  - packages/plugin
  - packages/codex
---

## Decision

Build a feature around a harness only when the same pattern holds across harnesses. Let each driver
connect the feature to the tools and events its harness provides. Leave fixes for one harness's own
behaviour to that harness.

## Why

Harnesses change how they work. Each fix Hypha builds for one of them adds work every time that harness
changes.

## Maintainer's words

> If it's an actual pattern that we can support and you see it cross-harness as a pattern, then I would say yes. If we're just patching Claude Code functionality, then no, because harnesses are going to change their functionality. Remember, the more bespoke functionality we build in, the more we're going to have to maintain and adjust as the harnesses evolve.
