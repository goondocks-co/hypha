import { BREAKER_COUNT, PROTOCOL_VERSION } from "@hypha/protocol";
import { expect, it } from "vitest";
import * as api from "../src/api";
import { MEMBERS_FRESH_MS } from "../src/channels";
import { first } from "../src/db";
import { peers } from "../src/peers";
import * as people from "../src/people";
import * as retention from "../src/retention";
import * as slack from "../src/slack";
import { PROJECT, world, type World } from "./sharing";

const lead = (agent: string, available = true) => ({ agent, card: { project: PROJECT }, available });
const message = { agent: "alpha", to: "beta", text: "One" };
const conversation = "C-1",
  me = { agent: "alpha", conversation };

async function pair(w: World) {
  const ann = await w.as("U1");
  await ann("declare", lead("alpha"));
  await ann("declare", lead("beta"));
  return ann;
}

it("keeps conversation mail for a session through a name change and task mail with the name", () =>
  world(async (w) => {
    const ann = await w.as("U1"),
      who = (await people.whoIs(w.c, await people.issue(w.c, "U1", "test")))!;
    const enter = (session: string, ended = false) =>
      api.enter(w.c, who, {
        session,
        login: "ann",
        kind: "session",
        project: PROJECT,
        card: { project: PROJECT, ended },
        available: !ended,
      });
    const old = "first-session",
      agent = "app-ann";
    enter(old);
    await ann("declare", { agent, working_on: "  The build  " });
    enter(old);
    expect((await ann("agents")).agents[0]).toMatchObject({ working_on: "The build", said_at: w.clock.at });
    await ann("declare", lead("alpha"));
    expect(await ann("message", { ...message, to: agent })).toMatchObject({ ok: true, conversation });
    await ann("create_task", { agent: "alpha", ask: "Build?", assignee: agent });
    await ann("message", { ...message, to: agent, task_id: "T-1" });
    enter(old, true);
    const replacement = enter("next-session");
    expect(replacement.ok && replacement.agent.working_on).toBeUndefined();
    expect((await ann("agents")).agents.find((a: any) => a.name === agent).working_on).toBeUndefined();
    expect((await ann("inbox", { agent })).items.map((i: any) => i.kind)).toEqual(["offer", "message"]);
    expect((await ann("conversation", { agent })).conversations).toEqual([]);
    expect(await ann("conversation", { agent, conversation })).toMatchObject({ error: "not_found" });
    expect(await ann("message", { agent, conversation, text: "Intruding" })).toMatchObject({ error: "not_found" });
    await ann("inbox", { agent, ack: [1] });
    await ann("message", { ...me, text: "Two" });
    enter(old);
    const back = { agent: "app-ann-2" };
    const firstRead = await ann("inbox", back);
    expect(firstRead.items.map((i: any) => i.body.text)).toEqual(["One", "Two"]);
    expect(await ann("inbox", back)).toEqual(firstRead);
    expect((await ann("inbox", { ...back, ack: firstRead.items.map((i: any) => i.id) })).items).toEqual([]);
    expect((await ann("conversation", me)).participants.map((p: any) => p.name)).toEqual(["alpha", back.agent]);
    expect(await ann("message", { ...back, to: "alpha", text: "Back" })).toMatchObject({ ok: true, conversation });
    expect((await ann("conversation", { agent, conversation })).ok).toBe(false);
  }));

it("checks a fresh channel reading for discovery, redaction, contact and readers", () =>
  world(async (w) => {
    const ann = await w.as("U1"),
      bob = await w.as("U2");
    await ann("declare", lead("alpha"));
    await bob("declare", { ...lead("beta"), working_on: "A change" });
    await bob("declare", { ...lead("side"), kind: "worker" });
    const card = {
      projects: ["Acme/App", "acme/private"],
      cannotPush: ["ACME/PRIVATE"],
      description: "macOS/arm64, Acme/App, Acme/Private.",
    };
    w.host("U2", "bench", card);
    expect((await ann("agents")).agents.map((a: any) => a.name)).toEqual(["alpha", "bench"]);
    expect((await ann("agents", { project: "acme/private" })).agents).toEqual([]);
    expect(await ann("message", message)).toMatchObject({ error: "not_found" });
    expect((await bob("agents")).agents.find((a: any) => a.name === "bench").card).toMatchObject(card);
    w.cmd("U2", "C2", "project add Acme/App");
    w.cmd("U2", "C1", "project add acme/app");
    w.slackSays.members.C2 = ["U1", "U2", "U3"];
    w.slackSays.members.C1 = ["U1", "U2"];
    const list = (await ann("agents", { project: "ACME/App" })).agents;
    expect(list.map((a: any) => a.name)).toEqual(["alpha", "bench", "beta", "side"]);
    expect(list[1].card).toMatchObject({ projects: ["Acme/App"], cannotPush: [] });
    expect(list[1].card.description).toContain("macOS/arm64, Acme/App");
    expect(JSON.stringify(list)).not.toMatch(/acme\/private/i);
    expect(await ann("message", message)).toMatchObject({ ok: true, conversation });
    await w.shown();
    expect(first(w.c, "SELECT channel FROM slack_threads WHERE context_id=?", conversation)?.channel).toBe("C2");
    for (const user of ["U3", "U4"]) {
      const call = await w.as(user),
        agent = "agent-" + user.toLowerCase();
      await call("declare", { agent });
      expect((await call("conversation", { agent, conversation })).ok).toBe(user === "U3");
      expect((await call("message", { agent, conversation, text: "No" })).ok).toBe(false);
    }
    w.clock.at += MEMBERS_FRESH_MS + 1;
    w.slackSays.down = true;
    expect((await ann("agents")).agents.map((a: any) => a.name)).toEqual(["alpha", "bench"]);
    expect(await ann("message", message)).toMatchObject({ error: "not_found" });
    expect((await (await w.as("U3"))("conversation", { agent: "agent-u3", conversation })).ok).toBe(false);
    expect((await bob("conversation", { agent: "beta", conversation })).ok).toBe(true);
  }));

it("refuses listed-only sessions, malformed lines and mixed addresses, and adds a third agent only when named", () =>
  world(async (w) => {
    const ann = await pair(w);
    await ann("declare", lead("gamma", false));
    expect((await ann("message", { ...message, to: "gamma" })).message).toContain("not reachable");
    for (const working_on of ["a\nb", "x".repeat(201)])
      expect((await ann("declare", { agent: "alpha", working_on })).error).toBe("invalid");
    await ann("declare", { agent: "alpha", working_on: "x".repeat(200) });
    expect((await ann("declare", { agent: "alpha", working_on: "  " })).agent.working_on).toBeUndefined();
    expect((await ann("message", { ...message, task_id: "T-1", conversation })).error).toBe("invalid");
    expect((await ann("message", { agent: "alpha", text: "Who?" })).error).toBe("invalid");
    await ann("message", message);
    await ann("declare", lead("gamma"));
    await ann("message", { ...me, to: "gamma", text: "Join" });
    await ann("message", { ...me, text: "Everyone" });
    expect((await ann("inbox", { agent: "beta" })).items.map((i: any) => i.body.text)).toEqual(["One", "Everyone"]);
    expect((await ann("inbox", { agent: "gamma" })).items.map((i: any) => i.body.text)).toEqual(["Join", "Everyone"]);
    expect(await ann("message", message)).toMatchObject({ ok: true, conversation: "C-2" });
    expect((await ann("conversation", { agent: "alpha" })).conversations.map((t: any) => t.conversation)).toEqual([
      "C-2",
      "C-1",
    ]);
  }));

it("delivers Slack replies to reachable participants and leaves the same agents' pending approval alone", () =>
  world(async (w) => {
    const ann = await w.as("U1"),
      bob = await w.as("U2");
    w.cmd("U1", "C1", "project add acme/app");
    w.slackSays.members.C1 = ["U1", "U2"];
    await ann("declare", lead("alpha"));
    await bob("declare", lead("beta"));
    await ann("create_task", { agent: "alpha", assignee: "beta", ask: "Build?" });
    const held = { agent: "beta", task_id: "T-1" };
    const { epoch } = await bob("claim", held);
    expect((await bob("ask_human", { ...held, epoch, question: "Push?", approval: true })).ok).toBe(true);
    await ann("message", message);
    await w.shown();
    const th = first(w.c, "SELECT channel,thread_ts FROM slack_threads WHERE context_id=?", conversation)!;
    people.sawPerson(w.c, "U1", "Ann");
    for (const text of ["yes", "stop", "approve"]) {
      const event = { event_id: text, event: { ...th, type: "message", user: "U1", ts: "reply-" + text, text } };
      slack.onEvent(w.c, { event_id: "mention-" + text, event: { ...event.event, type: "app_mention" } });
      slack.onEvent(w.c, event);
      slack.onEvent(w.c, event);
      expect((await bob("get_task", { task_id: "T-1" })).task.state).toBe("auth-required");
    }
    for (const [agent, call] of [
      ["alpha", ann],
      ["beta", bob],
    ] as const) {
      const items = (await call("inbox", { agent })).items.filter((i: any) => i.body.own !== undefined);
      expect(items.map((i: any) => i.body.text)).toEqual(["yes", "stop", "approve"]);
      expect(items.every((i: any) => i.body.own === (agent === "alpha"))).toBe(true);
      expect(items.every((i: any) => i.body.from === (agent === "alpha" ? "yours" : "Ann"))).toBe(true);
    }
    expect(await w.shown()).toEqual([]);
  }));

it("holds the breaker until a person replies, then pages back across that reply", () =>
  world(async (w) => {
    const ann = await pair(w);
    for (let n = 0; n < BREAKER_COUNT; n++)
      expect(await ann("message", { ...message, text: String(n) })).toMatchObject({ ok: true, conversation });
    expect((await ann("message", message)).error).toBe("too_busy");
    await w.shown();
    w.clock.at += 3600000;
    expect((await ann("message", { ...me, text: "More" })).error).toBe("too_busy");
    const th = first(w.c, "SELECT channel,thread_ts FROM slack_threads WHERE context_id=?", conversation)!;
    expect(th.channel).toBe("U1");
    slack.onEvent(w.c, { event_id: "E1", event: { ...th, type: "message", user: "U1", text: "Thanks" } });
    for (let n = 30; n < 55; n++) expect((await ann("message", { ...me, text: String(n) })).ok).toBe(true);
    const last = await ann("conversation", me);
    expect(last.messages).toHaveLength(50);
    expect(last.messages[24].text).toBe("Thanks");
    expect((await ann("conversation", { ...me, before: last.before })).messages.map((m: any) => m.text)).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
  }));

it("reconciles a lost reply receipt before showing the next message", () =>
  world(async (w) => {
    const ann = await pair(w);
    await ann("declare", { agent: "alpha", working_on: "Build" });
    expect(await w.shown()).toEqual([]);
    await ann("message", message);
    await ann("message", { ...message, text: "Two" });
    const posts: any[] = [];
    const send: slack.Send = async (method, body) => {
      if (method === "conversations.replies") return { ok: true, messages: posts };
      posts.push({ ...body, ts: String(posts.length + 1) });
      if (posts.length === 2) throw new Error("Lost after posting");
      return { ok: true, ts: String(posts.length), channel: "D1" };
    };
    await slack.project(w.c, send);
    expect(posts).toHaveLength(2);
    w.clock.at += 60000;
    await slack.project(w.c, send);
    expect(posts[0].text).toMatch(/alpha.*Build[\s\S]*beta/);
    expect(posts.slice(1).map((p) => [p.thread_ts, p.text])).toEqual([
      ["1", "`alpha` One"],
      ["1", "`alpha` Two"],
    ]);
  }));

it("counts retention from the last message, including older unread mail", () =>
  world(async (w) => {
    const ann = await pair(w);
    retention.nextDue(w.c);
    await ann("message", message);
    w.clock.at += retention.DAY_MS;
    await ann("message", { ...message, text: "Two" });
    w.clock.at += 3600001;
    retention.sweep(w.c, retention.DAY_MS, null);
    expect((await ann("inbox", { agent: "beta" })).items).toHaveLength(2);
    w.clock.at += retention.DAY_MS;
    retention.sweep(w.c, retention.DAY_MS, null);
    expect((await ann("conversation", me)).error).toBe("not_found");
    expect((await ann("inbox", { agent: "beta" })).items).toEqual([]);
    expect((await ann("message", message)).conversation).toBe("C-2");
  }));

it("names twelve of 119 other leads, then only changes, including a change beyond the twelve", () =>
  world(async (w) => {
    const who = (await people.whoIs(w.c, await people.issue(w.c, "U0", "test")))!;
    const session = "session-one",
      agent = "alpha";
    api.enter(w.c, who, { session, wish: agent, card: { project: PROJECT }, available: true });
    w.cmd("U0", "C1", "project add acme/app");
    const owners = Array.from({ length: 40 }, (_, i) => "U" + i);
    for (const [i, owner] of owners.entries()) {
      const call = await w.as(owner);
      for (let j = i ? 0 : 1; j < 3; j++) await call("declare", lead("lead-" + i + "-" + j));
    }
    const ann = await w.as("U0");
    await ann("declare", { agent, working_on: "Build" });
    await ann("create_task", { agent, project: PROJECT, ask: "An ask" });
    await ann("claim", { agent, task_id: "T-1" });
    await ann("message", { agent, to: "lead-0-1", text: "One" });
    const poll = async (seen?: string) => {
      const result = await peers(w.c, who, agent, session, seen, PROTOCOL_VERSION, async () => ({
        ok: true,
        members: owners,
      }));
      if (!result.ok) throw new Error(result.message);
      return result;
    };
    const initial = await poll();
    expect(initial.body.match(/^lead-\d+-\d+ \(/gm)).toHaveLength(12);
    expect(initial.body).toContain("107 more. Call agents");
    expect(initial.body).toContain("> Build");
    expect(initial.body).toContain("T-1 (alpha)");
    expect(initial.body).toContain("C-1 with lead-0-1");
    w.clock.at += people.PRESENT_MS + 1;
    await ann("declare", { ...lead("helper"), kind: "worker" });
    await ann("declare", lead("lead-0-1"));
    expect((await poll(initial.mark)).body).toBe("");
    const other = await w.as("U39");
    await other("declare", { agent: "lead-39-2", working_on: "New scope" });
    const changed = await poll(initial.mark);
    expect(changed.body).toMatch(/^Changed: lead-39-2 .*\n> New scope$/);
    expect((await poll(changed.mark)).body).toBe("");
    expect((await ann("inbox", { agent })).items).toEqual([]);
    expect((await w.shown()).length).toBeGreaterThan(0);
  }));

it("does not redirect an invitation when a fresh reading of Slack outlasts the recipient's name", () =>
  world(async (w) => {
    const who = (await people.whoIs(w.c, await people.issue(w.c, "U1", "test")))!;
    const enter = (session: string) =>
      api.enter(w.c, who, { session, wish: "beta", card: { project: PROJECT }, available: true });
    enter("previous-session");
    w.cmd("U1", "C1", "project add acme/app");
    const result = await api.call(w.c, who, "message", message, PROTOCOL_VERSION, async () => {
      enter("replacement-session");
      return { ok: true, members: ["U1"] };
    });
    expect(result).toMatchObject({ error: "not_found" });
    const ann = await w.as("U1");
    expect((await ann("inbox", { agent: "beta" })).items).toEqual([]);
  }));

it("lets a task's token see its person's agents but keeps it out of conversations", () =>
  world(async (w) => {
    const ann = await pair(w);
    const bob = await w.as("U2");
    await bob("declare", lead("hidden"));
    await ann("message", message);
    await ann("create_task", { agent: "alpha", ask: "Build?" });
    const task = { agent: "alpha", task_id: "T-1" };
    const { epoch } = await ann("claim", task);
    const agent = "task-lead";
    const { token } = await ann("task_token", { ...task, epoch, lead: agent });
    const who = (await people.whoIs(w.c, token))!;
    const call = (tool: string, args: unknown) => api.call(w.c, who, tool, args);
    expect(await call("agents", {})).toEqual(await ann("agents"));
    expect(await call("message", { ...message, agent })).toMatchObject({ error: "not_yours" });
    expect(await call("message", { ...message, agent, conversation })).toMatchObject({ error: "not_yours" });
    expect(await call("conversation", { agent, conversation })).toMatchObject({ error: "not_yours" });
    expect(await call("message", { ...message, agent, task_id: "T-1" })).toEqual({ ok: true });
  }));
