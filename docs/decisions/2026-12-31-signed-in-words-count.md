---
title: A person's signed-in words count in full
description: Treat a person's own words from Slack or the hub as if they typed them in the session.
decided: 2026-12-31
status: current
applies_to:
  - packages/host/src/session/index.ts
  - packages/host/src/drivers/session/guide
  - packages/hub/src/index.ts
  - packages/hub/src/waiting-answer.ts
  - packages/hub/src/hub.ts
---

## Decision

A person's own words from Slack or the hub count in full when they wrote them while signed in. This
includes a go-ahead to merge or release. The agent still judges what was said and what it authorizes.
Words from anyone else approve nothing.

## Why

People answer in Slack and the hub so they can act while away from a session. The agent can use their
answer there without asking for it again at the computer.

## Premises

Hypha relies on the signed-in identity. Someone who has taken over the person's Slack account is
outside what this rule accounts for.

## Maintainer's words

> Yeah, my own words. Otherwise what good is it?
