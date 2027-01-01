---
title: The platform's own way first
description: Build the way the platform recommends and get the maintainer's agreement before a deviation.
decided: 2027-01-01
status: current
applies_to:
  - AGENTS.md
  - CONTRIBUTING.md
  - packages/protocol/src/slack-manifest.json
  - packages/hub/wrangler.jsonc
  - packages/host/src/drivers
---

## Decision

Read what Slack, Cloudflare, or the harness recommends before building on it. Fix the setup when it is
wrong. If the standard way does not fit, tell the maintainer what it is, why it does not fit, and what
you would do instead. Wait for agreement before building the deviation.

## Why

A button on Hypha's Home was built to reach the conversation because the Slack app was set up as an
ordinary app. It was taken out before release. The right app setup is where that problem belongs.

## Maintainer's words

> This should always be how we're building this thing and you need to surface to me when we need to deviate and if there's a good reason for it
