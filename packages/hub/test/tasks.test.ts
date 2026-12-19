// The hub's core, driven directly: each test gets its own object, and a clock the test moves.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { used } from "./used";
import { describe, expect, it } from "vitest";
import { CLOUD_LEASE_MS, IDLE_CLOSE_MS, LEASE_MS, MAX_REOFFERS, STOP_GRACE_MS, isTraceparent } from "@hypha/protocol";
import type { Ctx } from "../src/db";
import * as people from "../src/people";
import * as tasks from "../src/tasks";

let n = 0;
/** Run `fn` against a fresh object's tables with a clock that starts at `t0` and moves only when told. */
async function world<T>(fn: (c: Ctx, clock: { at: number }) => T | Promise<T>): Promise<T> {
  const stub = await used(env.HUB.getByName(`test-${++n}`));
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
  it("ends at the hub deadline even before the alarm runs: nothing is taken by it until its holder has renewed", () =>
    world((c, clock) => {
      const t = open(c),
        lease = ok(tasks.claim(c, t.id, "host-a"));
      clock.at = lease.expires;
      expect(tasks.post(c, t.id, "host-a", lease.epoch, "progress", "old run")).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      expect(tasks.complete(c, t.id, "host-a", lease.epoch, "completed", "old run")).toMatchObject({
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

  it("gives a holder that asks by its epoch the task again at once, with a new epoch, and refuses the old one", () =>
    world(async (c, clock) => {
      open(c);
      const first = ok(tasks.claim(c, "T-1", "host-a"));
      const lead = await people.issue(c, "U1", "lead of T-1", { taskId: "T-1", agent: "a-lead", epoch: first.epoch });
      // A claim that names no epoch is refused, as a second claim always was: an offer read twice takes nothing.
      expect(tasks.claim(c, "T-1", "host-a")).toMatchObject({ ok: false, error: "wrong_state" });
      // Nor is it anyone else's to take up, or this one's by an epoch it does not hold it by.
      expect(tasks.claim(c, "T-1", "host-b", first.epoch)).toMatchObject({ ok: false, error: "wrong_state" });
      expect(tasks.claim(c, "T-1", "host-a", first.epoch + 1)).toMatchObject({ ok: false, error: "wrong_state" });
      // Ten seconds after it was killed the host is back: no lease has run out, and nothing waits for one to.
      clock.at += 10_000;
      const second = ok(tasks.claim(c, "T-1", "host-a", first.epoch));
      expect(second).toMatchObject({ resume: true, epoch: 2, expires: clock.at + LEASE_MS });
      expect(tasks.get(c, "T-1")).toMatchObject({
        state: "working",
        lease: { holder: "host-a", epoch: 2 },
        reoffers: 1,
      });
      expect(tasks.events(c, "T-1").at(-1)).toMatchObject({
        type: "claimed",
        data: { epoch: 2, resume: true, again: true },
      });
      // Whatever the run that was cut off might still send is refused, and so is what its lead was given.
      for (const late of [
        tasks.renew(c, "T-1", "host-a", first.epoch),
        tasks.post(c, "T-1", "host-a", first.epoch, "progress", "late"),
        tasks.complete(c, "T-1", "host-a", first.epoch, "completed", "late"),
      ])
        expect(late).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(await people.whoIs(c, lead)).toBeNull();
      ok(tasks.complete(c, "T-1", "host-a", second.epoch, "completed", "Done."));
    }));

  it("takes a task that waited for a person up again as one at work, and none that was stopped", () =>
    world((c) => {
      open(c);
      open(c);
      const one = ok(tasks.claim(c, "T-1", "host-a")),
        two = ok(tasks.claim(c, "T-2", "host-a"));
      ok(tasks.ask(c, "T-1", "host-a", one.epoch, "Tabs or spaces?"));
      ok(tasks.claim(c, "T-1", "host-a", one.epoch));
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", question: null });
      ok(tasks.stop(c, "T-2", "person:U1", "Wrong repo."));
      expect(tasks.claim(c, "T-2", "host-a", two.epoch)).toMatchObject({ ok: false, error: "wrong_state" });
    }));

  it("counts a task taken up again as interrupted, and fails one that is cut off again and again", () =>
    world((c) => {
      open(c);
      let held = ok(tasks.claim(c, "T-1", "host-a"));
      for (let i = 0; i < MAX_REOFFERS; i++) held = ok(tasks.claim(c, "T-1", "host-a", held.epoch));
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", reoffers: MAX_REOFFERS });
      expect(tasks.claim(c, "T-1", "host-a", held.epoch)).toMatchObject({ ok: false, error: "wrong_state" });
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "failed", reoffers: MAX_REOFFERS });
    }));

  it("gives a holder whose lease ran out its claim back when it renews, while nobody else has been given the task", () =>
    world(async (c, clock) => {
      open(c);
      const first = ok(tasks.claim(c, "T-1", "host-a"));
      const lead = await people.issue(c, "U1", "lead of T-1", { taskId: "T-1", agent: "a-lead", epoch: first.epoch });
      // A laptop closed for ten minutes. Its lease ran out at two, and the task was offered again: to it.
      clock.at += 5 * LEASE_MS;
      expect(await people.whoIs(c, lead)).toBeNull();
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(await people.whoIs(c, lead)).toBeNull();
      // Opened again, its run is as it was and renews by the epoch it has: nobody claimed the task meanwhile.
      const at = clock.at;
      expect(ok(tasks.renew(c, "T-1", "host-a", first.epoch)).expires).toBe(at + LEASE_MS);
      expect(tasks.get(c, "T-1")).toMatchObject({
        state: "working",
        lease: { holder: "host-a", epoch: first.epoch, expires: at + LEASE_MS },
        // Not an interruption after all: a laptop that sleeps four times has not failed its task.
        reoffers: 0,
      });
      expect(tasks.events(c, "T-1").slice(-2)).toMatchObject([
        { type: "lease_expired", data: { holder: "host-a", epoch: first.epoch } },
        { type: "returned", actor: "agent:host-a", data: { epoch: first.epoch } },
      ]);
      // It goes on by that epoch, and its lead by what it was given.
      ok(tasks.post(c, "T-1", "host-a", first.epoch, "progress", "Still here."));
      expect(await people.whoIs(c, lead)).toMatchObject({ taskId: "T-1", agent: "a-lead" });
      // And the same before time has dealt with a lease that ran out: nothing is offered, nothing counted.
      clock.at += LEASE_MS;
      expect(tasks.leaseCurrent(c, tasks.get(c, "T-1")!)).toBe(false);
      ok(tasks.renew(c, "T-1", "host-a", first.epoch));
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { epoch: first.epoch }, reoffers: 0 });
      expect(tasks.nextDue(c)).toBe(clock.at + LEASE_MS);
    }));

  it("refuses the one that comes back when the task was claimed, given to another, stopped or ended meanwhile", () =>
    world((c, clock) => {
      for (let i = 0; i < 5; i++) open(c);
      const held = [1, 2, 3, 4, 5].map((n) => ok(tasks.claim(c, `T-${n}`, "host-a")));
      // T-5 was told to stop while its host was away: it ends at the stop's deadline, held or not.
      ok(tasks.stop(c, "T-5", "person:U1", "Wrong repo."));
      clock.at += LEASE_MS;
      // Work the hub placed, which it offers to another host when the first goes away.
      tasks.tick(c, (c, t) => {
        if (t.id !== "T-2") return t.assignee;
        c.sql.exec("UPDATE tasks SET assignee = 'host-b' WHERE id = 'T-2'");
        return "host-b";
      });
      ok(tasks.claim(c, "T-1", "host-a")); // its own offer, read and taken by a run that began anew
      ok(tasks.stop(c, "T-3", "person:U1", "No longer wanted."));
      const back = (n: number) => tasks.renew(c, `T-${n}`, "host-a", held[n - 1]!.epoch);
      expect(back(1)).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(back(2)).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "submitted", assignee: "host-b", lease: null });
      expect(back(3)).toMatchObject({ ok: false, error: "wrong_state" });
      expect(tasks.get(c, "T-3")!.state).toBe("canceled");
      expect(back(5)).toMatchObject({ ok: false, error: "wrong_state" });
      // And an epoch nobody was ever given takes nothing: a task that was only offered is not held by renewing.
      open(c);
      expect(tasks.renew(c, "T-6", "host-a", 0)).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(tasks.renew(c, "T-4", "host-a", held[3]!.epoch + 1)).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(tasks.get(c, "T-4")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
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
      expect(tasks.nextDue(c)).toBeNull(); // not even the day a task nobody holds is given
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

describe("the session a task is worked on in", () => {
  it("is kept as its holder says it, said again when it changes, and given with the task", () =>
    world((c) => {
      open(c);
      expect(tasks.get(c, "T-1")!.session).toBeNull();
      const { epoch } = ok(tasks.claim(c, "T-1", "host-a"));
      const say = (s: unknown) => tasks.session(c, "T-1", "host-a", epoch, JSON.stringify(s));
      ok(say({ harness: "claude", id: "0b1c-1" }));
      expect(tasks.get(c, "T-1")!.session).toEqual({ harness: "claude", id: "0b1c-1", host: "host-a" });
      ok(say({ harness: "claude", id: "0b1c-1" })); // said twice, kept once
      ok(say({ harness: "claude", id: "0b1c-2", account: "work" }));
      expect(tasks.get(c, "T-1")!.session).toEqual({
        harness: "claude",
        id: "0b1c-2",
        host: "host-a",
        account: "work",
      });
      expect(
        tasks
          .events(c, "T-1")
          .filter((e) => e.type === "session")
          .map((e) => e.data.id),
      ).toEqual(["0b1c-1", "0b1c-2"]);
      // Only the holder says it, and only as what it is.
      expect(tasks.session(c, "T-1", "host-b", epoch, '{"harness":"codex","id":"x"}')).toMatchObject({ ok: false });
      expect(say({ harness: "claude" })).toMatchObject({ ok: false, error: "invalid" });
      expect(tasks.session(c, "T-1", "host-a", epoch, "not json")).toMatchObject({ ok: false, error: "invalid" });
      // It stays with the task when its holder goes away: whoever takes it up sees where it was worked on.
      ok(tasks.complete(c, "T-1", "host-a", epoch, "completed", "Done."));
      expect(tasks.get(c, "T-1")!.session).toMatchObject({ id: "0b1c-2", host: "host-a" });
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
  it("closes a task nobody took, and never one that someone holds and has asked a person about", () =>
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
      expect([tasks.get(c, "T-1")!.state, tasks.get(c, "T-2")!.state]).toEqual(["canceled", "input-required"]);
      expect(tasks.get(c, "T-1")!.result).toBe("Nobody took it in 24 hours.");
      // A month on the question still stands, nothing is due for it, and the answer is taken.
      clock.at += 30 * IDLE_CLOSE_MS;
      tasks.tick(c);
      expect(tasks.nextDue(c)).toBeNull();
      expect(ok(tasks.answer(c, "T-2", "person:U1", "The first.")).task.state).toBe("working");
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

describe("a task that starts from or waits for other tasks", () => {
  const APP = "acme/app";
  /** Claim a task and end it. */
  const end = (c: Ctx, id: string, agent: string, state: "completed" | "failed" | "canceled" = "completed") => {
    const { epoch } = ok(tasks.claim(c, id, agent));
    return ok(tasks.complete(c, id, agent, epoch, state, `${id} ${state}.`)).task;
  };

  it("is exactly what a task was when it names none", () =>
    world((c) => {
      expect(open(c)).toMatchObject({ from: [], after: [], waiting: false });
      expect(tasks.inbox(c, "host-a")[0]!.body).toEqual({ ask: "Fix the build", resume: false });
      expect(tasks.events(c, "T-1")[0]!.data).toEqual({ assignee: "host-a", parentId: null });
    }));

  it("is held back until every task it names is completed, and is then offered with what it starts from", () =>
    world((c, clock) => {
      open(c, { project: APP });
      open(c, { project: APP, assignee: "host-b" });
      // Named twice, or in both lists, a task counts once; what it starts from it also waits for.
      const t = open(c, { project: APP, assignee: "host-c", from: ["T-1", "T-1"], after: ["T-2", "T-1"] });
      expect(t).toMatchObject({ state: "submitted", assignee: "host-c", waiting: true });
      expect([t.from, t.after]).toEqual([["T-1"], ["T-1", "T-2"]]);
      expect(tasks.events(c, "T-3")[0]!.data).toEqual({ assignee: "host-c", parentId: null, waits: ["T-1", "T-2"] });

      // Nobody is offered it, and nobody can take it: not even the one it is for.
      expect(tasks.inbox(c, "host-c")).toEqual([]);
      expect(tasks.claim(c, "T-3", "host-c")).toEqual({
        ok: false,
        error: "wrong_state",
        message: "T-3 waits for T-1 and T-2 to be completed. It is offered then, and nobody can take it before.",
      });
      expect(tasks.claim(c, "T-3", "host-b")).toMatchObject({ ok: false, error: "not_yours" });

      // One of the two is done: it still waits, for the other.
      end(c, "T-1", "host-a");
      expect(tasks.get(c, "T-3")).toMatchObject({ state: "submitted", waiting: true });
      expect(tasks.inbox(c, "host-c")).toEqual([]);
      expect(tasks.claim(c, "T-3", "host-c")).toMatchObject({
        ok: false,
        message: "T-3 waits for T-2 to be completed. It is offered then, and nobody can take it before.",
      });

      // The last one is done: it is offered, and says what it starts from.
      clock.at += 5_000;
      end(c, "T-2", "host-b");
      expect(tasks.get(c, "T-3")).toMatchObject({ state: "submitted", waiting: false, updatedAt: clock.at });
      const offers = tasks.inbox(c, "host-c");
      expect(offers).toMatchObject([{ kind: "offer", taskId: "T-3" }]);
      expect(offers[0]!.body).toEqual({ ask: "Fix the build", resume: false, from: ["T-1"] });
      expect(tasks.events(c, "T-3").map((e) => [e.type, e.actor])).toEqual([
        ["created", "person:U1"],
        ["released", "hub"],
      ]);
      expect(tasks.events(c, "T-3")[1]!.data).toEqual({ after: ["T-1", "T-2"], assignee: "host-c" });
      expect(ok(tasks.claim(c, "T-3", "host-c")).task).toMatchObject({ state: "working", from: ["T-1"] });
    }));

  it("is offered at once when everything it names is completed already", () =>
    world((c) => {
      open(c, { project: APP });
      end(c, "T-1", "host-a");
      expect(open(c, { project: APP, assignee: "host-b", from: ["T-1"] })).toMatchObject({
        from: ["T-1"],
        after: ["T-1"],
        waiting: false,
      });
      expect(tasks.inbox(c, "host-b")[0]!.body).toEqual({ ask: "Fix the build", resume: false, from: ["T-1"] });
      expect(tasks.events(c, "T-2").map((e) => e.type)).toEqual(["created"]);
      expect(tasks.events(c, "T-2")[0]!.data).toEqual({ assignee: "host-b", parentId: null });
    }));

  it("refuses to name a task that is not there, one that ended any other way, or one it is opened under", () =>
    world((c) => {
      const follow = (over: Partial<tasks.NewTask>) =>
        tasks.create(c, { ask: "Next", createdBy: "agent:host-a", assignee: "host-b", ...over });
      for (const how of ["from", "after"] as const) {
        expect(follow({ [how]: ["T-9"] })).toEqual({ ok: false, error: "not_found", message: "There is no task T-9." });
      }
      // The three ends that are not "completed": failed, stopped, declined.
      open(c);
      end(c, "T-1", "host-a", "failed");
      ok(tasks.stop(c, open(c).id, "person:U1", "Never mind."));
      ok(tasks.decline(c, open(c).id, "host-a", "No room."));
      for (const [id, state] of [
        ["T-1", "failed"],
        ["T-2", "canceled"],
        ["T-3", "rejected"],
      ])
        for (const how of ["from", "after"] as const)
          expect(follow({ [how]: [id!] }), `${how} ${id}`).toEqual({
            ok: false,
            error: "wrong_state",
            message: `${id} ended as ${state}: nothing can start from it or wait for it. Leave it out, or have that work done again and name the new task.`,
          });

      // The task it is opened under cannot be completed while it waits: nor can the one above that.
      open(c);
      ok(tasks.claim(c, "T-4", "host-a"));
      expect(follow({ parentId: "T-4", after: ["T-4"] })).toEqual({
        ok: false,
        error: "invalid",
        message:
          "T-4 is the task this one is opened under: it cannot be completed while a task under it waits for it. Name only tasks opened beside this one, or leave T-4 out.",
      });
      ok(follow({ parentId: "T-4", assignee: "host-a" })); // T-5
      ok(tasks.claim(c, "T-5", "host-a"));
      expect(follow({ parentId: "T-5", from: ["T-4"] })).toMatchObject({
        ok: false,
        error: "invalid",
        message: expect.stringContaining("T-4 is above the task this one is opened under"),
      });
      // One opened beside it is what it is for.
      ok(follow({ parentId: "T-4" })); // T-6
      expect(ok(follow({ parentId: "T-4", from: ["T-6"] })).task).toMatchObject({ waiting: true, from: ["T-6"] });
      expect(c.sql.exec("SELECT COUNT(*) AS n FROM tasks").one().n).toBe(7); // a refusal opens nothing
    }));

  it("starts only from tasks of its own project, and may wait for any", () =>
    world((c) => {
      open(c, { project: APP });
      const other = { ask: "Next", createdBy: "person:U1" as const, project: "acme/site" };
      expect(tasks.create(c, { ...other, from: ["T-1"] })).toEqual({
        ok: false,
        error: "invalid",
        message:
          "T-1 is work on acme/app and this task is for acme/site: a task starts from branches of its own project. Give this task the same project, or name T-1 in `after` to wait for it without its branch.",
      });
      expect(tasks.create(c, { ...other, project: null, from: ["T-1"] })).toMatchObject({
        ok: false,
        error: "invalid",
      });
      expect(ok(tasks.create(c, { ...other, after: ["T-1"] })).task).toMatchObject({ from: [], after: ["T-1"] });
      expect(ok(tasks.create(c, { ...other, project: "Acme/App", from: ["T-1"] })).task.from).toEqual(["T-1"]);
      // A task opened under another is of its project, as ever: so it may start from one opened beside it.
      ok(tasks.claim(c, "T-1", "host-a"));
      ok(tasks.create(c, { ask: "Part", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-b" }));
      expect(
        ok(tasks.create(c, { ask: "Next part", createdBy: "agent:host-a", parentId: "T-1", from: ["T-4"] })).task,
      ).toMatchObject({ project: APP, from: ["T-4"], waiting: true });
    }));

  it("is canceled when a task it waits for ends any other way, and so is what waits for it; the opener hears of each", () =>
    world((c) => {
      open(c);
      ok(tasks.claim(c, "T-1", "host-a"));
      const part = (over: Partial<tasks.NewTask>) =>
        ok(tasks.create(c, { ask: "Part", createdBy: "agent:host-a", parentId: "T-1", ...over })).task;
      part({ assignee: "host-b" }); // T-2
      part({ assignee: "host-c", after: ["T-2"] }); // T-3
      part({ assignee: "host-d", from: ["T-3"] }); // T-4
      end(c, "T-2", "host-b", "failed");
      expect(tasks.get(c, "T-3")).toMatchObject({
        state: "canceled",
        waiting: false,
        result: "T-2, which this waited for, ended (failed).",
      });
      expect(tasks.get(c, "T-4")).toMatchObject({
        state: "canceled",
        result: "T-3, which this waited for, ended (canceled).",
      });
      expect(tasks.events(c, "T-3").map((e) => [e.type, e.actor])).toEqual([
        ["created", "agent:host-a"],
        ["canceled", "hub"],
      ]);
      // Neither was ever offered. Whoever opened them is told how each ended, and under which task it was opened.
      expect([tasks.inbox(c, "host-c"), tasks.inbox(c, "host-d")]).toEqual([[], []]);
      expect(
        tasks
          .inbox(c, "host-a")
          .filter((i) => i.kind === "result")
          .map((i) => [i.taskId, i.body]),
      ).toEqual([
        ["T-2", { state: "failed", result: "T-2 failed.", parent: "T-1" }],
        ["T-3", { state: "canceled", result: "T-2, which this waited for, ended (failed).", parent: "T-1" }],
        ["T-4", { state: "canceled", result: "T-3, which this waited for, ended (canceled).", parent: "T-1" }],
      ]);
      expect(tasks.get(c, "T-1")!.state).toBe("working"); // the work they were part of goes on
    }));

  it("can be stopped while it waits, and ends with the task it was opened under", () =>
    world((c) => {
      open(c);
      const { epoch } = ok(tasks.claim(c, "T-1", "host-a"));
      for (const after of [[], ["T-2"], ["T-3"], ["T-2"]])
        ok(tasks.create(c, { ask: "Part", createdBy: "agent:host-a", parentId: "T-1", assignee: "host-b", after }));
      expect(ok(tasks.stop(c, "T-3", "person:U1", "Not needed.")).task).toMatchObject({
        state: "canceled",
        result: "Not needed.",
      });
      expect(tasks.get(c, "T-4")).toMatchObject({
        state: "canceled",
        result: "T-3, which this waited for, ended (canceled).",
      });
      expect(tasks.get(c, "T-5")).toMatchObject({ state: "submitted", waiting: true });
      ok(tasks.complete(c, "T-1", "host-a", epoch, "completed", "Done."));
      expect(tasks.get(c, "T-5")).toMatchObject({
        state: "canceled",
        waiting: false,
        result: "T-1 ended (completed).",
      });
    }));

  it("says under which task an ended task was opened, to whoever opened it: none for a first task", () =>
    world((c) => {
      open(c, { createdBy: "agent:ann-s" });
      end(c, "T-1", "host-a");
      expect(tasks.inbox(c, "ann-s")[0]).toMatchObject({ kind: "result", taskId: "T-1" });
      expect(tasks.inbox(c, "ann-s")[0]!.body).toEqual({ state: "completed", result: "T-1 completed.", parent: null });
    }));

  it("is not closed for being idle while it waits: its time to be taken starts when it is offered", () =>
    world((c, clock) => {
      const hour = 3_600_000;
      people.declare(c, "U1", { name: "host-a", kind: "host" });
      open(c);
      open(c, { assignee: "host-b", after: ["T-1"] });
      const { epoch } = ok(tasks.claim(c, "T-1", "host-a"));
      // The first is worked on for longer than a task may sit untaken. The one that waits for it is left alone.
      for (let i = 0; i < 3 * (hour / LEASE_MS); i++) {
        clock.at += LEASE_MS - 1_000;
        ok(tasks.renew(c, "T-1", "host-a", epoch));
        tasks.tick(c, undefined, hour);
        expect(tasks.nextDue(c, hour)).toBe(clock.at + LEASE_MS); // only the lease is due: nothing about the one that waits
      }
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "submitted", waiting: true });

      ok(tasks.complete(c, "T-1", "host-a", epoch, "completed", "Done."));
      const offered = clock.at;
      expect(tasks.nextDue(c, hour)).toBe(offered + hour);
      clock.at = offered + hour - 1;
      tasks.tick(c, undefined, hour);
      expect(tasks.get(c, "T-2")!.state).toBe("submitted");
      clock.at += 1;
      tasks.tick(c, undefined, hour);
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "canceled", result: "Nobody took it in an hour." });
    }));
});

describe("holding a task without a heartbeat", () => {
  /** What the alarm does, and then: nothing is due at once, and every claim left standing is one `leaseCurrent` agrees with. */
  const alarm = (c: Ctx, clock: { at: number }) => {
    tasks.tick(c);
    const due = tasks.nextDue(c);
    expect(due === null || due > clock.at, `due at ${due}, and it is ${clock.at}`).toBe(true);
    for (const r of c.sql.exec("SELECT id FROM tasks WHERE holder IS NOT NULL AND stop_by IS NULL").toArray())
      expect(tasks.leaseCurrent(c, tasks.get(c, r.id as string)!), `${r.id} is still held`).toBe(true);
    return due;
  };
  const part = (c: Ctx, by: string, over: Partial<tasks.NewTask> = {}) =>
    ok(tasks.create(c, { ask: "Part", createdBy: `agent:${by}`, parentId: "T-1", assignee: "host-b", ...over })).task;

  it("lets a session keep its task as a cloud agent does: by what it says, and through a wait for a person", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "ann-s", kind: "session" });
      people.declare(c, "U1", { name: "ann-s-w-1a2b", kind: "worker" }); // a session that one launched is a session
      open(c, { assignee: "ann-s" });
      open(c, { assignee: "ann-s-w-1a2b" });
      expect(ok(tasks.claim(c, "T-2", "ann-s-w-1a2b")).expires).toBe(clock.at + CLOUD_LEASE_MS);
      ok(tasks.stop(c, "T-2", "person:U1", "Only the first is followed here."));
      const held = ok(tasks.claim(c, "T-1", "ann-s"));
      expect(held.expires).toBe(clock.at + CLOUD_LEASE_MS);
      clock.at += STOP_GRACE_MS;
      expect(alarm(c, clock)).toBe(held.expires);

      clock.at = held.expires - 1;
      ok(tasks.post(c, "T-1", "ann-s", held.epoch, "progress", "Half way."));
      clock.at += CLOUD_LEASE_MS - 1;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")!.state).toBe("working"); // the post kept it
      expect(ok(tasks.renew(c, "T-1", "ann-s", held.epoch)).expires).toBe(clock.at + CLOUD_LEASE_MS);

      ok(tasks.ask(c, "T-1", "ann-s", held.epoch, "Which branch?"));
      clock.at += 3 * CLOUD_LEASE_MS;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "input-required", lease: { holder: "ann-s" } });
      ok(tasks.answer(c, "T-1", "person:U1", "main"));
      expect(tasks.get(c, "T-1")!.lease!.expires).toBe(clock.at + CLOUD_LEASE_MS);

      // A session that went away says nothing more: half an hour on, its task is offered again.
      clock.at += CLOUD_LEASE_MS;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(tasks.post(c, "T-1", "ann-s", held.epoch, "progress", "late")).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
    }));

  for (const kind of ["session", "cloud"] as const)
    it(`keeps a ${kind === "cloud" ? "cloud agent" : "session"}'s claim while a task opened under its own is open, and starts its time again when one ends`, () =>
      world((c, clock) => {
        people.declare(c, "U1", { name: "lead", kind });
        open(c, { assignee: "lead" });
        const held = ok(tasks.claim(c, "T-1", "lead"));
        part(c, "lead"); // T-2
        part(c, "lead", { assignee: "host-c", after: ["T-2"] }); // T-3: held back, and still open
        const opened = clock.at;

        // Hours pass with not a word from the holder. It is waiting for them, as it would for a person.
        clock.at += 6 * CLOUD_LEASE_MS;
        expect(alarm(c, clock)).toBe(opened + IDLE_CLOSE_MS); // only "nobody took T-2" is ahead
        expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "lead", epoch: held.epoch } });
        expect(tasks.get(c, "T-1")!.lease!.expires).toBeLessThan(clock.at);
        expect(tasks.leaseCurrent(c, tasks.get(c, "T-1")!)).toBe(true);

        // The first of them ends: the holder has half an hour from now, though the other is still open.
        const one = ok(tasks.claim(c, "T-2", "host-b"));
        ok(tasks.complete(c, "T-2", "host-b", one.epoch, "completed", "Part done."));
        expect(tasks.get(c, "T-1")!.lease!.expires).toBe(clock.at + CLOUD_LEASE_MS);
        expect(tasks.inbox(c, "host-c")).toMatchObject([{ kind: "offer", taskId: "T-3" }]);
        clock.at += 4 * CLOUD_LEASE_MS;
        alarm(c, clock);
        expect(tasks.get(c, "T-1")!.state).toBe("working");

        // The last one ends: from then the claim lasts as long as any, and what the holder says is taken.
        const two = ok(tasks.claim(c, "T-3", "host-c"));
        ok(tasks.complete(c, "T-3", "host-c", two.epoch, "completed", "Other part done."));
        expect(tasks.nextDue(c)).toBe(clock.at + CLOUD_LEASE_MS);
        clock.at += CLOUD_LEASE_MS - 1;
        alarm(c, clock);
        ok(tasks.post(c, "T-1", "lead", held.epoch, "progress", "Both parts are in."));
        ok(tasks.complete(c, "T-1", "lead", held.epoch, "completed", "All done."));
        expect(alarm(c, clock)).toBeNull();
      }));

  it("offers the task again when its holder never comes back for what it waited for", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "ann-s", kind: "session" });
      open(c, { assignee: "ann-s" });
      ok(tasks.claim(c, "T-1", "ann-s"));
      part(c, "ann-s"); // T-2: nobody takes it
      part(c, "ann-s", { after: ["T-2"] }); // T-3
      clock.at += IDLE_CLOSE_MS - 1;
      alarm(c, clock);
      expect([tasks.get(c, "T-1")!.state, tasks.get(c, "T-2")!.state]).toEqual(["working", "submitted"]);
      // The part nobody took is closed, and what waited for it with it. Nothing is open under the first any more.
      clock.at += 1;
      expect(alarm(c, clock)).toBe(clock.at + CLOUD_LEASE_MS);
      expect([tasks.get(c, "T-2")!.state, tasks.get(c, "T-3")!.state]).toEqual(["canceled", "canceled"]);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "ann-s" } });
      clock.at += CLOUD_LEASE_MS;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(tasks.inbox(c, "ann-s").at(-1)).toMatchObject({ kind: "offer", taskId: "T-1", body: { resume: true } });
    }));

  it("keeps a host's claim while a task opened under its own is open, and until the host has read how that ended", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "host-a", kind: "host" });
      people.declare(c, "U1", { name: "a-lead", kind: "lead" });
      open(c);
      const held = ok(tasks.claim(c, "T-1", "host-a"));
      expect(held.expires).toBe(clock.at + LEASE_MS);
      // Its lead opens a part and waits for it. The host is stopped: nothing is renewed for two days.
      part(c, "a-lead");
      clock.at += 2 * IDLE_CLOSE_MS;
      const one = ok(tasks.claim(c, "T-2", "host-b"));
      expect(alarm(c, clock)).toBe(clock.at + LEASE_MS); // the part's own lease, and nothing of the task above it
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "host-a" }, reoffers: 0 });
      // The part ends while it is still away. How it ended waits in the lead's inbox, which the host reads,
      // and the claim stands until it has: the end of a part gives no time, and takes none away.
      ok(tasks.complete(c, "T-2", "host-b", one.epoch, "completed", "Part done."));
      expect(tasks.get(c, "T-1")!.lease!.expires).toBe(held.expires);
      clock.at += 2 * IDLE_CLOSE_MS;
      expect(alarm(c, clock)).toBeNull();
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "host-a" }, reoffers: 0 });
      // Back: it renews by the epoch it kept, then reads the result. From then on its claim is a host's again.
      const at = clock.at;
      expect(ok(tasks.renew(c, "T-1", "host-a", held.epoch)).expires).toBe(at + LEASE_MS);
      const got = tasks.inbox(c, "a-lead").filter((i) => i.kind === "result");
      expect(got).toMatchObject([{ taskId: "T-2", body: { state: "completed", result: "Part done.", parent: "T-1" } }]);
      tasks.inbox(c, "a-lead", [got[0]!.id]);
      expect(alarm(c, clock)).toBe(at + LEASE_MS);
      clock.at += LEASE_MS;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
    }));

  it("does not hold a host's task for a part of another task, or for one that ended and was read", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "host-a", kind: "host" });
      open(c);
      open(c);
      ok(tasks.claim(c, "T-1", "host-a"));
      ok(tasks.claim(c, "T-2", "host-a"));
      ok(tasks.create(c, { ask: "Part", createdBy: "agent:a-lead", parentId: "T-2", assignee: "host-b" }));
      clock.at += LEASE_MS;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "working", lease: { holder: "host-a" } });
    }));

  it("keeps a host's claim while its task waits for a person, with the host away and nothing renewed", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "host-a", kind: "host" });
      open(c);
      const held = ok(tasks.claim(c, "T-1", "host-a"));
      ok(tasks.ask(c, "T-1", "host-a", held.epoch, "Tabs or spaces?"));
      // Two days with the machine off: the task is neither offered again nor closed, and nothing is due.
      clock.at += 2 * IDLE_CLOSE_MS;
      expect(alarm(c, clock)).toBeNull();
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "input-required", lease: { holder: "host-a" }, reoffers: 0 });
      // The answer comes while it is still away. It waits in the host's inbox, and the claim stands until it is read.
      ok(tasks.answer(c, "T-1", "person:U1", "Spaces."));
      clock.at += 2 * IDLE_CLOSE_MS;
      expect(alarm(c, clock)).toBeNull();
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "host-a" }, reoffers: 0 });
      // Back: it renews by the epoch it kept, then reads the answer. From then on its claim is a host's again.
      const at = clock.at;
      expect(ok(tasks.renew(c, "T-1", "host-a", held.epoch)).expires).toBe(at + LEASE_MS);
      const got = tasks.inbox(c, "host-a").filter((i) => i.kind === "answer");
      expect(got).toMatchObject([{ taskId: "T-1", body: { question: "Tabs or spaces?", text: "Spaces." } }]);
      tasks.inbox(c, "host-a", [got[0]!.id]);
      expect(alarm(c, clock)).toBe(at + LEASE_MS);
      clock.at += LEASE_MS;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
    }));

  it("ends a host's waiting task on a stop within the minute, and hands on an answer a host read and did nothing with", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "host-a", kind: "host" });
      open(c);
      open(c);
      const one = ok(tasks.claim(c, "T-1", "host-a")),
        two = ok(tasks.claim(c, "T-2", "host-a"));
      ok(tasks.ask(c, "T-1", "host-a", one.epoch, "Which one?"));
      ok(tasks.ask(c, "T-2", "host-a", two.epoch, "And here?"));
      clock.at += 3 * IDLE_CLOSE_MS;
      ok(tasks.stop(c, "T-1", "person:U1", "No longer wanted."));
      expect(tasks.nextDue(c)).toBe(clock.at + STOP_GRACE_MS);
      clock.at += STOP_GRACE_MS;
      alarm(c, clock);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "canceled" });
      // A host that reads the answer and never renews is found as any host that went away is.
      ok(tasks.answer(c, "T-2", "person:U1", "Yes."));
      tasks.inbox(
        c,
        "host-a",
        tasks.inbox(c, "host-a").map((i) => i.id),
      );
      alarm(c, clock);
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
    }));

  it("still ends on a stop within the minute, whatever its holder waits for", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "ann-s", kind: "session" });
      open(c, { assignee: "ann-s" });
      const held = ok(tasks.claim(c, "T-1", "ann-s"));
      part(c, "ann-s");
      clock.at += 2 * CLOUD_LEASE_MS;
      ok(tasks.stop(c, "T-1", "person:U1", "Wrong repo."));
      expect(tasks.renew(c, "T-1", "ann-s", held.epoch)).toMatchObject({ ok: false, error: "stopped" });
      expect(tasks.nextDue(c)).toBe(clock.at + STOP_GRACE_MS);
      clock.at += STOP_GRACE_MS;
      expect(tasks.leaseCurrent(c, tasks.get(c, "T-1")!)).toBe(false);
      alarm(c, clock);
      expect([tasks.get(c, "T-1")!.state, tasks.get(c, "T-2")!.state]).toEqual(["canceled", "canceled"]);
    }));
});

describe("the object", () => {
  it("can be used as a plain object without being mistaken for a promise", async () => {
    const hub = env.HUB.getByName("plain-object");
    expect(await runInDurableObject(hub, (obj) => typeof Reflect.get(obj, "then"))).toBe("undefined");
  });
  it("is not woken at once, again and again, by work that only waits for other work", async () => {
    const hub = env.HUB.getByName("held-back"),
      ann = await hub.issue("U1", "test");
    await hub.call(ann, "declare", { agent: "ann-s", kind: "session", available: true });
    await hub.call(ann, "create_task", { agent: "ann-s", ask: "Whole", assignee: "ann-s" });
    await hub.call(ann, "claim", { agent: "ann-s", task_id: "T-1" });
    await hub.call(ann, "create_task", { agent: "ann-s", ask: "Part", parent_id: "T-1", assignee: "ann-s" });
    await hub.call(ann, "create_task", { agent: "ann-s", ask: "Next", parent_id: "T-1", after: ["T-2"] });
    // As if days had passed without a word: the first task's claim is long past its time, and the one held back
    // was last touched long ago. Neither is anything for time to act on while the part between them is open.
    await runInDurableObject(hub, (_obj, state) => {
      state.storage.sql.exec("UPDATE tasks SET lease_expires = 1 WHERE id = 'T-1'");
      state.storage.sql.exec("UPDATE tasks SET updated_at = 1 WHERE id = 'T-3'");
    });
    expect(await runDurableObjectAlarm(hub)).toBe(true);
    const states = async () => {
      const r = (await hub.call(ann, "get_task", { task_id: "T-1" })) as any;
      return r.thread.map((t: any) => [t.id, t.state, t.holder, t.waiting]);
    };
    expect(await states()).toEqual([
      ["T-1", "working", "ann-s", false],
      ["T-2", "submitted", null, false],
      ["T-3", "submitted", null, true],
    ]);
    // What is next due is far off: housekeeping within the hour, and the part nobody took a day on.
    await expect
      .poll(() => runInDurableObject(hub, async (_obj, state) => ((await state.storage.getAlarm()) ?? 0) - Date.now()))
      .toBeGreaterThan(30 * 60_000);
  });

  it("keeps one workspace's tasks apart from another's", async () => {
    await env.HUB.getByName("ws-a").createTask({ ask: "A", createdBy: "person:U1" });
    const other = env.HUB.getByName("ws-b"),
      signIn = await other.issue("U1", "test");
    expect(await other.call(signIn, "get_task", { task_id: "T-1" })).toMatchObject({ ok: false, error: "not_found" });
  });
});
