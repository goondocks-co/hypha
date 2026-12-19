import { env, runInDurableObject } from "cloudflare:test";
import { used } from "./used";
import { describe, expect, it } from "vitest";
import type { Ctx } from "../src/db";
import * as people from "../src/people";
import * as tasks from "../src/tasks";

let n = 0;
async function world<T>(fn: (c: Ctx, clock: { at: number }) => T | Promise<T>): Promise<T> {
  const stub = await used(env.HUB.getByName(`people-${++n}`));
  return runInDurableObject(stub, (_obj, state) => {
    const clock = { at: 1_800_000_000_000 };
    return fn({ sql: state.storage.sql, now: () => clock.at }, clock);
  });
}

describe("operators", () => {
  it("are the member IDs the setting names, for this workspace", () => {
    expect(people.operators(undefined, "T1")).toEqual([]);
    expect(people.operators("", "T1")).toEqual([]);
    expect(people.operators("U1, U2\nW3", "T1")).toEqual(["U1", "U2", "W3"]);
    expect(people.operators("T1.U1 T2.U2,U3", "T1")).toEqual(["U1", "U3"]);
    // Anything that is not a member ID names nobody: a name, a mention, a lower-case id.
    expect(people.operators("ann @ann <@U1> u1 T1. .U1 T1.T2.U1", "T1")).toEqual([]);
  });
});

describe("signing in", () => {
  it("refuses a token that was taken back", () =>
    world(async (c) => {
      const a = await people.issue(c, "U1", "mac"),
        b = await people.issue(c, "U1", "vm"),
        other = await people.issue(c, "U2", "mac");
      expect(people.signIns(c, "U1").map((s) => s.label)).toEqual(["mac", "vm"]);
      expect(people.revoke(c, "U1", "mac")).toBe(1);
      expect(await people.whoIs(c, a)).toBeNull();
      expect(await people.whoIs(c, b)).toMatchObject({ person: "U1" });
      expect(people.revoke(c, "U1")).toBe(1);
      expect(await people.whoIs(c, b)).toBeNull();
      expect(await people.whoIs(c, other)).toMatchObject({ person: "U2" });
      expect(await people.whoIs(c, "hyp_made_up")).toBeNull();
    }));

  it("makes a token for one task that goes when the task ends", () =>
    world(async (c) => {
      people.declare(c, "U1", { name: "host-a", kind: "host" });
      tasks.create(c, { ask: "One", createdBy: "person:U1", assignee: "host-a" });
      const lease = tasks.claim(c, "T-1", "host-a");
      if (!lease.ok) throw new Error(lease.message);
      const t = await people.issue(c, "U1", "lead of T-1", { taskId: "T-1", agent: "lead-t-1", epoch: lease.epoch });
      const who = (await people.whoIs(c, t))!;
      expect(who).toMatchObject({ person: "U1", taskId: "T-1", agent: "lead-t-1" });
      expect(people.mayActAs(c, who, "lead-t-1")).toBe(true);
      // It is not the person's sign-in: it cannot act as their host, and is not listed among their sign-ins.
      expect(people.mayActAs(c, who, "host-a")).toBe(false);
      expect(people.signIns(c, "U1")).toEqual([]);
      people.revokeForTask(c, "T-1");
      expect(await people.whoIs(c, t)).toBeNull();
    }));
});

describe("agents", () => {
  it("keeps a name for the person who first used it", () =>
    world(async (c, clock) => {
      expect(
        people.declare(c, "U1", { name: "host-a", kind: "host", card: { projects: ["o/r"] }, available: true }),
      ).toMatchObject({ ok: true, agent: { owner: "U1", kind: "host", available: true, here: true } });
      expect(people.declare(c, "U2", { name: "host-a" })).toMatchObject({ ok: false, error: "not_yours" });
      expect(people.declare(c, "U1", { name: "Bad Name" })).toMatchObject({ ok: false, error: "invalid" });
      // Saying it again keeps what was said before.
      clock.at += 200_000;
      expect(people.agent(c, "host-a")!.here).toBe(false);
      expect(people.declare(c, "U1", { name: "host-a" })).toMatchObject({
        ok: true,
        agent: { kind: "host", card: { projects: ["o/r"] }, available: true, here: true },
      });
      const mine = await people.whoIs(c, await people.issue(c, "U1", "mac")),
        theirs = await people.whoIs(c, await people.issue(c, "U2", "mac"));
      expect(people.mayActAs(c, mine!, "host-a")).toBe(true);
      expect(people.mayActAs(c, theirs!, "host-a")).toBe(false);
    }));

  it("keeps a session's name from the next session for a while after it went without saying so, and no longer", () =>
    world((c, clock) => {
      // What a session's hook does: ask for the name, list under it, and have it kept for this session.
      const start = (session: string) => {
        const name = people.nameFor(c, "U1", { session, project: "acme/app", login: "ann" });
        people.declare(c, "U1", { name, kind: "session", available: true });
        people.bind(c, "U1", name, session);
        return name;
      };
      expect(start("session-one")).toBe("app-ann");
      // Not heard from for longer than "here" lasts, as a session deep in a long turn is not. Still its name.
      clock.at += people.PRESENT_MS * 3;
      expect(people.agent(c, "app-ann")!.here).toBe(false);
      expect(start("session-two")).toBe("app-ann-2");
      // Gone for good without having said so (it crashed): after the wait its name is the next session's, and
      // what was left unread under it is given to that one.
      clock.at += people.NAME_KEPT_MS;
      people.touch(c, "app-ann-2"); // the second is at work all the while
      expect(start("session-three")).toBe("app-ann");
      // The name is the third's alone now: the first, if it asks under it again, is told it is another's.
      expect(people.elsewhere(c, "U1", "app-ann", "session-one")).toBe(true);
      expect(people.elsewhere(c, "U1", "App-Ann", "session-three")).toBe(false);
      expect(people.elsewhere(c, "U1", "app-ann-2", "session-two")).toBe(false);
      // The one that crashed is, after all, still there: it is named anew, and never shares.
      expect(start("session-one")).toBe("app-ann-3");
      expect(people.agentsOf(c, "U1")).toEqual(["app-ann", "app-ann-2", "app-ann-3"]);
    }));
});
