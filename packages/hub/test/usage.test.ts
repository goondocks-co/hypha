// What work used and what it cost: from the usage posts a host makes, priced from the workspace's list.
import { describe, expect, it } from "vitest";
import { BUDGET_WINDOW_MS, LEASE_MS } from "@hypha/protocol";
import * as pools from "../src/pools";
import * as tasks from "../src/tasks";
import * as usage from "../src/usage";
import { PROJECT, usedText, world } from "./sharing";

describe("what a run used", () => {
  it("counts once however often it is said, the latest totals replacing the ones before", () =>
    world(async ({ c, cmd, host, as, say, shown }) => {
      host("U1", "host-a");
      host("U1", "host-a2", { projects: [] });
      cmd("U1", "C1", "price model-x 1 0.1 5");
      const u1 = await as("U1"),
        t = await say("U1", "C1", "fix the build");
      const { epoch } = await u1("claim", { agent: "host-a", task_id: t.id });
      const post = (text: string, agent = "host-a", e = epoch) =>
        u1("post", { agent, task_id: t.id, epoch: e, kind: "usage", text });
      const cost = () => usage.total(usage.used(c)).usd;

      expect(await post("about a dollar")).toMatchObject({ ok: false, error: "invalid" });
      expect(
        await post(JSON.stringify({ run: epoch, counted: [{ model: "model-x", input: -5 }], reported: null })),
      ).toMatchObject({ ok: false, error: "invalid" });
      expect(cost()).toBe(0);
      expect(await post(usedText(epoch, 1_000_000))).toEqual({ ok: true });
      expect(await post(usedText(epoch, 1_000_000))).toEqual({ ok: true }); // the same run, said twice
      expect(cost()).toBe(1);
      await post(usedText(epoch, 3_000_000)); // it has used more since
      expect(cost()).toBe(3);
      expect(await post(usedText(epoch + 1, 9_000_000))).toMatchObject({ ok: false, error: "not_yours" }); // a run that has not happened
      expect(await post(usedText(epoch, 1), "host-a", epoch + 1)).toMatchObject({ ok: false, error: "stale_epoch" }); // only the holder says
      expect((await shown()).join("\n")).not.toContain("POOL_KEY"); // usage is counted, not talked about in the thread

      // The host dies and takes the task again: what it finds left over from the first run is that run's, said again.
      c.sql.exec("UPDATE tasks SET lease_expires = 0 WHERE id = ?", t.id);
      tasks.tick(c);
      const again = await u1("claim", { agent: "host-a", task_id: t.id });
      expect(await post(usedText(epoch, 3_000_000), "host-a", again.epoch)).toEqual({ ok: true });
      expect(await post(usedText(again.epoch, 500_000), "host-a", again.epoch)).toEqual({ ok: true });
      expect(cost()).toBe(3.5);
      expect(usage.total(usage.used(c)).tasks.size).toBe(1);

      // Another host takes it next. It says what its own run used, and cannot say less for a run that was not its own.
      c.sql.exec("UPDATE tasks SET lease_expires = 0, assignee = NULL WHERE id = ?", t.id);
      tasks.tick(c);
      const other = await u1("claim", { agent: "host-a2", task_id: t.id });
      expect(await post(usedText(epoch, 0), "host-a2", other.epoch)).toMatchObject({ ok: false, error: "not_yours" });
      expect(await post(usedText(other.epoch, 250_000), "host-a2", other.epoch)).toEqual({ ok: true });
      expect(cost()).toBe(3.75);

      // The first host is back, and its second run had used more than it got to say. The task is another's
      // now: with the epoch that run had, it still says what that run used, and nothing about any other.
      expect(await post(usedText(again.epoch, 750_000), "host-a", again.epoch)).toEqual({ ok: true });
      expect(cost()).toBe(4);
      expect(await post(usedText(other.epoch, 0), "host-a", other.epoch)).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect(await post(usedText(again.epoch, 0), "host-a2", again.epoch)).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      // And once the task has ended, the same.
      await u1("complete", { agent: "host-a2", task_id: t.id, epoch: other.epoch, result: "Done." });
      expect(await post(usedText(again.epoch, 1_000_000), "host-a", again.epoch)).toEqual({ ok: true });
      expect(await post(usedText(epoch, 0), "host-a2", epoch)).toMatchObject({ ok: false, error: "wrong_state" });
      expect(cost()).toBe(4.25);
    }));

  it("takes a cut-off run's figures from its host when the task has left its owner's sight, for the pool it ran in, and from nobody the name passed to", () =>
    world(async ({ c, cmd, host, as, say, slackSays }) => {
      slackSays.members.C3 = ["U3"];
      slackSays.users.U3 = {};
      host("UP", "pool-1", { pool: true });
      cmd("UP", "C1", "pool create team");
      cmd("UP", "C1", "pool create lab");
      cmd("UP", "C1", "pool team host add pool-1");
      cmd("UP", "C1", "pool team member add U3");
      cmd("U3", "C3", `project add ${PROJECT}`);
      cmd("UP", "C3", "pool attach team");
      cmd("UP", "C1", "price model-x 1 0.1 5");
      const up = await as("UP"),
        u3 = await as("U3"),
        t = await say("U3", "C3", "fix the build");
      expect(t.assignee).toBe("pool-1");
      const first = await up("claim", { agent: "pool-1", task_id: t.id });
      const post = (who: typeof up, agent: string, epoch: number, text: string) =>
        who("post", { agent, task_id: t.id, epoch, kind: "usage", text });
      const spent = (pool: string) => usage.total(usage.used(c, { pool })).usd;
      expect(await post(up, "pool-1", first.epoch, usedText(first.epoch, 1_000_000))).toEqual({ ok: true });
      expect([spent("team"), spent("lab")]).toEqual([1, 0]);

      // The pool's host stops, and the work goes on with its asker's own host. The pool host's owner is not
      // in the channel, and the task no longer runs on anything of theirs: to them it is not there.
      c.sql.exec("UPDATE tasks SET lease_expires = 0, assignee = NULL WHERE id = ?", t.id);
      tasks.tick(c);
      host("U3", "host-c");
      const second = await u3("claim", { agent: "host-c", task_id: t.id });
      expect(await up("get_task", { task_id: t.id })).toMatchObject({ ok: false, error: "not_found" });
      // The host has moved to another pool meanwhile. What its run used is still said, and still the first pool's.
      cmd("UP", "C1", "pool team host remove pool-1");
      cmd("UP", "C1", "pool lab host add pool-1");
      expect(pools.of(c, "pool-1")).toBe("lab");
      expect(await post(up, "pool-1", first.epoch, usedText(first.epoch, 2_000_000))).toEqual({ ok: true });
      expect([spent("team"), spent("lab")]).toEqual([2, 0]);
      // Of a run that was not its own, and of a task that is not there, it is told the same thing.
      expect(await post(up, "pool-1", second.epoch, usedText(second.epoch, 0))).toMatchObject({
        ok: false,
        error: "not_found",
      });
      expect(await post(up, "pool-1", first.epoch, usedText(first.epoch, 0, "model-x", { run: 99 }))).toMatchObject({
        ok: false,
        error: "not_found",
      });
      expect(await post(up, "pool-1", 1, "nonsense")).toMatchObject({ ok: false, error: "not_found" });
      expect(
        await up("post", { agent: "pool-1", task_id: "T-999", epoch: 1, kind: "usage", text: "{}" }),
      ).toMatchObject({
        ok: false,
        error: "not_found",
      });

      // The name is taken off the list and someone else takes it: the asker, who can see the task. The run
      // under that name was not theirs, and they say nothing of it.
      expect(cmd("UP", "C1", "forget pool-1")).toContain("off the list");
      host("U3", "pool-1");
      expect(await post(u3, "pool-1", first.epoch, usedText(first.epoch, 0))).toMatchObject({
        ok: false,
        error: "stale_epoch",
      });
      expect([spent("team"), spent("lab")]).toEqual([2, 0]);
      // Nor when they take the task under that name and hold it: their own run is theirs to say, no other.
      c.sql.exec("UPDATE tasks SET lease_expires = 0, assignee = NULL WHERE id = ?", t.id);
      tasks.tick(c);
      const third = await u3("claim", { agent: "pool-1", task_id: t.id });
      expect(await post(u3, "pool-1", third.epoch, usedText(first.epoch, 0))).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect(await post(u3, "pool-1", third.epoch, usedText(third.epoch, 500_000))).toEqual({ ok: true });
      expect([spent("team"), spent("lab")]).toEqual([2, 0]);
      expect(usage.total(usage.used(c)).usd).toBe(2.5);
    }));

  it("keeps a run with the person its work was for when it was taken, though the agent that asked has left the list", () =>
    world(async ({ c, cmd, host, as }) => {
      host("U1", "host-a");
      cmd("U1", "C1", "price model-x 1 0.1 5");
      const u1 = await as("U1"),
        made = await u1("create_task", { agent: "lead-1", ask: "A job", assignee: "host-a", project: PROJECT }),
        id = (made as { task: { id: string } }).task.id;
      const { epoch } = await u1("claim", { agent: "host-a", task_id: id });
      const post = (input: number) =>
        u1("post", { agent: "host-a", task_id: id, epoch, kind: "usage", text: usedText(epoch, input) });
      const mine = () => usage.total(usage.used(c, { person: "U1" })).usd;
      expect(await post(1_000_000)).toEqual({ ok: true });
      expect(mine()).toBe(1);
      expect(cmd("U1", "C1", "forget lead-1")).toContain("off the list");
      expect(await post(2_000_000)).toEqual({ ok: true });
      expect(mine()).toBe(2);
    }));

  it("is priced by model, a dated name by the longest priced name it begins with, and cache writes dearer than input", () =>
    world(async ({ c, cmd, host, as, say }) => {
      host("U1", "host-a");
      cmd("U1", "C1", "price fam-4 2 0.2 10");
      cmd("U1", "C1", "price Fam-4-mini 0.5 0.05 2");
      const list = usage.prices(c);
      expect(
        ["fam-4", "fam-4-20260101", "fam-4-mini-20260101", "FAM-4-MINI", "fam-40", "other"].map(
          (m) => usage.priceOf(list, m)?.model,
        ),
      ).toEqual(["fam-4", "fam-4", "fam-4-mini", "fam-4-mini", undefined, undefined]);

      const u1 = await as("U1"),
        t = await say("U1", "C1", "fix the build");
      const { epoch } = await u1("claim", { agent: "host-a", task_id: t.id });
      const row = (model: string, n: Partial<Record<"input" | "cached" | "written" | "output", number>>) => ({
        secret: "KEY",
        host: "api.example.test",
        model,
        input: 0,
        cached: 0,
        written: 0,
        output: 0,
        calls: 1,
        ...n,
      });
      await u1("post", {
        agent: "host-a",
        task_id: t.id,
        epoch,
        kind: "usage",
        text: JSON.stringify({
          run: epoch,
          reported: null,
          counted: [
            row("fam-4-20260101", { input: 1_000_000, cached: 2_000_000, written: 1_000_000, output: 500_000 }), // (1 + 1.25) x 2 + 2 x 0.2 + 0.5 x 10
            row("other-1", { input: 300, output: 200 }),
          ],
        }),
      });
      const all = usage.total(usage.used(c));
      expect(all.usd).toBeCloseTo(9.9, 9);

      // A model with no price is not counted, and that is said loudly wherever the figure is shown.
      expect([...all.unpriced]).toEqual([["other-1", 500]]);
      expect(usage.notCounted(all)).toBe(
        ":warning: *Not counted:* 500 tokens on `other-1`, which has no price. `/hypha price other-1 <input> <cached> <output>` sets one.",
      );
      expect(cmd("U1", "C1", "usage")).toContain(
        "• <@U1> on their own host: 1 task, $9.90\n:warning: *Not counted:* 500 tokens on `other-1`",
      );
      expect(cmd("U1", "C1", "price")).toContain(
        ":warning: Used in the last 30 days and not priced, so *not counted* in any budget: `other-1`",
      );
      expect(cmd("U1", "C1", "price other 1000 0 1000")).not.toContain("not priced");
      expect(usage.total(usage.used(c)).usd).toBeCloseTo(10.4, 9);
    }));

  it("takes the harness's own figure only when nothing of the task went through a key", () =>
    world(async ({ c, cmd, host, as, say }) => {
      host("U1", "host-a");
      cmd("U1", "C1", "price model-x 1 0.1 5");
      const u1 = await as("U1");
      const run = async (text: (epoch: number) => string) => {
        const t = await say("U1", "C1", "fix the build"),
          { epoch } = await u1("claim", { agent: "host-a", task_id: t.id });
        expect(await u1("post", { agent: "host-a", task_id: t.id, epoch, kind: "usage", text: text(epoch) })).toEqual({
          ok: true,
        });
        return t.id;
      };
      const said = (costUsd: number | null) => ({
        harness: "stand-in",
        input: 1000,
        cached: 0,
        written: 0,
        output: 500,
        costUsd,
      });
      const signIn = await run((e) => JSON.stringify({ run: e, counted: [], reported: said(0.75) }));
      const onKey = await run((e) => usedText(e, 2_000_000, "model-x", { reported: said(40) }));
      const silent = await run((e) => JSON.stringify({ run: e, counted: [], reported: said(null) }));
      const by = usage.sum(usage.used(c), (u) => u.taskId);
      expect(by.get(signIn)!.usd).toBe(0.75); // it ran on a sign-in: its own figure is all there is
      expect(by.get(onKey)!.usd).toBe(2); // counted from the key; the harness's figure would count it twice
      expect([by.get(silent)!.usd, by.get(silent)!.unsaid]).toEqual([0, 1500]);
      expect(cmd("U1", "C1", "usage")).toContain(
        ":warning: *Not counted:* 1,500 tokens a harness reported with no dollar figure",
      );
    }));
});

describe("/hypha usage", () => {
  it("says who used what and where, for the work opened in a channel, over 30 days", () =>
    world(async ({ clock, cmd, host, as, say }) => {
      host("U1", "host-a");
      host("UP", "pool-1", { pool: true });
      for (const x of [
        "pool create team",
        "pool team host add pool-1",
        "pool attach team",
        "pool team member add <@U2>",
        "price model-x 1 0.1 5",
      ])
        cmd("UP", "C1", x);
      expect(cmd("U1", "C1", "usage")).toBe("No work opened in this channel has reported any use in the last 30 days.");
      const work = async (person: string, agent: string, owner: string, channel: string, input: number) => {
        const t = await say(person, channel, "fix the build"),
          a = await as(owner),
          { epoch } = await a("claim", { agent, task_id: t.id });
        expect(await a("post", { agent, task_id: t.id, epoch, kind: "usage", text: usedText(epoch, input) })).toEqual({
          ok: true,
        });
        await a("complete", { agent, task_id: t.id, epoch, result: "Done." });
      };
      await work("U1", "host-a", "U1", "C1", 1_000_000);
      await work("U2", "pool-1", "UP", "C1", 1_500_000);
      await work("U2", "pool-1", "UP", "C1", 500_000);
      await work("U1", "host-a", "U1", "C2", 7_000_000); // opened somewhere else
      expect(cmd("U3", "C1", "usage")).toBe(
        "*Work opened here, last 30 days*\n• <@U1> on their own host: 1 task, $1.00\n• <@U2> on pool `team`: 2 tasks, $2.00",
      );
      expect(cmd("U1", "D1", "usage")).toBe("*Your work, last 30 days*\n• <@U1> on their own host: 2 tasks, $8.00");
      expect(cmd("UP", "C1", "pool team")).toContain(
        "Budget, 30 days: none set, $2.00 used\nEach person's share: no limit\n• <@U2>: 2 tasks, $2.00",
      );
      clock.at += BUDGET_WINDOW_MS + LEASE_MS;
      expect(cmd("U3", "C1", "usage")).toBe("No work opened in this channel has reported any use in the last 30 days.");
    }));
});
