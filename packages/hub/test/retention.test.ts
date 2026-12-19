import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { used } from "./used";
import { describe, expect, it } from "vitest";
import { BUDGET_WINDOW_MS } from "@hypha/protocol";
import type { Ctx } from "../src/db";
import * as pools from "../src/pools";
import * as slack from "../src/slack";
import * as tasks from "../src/tasks";
import * as usage from "../src/usage";

const DAY = 86_400_000;
const HOUR = 3_600_000;
let instance = 0;

async function workspace(days?: string | null, hours = "24") {
  const hub = await used(env.HUB.getByName(`retention-${++instance}`));
  const clock = { at: Date.now() };
  const db = <T>(fn: (c: Ctx) => T) => runInDurableObject(hub, (obj) => fn(Reflect.get(obj, "c") as Ctx));
  const due = () => runInDurableObject(hub, (_obj, state) => state.storage.getAlarm());
  const alarm = async () => {
    if (!(await runDurableObjectAlarm(hub))) await runInDurableObject(hub, (obj) => obj.alarm());
  };
  const waitForSlack = () =>
    runInDurableObject(hub, async (obj) => {
      await Reflect.get(obj, "drainingSlack");
      await Reflect.get(obj, "showing");
    });
  const calls: string[] = [];
  await runInDurableObject(hub, (obj) => {
    const vars: Record<string, unknown> = { ...Reflect.get(obj, "env"), CLOSE_AFTER_HOURS: hours };
    if (days === null) delete vars.RETAIN_DAYS;
    else if (days !== undefined) vars.RETAIN_DAYS = days;
    Reflect.set(obj, "env", vars);
    (Reflect.get(obj, "c") as Ctx).now = () => clock.at;
    Reflect.set(obj, "send", (method: string) => {
      calls.push(method);
      return Promise.resolve({ ok: true, ts: "123.0", channel: "C1" });
    });
  });
  return { hub, clock, db, due, alarm, calls, waitForSlack };
}

function open(c: Ctx, ask = "work", parentId?: string, assignee?: string): string {
  const made = tasks.create(c, {
    ask,
    createdBy: "person:U1",
    channel: "C1",
    parentId: parentId ?? null,
    assignee: assignee ?? null,
  });
  if (!made.ok) throw new Error(made.message);
  return made.task.id;
}

function finish(c: Ctx, id: string) {
  tasks.close(c, tasks.get(c, id)!, "completed", "Done.", "hub");
}

function count(c: Ctx, table: string): number {
  return Number(c.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);
}

describe("workspace retention", () => {
  it.each([undefined, null, "bad", "0", "-3", "Infinity"])(
    "uses 90 days for the default or unusable RETAIN_DAYS (%s)",
    async (value) => {
      const { hub, db, clock, alarm, waitForSlack } = await workspace(value);
      const start = clock.at;
      const id = await db((c) => {
        const id = open(c);
        finish(c, id);
        return id;
      });
      await hub.issue("U1", "test");
      await waitForSlack();
      clock.at = start + 90 * DAY;
      await alarm();
      await waitForSlack();
      expect(await db((c) => tasks.get(c, id))).toMatchObject({ state: "completed" });
      clock.at = start + 90 * DAY + HOUR;
      await alarm();
      expect(await db((c) => tasks.get(c, id))).toBeUndefined();
    },
  );

  it.each([
    { setting: "0.25", days: 1, idle: "0.25", idleMs: HOUR },
    { setting: "2.5", days: 2.5, idle: "bad", idleMs: DAY },
    { setting: "1000", days: 720, idle: "1000", idleMs: 30 * DAY },
  ])("handles the configured retention and idle windows ($setting days)", async ({ setting, days, idle, idleMs }) => {
    const { hub, db, clock, alarm, waitForSlack } = await workspace(setting, idle);
    const start = clock.at;
    const [finished, waiting] = await db((c) => {
      const id = open(c);
      finish(c, id);
      return [id, open(c)];
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    clock.at = start + idleMs - 1;
    await alarm();
    expect(await db((c) => tasks.get(c, waiting!))).toMatchObject({ state: "submitted" });
    clock.at = start + idleMs;
    await alarm();
    await waitForSlack();
    expect(await db((c) => tasks.get(c, waiting!))).toMatchObject({ state: "canceled" });
    clock.at = start + days * DAY + 1;
    await alarm();
    expect(await db((c) => tasks.get(c, finished!))).toBeUndefined();
    expect(await db((c) => tasks.get(c, waiting!))).toMatchObject({ state: "canceled" });
  });

  it("removes old final tasks and their rows while keeping newer tasks and their shared Slack thread", async () => {
    const { hub, db, clock, alarm, calls, waitForSlack } = await workspace("2");
    const [parent, child, openTask] = await db((c) => {
      const parent = open(c, "whole", undefined, "worker-a"),
        child = open(c, "part", parent, "worker-a");
      const openTask = open(c, "active", undefined, "worker-b");
      finish(c, parent);
      // An old open task can still be working on a current lease.
      c.sql.exec(
        "UPDATE tasks SET state = 'working', holder = 'worker-b', lease_expires = ? WHERE id = ?",
        clock.at + 4 * DAY,
        openTask,
      );
      c.sql.exec("UPDATE inbox SET acked = 1 WHERE task_id = ?", parent);
      c.sql.exec(
        "INSERT INTO tokens (hash, person, label, task_id, created_at) VALUES ('dummy', 'U1', 'old scope', ?, ?)",
        parent,
        clock.at,
      );
      return [parent, child, openTask];
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    calls.length = 0;
    const ids = await db((c) => {
      c.sql.exec("UPDATE tasks SET updated_at = ? WHERE id = ?", clock.at + DAY, child!);
      const event = c.sql.exec("SELECT id FROM events WHERE task_id = ? ORDER BY id LIMIT 1", parent!).one().id;
      c.sql.exec(
        "INSERT INTO slack_posts (id, delivery, at) VALUES ('root:' || ?, 'root-marker', ?), ('event:' || ?, 'event-marker', ?)",
        parent!,
        clock.at,
        event,
        clock.at,
      );
      c.sql.exec(
        "INSERT INTO slack_outbox (event_id, context_id, retry_at) VALUES (?, ?, ?)",
        event,
        parent!,
        clock.at + 4 * DAY,
      );
      return {
        event,
        thread: c.sql.exec("SELECT thread_ts FROM slack_threads WHERE context_id = ?", parent!).one().thread_ts,
      };
    });

    clock.at += 2 * DAY + 1;
    await alarm();
    await waitForSlack();
    await db((c) => {
      expect(tasks.get(c, parent!)).toBeUndefined();
      expect(tasks.get(c, child!)).toMatchObject({ parentId: null, contextId: parent, state: "canceled" });
      expect(tasks.get(c, openTask!)).toMatchObject({ state: "working" });
      for (const table of ["events", "inbox", "tokens"]) {
        expect(c.sql.exec(`SELECT 1 FROM ${table} WHERE task_id = ?`, parent!).toArray()).toEqual([]);
      }
      expect(c.sql.exec("SELECT * FROM slack_outbox WHERE event_id = ?", ids.event).toArray()).toEqual([]);
      expect(c.sql.exec("SELECT id FROM slack_posts").toArray()).toEqual([{ id: `root:${parent}` }]);
      expect(c.sql.exec("SELECT thread_ts FROM slack_threads WHERE context_id = ?", parent!).one().thread_ts).toBe(
        ids.thread,
      );
      expect(c.sql.exec("SELECT * FROM inbox WHERE task_id = ?", child!).toArray()).toHaveLength(1);
      tasks.record(c, tasks.get(c, child!)!, "post", "agent:worker-a", { text: "A child still has its thread." });
    });
    expect(calls).toEqual([]);
    await hub.issue("U1", "project remaining task");
    await waitForSlack();
    expect(calls).toEqual(["chat.postMessage"]);
    calls.length = 0;

    clock.at += DAY;
    await alarm();
    await waitForSlack();
    await db((c) => {
      expect(tasks.get(c, child!)).toBeUndefined();
      expect(c.sql.exec("SELECT * FROM slack_threads WHERE context_id = ?", parent!).toArray()).toEqual([]);
      expect(count(c, "slack_posts")).toBe(0);
      expect(tasks.get(c, openTask!)).toMatchObject({ state: "working" });
    });
    expect(calls).toEqual([]);
  });

  it("keeps task numbers increasing after the workspace has no tasks left", async () => {
    const { hub, db, clock, alarm, waitForSlack } = await workspace("1");
    await db((c) => {
      for (let i = 0; i < 12; i++) finish(c, open(c));
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    clock.at += DAY + 1;
    await alarm();
    expect(await db((c) => count(c, "tasks"))).toBe(0);
    expect(await db((c) => open(c))).toBe("T-13");
  });

  it("treats a reply, button, tool and command on a deleted task like an unknown one", async () => {
    const { hub, db, clock, alarm, calls, waitForSlack } = await workspace("1");
    const token = await hub.issue("U1", "test");
    const { id, asked } = await db((c) => {
      const id = open(c),
        claim = tasks.claim(c, id, "worker-a");
      if (!claim.ok) throw new Error(claim.message);
      tasks.ask(c, id, "worker-a", claim.epoch, "OK?", true);
      const asked = tasks.events(c, id).at(-1)!.id;
      finish(c, id);
      return { id, asked };
    });
    await hub.call(token, "get_task", { task_id: id });
    await waitForSlack();
    clock.at += DAY + 1;
    await alarm();
    await waitForSlack();
    calls.length = 0;
    await hub.slackEvent({
      event_id: "reply-to-old-task",
      event: { type: "app_mention", user: "U1", channel: "C1", thread_ts: "123.0", ts: "124.0", text: "stop" },
    });
    await hub.slackAction(
      { user: { id: "U1" }, actions: [{ action_id: "approve", value: `${id} ${asked}` }] },
      "old-task-card",
    );
    await waitForSlack();
    expect(calls).toEqual([]);
    const missing = "T-999";
    expect(await hub.call(token, "get_task", { task_id: id })).toMatchObject({
      ok: false,
      error: "not_found",
      message: `There is no task ${id}.`,
    });
    for (const command of ["cancel", "go"]) {
      expect(await hub.slackCommand("U1", `${command} ${id}`, "C1")).toEqual(
        await hub.slackCommand("U1", `${command} ${missing}`, "C1"),
      );
    }
    await db((c) => {
      expect(count(c, "tasks")).toBe(0);
      expect(count(c, "events")).toBe(0);
      expect(c.sql.exec("SELECT id FROM slack_inbox WHERE input IS NULL").toArray()).toHaveLength(2);
      expect(
        slack.onAction(c, { user: { id: "U1" }, actions: [{ action_id: "approve", value: `${id} ${asked}` }] }),
      ).toBe(false);
    });
  });

  it("keeps channel, personal, pool budget and share totals after their tasks expire", async () => {
    const { hub, db, clock, alarm, waitForSlack } = await workspace("1");
    const read = async () => ({
      channel: (await hub.slackCommand("U1", "usage", "C1")).text,
      personal: (await hub.slackCommand("U1", "usage")).text,
      share: await db((c) => pools.block(c, "small-share", "U1")),
      budget: await db((c) => pools.block(c, "small-budget", "U1")),
    });
    await db((c) => {
      for (const pool of ["small-budget", "small-share"]) {
        const id = open(c),
          claim = tasks.claim(c, id, "worker-a");
        if (!claim.ok) throw new Error(claim.message);
        c.sql.exec(
          "INSERT INTO pools (name, added_by, at, budget, share) VALUES (?, 'U1', ?, ?, ?)",
          pool,
          c.now(),
          pool === "small-budget" ? 2 : 100,
          2,
        );
        c.sql.exec("INSERT INTO pool_people (pool, person) VALUES (?, 'U1')", pool);
        const report = {
          run: claim.epoch,
          counted: [],
          reported: { harness: "test", input: 1, cached: 0, written: 0, output: 1, costUsd: 3 },
        };
        expect(usage.keep(c, claim.task, "worker-a", report, { person: "U1", pool })).toEqual({ ok: true });
        finish(c, id);
      }
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    const before = await read();
    expect(before.channel).toContain("$3.00");
    expect(before.share?.message).toContain("their share");
    expect(before.budget?.message).toContain("its budget");

    clock.at += 2 * DAY;
    await alarm();
    await waitForSlack();
    expect(await db((c) => count(c, "tasks"))).toBe(0);
    expect(await read()).toEqual(before);
    clock.at += BUDGET_WINDOW_MS - 2 * DAY + 1;
    await alarm();
    expect(await db((c) => count(c, "usage_runs"))).toBe(0);
    expect(await db((c) => pools.block(c, "small-budget", "U1"))).toBeNull();
  });

  it("keeps the keyed-run evidence for a newer report and retains usage past 30 days when configured", async () => {
    const { hub, db, clock, alarm, waitForSlack } = await workspace("40");
    const start = clock.at;
    await db((c) => {
      c.sql.exec(
        "INSERT INTO prices (model, input, cached, output, added_by, at) VALUES ('model-x', 2, 1, 3, 'U1', ?)",
        start,
      );
      const id = open(c),
        first = tasks.claim(c, id, "worker-a");
      if (!first.ok) throw new Error(first.message);
      const counted = [
        {
          model: "model-x",
          secret: "FAKE",
          host: "example.test",
          input: 1_000_000,
          cached: 0,
          written: 0,
          output: 0,
          calls: 1,
        },
      ];
      expect(
        usage.keep(
          c,
          first.task,
          "worker-a",
          { run: first.epoch, counted, reported: null },
          { person: "U1", pool: null },
        ),
      ).toEqual({ ok: true });
      clock.at += 20 * DAY;
      tasks.tick(c);
      const next = tasks.claim(c, id, "worker-a");
      if (!next.ok) throw new Error(next.message);
      const reported = { harness: "test", input: 1, cached: 0, written: 0, output: 1, costUsd: 50 };
      expect(
        usage.keep(c, next.task, "worker-a", { run: next.epoch, counted: [], reported }, { person: "U1", pool: null }),
      ).toEqual({ ok: true });
      finish(c, id);
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    clock.at = start + 35 * DAY;
    await alarm();
    await waitForSlack();
    expect(await db((c) => count(c, "usage_counted"))).toBe(1);
    clock.at = start + 40 * DAY + 1;
    const before = await db((c) => usage.report(c, "U1", "C1"));
    expect(before).toContain("$0.00");
    await alarm();
    await waitForSlack();
    expect(await db((c) => count(c, "usage_counted"))).toBe(0);
    expect(await db((c) => usage.report(c, "U1", "C1"))).toBe(before);
    clock.at = start + 61 * DAY;
    await alarm();
    expect(await db((c) => count(c, "usage_runs"))).toBe(0);
    expect(await db((c) => count(c, "usage_keyed_runs"))).toBe(0);
  });

  it("cleans transient rows on an alarm without an inbound delivery or a new browser sign-in", async () => {
    const { hub, db, clock, waitForSlack, due } = await workspace();
    await hub.webSignIn("U1");
    const start = clock.at;
    await db((c) => {
      c.sql.exec("INSERT INTO slack_seen VALUES ('old', ?), ('new', ?)", start, start + 2 * DAY);
      c.sql.exec(
        "INSERT INTO slack_inbox VALUES ('done', NULL, ?, ?), ('pending', '{}', ?, ?)",
        start,
        start,
        start,
        start + 3 * DAY,
      );
      c.sql.exec("INSERT INTO slack_channels VALUES ('COLD', ?, 1), ('CFRESH', ?, 1)", start, start + 2 * DAY);
      c.sql.exec("INSERT INTO slack_members VALUES ('COLD', 'U1'), ('CFRESH', 'U1')");
      c.sql.exec("INSERT INTO slack_users VALUES ('U1', 'member', ?), ('U2', 'member', ?)", start, start + 2 * DAY);
      c.sql.exec("INSERT INTO slack_posts (id, delivery, at) VALUES ('event:999', 'orphan', ?)", start);
    });
    clock.at += 2 * DAY;
    expect(await due()).not.toBeNull();
    expect(await runDurableObjectAlarm(hub)).toBe(true);
    await waitForSlack();
    await db((c) => {
      expect(count(c, "web_sessions")).toBe(0);
      expect(c.sql.exec("SELECT event_id FROM slack_seen").toArray()).toEqual([{ event_id: "new" }]);
      expect(c.sql.exec("SELECT id FROM slack_inbox").toArray()).toEqual([{ id: "pending" }]);
      expect(c.sql.exec("SELECT channel FROM slack_members").toArray()).toEqual([{ channel: "CFRESH" }]);
      expect(c.sql.exec("SELECT channel FROM slack_channels").toArray()).toEqual([{ channel: "CFRESH" }]);
      expect(c.sql.exec("SELECT person FROM slack_users").toArray()).toEqual([{ person: "U2" }]);
      expect(count(c, "slack_posts")).toBe(0);
    });
  });

  it("lets an in-flight Slack post settle while removing another expired thread", async () => {
    const { hub, db, clock, alarm, waitForSlack, due } = await workspace("1");
    await db((c) => {
      finish(c, open(c, "held by Slack"));
      finish(c, open(c, "independent"));
    });
    let postStarted!: () => void;
    let reply!: (response: { ok: boolean; error: string }) => void;
    const posting = new Promise<void>((resolve) => {
      postStarted = resolve;
    });
    const response = new Promise<{ ok: boolean; error: string }>((resolve) => {
      reply = resolve;
    });
    await runInDurableObject(hub, (obj) => {
      Reflect.set(obj, "send", (method: string) => {
        if (method !== "chat.postMessage") return Promise.resolve({ ok: true });
        postStarted();
        return response;
      });
    });
    await hub.issue("U1", "test");
    await posting;
    try {
      clock.at += DAY + 1;
      await alarm();
      await db((c) => {
        expect(tasks.get(c, "T-1")?.state).toBe("completed");
        expect(tasks.get(c, "T-2")).toBeUndefined();
        expect(c.sql.exec("SELECT id FROM slack_posts").toArray()).toEqual([{ id: "root:T-1" }]);
      });
    } finally {
      reply({ ok: false, error: "channel_not_found" });
    }
    await waitForSlack();
    clock.at = (await due())!;
    await alarm();
    expect(await db((c) => [count(c, "tasks"), count(c, "slack_posts")])).toEqual([0, 0]);
  });

  it("caps one alarm's work even for a single task with many rows and schedules the next batch", async () => {
    const { hub, db, clock, alarm, waitForSlack, due } = await workspace("1");
    await db((c) => {
      const id = open(c, "one long task", undefined, "worker-a");
      finish(c, id);
      for (let i = 0; i < 250; i++) {
        tasks.record(c, tasks.get(c, id)!, "post", "agent:worker-a", { kind: "progress", text: "Still working." });
        tasks.deliver(c, "worker-a", "message", id, { text: "message" });
      }
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    const pairs = () => db((c) => ["tasks", "events", "inbox"].map((table) => count(c, table)));
    expect(await pairs()).toEqual([1, 252, 251]);
    clock.at += DAY + 1;
    await alarm();
    await waitForSlack();
    expect(await pairs()).toEqual([1, 152, 151]);
    expect(await due()).toBe(clock.at + 1_000);
    clock.at = (await due())!;
    await alarm();
    await waitForSlack();
    expect(await pairs()).toEqual([1, 52, 51]);
    clock.at = (await due())!;
    await alarm();
    await waitForSlack();
    expect(await pairs()).toEqual([0, 0, 0]);
    expect(await due()).toBe(clock.at + HOUR);
  });
});
