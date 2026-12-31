// Sharing, as the people in a workspace meet it: whose host takes whose work, the owner's yes, pools and
// their budgets. U1 owns `host-a`. UP runs pool `team`, whose host is `pool-1`. U2 and U3 are other people.
import { describe, expect, it } from "vitest";
import { BUDGET_WINDOW_MS } from "@hypha/protocol";
import * as people from "../src/people";
import * as routing from "../src/routing";
import * as tasks from "../src/tasks";
import * as wake from "../src/wake";
import { PROJECT, usedText, world, type World } from "./sharing";

const offers = (w: World, host: string) =>
  tasks
    .inbox(w.c, host)
    .filter((i) => i.kind === "offer")
    .map((i) => i.taskId);
/** Everyone named is a full member of the workspace and in the channel. */
const inChannel = (w: World, channel: string, ...people: string[]) => {
  w.slackSays.members[channel] = people;
  for (const p of people) w.slackSays.users[p] ??= {};
};

describe("a personal host", () => {
  it("moves interrupted work to its owner's other host when its own stopped answering, though it spoke after its last renewal", () =>
    world(async ({ c, clock, host }) => {
      host("U1", "bench-a");
      const opened = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
      if (!opened.ok) throw new Error(opened.message);
      const id = opened.task.id,
        first = routing.claim(c, id, "bench-a");
      if (!first.ok) throw new Error(first.message);
      // It read its inbox a quarter of a minute after it took the task, and then the machine was closed.
      clock.at += 15_000;
      people.touch(c, "bench-a");
      // When its lease runs out the person's second machine is here. The first was heard from 105 seconds
      // ago: "here" by the two minutes a host is allowed, and gone by any reading of what it has done since.
      clock.at = first.expires;
      host("U1", "bench-b");
      expect(people.agent(c, "bench-a")?.here).toBe(true);
      tasks.tick(c, routing.reoffer);
      expect(tasks.get(c, id)).toMatchObject({ state: "submitted", assignee: "bench-b", lease: null });
      expect(offers({ c } as World, "bench-b")).toEqual([id]);
      expect(tasks.events(c, id).at(-1)).toMatchObject({ type: "passed", data: { from: "bench-a", to: "bench-b" } });
    }));

  it("that is started by a call takes work only when none of its owner's others is on, and none once it stops coming", () =>
    world(async ({ c, clock, host }) => {
      const goes = () => {
        const r = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
        return r.ok ? r.task.assignee : r.error;
      };
      host("U1", "cloud-a");
      wake.set(c, "U1", "cloud-a", "https://machine.example.test/wake", "made-up-key");
      clock.at += 60_000;
      host("U1", "bench-a");
      expect(goes()).toBe("bench-a"); // both are on: the person's own goes first
      clock.at += 60 * 60_000; // an hour on, nobody is
      expect(goes()).toBe("cloud-a");
      const post: wake.Post = async () => 200;
      for (let i = 0; i < wake.WAKE_TRIES; i++) {
        await wake.knock(c, post);
        clock.at += wake.WAKE_AGAIN_MS;
      }
      expect(goes()).toBe("no_host");
    }));

  it("takes its owner's work at once, and anyone else's only where it is offered and once its owner says yes", () =>
    world(async (w) => {
      const { cmd, say, press, get, host, as } = w;
      host("U1", "host-a");
      inChannel(w, "C1", "U1", "U2", "U3");
      inChannel(w, "C2", "U1", "U2");
      cmd("U1", "C1", `project add ${PROJECT}`);
      const u1 = await as("U1");

      // Nothing is offered here: someone else's work is refused, and says why where they asked.
      let t = await say("U2", "C1", "fix the build");
      expect(t).toMatchObject({
        state: "rejected",
        project: PROJECT,
        assignee: null,
        result:
          "No host here can take work on acme/app for <@U2> right now: <@U2> has none running with it, and none is offered in this channel. The owner of one can offer it here with `/hypha offer <host>`.",
      });
      expect(await w.shown()).toEqual([`${t.id}: fix the build`, `declined: ${t.result}`]);
      t = await say("U2", "C1", "host-a: fix the build"); // naming it changes nothing
      expect(t).toMatchObject({
        state: "rejected",
        result: "`host-a` is <@U1>'s host and has not been offered in this channel.",
      });
      expect(offers(w, "host-a")).toEqual([]);

      // The owner's own work goes straight to it.
      const mine = await say("U1", "C1", "my own work");
      expect(mine).toMatchObject({ state: "submitted", assignee: "host-a", gate: null, channel: "C1" });
      expect(offers(w, "host-a")).toEqual([mine.id]);

      // Offered: someone else's request is held for the owner. Nothing reaches the host, and the host cannot take it.
      // Without a key for other people's work it could not run it: its owner is told, and is not asked for a yes.
      const card = people.agent(w.c, "host-a")!.card,
        lends = (forOthers: string[]) =>
          people.declare(w.c, "U1", { name: "host-a", kind: "host", available: true, card: { ...card, forOthers } });
      lends([]);
      expect(cmd("U1", "C1", "offer host-a")).toContain(`cannot run their work on \`${PROJECT}\` yet`);
      t = await say("U2", "C1", "fix the build");
      expect(t).toMatchObject({ state: "rejected", assignee: null });
      expect(t.result).toContain("`host-a` has no key for other people's work on acme/app");
      lends([PROJECT]);
      t = await say("U2", "C1", "fix the build");
      expect(t).toMatchObject({
        state: "auth-required",
        assignee: "host-a",
        gate: "host-a",
        question: "<@U2> asks to run this on `host-a`. <@U1>, may it? Nothing reaches the host until you say.",
      });
      expect(offers(w, "host-a")).toEqual([mine.id]);
      expect(await u1("claim", { agent: "host-a", task_id: t.id })).toMatchObject({ ok: false, error: "wrong_state" });
      expect((await w.shown()).at(-1)).toBe(t.question);

      // Only the owner's answer counts: not a third person's, not the asker's, by button or typed, or by any other door.
      press("U3", t, "approve");
      press("U2", t, "approve");
      await w.reply("U2", t, "approve");
      await w.reply("U3", t, "Yes.");
      expect(tasks.answer(w.c, t.id, "person:U2", "Approved.")).toMatchObject({ ok: false, error: "wrong_state" });
      expect(get(t.id)).toMatchObject({ state: "auth-required", gate: "host-a" });
      expect((await w.shown()).at(-1)).toBe("Only <@U1> can decide whether this runs on `host-a`.");
      await w.reply("U1", t, "ok, what is this for?"); // the owner talking is not the owner deciding
      expect(get(t.id).state).toBe("auth-required");

      // The owner approves: now it is offered, and runs.
      press("U1", t, "approve");
      expect(get(t.id)).toMatchObject({ state: "submitted", gate: null, question: null, assignee: "host-a" });
      expect(offers(w, "host-a")).toEqual([mine.id, t.id]);
      expect((await w.shown()).at(-1)).toBe("<@U1> said yes. Offered to `host-a`.");
      const { epoch } = await u1("claim", { agent: "host-a", task_id: t.id });
      expect(get(t.id).state).toBe("working");
      await u1("complete", { agent: "host-a", task_id: t.id, epoch, result: "Done." });

      // A yes is for one request. The next one is asked again, and a typed "decline" closes it.
      t = await say("U2", "C1", "host-a: and another thing");
      expect(t).toMatchObject({ state: "auth-required", gate: "host-a", ask: "and another thing" });
      await w.reply("U1", t, "Decline, not today");
      expect(get(t.id)).toMatchObject({
        state: "rejected",
        gate: null,
        result: "<@U1> declined to run this on `host-a`.",
      });
      expect(offers(w, "host-a")).not.toContain(t.id);
      t = await say("U2", "C1", "one more");
      press("U1", t, "decline");
      expect(get(t.id).state).toBe("rejected");

      // From a channel it is not offered in, it cannot be reached, named or not.
      expect(await say("U2", "C2", "host-a: fix the build")).toMatchObject({
        state: "rejected",
        result: "`host-a` is <@U1>'s host and has not been offered in this channel.",
      });
      const open = await say("U2", "C2", "fix the build");
      expect(open).toMatchObject({ state: "submitted", assignee: null }); // no project, nothing attached: it waits to be taken
      // And a host cannot help itself to it: offered to nobody, it is U2's own to take, and to U1's host it is not there.
      expect(await u1("claim", { agent: "host-a", task_id: open.id })).toEqual({
        ok: false,
        error: "not_found",
        message: `There is no task ${open.id}.`,
      });
      // Taken back: refused again.
      cmd("U1", "C1", "withdraw host-a");
      expect((await say("U2", "C1", "fix the build")).state).toBe("rejected");
    }));

  it("is offered only to the people Slack says are in the channel, guests and outsiders excepted unless the owner let them in", () =>
    world(async (w) => {
      const { cmd, say, slackSays } = w;
      w.host("U1", "host-a");
      cmd("U1", "C1", "offer host-a");
      slackSays.members.C1 = ["U1", "U2", "UG", "UX"];
      slackSays.users = { U2: {}, UG: { is_restricted: true }, UX: { team_id: "T9OTHER" }, U5: {} };
      const asks = async (user: string) => (await say(user, "C1", "fix the build")).state;
      expect(await asks("U1")).toBe("submitted");
      expect(await asks("U2")).toBe("auth-required");
      for (const user of ["U5", "UG", "UX"]) expect(await asks(user), user).toBe("rejected");
      cmd("U1", "C1", "offer host-a guests");
      expect([await asks("UG"), await asks("UX")]).toEqual(["auth-required", "rejected"]);
      cmd("U1", "C1", "offer host-a guests outside");
      expect(await asks("UX")).toBe("auth-required");

      // Someone who left the channel, and Slack not answering: neither is a yes.
      slackSays.members.C1 = ["U1", "UG"];
      w.clock.at += 6 * 60_000;
      w.host("U1", "host-a");
      expect(await asks("U2")).toBe("rejected");
      slackSays.down = true;
      w.clock.at += 60 * 60_000 + 1;
      w.host("U1", "host-a");
      expect(await asks("UG")).toBe("rejected");
    }));

  it("is never reached by work an agent opens, nor from outside a channel", () =>
    world(async (w) => {
      w.host("U1", "host-a");
      w.host("UP", "pool-1", { pool: true });
      inChannel(w, "C1", "U1", "U2");
      for (const x of ["create team", "team host add pool-1", "attach team", "team member add <@U2>"])
        w.cmd("UP", "C1", "pool " + x);
      w.cmd("U1", "C1", "offer host-a");
      const u2 = await w.as("U2");
      const create = (args: object) => u2("create_task", { agent: "claude-u2", ask: "Fix it", ...args });
      for (const name of ["host-a", "pool-1"]) {
        expect(await create({ assignee: name })).toMatchObject({ ok: false, error: "not_yours" });
        expect((await w.say("U2", "D2", `${name}: fix it`)).state).toBe("rejected"); // a direct message is personal too
      }
      // Their own host takes it from anywhere, with nobody to ask.
      w.host("U2", "host-u2");
      expect(await create({ assignee: "host-u2" })).toMatchObject({ ok: true, task: { state: "submitted" } });
      expect(await w.say("U2", "D2", "fix it")).toMatchObject({ state: "submitted", assignee: "host-u2" });
      // A part of their work goes no further than the whole did.
      const { task } = await create({ ask: "Whole" });
      await u2("claim", { agent: "host-u2", task_id: task.id });
      const part = { agent: "host-u2", parent_id: task.id };
      expect(await create({ ...part, assignee: "host-a" })).toMatchObject({ ok: false, error: "not_yours" });
      expect(await create({ ...part, assignee: "host-u2" })).toMatchObject({ ok: true });
    }));

  it("that was approved and then says no hands the work only to the opener's own host, never to a third person's", () =>
    world(async (w) => {
      const { cmd, say, press } = w;
      w.host("U1", "host-a");
      w.host("U3", "host-c");
      inChannel(w, "C1", "U1", "U2", "U3");
      cmd("U1", "C1", "offer host-a");
      cmd("U3", "C1", "offer host-c");
      const u1 = await w.as("U1");
      const no = (id: string) => u1("decline", { agent: "host-a", task_id: id, reason: "No room." });

      let t = await say("U2", "C1", "fix the build");
      press("U1", t, "approve");
      expect(await no(t.id)).toMatchObject({ ok: true, task: { state: "rejected" } });
      expect(offers(w, "host-c")).toEqual([]); // U3 was never asked, and their host never hears of it

      t = await say("U2", "C1", "fix the build again");
      press("U1", t, "approve");
      w.host("U2", "host-u2");
      expect(await no(t.id)).toMatchObject({ ok: true, task: { state: "submitted", assignee: "host-u2" } });
    }));
});

/** Pool `team`: run by UP, on `pool-1`, attached to C1 where acme/app is attached, with model-x at a dollar a million tokens in. */
function pool(w: World) {
  w.host("U1", "host-a");
  w.host("UP", "pool-1", { pool: true });
  for (const x of [
    "pool create team",
    "pool team host add pool-1",
    "pool attach team",
    `project add ${PROJECT}`,
    "price model-x 1 0.1 5",
  ])
    w.cmd("UP", "C1", x);
}
/** The pool's host takes a task and says what it has used so far. */
async function run(w: World, taskId: string, host = "pool-1", owner = "UP") {
  const a = await w.as(owner),
    claimed = await a("claim", { agent: host, task_id: taskId });
  return {
    claimed,
    epoch: claimed.epoch as number,
    used: (input: number, model = "model-x") =>
      a("post", {
        agent: host,
        task_id: taskId,
        epoch: claimed.epoch,
        kind: "usage",
        text: usedText(claimed.epoch, input, model),
      }),
    renew: () => a("renew", { agent: host, task_id: taskId, epoch: claimed.epoch }),
    done: () =>
      a("complete", { agent: host, task_id: taskId, epoch: claimed.epoch, state: "canceled", result: "Stopped." }),
  };
}

describe("work that starts from or waits for other work", () => {
  it("keeps the owner's yes and the wait apart: neither offers the work while the other is still to come", () =>
    world(async (w) => {
      const { cmd, say, press, get, host, as } = w;
      host("U1", "host-a");
      host("U3", "host-c");
      inChannel(w, "C1", "U1", "U3");
      cmd("U1", "C1", `project add ${PROJECT}`);
      cmd("U3", "C1", "offer host-c");
      const u1 = await as("U1");
      const whole = await say("U1", "C1", "host-a: do the whole thing");
      await u1("claim", { agent: "host-a", task_id: whole.id });
      const part = async (over: Record<string, unknown>) =>
        (await u1("create_task", { agent: "host-a", ask: "A part", parent_id: whole.id, assignee: "host-a", ...over }))
          .task;
      const done = async (id: string) => {
        const { epoch } = await u1("claim", { agent: "host-a", task_id: id });
        await u1("complete", { agent: "host-a", task_id: id, epoch, result: "Done." });
      };
      const one = await part({}),
        yesFirst = await part({ assignee: "host-c", after: [one.id] });
      press("U3", yesFirst, "approve");
      expect(get(yesFirst.id)).toMatchObject({ gate: null, waiting: true });
      expect(offers(w, "host-c")).toEqual([]);
      await done(one.id);
      expect(offers(w, "host-c")).toEqual([yesFirst.id]);

      const two = await part({}),
        waitFirst = await part({ assignee: "host-c", after: [two.id] });
      await done(two.id);
      expect(get(waitFirst.id)).toMatchObject({ gate: "host-c", waiting: false });
      expect(offers(w, "host-c")).toEqual([yesFirst.id]);
      press("U3", waitFirst, "approve");
      expect(offers(w, "host-c")).toEqual([yesFirst.id, waitFirst.id]);
    }));
});

describe("work offered to nobody", () => {
  /** What a caller is told of a task that does not exist. */
  const gone = (id: string) => ({ ok: false, error: "not_found", message: `There is no task ${id}.` });

  it("is its person's own to take: to anyone else's agent, whatever it says it is, it is not there", () =>
    world(async (w) => {
      const { as, get } = w;
      // One asked for in a direct message, with no host of theirs here, and one an agent of theirs opened.
      const said = await w.say("U1", "D1", "tidy my notes");
      const u1 = await as("U1"),
        u2 = await as("U2");
      const opened = (await u1("create_task", { agent: "u1-session", ask: "Whole" })).task;
      for (const { id } of [said, opened]) {
        for (const kind of ["session", "cloud", "host"]) {
          await u2("declare", { agent: "u2-" + kind, kind, available: true });
          expect(await u2("claim", { agent: "u2-" + kind, task_id: id }), kind).toEqual(gone(id));
        }
        expect(get(id)).toMatchObject({ state: "submitted", assignee: null, lease: null });
        expect(await u1("claim", { agent: "u1-session", task_id: id })).toMatchObject({ ok: true, epoch: 1 });
      }
    }));

  it("is not another person's to take even where they can see it", () =>
    world(async (w) => {
      inChannel(w, "C2", "U2", "U3");
      const open = await w.say("U2", "C2", "fix the build");
      expect(open).toMatchObject({ state: "submitted", assignee: null, channel: "C2" });
      await w.learn("C2", "U3");
      const u2 = await w.as("U2"),
        u3 = await w.as("U3");
      // U3 is in the channel, so sees the task. It is still U2's work, and nobody offered it to U3.
      expect(await u3("get_task", { task_id: open.id })).toMatchObject({ ok: true, task: { id: open.id } });
      expect(await u3("claim", { agent: "u3-session", task_id: open.id })).toEqual(gone(open.id));
      expect(await u2("claim", { agent: "u2-session", task_id: open.id })).toMatchObject({ ok: true, epoch: 1 });
    }));
});

describe("a pool", () => {
  it("takes work from the people on its list, in the channels it is attached to, with nobody to ask", () =>
    world(async (w) => {
      const { cmd, say, get } = w;
      pool(w);
      let t = await say("U2", "C1", "fix the build");
      expect(t.state).toBe("rejected");
      expect(t.result).toContain("is not on pool `team`'s list");
      expect((await say("U2", "C1", "pool-1: fix the build")).state).toBe("rejected");
      cmd("UP", "C1", "pool team member add <@U2>");
      t = await say("U2", "C1", "fix the build");
      expect(t).toMatchObject({ state: "submitted", assignee: "pool-1", pool: "team", gate: null, project: PROJECT });
      expect(offers(w, "pool-1")).toEqual([t.id]);
      expect((await run(w, t.id)).claimed).toMatchObject({ ok: true, task: { state: "working", pool: "team" } });

      expect((await say("U2", "C2", "pool-1: fix the build")).state).toBe("rejected");
      cmd("UP", "C2", "pool attach team");
      expect(await say("U2", "C2", "fix the build")).toMatchObject({ state: "submitted", assignee: "pool-1" });
      // With a personal host offered there too, its owner's work goes to it and the others' to the pool.
      inChannel(w, "C1", "U1", "U2");
      cmd("U1", "C1", "offer host-a");
      expect(await say("U2", "C1", "more")).toMatchObject({ state: "submitted", assignee: "pool-1", gate: null });
      expect(await say("U1", "C1", "mine")).toMatchObject({ state: "submitted", assignee: "host-a", pool: null });
      cmd("U1", "C1", "withdraw host-a");

      cmd("UP", "C1", "pool detach team");
      expect((await say("U2", "C1", "pool-1: fix the build")).state).toBe("rejected");
      cmd("UP", "C1", "pool attach team");
      cmd("UP", "C1", "pool team member remove <@U2>");
      expect((await say("U2", "C1", "fix the build")).state).toBe("rejected");
      expect(get(t.id).state).toBe("working");
    }));

  it("refuses new work at its budget or a person's share, and stops running work within one report of getting there", () =>
    world(async (w) => {
      const { cmd, say, get } = w;
      pool(w);
      for (const x of ["member add <@U2>", "member add <@U3>", "budget 3", "share 2"])
        cmd("UP", "C1", `pool team ${x}`);
      const a = await say("U2", "C1", "a long job"),
        ra = await run(w, a.id);
      await ra.used(1_500_000);
      await ra.used(1_500_000); // the same totals again are the same use
      expect(get(a.id).stopBy).toBeNull();
      const waiting = await say("U2", "C1", "another");
      expect(waiting.state).toBe("submitted");

      // The report that brings U2 to their share stops their running work, and refuses more of it.
      await ra.used(2_500_000);
      expect(get(a.id).stopBy).not.toBeNull();
      expect(await ra.renew()).toMatchObject({ ok: false, error: "stopped" });
      for (const text of ["more", "pool-1: more"])
        expect((await say("U2", "C1", text)).result).toContain("has used their share of pool `team`");

      // U3 is under theirs, until their report brings the pool to its budget: then it takes nothing from anyone.
      const b = await say("U3", "C1", "their job"),
        rb = await run(w, b.id);
      await rb.used(400_000);
      expect(get(b.id).stopBy).toBeNull();
      await rb.used(600_000);
      expect(get(b.id).stopBy).not.toBeNull();
      for (const [who, text] of [
        ["U3", "more"],
        ["UP", "pool-1: mine"],
      ])
        expect((await say(who!, "C1", text!)).result).toContain("Pool `team` has used its budget");
      // What was offered before is not taken after it.
      expect((await run(w, waiting.id)).claimed).toMatchObject({ ok: false, error: "over_budget" });
      expect(get(waiting.id).state).toBe("canceled");

      // A bigger budget lets the pool work again, for those under their share; 30 days on, for everyone.
      await ra.done();
      await rb.done();
      cmd("UP", "C1", "pool team budget 10");
      expect((await say("U3", "C1", "more")).state).toBe("submitted");
      expect((await say("U2", "C1", "more")).state).toBe("rejected");
      w.clock.at += BUDGET_WINDOW_MS + 1;
      w.host("UP", "pool-1", { pool: true });
      expect((await say("U2", "C1", "more")).state).toBe("submitted");
    }));
});

describe("a session or a bot named in Slack", () => {
  it("is offered the work when it takes messages, and is not when it is only listed", () =>
    world(async (w) => {
      const { say, c } = w;
      w.cmd("U1", "C1", "project add " + PROJECT);
      w.slackSays.members.C1 = ["U1", "U2"];
      people.declare(c, "U1", { name: "app-u1", kind: "session", available: true, card: { project: PROJECT } });
      people.declare(c, "U1", { name: "site-u1", kind: "session", available: false, card: { project: PROJECT } });
      let t = await say("U2", "C1", "app-u1: is the build green?");
      expect(t).toMatchObject({ state: "submitted", assignee: "app-u1", ask: "is the build green?" });
      expect(offers(w, "app-u1")).toEqual([t.id]);
      // Even with an eligible default host, the name remains binding.
      w.host("U2", "my-laptop");
      t = await say("U2", "C1", "site-u1: is the build green?");
      expect(t).toMatchObject({ state: "rejected", assignee: null, result: expect.stringContaining("site-u1") });
      people.declare(c, "U1", {
        name: "app-u1",
        kind: "session",
        available: false,
        card: { project: PROJECT, ended: true },
      });
      expect((await say("U2", "C1", "app-u1, check again")).state).toBe("rejected");
      expect(offers(w, "app-u1")).toHaveLength(1);
      expect(offers(w, "site-u1")).toEqual([]);
      expect(offers(w, "my-laptop")).toEqual([]);
      // A bot is told which project the work is for: its own one before the channel's, and the one that was named first.
      people.declare(c, "U1", { name: "keeper", kind: "cloud", available: true, card: { projects: ["acme/shop"] } });
      await say("U1", "C1", "keeper: tidy up");
      await say("U1", "C1", `keeper: tidy up ${PROJECT}`);
      expect(tasks.inbox(c, "keeper").map((i) => i.body.project)).toEqual(["acme/shop", PROJECT]);
    }));
});
