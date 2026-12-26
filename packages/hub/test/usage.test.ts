// What work used and what it cost: from the usage posts a host makes, priced from the workspace's list.
import { describe, expect, it } from "vitest";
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

  it("takes a cut-off run's figures from its host, for the pool it ran in, and from nobody else", () =>
    world(async ({ c, cmd, host, as, say, slackSays }) => {
      slackSays.members.C3 = ["U3"];
      slackSays.users.U3 = {};
      host("UP", "pool-1", { pool: true });
      for (const x of ["create team", "team host add pool-1", "team member add U3"]) cmd("UP", "C1", "pool " + x);
      cmd("U3", "C3", `project add ${PROJECT}`);
      cmd("UP", "C3", "pool attach team");
      cmd("UP", "C1", "price model-x 1 0.1 5");
      const up = await as("UP"),
        u3 = await as("U3"),
        t = await say("U3", "C3", "fix the build");
      const first = await up("claim", { agent: "pool-1", task_id: t.id });
      const post = (who: typeof up, agent: string, epoch: number, text: string) =>
        who("post", { agent, task_id: t.id, epoch, kind: "usage", text });
      const spent = () => usage.total(usage.used(c, { pool: "team" })).usd;
      expect(await post(up, "pool-1", first.epoch, usedText(first.epoch, 1_000_000))).toEqual({ ok: true });
      expect(spent()).toBe(1);

      // The pool's host stops, and the work goes on with its asker's own host.
      c.sql.exec("UPDATE tasks SET lease_expires = 0, assignee = NULL WHERE id = ?", t.id);
      tasks.tick(c);
      host("U3", "host-c");
      const second = await u3("claim", { agent: "host-c", task_id: t.id });
      cmd("UP", "C1", "pool team host remove pool-1");
      expect(await post(up, "pool-1", first.epoch, usedText(first.epoch, 2_000_000))).toEqual({ ok: true });
      expect(spent()).toBe(2);
      expect(await post(up, "pool-1", second.epoch, usedText(second.epoch, 0))).toMatchObject({ error: "not_found" });

      // The name passes to the asker, who can see the task. The run under it was not theirs.
      expect(cmd("UP", "C1", "forget pool-1")).toContain("off the list");
      host("U3", "pool-1");
      expect((await post(u3, "pool-1", first.epoch, usedText(first.epoch, 0))).ok).toBe(false);
      expect(spent()).toBe(2);
    }));

  it("is priced by model, and says loudly what it could not count", () =>
    world(async ({ c, cmd, host, as, say }) => {
      host("U1", "host-a");
      cmd("U1", "C1", "price fam-4 2 0.2 10");
      cmd("U1", "C1", "price Fam-4-mini 0.5 0.05 2");
      const list = usage.prices(c);
      const priced = ["fam-4-20260101", "fam-4-mini-20260101", "fam-40"].map((m) => usage.priceOf(list, m)?.model);
      expect(priced).toEqual(["fam-4", "fam-4-mini", undefined]);
      const u1 = await as("U1"),
        t = await say("U1", "C1", "fix the build");
      const { epoch } = await u1("claim", { agent: "host-a", task_id: t.id });
      const row = { secret: "KEY", host: "api.example.test", calls: 1 };
      const counted = [
        // (1 + 1.25) x 2 + 2 x 0.2 + 0.5 x 10
        { ...row, model: "fam-4-20260101", input: 1_000_000, cached: 2_000_000, written: 1_000_000, output: 500_000 },
        { ...row, model: "other-1", input: 300, cached: 0, written: 0, output: 200 },
      ];
      const text = JSON.stringify({ run: epoch, reported: null, counted });
      await u1("post", { agent: "host-a", task_id: t.id, epoch, kind: "usage", text });
      const shown = cmd("U1", "C1", "usage");
      expect(shown).toContain("1 task, $9.90");
      expect(shown).toContain("*Not counted:* 500 tokens on `other-1`");
    }));

  it("takes the harness's own figure only when nothing of the task went through a key", () =>
    world(async ({ c, cmd, host, as, say }) => {
      host("U1", "host-a");
      cmd("U1", "C1", "price model-x 1 0.1 5");
      const u1 = await as("U1");
      const run = async (text: (epoch: number) => string) => {
        const t = await say("U1", "C1", "fix the build"),
          { epoch } = await u1("claim", { agent: "host-a", task_id: t.id });
        await u1("post", { agent: "host-a", task_id: t.id, epoch, kind: "usage", text: text(epoch) });
        return usage.sum(usage.used(c), (u) => u.taskId).get(t.id)!.usd;
      };
      const said = (costUsd: number) => ({
        harness: "stand-in",
        input: 1000,
        cached: 0,
        written: 0,
        output: 500,
        costUsd,
      });
      expect(await run((e) => JSON.stringify({ run: e, counted: [], reported: said(0.75) }))).toBe(0.75);
      expect(await run((e) => usedText(e, 2_000_000, "model-x", { reported: said(40) }))).toBe(2);
    }));
});
