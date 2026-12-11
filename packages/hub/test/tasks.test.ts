// The hub's core, driven directly: each test gets its own object, and a clock the test moves.
import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CLOUD_LEASE_MS, IDLE_CLOSE_MS, LEASE_MS, MAX_REOFFERS, STOP_GRACE_MS, isTraceparent } from "@hypha/protocol";
import type { Ctx } from "../src/db";
import * as people from "../src/people";
import * as tasks from "../src/tasks";

let n = 0;
/** Run `fn` against a fresh object's tables with a clock that starts at `t0` and moves only when told. */
async function world<T>(fn: (c: Ctx, clock: { at: number }) => T | Promise<T>): Promise<T> {
  const stub = env.HUB.getByName(`test-${++n}`);
  return runInDurableObject(stub, (_obj, state) => {
    const clock = { at: 1_800_000_000_000 };
    return fn({ sql: state.storage.sql, now: () => clock.at }, clock);
  });
}
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r).toMatchObject({ ok: true });
  return r as Extract<T, { ok: true }>;
};
const open = (c: Ctx, over: Partial<tasks.NewTask> = {}) =>
  ok(tasks.create(c, { ask: "Fix the build", createdBy: "person:U1", assignee: "host-a", ...over })).task;

describe("the core loop", () => {
  it("opens, is claimed, posts, asks, is answered and completes", () =>
    world((c) => {
      const t = open(c);
      expect(t).toMatchObject({ id: "T-1", contextId: "T-1", state: "submitted", depth: 0, lease: null });
      expect(isTraceparent(t.traceparent)).toBe(true);
      expect(tasks.inbox(c, "host-a")).toMatchObject([{ kind: "offer", taskId: "T-1", body: { resume: false } }]);

      const { epoch } = ok(tasks.claim(c, "T-1", "host-a"));
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "host-a", epoch: 1 } });
      ok(tasks.post(c, "T-1", "host-a", epoch, "progress", "Found it."));

      expect(ok(tasks.ask(c, "T-1", "host-a", epoch, "Rebase or merge?")).task.state).toBe("input-required");
      expect(tasks.ask(c, "T-1", "host-a", epoch, "And again?")).toMatchObject({ ok: false, error: "wrong_state" });
      expect(ok(tasks.answer(c, "T-1", "person:U1", "Rebase")).task).toMatchObject({
        state: "working",
        question: null,
      });
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({
        kind: "answer",
        body: { question: "Rebase or merge?", text: "Rebase" },
      });

      expect(ok(tasks.complete(c, "T-1", "host-a", epoch, "completed", "Done.")).task).toMatchObject({
        state: "completed",
        result: "Done.",
        lease: null,
      });
      expect(tasks.events(c, "T-1").map((e) => e.type)).toEqual([
        "created",
        "claimed",
        "post",
        "asked",
        "answered",
        "completed",
      ]);
      expect(new Set(tasks.events(c, "T-1").map((e) => e.traceparent))).toEqual(new Set([t.traceparent]));
      expect(tasks.nextDue(c)).toBeNull();
    }));

  it("asks for approval as auth-required", () =>
    world((c) => {
      open(c);
      const { epoch } = ok(tasks.claim(c, "T-1", "host-a"));
      expect(ok(tasks.ask(c, "T-1", "host-a", epoch, "May I delete the branch?", true)).task.state).toBe(
        "auth-required",
      );
    }));

  it("gives an inbox item again until it is acknowledged", () =>
    world((c) => {
      open(c);
      const [item] = tasks.inbox(c, "host-a");
      expect(tasks.inbox(c, "host-a")).toHaveLength(1);
      expect(tasks.inbox(c, "someone-else", [item!.id])).toHaveLength(0);
      expect(tasks.inbox(c, "host-a")).toHaveLength(1);
      expect(tasks.inbox(c, "host-a", [item!.id])).toHaveLength(0);
    }));
});

describe("the lease", () => {
  it("ends at the hub deadline even before the alarm runs", () =>
    world((c, clock) => {
      const t = open(c),
        lease = ok(tasks.claim(c, t.id, "host-a"));
      clock.at = lease.expires;
      expect(tasks.renew(c, t.id, "host-a", lease.epoch)).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(tasks.post(c, t.id, "host-a", lease.epoch, "progress", "old run")).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      expect(tasks.get(c, t.id)?.lease?.expires).toBe(lease.expires);
    }));
  it("lets one of two claims win", () =>
    world((c) => {
      open(c, { assignee: null });
      ok(tasks.claim(c, "T-1", "host-a"));
      expect(tasks.claim(c, "T-1", "host-b")).toMatchObject({ ok: false, error: "wrong_state" });
    }));

  it("refuses a claim on a task offered to someone else", () =>
    world((c) => {
      open(c);
      expect(tasks.claim(c, "T-1", "host-b")).toMatchObject({ ok: false, error: "not_yours" });
    }));

  it("offers a lapsed task again, marks the second claim a resume, and refuses the old holder", () =>
    world((c, clock) => {
      open(c);
      const first = ok(tasks.claim(c, "T-1", "host-a"));
      expect(first.resume).toBe(false);
      expect(tasks.nextDue(c)).toBe(clock.at + LEASE_MS);

      clock.at += LEASE_MS - 1;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")!.state).toBe("working");
      ok(tasks.renew(c, "T-1", "host-a", first.epoch));
      clock.at += LEASE_MS;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "offer", body: { resume: true } });

      const second = ok(tasks.claim(c, "T-1", "host-a"));
      expect(second).toMatchObject({ resume: true, epoch: 2 });
      expect(tasks.post(c, "T-1", "host-a", first.epoch, "progress", "late")).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      expect(tasks.complete(c, "T-1", "host-a", first.epoch, "completed", "late")).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      ok(tasks.complete(c, "T-1", "host-a", second.epoch, "completed", "Done."));
    }));

  it("lets a cloud agent, which works in runs and keeps no clock, hold a task by what it says, and through a wait for a person", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "bot-ann", kind: "cloud", available: true });
      open(c, { assignee: "bot-ann" });
      const held = ok(tasks.claim(c, "T-1", "bot-ann"));
      expect(held.expires).toBe(clock.at + CLOUD_LEASE_MS);
      clock.at += CLOUD_LEASE_MS - 1;
      tasks.tick(c);
      ok(tasks.post(c, "T-1", "bot-ann", held.epoch, "progress", "Half way."));
      clock.at += CLOUD_LEASE_MS - 1;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")!.state).toBe("working"); // the post kept it

      // Its run ends when it has asked. The answer may take hours: the task stays its own, and nothing is due.
      ok(tasks.ask(c, "T-1", "bot-ann", held.epoch, "Which branch?"));
      clock.at += 3 * CLOUD_LEASE_MS;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({
        state: "input-required",
        lease: { holder: "bot-ann", epoch: held.epoch },
      });
      expect(tasks.nextDue(c)).toBeGreaterThan(clock.at);
      // The answer starts the clock again, for the run it starts.
      ok(tasks.answer(c, "T-1", "person:U1", "main"));
      expect(tasks.get(c, "T-1")!.lease!.expires).toBe(clock.at + CLOUD_LEASE_MS);
      expect(tasks.inbox(c, "bot-ann").at(-1)).toMatchObject({ kind: "answer" });

      // A run that died says nothing more: half an hour on, the task is offered to it again.
      clock.at += CLOUD_LEASE_MS;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(tasks.inbox(c, "bot-ann").at(-1)).toMatchObject({ kind: "offer", body: { resume: true } });
    }));

  it("stops offering a task that keeps being interrupted", () =>
    world((c, clock) => {
      open(c);
      for (let i = 0; i <= MAX_REOFFERS; i++) {
        expect(tasks.get(c, "T-1")!.state).toBe("submitted");
        ok(tasks.claim(c, "T-1", "host-a"));
        clock.at += LEASE_MS;
        tasks.tick(c);
      }
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "failed", reoffers: MAX_REOFFERS });
    }));
});

describe("stopping", () => {
  it("cancels at once a task nobody holds", () =>
    world((c) => {
      open(c);
      expect(ok(tasks.stop(c, "T-1", "person:U1", "Never mind.")).task).toMatchObject({
        state: "canceled",
        result: "Never mind.",
      });
      expect(tasks.claim(c, "T-1", "host-a")).toMatchObject({ ok: false, error: "wrong_state" });
    }));

  it("reaches a holder at its next renewal, and takes its report", () =>
    world((c, clock) => {
      open(c);
      const { epoch } = ok(tasks.claim(c, "T-1", "host-a"));
      expect(ok(tasks.stop(c, "T-1", "person:U1", "Wrong repo.")).task).toMatchObject({
        state: "working",
        stopBy: clock.at + STOP_GRACE_MS,
      });
      expect(tasks.renew(c, "T-1", "host-a", epoch)).toMatchObject({ ok: false, error: "stopped" });
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "stop", body: { why: "Wrong repo." } });
      expect(tasks.nextDue(c)).toBe(clock.at + STOP_GRACE_MS);
      clock.at += 10_000;
      expect(ok(tasks.complete(c, "T-1", "host-a", epoch, "canceled", "Stopped; nothing pushed.")).task.state).toBe(
        "canceled",
      );
    }));

  it("takes a stop report after the lease deadline and before the stop deadline", () =>
    world((c, clock) => {
      const t = open(c),
        lease = ok(tasks.claim(c, t.id, "host-a"));
      clock.at = lease.expires - 1;
      ok(tasks.stop(c, t.id, "person:U1", "Done here."));
      clock.at = lease.expires;
      expect(tasks.renew(c, t.id, "host-a", lease.epoch)).toMatchObject({ ok: false, error: "stopped" });
      expect(tasks.post(c, t.id, "host-a", lease.epoch, "progress", "old run")).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      expect(tasks.complete(c, t.id, "host-a", lease.epoch, "canceled", "Stopped.")).toMatchObject({ ok: true });
    }));

  it("closes a task whose holder does not report in time", () =>
    world((c, clock) => {
      open(c);
      const { epoch } = ok(tasks.claim(c, "T-1", "host-a"));
      ok(tasks.stop(c, "T-1", "person:U1", "Stop."));
      clock.at += STOP_GRACE_MS - 1;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")!.state).toBe("working");
      clock.at += 1;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")!.state).toBe("canceled");
      expect(tasks.complete(c, "T-1", "host-a", epoch, "completed", "late")).toMatchObject({
        ok: false,
        error: "wrong_state",
      });
    }));
});

describe("child tasks", () => {
  it("stay in the parent's thread and trace", () =>
    world((c) => {
      const parent = open(c);
      ok(tasks.claim(c, "T-1", "host-a"));
      const child = ok(
        tasks.create(c, { ask: "Part", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-b" }),
      ).task;
      expect(child).toMatchObject({ id: "T-2", contextId: "T-1", parentId: "T-1", depth: 1 });
      expect(child.traceparent.slice(0, 35)).toBe(parent.traceparent.slice(0, 35));
      expect(child.traceparent).not.toBe(parent.traceparent);
    }));

  it("go no deeper than the limit", () =>
    world((c) => {
      open(c);
      ok(tasks.claim(c, "T-1", "host-a"));
      ok(tasks.create(c, { ask: "1", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-a" }));
      ok(tasks.claim(c, "T-2", "host-a"));
      ok(tasks.create(c, { ask: "2", createdBy: "agent:host-a", parentId: "T-2", assignee: "host-a" }));
      ok(tasks.claim(c, "T-3", "host-a"));
      expect(tasks.create(c, { ask: "3", createdBy: "agent:host-a", parentId: "T-3" })).toMatchObject({
        ok: false,
        error: "too_deep",
      });
    }));

  it("tell their opener how they ended, and end when their parent does", () =>
    world((c) => {
      open(c);
      const p = ok(tasks.claim(c, "T-1", "host-a"));
      ok(tasks.create(c, { ask: "Part", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-b" }));
      ok(tasks.create(c, { ask: "Other part", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-c" }));
      const child = ok(tasks.claim(c, "T-2", "host-b"));
      ok(tasks.complete(c, "T-2", "host-b", child.epoch, "completed", "Part done."));
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({
        kind: "result",
        taskId: "T-2",
        body: { state: "completed", result: "Part done." },
      });
      ok(tasks.complete(c, "T-1", "host-a", p.epoch, "completed", "All done."));
      expect(tasks.get(c, "T-3")!.state).toBe("canceled");
    }));

  it("can be declined", () =>
    world((c) => {
      open(c);
      expect(tasks.decline(c, "T-1", "host-b", "no")).toMatchObject({ ok: false, error: "not_yours" });
      expect(ok(tasks.decline(c, "T-1", "host-a", "No room.")).task).toMatchObject({
        state: "rejected",
        result: "No room.",
      });
    }));
});

describe("time", () => {
  it("closes an idle child only once when the parent closes in the same sweep", () =>
    world((c, clock) => {
      const root = open(c),
        child = open(c, { parentId: root.id, createdBy: "agent:lead-a" });
      clock.at += IDLE_CLOSE_MS;
      tasks.tick(c);
      expect(tasks.events(c, child.id).filter((e) => e.type === "canceled")).toHaveLength(1);
      expect(tasks.inbox(c, "lead-a").filter((i) => i.kind === "result")).toHaveLength(1);
      expect(tasks.get(c, child.id)?.result).toContain(`${root.id} ended`);
    }));
  it("closes a task nobody took, and one nobody answered", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "host-a", kind: "cloud" });
      open(c);
      open(c);
      const { epoch } = ok(tasks.claim(c, "T-2", "host-a"));
      ok(tasks.ask(c, "T-2", "host-a", epoch, "Which one?"));
      clock.at += IDLE_CLOSE_MS - 1;
      tasks.tick(c);
      expect([tasks.get(c, "T-1")!.state, tasks.get(c, "T-2")!.state]).toEqual(["submitted", "input-required"]);
      clock.at += 1;
      tasks.tick(c);
      expect([tasks.get(c, "T-1")!.state, tasks.get(c, "T-2")!.state]).toEqual(["canceled", "canceled"]);
      expect(tasks.get(c, "T-1")!.result).toBe("Nobody took it in 24 hours.");
    }));

  it("closes after as long as the deployment says", () =>
    world((c, clock) => {
      open(c);
      const hour = 3_600_000;
      expect(tasks.nextDue(c, 2 * hour)).toBe(clock.at + 2 * hour);
      clock.at += 2 * hour - 1;
      tasks.tick(c, undefined, 2 * hour);
      expect(tasks.get(c, "T-1")!.state).toBe("submitted");
      clock.at += 1;
      tasks.tick(c, undefined, 2 * hour);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "canceled", result: "Nobody took it in 2 hours." });
    }));
});

describe("the object", () => {
  it("can be used as a plain object without being mistaken for a promise", async () => {
    const hub = env.HUB.getByName("plain-object");
    expect(await runInDurableObject(hub, (obj) => typeof Reflect.get(obj, "then"))).toBe("undefined");
  });
  it("keeps one workspace's tasks apart from another's", async () => {
    await env.HUB.getByName("ws-a").createTask({ ask: "A", createdBy: "person:U1" });
    const other = env.HUB.getByName("ws-b"),
      signIn = await other.issue("U1", "test");
    expect(await other.call(signIn, "get_task", { task_id: "T-1" })).toMatchObject({ ok: false, error: "not_found" });
  });
});
