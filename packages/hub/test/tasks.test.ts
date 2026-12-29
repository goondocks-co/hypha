// The hub's core, driven directly: each test gets its own object, and a clock the test moves.
import { env, runInDurableObject } from "cloudflare:test";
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
      const t = open(c, { project: "acme/app" });
      expect(t).toMatchObject({ id: "T-1", contextId: "T-1", state: "submitted", depth: 0, lease: null });
      expect(isTraceparent(t.traceparent)).toBe(true);
      expect(tasks.inbox(c, "host-a")).toMatchObject([
        { kind: "offer", taskId: "T-1", body: { project: "acme/app", resume: false } },
      ]);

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
});

describe("the lease", () => {
  it("offers a lapsed task again, marks the second claim a resume, and refuses the old holder", () =>
    world((c, clock) => {
      open(c);
      const first = ok(tasks.claim(c, "T-1", "host-a"));
      clock.at += LEASE_MS - 1;
      tasks.tick(c);
      ok(tasks.renew(c, "T-1", "host-a", first.epoch));
      clock.at += LEASE_MS;
      // The lease ends at its deadline, also before the alarm runs.
      const late = () => [
        tasks.post(c, "T-1", "host-a", first.epoch, "progress", "late"),
        tasks.complete(c, "T-1", "host-a", first.epoch, "completed", "late"),
      ];
      for (const r of late()) expect(r).toMatchObject({ ok: false, error: "stale_epoch" });
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "offer", body: { resume: true } });
      const second = ok(tasks.claim(c, "T-1", "host-a"));
      expect(second).toMatchObject({ resume: true, epoch: 2 });
      for (const r of late()) expect(r).toMatchObject({ ok: false, error: "stale_epoch" });
      ok(tasks.complete(c, "T-1", "host-a", second.epoch, "completed", "Done."));
    }));

  it("gives a holder that asks by its epoch the task again at once, with a new epoch, and refuses the old one", () =>
    world(async (c, clock) => {
      open(c);
      const first = ok(tasks.claim(c, "T-1", "host-a"));
      const lead = await people.issue(c, "U1", "lead of T-1", { taskId: "T-1", agent: "a-lead", epoch: first.epoch });
      // Not without an epoch, not by another, and not by an epoch it does not hold the task by.
      expect(tasks.claim(c, "T-1", "host-a")).toMatchObject({ ok: false, error: "wrong_state" });
      expect(tasks.claim(c, "T-1", "host-b", first.epoch)).toMatchObject({ ok: false, error: "wrong_state" });
      expect(tasks.claim(c, "T-1", "host-a", first.epoch + 1)).toMatchObject({ ok: false, error: "wrong_state" });
      clock.at += 10_000;
      const second = ok(tasks.claim(c, "T-1", "host-a", first.epoch));
      expect(second).toMatchObject({ resume: true, epoch: 2, expires: clock.at + LEASE_MS });
      // Whatever the run that was cut off might still send is refused, and so is what its lead was given.
      for (const late of [
        tasks.renew(c, "T-1", "host-a", first.epoch),
        tasks.post(c, "T-1", "host-a", first.epoch, "progress", "late"),
        tasks.complete(c, "T-1", "host-a", first.epoch, "completed", "late"),
      ])
        expect(late).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(await people.whoIs(c, lead)).toBeNull();
    }));

  it("gives a holder whose lease ran out its claim back when it renews, while nobody else has been given the task", () =>
    world(async (c, clock) => {
      open(c);
      const first = ok(tasks.claim(c, "T-1", "host-a"));
      const lead = await people.issue(c, "U1", "lead of T-1", { taskId: "T-1", agent: "a-lead", epoch: first.epoch });
      // A laptop closed for ten minutes. Its lease ran out at two, and the task was offered again: to it.
      clock.at += 5 * LEASE_MS;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
      expect(await people.whoIs(c, lead)).toBeNull();
      // Opened again, it goes on by the epoch it has, and is not counted as interrupted.
      ok(tasks.renew(c, "T-1", "host-a", first.epoch));
      expect(tasks.get(c, "T-1")).toMatchObject({
        state: "working",
        lease: { holder: "host-a", epoch: first.epoch, expires: clock.at + LEASE_MS },
        reoffers: 0,
      });
      ok(tasks.post(c, "T-1", "host-a", first.epoch, "progress", "Still here."));
      expect(await people.whoIs(c, lead)).toMatchObject({ taskId: "T-1", agent: "a-lead" });
    }));

  it("refuses the one that comes back when the task was claimed, given to another or stopped meanwhile", () =>
    world((c, clock) => {
      for (let i = 0; i < 3; i++) open(c);
      const held = [1, 2, 3].map((n) => ok(tasks.claim(c, `T-${n}`, "host-a")));
      clock.at += LEASE_MS;
      // Work the hub placed, which it offers to another host when the first goes away.
      tasks.tick(c, (c, t) => {
        if (t.id !== "T-2") return t.assignee;
        c.sql.exec("UPDATE tasks SET assignee = 'host-b' WHERE id = 'T-2'");
        return "host-b";
      });
      ok(tasks.claim(c, "T-1", "host-a")); // its own offer, taken by a run that began anew
      ok(tasks.stop(c, "T-3", "person:U1", "No longer wanted."));
      const back = (n: number) => tasks.renew(c, `T-${n}`, "host-a", held[n - 1]!.epoch);
      expect(back(1)).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(back(2)).toMatchObject({ ok: false, error: "stale_epoch" });
      expect(tasks.get(c, "T-2")).toMatchObject({ state: "submitted", assignee: "host-b", lease: null });
      expect(back(3)).toMatchObject({ ok: false, error: "wrong_state" });
      expect(tasks.get(c, "T-3")!.state).toBe("canceled");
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
  it("ends at once what nobody holds, asks a holder first, and closes the task when it does not report in time", () =>
    world((c, clock) => {
      for (let i = 0; i < 3; i++) open(c);
      expect(ok(tasks.stop(c, "T-1", "person:U1", "Never mind.")).task.state).toBe("canceled");
      expect(tasks.claim(c, "T-1", "host-a")).toMatchObject({ ok: false, error: "wrong_state" });

      const [two, three] = ["T-2", "T-3"].map((id) => {
        const { epoch } = ok(tasks.claim(c, id, "host-a"));
        expect(ok(tasks.stop(c, id, "person:U1", "Wrong repo.")).task.state).toBe("working");
        expect(tasks.renew(c, id, "host-a", epoch)).toMatchObject({ ok: false, error: "stopped" });
        return epoch;
      });
      expect(tasks.inbox(c, "host-a").at(-1)).toMatchObject({ kind: "stop", body: { why: "Wrong repo." } });
      const reported = ok(tasks.complete(c, "T-2", "host-a", two!, "canceled", "Stopped; nothing pushed."));
      expect(reported.task).toMatchObject({ state: "canceled", result: "Stopped; nothing pushed." });
      clock.at += STOP_GRACE_MS;
      tasks.tick(c);
      expect(tasks.get(c, "T-3")!.state).toBe("canceled");
      expect(tasks.complete(c, "T-3", "host-a", three!, "completed", "late")).toMatchObject({ ok: false });
    }));
});

describe("child tasks", () => {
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
});

describe("a task that starts from or waits for other tasks", () => {
  const APP = "acme/app";
  /** Claim a task and end it. */
  const end = (c: Ctx, id: string, agent: string, state: "completed" | "failed" | "canceled" = "completed") => {
    const { epoch } = ok(tasks.claim(c, id, agent));
    return ok(tasks.complete(c, id, agent, epoch, state, `${id} ${state}.`)).task;
  };

  it("is held back until every task it names is completed, and is then offered with what it starts from", () =>
    world((c) => {
      open(c, { project: APP });
      open(c, { project: APP, assignee: "host-b" });
      const t = open(c, { project: APP, assignee: "host-c", from: ["T-1"], after: ["T-2"] });
      expect(t).toMatchObject({ state: "submitted", waiting: true });
      const held = () => {
        expect(tasks.inbox(c, "host-c")).toEqual([]);
        expect(tasks.claim(c, "T-3", "host-c")).toMatchObject({ ok: false, error: "wrong_state" });
      };
      held();
      end(c, "T-1", "host-a");
      held();
      end(c, "T-2", "host-b");
      expect(tasks.inbox(c, "host-c")).toMatchObject([
        { kind: "offer", taskId: "T-3", body: { ask: "Fix the build", from: ["T-1"] } },
      ]);
      expect(ok(tasks.claim(c, "T-3", "host-c")).task).toMatchObject({ state: "working", from: ["T-1"] });
    }));

  it("cannot name a task that is not there, that did not succeed, or that it is opened under", () =>
    world((c) => {
      const follow = (over: Partial<tasks.NewTask>) =>
        tasks.create(c, { ask: "Next", createdBy: "agent:host-a", assignee: "host-b", ...over });
      open(c);
      end(c, "T-1", "host-a", "failed");
      open(c);
      ok(tasks.claim(c, "T-2", "host-a"));
      for (const how of ["from", "after"] as const) {
        expect(follow({ [how]: ["T-9"] })).toMatchObject({ ok: false, error: "not_found" });
        expect(follow({ [how]: ["T-1"] })).toMatchObject({ ok: false, error: "wrong_state" });
        expect(follow({ parentId: "T-2", [how]: ["T-2"] })).toMatchObject({ ok: false, error: "invalid" });
      }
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
      expect([tasks.inbox(c, "host-c"), tasks.inbox(c, "host-d")]).toEqual([[], []]);
      const heard = tasks.inbox(c, "host-a").filter((i) => i.kind === "result");
      expect(heard.map((i) => [i.taskId, i.body.state])).toEqual([
        ["T-2", "failed"],
        ["T-3", "canceled"],
        ["T-4", "canceled"],
      ]);
      expect(tasks.get(c, "T-1")!.state).toBe("working"); // the work they were part of goes on
    }));
});

describe("a task and the machine that holds it", () => {
  it("keeps a host's claim while a task opened under its own is open, and until the host has read how that ended", () =>
    world((c, clock) => {
      people.declare(c, "U1", { name: "host-a", kind: "host" });
      people.declare(c, "U1", { name: "a-lead", kind: "lead" });
      open(c);
      const held = ok(tasks.claim(c, "T-1", "host-a"));
      ok(tasks.create(c, { ask: "Part", createdBy: "agent:a-lead", parentId: "T-1", assignee: "host-b" }));
      const kept = () => {
        tasks.tick(c);
        expect(tasks.get(c, "T-1")).toMatchObject({ state: "working", lease: { holder: "host-a" }, reoffers: 0 });
      };
      // Its lead waits for the part, and the host's machine is off for days.
      clock.at += 2 * IDLE_CLOSE_MS;
      const one = ok(tasks.claim(c, "T-2", "host-b"));
      kept();
      ok(tasks.complete(c, "T-2", "host-b", one.epoch, "completed", "Part done."));
      clock.at += 2 * IDLE_CLOSE_MS;
      kept();
      ok(tasks.renew(c, "T-1", "host-a", held.epoch));
      const got = tasks.inbox(c, "a-lead").filter((i) => i.kind === "result");
      expect(got).toMatchObject([{ taskId: "T-2", body: { state: "completed", result: "Part done." } }]);
      tasks.inbox(c, "a-lead", [got[0]!.id]);
      clock.at += LEASE_MS;
      tasks.tick(c);
      expect(tasks.get(c, "T-1")).toMatchObject({ state: "submitted", lease: null, reoffers: 1 });
    }));

  it("is not to be found from another workspace", async () => {
    await env.HUB.getByName("ws-a").createTask({ ask: "A", createdBy: "person:U1" });
    const other = env.HUB.getByName("ws-b"),
      signIn = await other.issue("U1", "test");
    expect(await other.call(signIn, "get_task", { task_id: "T-1" })).toMatchObject({ ok: false, error: "not_found" });
  });
});
