// Sharing, as the people in a workspace meet it: whose host takes whose work, the owner's yes, pools and
// their budgets. U1 owns `host-a`. UP runs pool `team`, whose host is `pool-1`. U2 and U3 are other people.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { BUDGET_WINDOW_MS, USAGE_EVERY_MS, RENEW_EVERY_MS } from "@hypha/protocol";
import * as people from "../src/people";
import * as routing from "../src/routing";
import * as slack from "../src/slack";
import * as tasks from "../src/tasks";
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
  it("offers interrupted work to an eligible host that is still here", () =>
    world(async ({ c, clock, host }) => {
      host("U1", "bench-a");
      const opened = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
      if (!opened.ok) throw new Error(opened.message);
      expect(routing.claim(c, opened.task.id, "bench-a").ok).toBe(true);
      clock.at += people.PRESENT_MS;
      host("U1", "bench-b");
      tasks.tick(c, routing.reoffer);
      expect(tasks.get(c, opened.task.id)).toMatchObject({ state: "submitted", assignee: "bench-b" });
    }));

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

  it("leaves interrupted work with its own host when the only other host has stopped answering too", () =>
    world(async ({ c, clock, host }) => {
      host("U1", "bench-a");
      host("U1", "bench-b");
      const opened = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
      if (!opened.ok) throw new Error(opened.message);
      const id = opened.task.id,
        holder = tasks.get(c, id)!.assignee!,
        other = holder === "bench-a" ? "bench-b" : "bench-a",
        first = routing.claim(c, id, holder);
      if (!first.ok) throw new Error(first.message);
      // Both machines are cut off together a quarter of a minute later (one network, say). When the lease runs
      // out both are "here" and neither is answering: moving the work from one silent host to another would
      // only end the first one's run when they come back.
      clock.at += 15_000;
      people.touch(c, holder);
      people.touch(c, other);
      clock.at = first.expires;
      expect(people.agent(c, other)?.here).toBe(true);
      tasks.tick(c, routing.reoffer);
      expect(tasks.get(c, id)).toMatchObject({ state: "submitted", assignee: holder, lease: null });
      expect(offers({ c } as World, other)).toEqual([]);
    }));

  it("gives work back to a host it was moved from for not answering, when the host it moved to stops in its turn", () =>
    world(async ({ c, clock, host }) => {
      host("U1", "bench-a");
      const opened = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
      if (!opened.ok) throw new Error(opened.message);
      const id = opened.task.id,
        first = routing.claim(c, id, "bench-a");
      if (!first.ok) throw new Error(first.message);
      clock.at = first.expires;
      host("U1", "bench-b");
      tasks.tick(c, routing.reoffer);
      const second = routing.claim(c, id, "bench-b");
      if (!second.ok) throw new Error(second.message);
      // The first machine is back and the second has gone. The first never said no to the work.
      clock.at = second.expires;
      host("U1", "bench-a");
      tasks.tick(c, routing.reoffer);
      expect(tasks.get(c, id)).toMatchObject({ state: "submitted", assignee: "bench-a", lease: null });
    }));

  it("gives interrupted work back to its own host when that host is still answering, whoever else is here", () =>
    world(async ({ c, clock, host }) => {
      host("U1", "bench-a");
      const opened = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
      if (!opened.ok) throw new Error(opened.message);
      const id = opened.task.id,
        first = routing.claim(c, id, "bench-a");
      if (!first.ok) throw new Error(first.message);
      // The host is running and says so, but the task's lease was not renewed (its run died, say).
      clock.at = first.expires - RENEW_EVERY_MS;
      people.touch(c, "bench-a");
      clock.at = first.expires;
      host("U1", "bench-b");
      tasks.tick(c, routing.reoffer);
      expect(tasks.get(c, id)).toMatchObject({ state: "submitted", assignee: "bench-a", lease: null });
      expect(offers({ c } as World, "bench-b")).toEqual([]);
    }));

  it("keeps interrupted work offered to its host until it returns when there is no replacement", () =>
    world(async ({ c, clock, host }) => {
      host("U1", "bench-a");
      const opened = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
      if (!opened.ok) throw new Error(opened.message);
      const id = opened.task.id,
        first = routing.claim(c, id, "bench-a");
      if (!first.ok) throw new Error(first.message);

      clock.at = Math.max(first.expires, clock.at + people.PRESENT_MS);
      expect(people.agent(c, "bench-a")?.here).toBe(false);
      tasks.tick(c, routing.reoffer);
      expect(tasks.get(c, id)).toMatchObject({ state: "submitted", assignee: "bench-a", lease: null });
      expect(tasks.inbox(c, "bench-a").at(-1)).toMatchObject({ taskId: id, kind: "offer", body: { resume: true } });

      host("U1", "bench-a");
      expect(routing.claim(c, id, "bench-a")).toMatchObject({ ok: true, epoch: first.epoch + 1, resume: true });
    }));

  it("keeps work for a host that is away for a few minutes, as one is while it moves to a newer program, until it is back", () =>
    world(async (w) => {
      const { c, clock, host } = w;
      host("U1", "bench-a");
      // Away for seconds: the hub still takes it to be here, and work for its project goes to it.
      clock.at += 15_000;
      const soon = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT });
      if (!soon.ok) throw new Error(soon.message);
      expect(tasks.get(c, soon.task.id)).toMatchObject({ state: "submitted", assignee: "bench-a" });
      // Away for longer than the hub waits to hear from a host: it is not here now. Work that names it waits
      // for it all the same, and work that names nobody is refused at once in words, not kept for no one.
      clock.at += 5 * 60_000;
      expect(people.agent(c, "bench-a")?.here).toBe(false);
      const named = routing.open(c, { ask: "Another", createdBy: "person:U1", project: PROJECT, assignee: "bench-a" });
      if (!named.ok) throw new Error(named.message);
      expect(routing.open(c, { ask: "A third", createdBy: "person:U1", project: PROJECT })).toMatchObject({
        ok: false,
        error: "no_host",
      });
      tasks.tick(c, routing.reoffer);
      for (const t of [soon.task, named.task])
        expect(tasks.get(c, t.id)).toMatchObject({ state: "submitted", assignee: "bench-a", lease: null, reoffers: 0 });
      // Back: both offers are there as they were made, and each is taken as a first holding, not a resumed one.
      host("U1", "bench-a");
      expect(offers(w, "bench-a")).toEqual([soon.task.id, named.task.id]);
      for (const t of [soon.task, named.task])
        expect(routing.claim(c, t.id, "bench-a")).toMatchObject({ ok: true, epoch: 1, resume: false });
    }));

  it("reoffers interrupted work to the explicitly named host", () =>
    world(async ({ c, clock, host }) => {
      host("U1", "bench-a");
      const opened = routing.open(c, { ask: "A job", createdBy: "person:U1", project: PROJECT, assignee: "bench-a" });
      if (!opened.ok) throw new Error(opened.message);
      expect(routing.claim(c, opened.task.id, "bench-a").ok).toBe(true);
      clock.at += people.PRESENT_MS;
      host("U1", "bench-b");
      tasks.tick(c, routing.reoffer);
      expect(tasks.get(c, opened.task.id)).toMatchObject({ state: "submitted", assignee: "bench-a" });
      expect(tasks.inbox(c, "bench-a").at(-1)).toMatchObject({ kind: "offer", body: { resume: true } });
      expect(tasks.inbox(c, "bench-b")).toEqual([]);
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
          "No host that may take <@U2>'s work on acme/app is here right now: they have none here, and none is offered in this channel.",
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
      cmd("U1", "C1", "offer host-a");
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

  it("shows its owner the question on their Home, with the same two buttons", () =>
    world(async (w) => {
      w.host("U1", "host-a");
      inChannel(w, "C1", "U1", "U2");
      w.cmd("U1", "C1", "offer host-a");
      const t = await w.say("U2", "C1", "fix the build");
      const home = (person: string) => JSON.stringify(slack.homeView(w.c, person).blocks);
      expect(home("U1")).toContain("<@U2> asks to run this on `host-a`");
      expect(home("U1")).toMatch(new RegExp(`"action_id":"approve","value":"${t.id} \\d+"`)); // the task, and which question
      expect(home("U2")).toContain("_Nothing is waiting on you._"); // the asker is not who is being asked
    }));

  it("is offered only to the people Slack says are in the channel, guests and outsiders excepted unless the owner let them in", () =>
    world(async (w) => {
      const { cmd, say, slackSays } = w;
      w.host("U1", "host-a");
      cmd("U1", "C1", "offer host-a");
      slackSays.members.C1 = ["U1", "U2", "UG", "UX"];
      slackSays.users = { U2: {}, UG: { is_restricted: true }, UX: { team_id: "T9OTHER" }, U5: {} };

      expect((await say("U2", "C1", "fix the build")).state).toBe("auth-required");
      expect(await say("U5", "C1", "fix the build")).toMatchObject({
        state: "rejected",
        result:
          "No host can take this. Slack did not confirm that <@U5> is in <#C1>, and `host-a` is offered only to the people in it.",
      });
      expect(await say("UG", "C1", "fix the build")).toMatchObject({
        state: "rejected",
        result: "No host can take this. <@UG> is a guest in this workspace, and `host-a` is not offered to guests.",
      });
      expect(await say("UX", "C1", "host-a: fix the build")).toMatchObject({
        state: "rejected",
        result: "<@UX> is from outside this workspace, and `host-a` is not offered to people outside it.",
      });
      // One reading of the channel served all four; each person was looked up once.
      expect(slackSays.asked.filter((a) => a.startsWith("conversations.members"))).toEqual([
        "conversations.members C1",
        "conversations.members C1 from 2",
      ]);
      slackSays.asked.length = 0;
      expect((await say("U1", "C2", "nothing offered here")).state).toBe("submitted");
      expect((await say("U1", "C1", "the owner asking")).state).toBe("submitted");
      expect(slackSays.asked).toEqual([]); // nothing is read where nothing is offered, or for the owner's own asking

      cmd("U1", "C1", "offer host-a guests outside");
      expect((await say("UG", "C1", "fix the build")).state).toBe("auth-required");
      expect((await say("UX", "C1", "fix the build")).state).toBe("auth-required");

      // Slack not answering is not a yes.
      w.clock.at += 60 * 60_000 + 1;
      w.host("U1", "host-a");
      slackSays.down = true;
      expect(await say("U2", "C1", "fix the build")).toMatchObject({
        state: "rejected",
        result:
          "No host can take this. Slack did not confirm that <@U2> is in <#C1>, and `host-a` is offered only to the people in it.",
      });
    }));

  it("is never reached by work an agent opens, nor from outside a channel", () =>
    world(async (w) => {
      w.host("U1", "host-a");
      w.host("UP", "pool-1", { pool: true });
      inChannel(w, "C1", "U1", "U2");
      for (const x of [
        "pool create team",
        "pool team host add pool-1",
        "pool attach team",
        "pool team member add <@U2>",
      ])
        w.cmd("UP", "C1", x);
      w.cmd("U1", "C1", "offer host-a");
      const u2 = await w.as("U2");
      expect(await u2("create_task", { agent: "claude-u2", ask: "Fix it", assignee: "host-a" })).toMatchObject({
        ok: false,
        error: "not_yours",
        message:
          "`host-a` is <@U1>'s host. Work an agent opens, and work opened outside a channel, runs only on the opener's own hosts.",
      });
      expect(await u2("create_task", { agent: "claude-u2", ask: "Fix it", assignee: "pool-1" })).toMatchObject({
        ok: false,
        error: "not_yours",
      });
      expect((await w.say("U2", "D2", "host-a: fix it")).state).toBe("rejected"); // a direct message is personal too
      expect((await w.say("U2", "D2", "pool-1: fix it")).state).toBe("rejected");
      // Their own host takes it from anywhere, with nobody to ask.
      w.host("U2", "host-u2");
      expect(await u2("create_task", { agent: "claude-u2", ask: "Fix it", assignee: "host-u2" })).toMatchObject({
        ok: true,
        task: { state: "submitted", assignee: "host-u2", channel: null },
      });
      expect(await w.say("U2", "D2", "fix it")).toMatchObject({
        state: "submitted",
        assignee: "host-u2",
        channel: null,
      });
      // Work under a task carries whose it is: a part of U2's work may go to U2's host, not to someone else's.
      const { task } = await u2("create_task", { agent: "claude-u2", ask: "Whole" }),
        { epoch } = await u2("claim", { agent: "host-u2", task_id: task.id });
      expect(epoch).toBe(1);
      expect(
        await u2("create_task", { agent: "host-u2", ask: "Part", parent_id: task.id, assignee: "host-a" }),
      ).toMatchObject({ ok: false, error: "not_yours" });
      expect(
        await u2("create_task", { agent: "host-u2", ask: "Part", parent_id: task.id, assignee: "host-u2" }),
      ).toMatchObject({ ok: true });
    }));

  it("that was approved and then says no hands the work only to the opener's own host, never to a third person's", () =>
    world(async (w) => {
      const { cmd, say, press, get } = w;
      w.host("U1", "host-a");
      w.host("U3", "host-c");
      inChannel(w, "C1", "U1", "U2", "U3");
      cmd("U1", "C1", "offer host-a");
      cmd("U3", "C1", "offer host-c");
      const u1 = await w.as("U1");

      let t = await say("U2", "C1", "fix the build");
      expect(t).toMatchObject({ state: "auth-required", gate: "host-a" });
      press("U1", t, "approve");
      expect(
        await u1("decline", { agent: "host-a", task_id: t.id, reason: "No checkout of that here." }),
      ).toMatchObject({ ok: true, task: { state: "rejected" } });
      expect(offers(w, "host-c")).toEqual([]); // U3 was never asked, and their host never hears of it

      // The same, when the opener's own host has come along meanwhile: it goes there.
      t = await say("U2", "C1", "fix the build again");
      press("U1", t, "approve");
      w.host("U2", "host-u2");
      expect(await u1("decline", { agent: "host-a", task_id: t.id, reason: "No room." })).toMatchObject({
        ok: true,
        task: { state: "submitted", assignee: "host-u2" },
      });
      expect(offers(w, "host-u2")).toEqual([t.id]);
      expect((await w.shown()).at(-1)).toBe("`host-a` will not take this: No room.\nOffered to `host-u2` (yours).");

      // Before anyone has said yes, the order simply continues: the opener's own host first, then an owner is asked.
      const u2 = await w.as("U2");
      t = await say("U2", "C1", "a third thing");
      expect(t).toMatchObject({ state: "submitted", assignee: "host-u2" });
      expect(await u2("decline", { agent: "host-u2", task_id: t.id, reason: "No checkout." })).toMatchObject({
        ok: true,
        task: { state: "auth-required", gate: "host-a" },
      });
      // A host a person named is the only one they asked for: its no ends it.
      t = await say("U2", "C1", "host-u2: just you");
      expect(await u2("decline", { agent: "host-u2", task_id: t.id, reason: "No." })).toMatchObject({
        ok: true,
        task: { state: "rejected" },
      });
      expect(get(t.id).result).toBe("No.");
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
  it("is given to a host only when the host says it can start from other tasks' branches", () =>
    world(async (w) => {
      w.host("U1", "host-old");
      w.host("U1", "host-new", { startsFrom: true });
      const u1 = await w.as("U1");
      await u1("declare", { agent: "ann-s", kind: "session", available: true });
      const first = { agent: "ann-s", ask: "First", project: PROJECT };
      await u1("create_task", { ...first, assignee: "host-new" });
      // A host from before it could: the task is not opened, and the refusal says what to run.
      expect(await u1("create_task", { ...first, ask: "Next", assignee: "host-old", from: ["T-1"] })).toEqual({
        ok: false,
        error: "no_host",
        message:
          "`host-old` cannot start a task from other tasks' branches: its program is older than that. Run `hypha-host update` on that machine and open the task again, or open it without `from`.",
      });
      expect(w.get("T-2")).toBeUndefined();
      // Waiting for a task asks nothing new of a host. Starting from one asks nothing of an agent that is not a host.
      expect(await u1("create_task", { ...first, ask: "Next", assignee: "host-old", after: ["T-1"] })).toMatchObject({
        ok: true,
        task: { id: "T-2", waiting: true },
      });
      expect(await u1("create_task", { ...first, ask: "Next", assignee: "ann-s", from: ["T-1"] })).toMatchObject({
        ok: true,
        task: { id: "T-3", from: ["T-1"], waiting: true },
      });
      expect(await u1("create_task", { ...first, ask: "Next", assignee: "host-new", from: ["T-1"] })).toMatchObject({
        ok: true,
        task: { id: "T-4", from: ["T-1"], waiting: true },
      });
      expect([offers(w, "host-old"), offers(w, "host-new"), offers(w, "ann-s")]).toEqual([[], ["T-1"], []]);

      // A host cannot take what is held back, and asking does not move the work on or end it.
      expect(await u1("claim", { agent: "host-new", task_id: "T-4" })).toEqual({
        ok: false,
        error: "wrong_state",
        message: "T-4 waits for T-1 to be completed. It is offered then, and nobody can take it before.",
      });
      expect(w.get("T-4")).toMatchObject({ state: "submitted", assignee: "host-new", waiting: true });
      const { epoch } = await u1("claim", { agent: "host-new", task_id: "T-1" });
      await u1("complete", { agent: "host-new", task_id: "T-1", epoch, result: "Done." });
      expect([offers(w, "host-old"), offers(w, "host-new"), offers(w, "ann-s")]).toEqual([
        ["T-2"],
        ["T-1", "T-4"],
        ["T-3"],
      ]);
      expect(tasks.inbox(w.c, "host-new").at(-1)!.body).toEqual({ ask: "Next", resume: false, from: ["T-1"] });
      expect(await u1("claim", { agent: "host-new", task_id: "T-4" })).toMatchObject({ ok: true });
    }));

  it("keeps the owner's yes and the wait apart: neither offers the work while the other is still to come", () =>
    world(async (w) => {
      const { cmd, say, press, get, host, as } = w;
      host("U1", "host-a");
      host("U3", "host-c");
      inChannel(w, "C1", "U1", "U3");
      cmd("U1", "C1", `project add ${PROJECT}`);
      cmd("U3", "C1", "offer host-c");
      const u1 = await as("U1"),
        u3 = await as("U3");
      const whole = await say("U1", "C1", "host-a: do the whole thing");
      const held = await u1("claim", { agent: "host-a", task_id: whole.id });
      const part = (over: Record<string, unknown>) =>
        u1("create_task", { agent: "host-a", ask: "A part", parent_id: whole.id, assignee: "host-a", ...over });
      const done = async (id: string) => {
        const { epoch } = await u1("claim", { agent: "host-a", task_id: id });
        await u1("complete", { agent: "host-a", task_id: id, epoch, result: "Done." });
      };
      await w.shown();

      // The yes comes first. The question is asked as the task is opened, so its owner can answer while it waits.
      const one = (await part({})).task,
        yesFirst = (await part({ assignee: "host-c", after: [one.id] })).task;
      expect(yesFirst).toMatchObject({ state: "auth-required", gate: "host-c", waiting: true });
      press("U3", yesFirst, "approve");
      expect(get(yesFirst.id)).toMatchObject({ state: "submitted", gate: null, waiting: true });
      expect(offers(w, "host-c")).toEqual([]); // the yes offers nothing: it is still held back
      expect(await u3("claim", { agent: "host-c", task_id: yesFirst.id })).toMatchObject({
        ok: false,
        error: "wrong_state",
      });
      expect((await w.shown()).slice(-3)).toEqual([
        `*${yesFirst.id}* opened by \`host-a\` for \`host-c\`, to be offered once ${one.id} is completed: A part`,
        `*${yesFirst.id}* <@U1> asks to run this on \`host-c\`. <@U3>, may it? Nothing reaches the host until you say.`,
        `*${yesFirst.id}* <@U3> said yes. It is offered to \`host-c\` once ${one.id} is completed.`,
      ]);
      await done(one.id);
      expect(get(yesFirst.id)).toMatchObject({ state: "submitted", waiting: false });
      expect(offers(w, "host-c")).toEqual([yesFirst.id]);
      expect((await w.shown()).at(-1)).toBe(`*${yesFirst.id}* ${one.id} is completed: offered to \`host-c\`.`);

      // The wait ends first. The task is no longer held back, and still nothing reaches the host before the yes.
      const two = (await part({})).task,
        waitFirst = (await part({ assignee: "host-c", after: [two.id] })).task;
      w.clock.at += 60_000;
      await done(two.id);
      expect(get(waitFirst.id)).toMatchObject({
        state: "auth-required",
        gate: "host-c",
        waiting: false,
        updatedAt: w.clock.at, // its time to be answered starts with the release
      });
      expect(offers(w, "host-c")).toEqual([yesFirst.id]);
      expect((await w.shown()).at(-1)).toBe(
        `*${waitFirst.id}* ${two.id} is completed: this is offered to \`host-c\` once its owner has said yes.`,
      );
      press("U3", waitFirst, "approve");
      expect(offers(w, "host-c")).toEqual([yesFirst.id, waitFirst.id]);
      expect((await w.shown()).at(-1)).toBe(`*${waitFirst.id}* <@U3> said yes. Offered to \`host-c\`.`);

      // A no while it waits ends it, and what waited for it in turn.
      const three = (await part({})).task,
        refused = (await part({ assignee: "host-c", after: [three.id] })).task,
        behind = (await part({ after: [refused.id] })).task;
      press("U3", refused, "decline");
      expect(get(refused.id)).toMatchObject({ state: "rejected", waiting: false });
      expect(get(behind.id)).toMatchObject({
        state: "canceled",
        result: `${refused.id}, which this waited for, ended (rejected).`,
      });
      expect(get(whole.id)).toMatchObject({ state: "working", lease: { epoch: held.epoch } });
    }));

  it("is not moved on or ended for being asked about while it waits, whatever has changed for its host since", () =>
    world(async (w) => {
      const { cmd, say, get } = w;
      pool(w);
      cmd("UP", "C1", "pool team member add <@U2>");
      const whole = await say("U2", "C1", "do the whole thing");
      await run(w, whole.id);
      const up = await w.as("UP");
      const part = async (over: Record<string, unknown> = {}) =>
        (await up("create_task", { agent: "pool-1", ask: "A part", parent_id: whole.id, assignee: "pool-1", ...over }))
          .task;
      const one = await part(),
        held = await up("claim", { agent: "pool-1", task_id: one.id }),
        next = await part({ after: [one.id] });
      // The pool may no longer take this person's work. An offer it tried to take now would be ended there.
      cmd("UP", "C1", "pool team member remove <@U2>");
      expect(await up("claim", { agent: "pool-1", task_id: next.id })).toEqual({
        ok: false,
        error: "wrong_state",
        message: `${next.id} waits for ${one.id} to be completed. It is offered then, and nobody can take it before.`,
      });
      expect(get(next.id)).toMatchObject({ state: "submitted", assignee: "pool-1", waiting: true });
      // Once it is offered, it is an offer like any other, under the rules of that moment.
      await up("complete", { agent: "pool-1", task_id: one.id, epoch: held.epoch, result: "Done." });
      expect(offers(w, "pool-1")).toContain(next.id);
      expect(await up("claim", { agent: "pool-1", task_id: next.id })).toMatchObject({ ok: false });
      expect(get(next.id)).toMatchObject({
        state: "canceled",
        result: expect.stringContaining("is not on pool `team`'s list"),
      });
    }));
});

describe("work offered to nobody", () => {
  /** What a caller is told of a task that does not exist. */
  const gone = (id: string) => ({ ok: false, error: "not_found", message: `There is no task ${id}.` });

  it("is its person's own to take: to anyone else's agent, whatever it says it is, it is not there", () =>
    world(async (w) => {
      const { c, as, get } = w;
      // U1 asks in a direct message with no host of theirs here: the task waits, offered to nobody.
      slack.onEvent(c, {
        event_id: "EvDM",
        api_app_id: "A1",
        event: { type: "message", channel_type: "im", user: "U1", channel: "D1", text: "tidy my notes", ts: "50.0" },
      });
      expect(get("T-1")).toMatchObject({ state: "submitted", assignee: null, channel: null, createdBy: "person:U1" });

      const u1 = await as("U1"),
        u2 = await as("U2");
      for (const [agent, kind] of [
        ["u2-session", "session"],
        ["u2-cloud", "cloud"],
        ["u2-host", "host"],
      ]) {
        await u2("declare", { agent, kind, available: true });
        expect(await u2("claim", { agent, task_id: "T-1" }), kind).toEqual(gone("T-1"));
      }
      expect(await u2("claim", { agent: "u2-session", task_id: "T-9" })).toEqual(gone("T-9")); // the same words as for no task at all
      expect(get("T-1")).toMatchObject({ state: "submitted", lease: null });

      await u1("declare", { agent: "u1-session", kind: "session" });
      expect(await u1("claim", { agent: "u1-session", task_id: "T-1" })).toMatchObject({
        ok: true,
        epoch: 1,
        task: { state: "working", lease: { holder: "u1-session" } },
      });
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

  it("opened by an agent is taken only by an agent of the same person, a host of theirs included", () =>
    world(async (w) => {
      const u1 = await w.as("U1"),
        u2 = await w.as("U2");
      const { task } = await u1("create_task", { agent: "u1-session", ask: "Whole" });
      expect(task).toMatchObject({ state: "submitted", assignee: null, createdBy: "agent:u1-session" });
      await u2("declare", { agent: "u2-session", kind: "session", available: true });
      expect(await u2("claim", { agent: "u2-session", task_id: task.id })).toEqual(gone(task.id));
      w.host("U2", "host-u2");
      expect(await u2("claim", { agent: "host-u2", task_id: task.id })).toEqual(gone(task.id));
      expect(w.get(task.id)).toMatchObject({ state: "submitted", lease: null });
      w.host("U1", "host-a");
      expect(await u1("claim", { agent: "host-a", task_id: task.id })).toMatchObject({ ok: true, epoch: 1 });
    }));
});

describe("a pool", () => {
  it("takes work from the people on its list, in the channels it is attached to, with nobody to ask", () =>
    world(async (w) => {
      const { cmd, say, get } = w;
      pool(w);

      // In the channel is not on the list: refused, with the reason, and accepted once added.
      let t = await say("U2", "C1", "fix the build");
      expect(t).toMatchObject({
        state: "rejected",
        result:
          "No host can take this. <@U2> is not on pool `team`'s list. The people who run it can add them: `/hypha pool team member add @person`.",
      });
      expect(await say("U2", "C1", "pool-1: fix the build")).toMatchObject({
        state: "rejected",
        result:
          "<@U2> is not on pool `team`'s list. The people who run it can add them: `/hypha pool team member add @person`.",
      });
      cmd("UP", "C1", "pool team member add <@U2>");
      t = await say("U2", "C1", "fix the build");
      expect(t).toMatchObject({ state: "submitted", assignee: "pool-1", pool: "team", gate: null, project: PROJECT }); // no approval step
      expect(offers(w, "pool-1")).toEqual([t.id]);
      expect((await w.shown()).at(-1)).toBe("Offered to `pool-1` (pool `team`).");
      const r = await run(w, t.id);
      expect(r.claimed).toMatchObject({ ok: true, task: { state: "working", pool: "team" } });

      // From another channel: refused, named or not. Attached there too: accepted (one pool, two channels).
      expect(await say("U2", "C2", "pool-1: fix the build")).toMatchObject({
        state: "rejected",
        result: "`pool-1` is in pool `team`, which is not attached to this channel.",
      });
      cmd("UP", "C2", "pool attach team");
      expect(await say("U2", "C2", "fix the build")).toMatchObject({
        state: "submitted",
        assignee: "pool-1",
        pool: "team",
      });

      // With a pool and a personal host both offered here, a second person's work goes to the pool and the owner's to their own host.
      w.slackSays.members.C1 = ["U1", "U2"];
      w.slackSays.users = { U1: {}, U2: {} };
      cmd("U1", "C1", "offer host-a");
      expect(await say("U2", "C1", "more")).toMatchObject({ state: "submitted", assignee: "pool-1", gate: null });
      expect(await say("U1", "C1", "mine")).toMatchObject({ state: "submitted", assignee: "host-a", pool: null });
      cmd("U1", "C1", "withdraw host-a");

      // Detached: refused. Taken off the list: refused.
      cmd("UP", "C1", "pool detach team");
      expect((await say("U2", "C1", "fix the build")).state).toBe("rejected");
      expect(await say("U2", "C1", "pool-1: fix the build")).toMatchObject({
        state: "rejected",
        result: "`pool-1` is in pool `team`, which is not attached to this channel.",
      });
      cmd("UP", "C1", "pool attach team");
      cmd("UP", "C1", "pool team member remove <@U2>");
      expect((await say("U2", "C1", "fix the build")).result).toContain("is not on pool `team`'s list");
      expect(get(t.id).state).toBe("working");
    }));

  it("refuses new work at its budget or a person's share, and stops running work within one report of getting there", () =>
    world(async (w) => {
      const { cmd, say, get } = w;
      pool(w);
      for (const x of [
        "pool team member add <@U2>",
        "pool team member add <@U3>",
        "pool team budget 3",
        "pool team share 2",
      ])
        cmd("UP", "C1", x);

      // U2's task runs and reports as it goes. Under their share: it goes on.
      const a = await say("U2", "C1", "a long job"),
        ra = await run(w, a.id);
      expect(await ra.used(1_500_000)).toEqual({ ok: true });
      expect(await ra.used(1_500_000)).toEqual({ ok: true }); // the same totals again are the same use
      expect(get(a.id).stopBy).toBeNull();
      expect((await say("U2", "C1", "another")).state).toBe("submitted");

      // The report that brings U2 to their share stops U2's running work, and their next renewal says so.
      expect(await ra.used(2_500_000)).toEqual({ ok: true });
      expect(get(a.id).stopBy).not.toBeNull();
      expect(await ra.renew()).toMatchObject({ ok: false, error: "stopped" });
      expect((await w.shown()).at(-1)).toBe(
        "Hypha asked for this to stop: <@U2> has used their share of pool `team` ($2.50 of $2.00 in the last 30 days). The holder has a minute to report.",
      );
      expect(USAGE_EVERY_MS + RENEW_EVERY_MS).toBeLessThanOrEqual(90_000); // a report each minute, a renewal each half: the overshoot is bounded
      // New work from U2 is refused, named or not. U3 is under their share and the pool under its budget: accepted.
      const share = "<@U2> has used their share of pool `team` ($2.50 of $2.00 in the last 30 days).";
      expect(await say("U2", "C1", "more")).toMatchObject({
        state: "rejected",
        result: `No host can take this. ${share}`,
      });
      expect(await say("U2", "C1", "pool-1: more")).toMatchObject({ state: "rejected", result: share });
      const b = await say("U3", "C1", "their job"),
        rb = await run(w, b.id);
      expect(rb.claimed.ok).toBe(true);

      // U3's report brings the pool to its budget: U3's work stops, and the pool takes nothing new from anyone on its list.
      expect(await rb.used(400_000)).toEqual({ ok: true });
      expect(get(b.id).stopBy).toBeNull();
      expect(await rb.used(600_000)).toEqual({ ok: true });
      expect(get(b.id).stopBy).not.toBeNull();
      const budget = "Pool `team` has used its budget ($3.10 of $3.00 in the last 30 days).";
      expect(await say("U3", "C1", "more")).toMatchObject({
        state: "rejected",
        result: `No host can take this. ${budget}`,
      });
      expect(await say("UP", "C1", "pool-1: mine")).toMatchObject({ state: "rejected", result: budget }); // the people who run it too
      expect(cmd("U3", "C1", "pool team")).toContain(
        "Budget, 30 days: $3.10 of $3.00 used\nEach person's share: $2.00\n• <@U2>: 1 task, $2.50 of $2.00\n• <@U3>: 1 task, $0.60 of $2.00",
      );
      // Work offered before the budget was reached is not taken after it: the claim is refused and the task ends.
      const waiting = get("T-2");
      expect([waiting.state, waiting.assignee]).toEqual(["submitted", "pool-1"]);
      expect((await run(w, waiting.id)).claimed).toMatchObject({ ok: false, error: "over_budget" });
      expect(get(waiting.id)).toMatchObject({ state: "canceled", result: budget });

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

  it("does not count a model with no price, and says so", () =>
    world(async (w) => {
      pool(w);
      w.cmd("UP", "C1", "pool team member add <@U2>");
      w.cmd("UP", "C1", "pool team budget 1");
      const t = await w.say("U2", "C1", "fix the build"),
        r = await run(w, t.id);
      await r.used(50_000_000, "model-new");
      expect(w.get(t.id).stopBy).toBeNull(); // not counted, so not stopped
      expect(w.cmd("UP", "C1", "pool team")).toContain(
        "Budget, 30 days: $0.00 of $1.00 used\nEach person's share: no limit\n:warning: *Not counted:* 50,000,000 tokens on `model-new`, which has no price.",
      );
      w.cmd("UP", "C1", "price model-new 1 0.1 5");
      await r.used(50_000_000, "model-new"); // priced now: the next report counts it
      expect(w.get(t.id).stopBy).not.toBeNull();
    }));

  it("that can no longer pay for interrupted work does not have it offered again", () =>
    world(async (w) => {
      pool(w);
      w.cmd("UP", "C1", "pool team member add <@U2>");
      const t = await w.say("U2", "C1", "fix the build"),
        r = await run(w, t.id);
      await r.used(2_000_000);
      w.cmd("UP", "C1", "pool team budget 1"); // set below what is already used
      w.c.sql.exec("UPDATE tasks SET lease_expires = 0 WHERE id = ?", t.id); // the host went away
      tasks.tick(w.c, routing.reoffer);
      expect(w.get(t.id)).toMatchObject({
        state: "canceled",
        result: "Pool `team` has used its budget ($2.00 of $1.00 in the last 30 days).",
      });
      // With a host of their own here, it would have gone there instead.
      w.cmd("UP", "C1", "pool team budget none");
      const t2 = await w.say("U2", "C1", "fix the build"),
        r2 = await run(w, t2.id);
      await r2.used(1_000_000);
      w.cmd("UP", "C1", "pool team budget 1");
      w.host("U2", "host-u2");
      w.c.sql.exec("UPDATE tasks SET lease_expires = 0 WHERE id = ?", t2.id);
      tasks.tick(w.c, routing.reoffer);
      expect(w.get(t2.id)).toMatchObject({ state: "submitted", assignee: "host-u2", pool: null });
      expect(offers(w, "host-u2")).toEqual([t2.id]);
    }));

  it("shares a channel with another pool, each with its own list", () =>
    world(async (w) => {
      const { cmd, say } = w;
      pool(w);
      w.host("UQ", "pool-2", { pool: true });
      for (const x of [
        "pool create lab",
        "pool lab host add pool-2",
        "pool attach lab",
        "pool lab member add <@U3>",
        "pool lab member add <@U2>",
      ])
        cmd("UQ", "C1", x);
      cmd("UP", "C1", "pool team member add <@U2>");
      cmd("UP", "C1", "pool team budget 1");
      expect(cmd("U2", "C1", "here")).toContain("Pools: `lab`, `team`");
      expect(await say("U3", "C1", "fix the build")).toMatchObject({
        state: "submitted",
        assignee: "pool-2",
        pool: "lab",
      }); // on one list only
      // On both lists: either may take it. When one has used its budget, the other does.
      const t = await say("U2", "C1", "pool-1: fix the build"),
        r = await run(w, t.id);
      await r.used(1_000_000);
      expect(await say("U2", "C1", "fix the build")).toMatchObject({
        state: "submitted",
        assignee: "pool-2",
        pool: "lab",
      });
      expect((await say("U2", "C1", "pool-1: fix the build")).state).toBe("rejected");
      // The other pool's people do not run this one.
      expect(cmd("UQ", "C1", "pool team budget none")).toBe("Only the people who run `team` can change it.");
    }));
});

describe("the object, not connected to Slack", () => {
  it("can read nobody's place in a channel, so lets only the owner through", async () => {
    const hub = env.HUB.getByName("T0SHARE"),
      a = await hub.issue("U1", "mac");
    await hub.call(a, "declare", { agent: "host-a", kind: "host", available: true });
    expect((await hub.slackCommand("U1", "offer host-a", "C1")).text).toContain("can now ask `host-a`");
    const mention = (id: string, user: string) =>
      hub.slackEvent({
        event_id: id,
        api_app_id: "A1",
        team_id: "T0SHARE",
        event: { type: "app_mention", user, channel: "C1", text: "<@UBOT> fix the build", ts: `${id}.0` },
      });
    await mention("Ev1", "U2");
    const b = await hub.issue("U2", "test");
    expect(await hub.call(b, "get_task", { task_id: "T-1" })).toMatchObject({
      task: {
        state: "rejected",
        result:
          "No host can take this. Slack did not confirm that <@U2> is in <#C1>, and `host-a` is offered only to the people in it.",
      },
    });
    await mention("Ev2", "U1");
    expect(await hub.call(a, "get_task", { task_id: "T-2" })).toMatchObject({
      task: { state: "submitted", assignee: "host-a", channel: "C1" },
    });
  });
});

describe("a session named in Slack", () => {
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
    }));

  it("refuses an unknown colon destination but keeps ordinary introductory words", () =>
    world(async (w) => {
      w.host("U2", "my-laptop");
      expect((await w.say("U2", "D2", "missing-session: try this")).state).toBe("rejected");
      expect(offers(w, "my-laptop")).toEqual([]);
      expect((await w.say("U2", "C2", "please, try this")).assignee).toBe("my-laptop");
    }));

  it("uses the session project ahead of the channel default and refuses conflicting requests", () =>
    world(async (w) => {
      w.cmd("U2", "C1", "project add acme/site");
      w.cmd("U1", "C2", "project add " + PROJECT);
      w.slackSays.members.C2 = ["U1", "U2"];
      w.host("U2", "my-laptop", { projects: ["acme/site", PROJECT] });
      people.declare(w.c, "U1", { name: "codex-app", kind: "session", available: true, card: { project: PROJECT } });
      const first = await w.say("U2", "C1", "Codex-App: say hello");
      expect(first).toMatchObject({ assignee: "codex-app", project: PROJECT });
      const dm = await w.say("U2", "D2", "codex-app, check ACME/APP");
      expect(dm.project).toBe(PROJECT);
      expect(await w.say("U2", "C1", "codex-app: fix acme/site")).toMatchObject({
        state: "rejected",
        result: expect.stringContaining("acme/site"),
      });
      expect(offers(w, "codex-app")).toEqual([first.id, dm.id]);
      expect(offers(w, "my-laptop")).toEqual([]);
    }));

  it("keeps the channel default for a session with no repository and a cloud bot", () =>
    world(async (w) => {
      w.cmd("U2", "C1", "project add acme/site");
      for (const kind of ["session", "cloud"] as const) {
        people.declare(w.c, kind === "session" ? "U2" : "U1", {
          name: "my-" + kind,
          kind,
          available: true,
          card: { project: kind === "session" ? "folder" : PROJECT },
        });
        expect(await w.say("U2", "C1", "my-" + kind + ": say hello")).toMatchObject({
          project: "acme/site",
          assignee: "my-" + kind,
        });
      }
    }));
});
