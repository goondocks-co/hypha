import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { used } from "./used";
import { describe, expect, it } from "vitest";
import { BUDGET_WINDOW_MS } from "@hypha/protocol";
import type { Ctx } from "../src/db";
import * as pools from "../src/pools";
import * as tasks from "../src/tasks";
import * as usage from "../src/usage";

const DAY = 86_400_000;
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
  it("closes work that waited too long, and removes finished work only after the configured days", async () => {
    const { hub, db, clock, alarm, waitForSlack } = await workspace("2.5");
    const start = clock.at;
    const [finished, waiting] = await db((c) => {
      const id = open(c);
      finish(c, id);
      return [id, open(c)];
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    clock.at = start + DAY;
    await alarm();
    await waitForSlack();
    expect(await db((c) => tasks.get(c, waiting!))).toMatchObject({ state: "canceled" });
    expect(await db((c) => tasks.get(c, finished!))).toBeDefined();
    clock.at = start + 2.5 * DAY + 1;
    await alarm();
    expect(await db((c) => tasks.get(c, finished!))).toBeUndefined();
    expect(await db((c) => tasks.get(c, waiting!))).toMatchObject({ state: "canceled" });
  });

  it("removes old finished tasks with all that was kept of them, and leaves newer ones, open ones and their thread", async () => {
    const { hub, db, clock, alarm, waitForSlack } = await workspace("2");
    const [parent, child, openTask] = await db((c) => {
      const parent = open(c, "whole", undefined, "worker-a"),
        child = open(c, "part", parent, "worker-a"),
        openTask = open(c, "active", undefined, "worker-b");
      finish(c, parent);
      // An old open task can still be working on a current lease.
      c.sql.exec(
        "UPDATE tasks SET state = 'working', holder = 'worker-b', lease_expires = ? WHERE id = ?",
        clock.at + 4 * DAY,
        openTask,
      );
      c.sql.exec("UPDATE inbox SET acked = 1 WHERE task_id = ?", parent);
      c.sql.exec("INSERT INTO tokens (hash, person, label, task_id, created_at) VALUES ('h', 'U1', 'x', ?, 1)", parent);
      return [parent, child, openTask];
    });
    await hub.issue("U1", "test");
    await waitForSlack();
    await db((c) => c.sql.exec("UPDATE tasks SET updated_at = ? WHERE id = ?", clock.at + DAY, child!));
    const threads = () =>
      db((c) => c.sql.exec("SELECT 1 FROM slack_threads WHERE context_id = ?", parent!).toArray().length);

    clock.at += 2 * DAY + 1;
    await alarm();
    await waitForSlack();
    await db((c) => {
      expect(tasks.get(c, parent!)).toBeUndefined();
      expect(tasks.get(c, child!)).toMatchObject({ parentId: null, contextId: parent, state: "canceled" });
      expect(tasks.get(c, openTask!)).toMatchObject({ state: "working" });
      for (const table of ["events", "inbox", "tokens"])
        expect(c.sql.exec(`SELECT 1 FROM ${table} WHERE task_id = ?`, parent!).toArray()).toEqual([]);
    });
    expect(await threads()).toBe(1);

    clock.at += DAY;
    await alarm();
    await waitForSlack();
    expect(await db((c) => tasks.get(c, child!))).toBeUndefined();
    expect(await db((c) => tasks.get(c, openTask!))).toMatchObject({ state: "working" });
    expect(await threads()).toBe(0);
  });

  it("treats a deleted task like one that never was, and never gives its number again", async () => {
    const { hub, db, clock, alarm, calls, waitForSlack } = await workspace("1");
    const token = await hub.issue("U1", "test");
    const id = await db((c) => {
      const id = open(c);
      finish(c, id);
      return id;
    });
    await waitForSlack();
    clock.at += DAY + 1;
    await alarm();
    await waitForSlack();
    calls.length = 0;
    await hub.slackEvent({
      event_id: "reply-to-old-task",
      event: { type: "app_mention", user: "U1", channel: "C1", thread_ts: "123.0", ts: "124.0", text: "stop" },
    });
    await waitForSlack();
    expect(calls).toEqual([]);
    expect(await hub.call(token, "get_task", { task_id: id })).toMatchObject({ ok: false, error: "not_found" });
    expect(await db((c) => count(c, "tasks"))).toBe(0);
    expect(await db((c) => open(c))).toBe("T-2");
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
});
