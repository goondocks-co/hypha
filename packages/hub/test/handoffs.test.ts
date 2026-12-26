import * as conversations from "../src/conversations";
import { expect, it } from "vitest";
import * as api from "../src/api";
import { first, rows } from "../src/db";
import * as people from "../src/people";
import * as slack from "../src/slack";
import { peers } from "../src/peers";
import { board, render } from "../src/pipeline";
import { DAY_MS, nextDue, sweep } from "../src/retention";
import { PROJECT, world, type World } from "./sharing";

const commit = "a".repeat(40);

const ready = {
  agent: "alpha",
  can_go: true,
  next: "Build the index and test it.",
  brief: "Build the index.\nStop here until authorized to implement.",
  branch: "save/storage",
  commit,
  stays: "the sign-in",
};
const offer = { agent: "desk", task_id: "T-1" };
const answer = { agent: "alpha", id: "A-1", say: "done", version: 1 };
async function taskLead(w: World, call: Awaited<ReturnType<World["as"]>>) {
  const token = await call("task_token", { ...offer, epoch: 1, lead: "desk-lead" });
  const who = (await people.whoIs(w.c, token.token))!;
  return (tool: string, args: object) => api.call(w.c, who, tool, { ...args, agent: "desk-lead" });
}
async function setup(w: World) {
  const { c } = w;
  const who = (await people.whoIs(c, await people.issue(c, "U1", "owner")))!;
  const call = await w.as("U1");
  const enter = (wish: string, ended = false, session = wish + "-session", project = PROJECT) =>
    api.enter(c, who, { session, wish, kind: "session", available: !ended, card: { project, ended } });
  enter("alpha");
  enter("beta", false, undefined, "acme/site");
  await call("declare", { agent: "alpha", working_on: "Storage" });
  await call("message", { agent: "alpha", to: "beta", text: "Order?" });
  await call("agreement", { agent: "alpha", conversation: "C-1", terms: "Storage before search." });
  await call("agreement", { agent: "beta", id: "A-1", version: 1, say: "accept" });
  const away = () => w.cmd("U1", "C1", "away acme/app");
  away();
  const press = (action_id = "move", value = "H-1.1", host = "desk", id = "U1") =>
    slack.onAction(c, {
      user: { id },
      actions: [{ action_id, value }],
      state: { values: { block: { ["host-" + value]: { selected_option: { value: host } } } } },
    });
  const count = () => rows(c, "SELECT id FROM tasks").length;
  const inbox = async (agent: string) => (await call("inbox", { agent })).items.map((i: any) => i.body.text);
  /** The person's card as Slack shows it now, of which there is one. */
  const cards = new Map<string, string>();
  const card = async () => {
    await slack.project(
      c,
      async (method, body) => {
        const mine = String(body.text).startsWith("Your handoffs") || cards.has(String(body.ts));
        const ts = method !== "chat.postMessage" ? String(body.ts) : mine ? `${cards.size + 10}.1` : "1.1";
        if (mine) cards.set(ts, JSON.stringify(body.blocks ?? body.text));
        return { ok: true, ts, channel: "D1" };
      },
      undefined,
      [],
      "T0",
    );
    expect(cards.size).toBe(1);
    return [...cards.values()][0]!;
  };
  const news = async (name = "alpha") => {
    const r = await peers(c, who, name, name + "-session", undefined, 1, async () => ({ ok: true }));
    if (!r.ok) throw Error(r.message);
    return r;
  };
  const host = () => w.host("U1", "desk", { checkpoint: true });
  const take = () => call("claim", { ...offer, checkpoint: commit });
  const move = async () => {
    host();
    await call("handoff", ready);
    press();
    expect((await take()).ok).toBe(true);
  };
  const end = () =>
    call("complete", { ...offer, epoch: 1, state: "completed", handoff_branch: "remote", result: "Index built." });
  const page = (viewer = "U1") => render(board(c, viewer, "T0"), new URLSearchParams("view=leads"));
  return { enter, call, away, press, count, inbox, card, news, host, take, move, end, page };
}
async function moved(w: World) {
  const h = await setup(w);
  await h.move();
  return h;
}

it("goes from the question to another machine and back, with one lead at a time and one card that says who that is", () =>
  world(async (w) => {
    const { call, away, press, count, inbox, card, news, host, take, end } = await setup(w);
    away(); // asked twice
    expect((await inbox("alpha")).filter((s: string) => s.includes("asks for a checkpoint"))).toHaveLength(1);
    expect((await inbox("beta")).join()).not.toContain("asks for a checkpoint");
    host();
    expect(await call("handoff", ready)).toMatchObject({ ok: true });
    expect(await card()).toContain('"move"');
    press();
    press();
    expect(count()).toBe(1);
    // Nothing has moved until the machine has the commit and takes the work.
    expect((await call("claim", offer)).ok).toBe(false);
    expect((await news()).body).not.toContain("Do not go on with it");
    const { task } = await take();
    expect(task.ask).toContain("> Build the index and test it.");
    expect(task.ask).toContain("You have no new permission to merge, release or use an account.");
    expect((await news()).body).toContain("Do not go on with it");

    // Its conversations and agreements went along, and what was said keeps the name of who said it.
    expect(await call("agreement", answer)).toMatchObject({ ok: false });
    const lead = await taskLead(w, call);
    expect(await lead("conversation", { conversation: "C-1" })).toMatchObject({ messages: [{ from: "alpha" }] });
    expect(await lead("message", { conversation: "C-1", text: "I have it." })).toMatchObject({ ok: true });
    expect(await lead("message", { to: "beta", text: "new" })).toMatchObject({ ok: false });
    expect(await lead("agreement", answer)).toMatchObject({ agreement: { status: "reported" } });

    press("finish", "H-1");
    expect((await inbox("desk")).join(" ")).toContain("Bring your branch up to date");
    expect((await end()).ok).toBe(true);
    expect((await news()).body).toContain("Do not go on with it"); // done, and still not alpha's
    expect(await card()).toContain('"back"');
    press("back", "H-1");
    expect(await card()).toContain("Back with alpha");
    expect((await news()).body).not.toContain("Do not go on with it");
    expect((await inbox("alpha")).join(" ")).toContain("hypha/t-1");
    expect((await call("agreement", { agent: "alpha", id: "A-1" })).agreement.history.at(-1).speaker).toBe("T-1");
  }));

it("goes only where its owner says, to a machine of theirs that is here and able, and can be tried again after a no", () =>
  world(async (w) => {
    const { call, press, count, card, host, page } = await setup(w);
    await call("handoff", ready);
    host();
    w.host("U2", "other", { checkpoint: true });
    w.host("U1", "old");
    press("move", "H-1.1", "desk", "U2");
    press("move", "H-1.1", "other");
    press("move", "H-1.1", "old");
    w.clock.at += 180000; // no machine has been heard from
    press();
    expect(count()).toBe(0);
    expect(page("U2")).not.toContain("H-1");
    host();
    press();
    await call("decline", { ...offer, reason: "Missing commit." });
    expect(await card()).toContain("Missing commit. alpha remains responsible.");
    await call("handoff", { ...ready, next: "Test the index." });
    press("move", "H-1.2"); // on a card that shows the steps from before
    expect(count()).toBe(1);
    press("move", "H-1.3");
    expect(count()).toBe(2);
  }));
it("goes back to the session it came from, by any name, and to no other", () =>
  world(async (w) => {
    const { call, end, enter } = await moved(w);
    enter("alpha", true);
    await end();
    enter("alpha", false, "new-session");
    w.cmd("U1", "D1", "back H-1");
    expect((await call("agreement", answer)).ok).toBe(false);
    enter("returned", false, "alpha-session");
    expect(w.cmd("U2", "D1", "back H-1")).toContain("No such");
    w.cmd("U1", "D1", "back H-1");
    expect((await call("agreement", { ...answer, agent: "returned" })).ok).toBe(true);
  }));
it("asks only the person's own leads, and takes only a pushed branch that is not the main one", () =>
  world(async (w) => {
    const { call, press, host, count, inbox } = await setup(w);
    const other = await w.as("U2");
    await other("declare", { agent: "outsider", kind: "session", available: true });
    await call("declare", { agent: "helper", kind: "worker", available: true });
    w.cmd("U1", "D1", "away");
    expect((await inbox("beta")).join()).toContain("asks for a checkpoint");
    expect(await inbox("helper")).toEqual([]);
    expect((await other("inbox", { agent: "outsider" })).items).toEqual([]);
    expect((await other("handoff", ready)).ok).toBe(false);
    for (const bad of [{ commit: "abc" }, { branch: "main" }, { branch: "../x" }, { stays: "" }])
      expect((await call("handoff", { ...ready, ...bad })).ok).toBe(false);
    await call("handoff", { agent: "alpha", can_go: false, why: "Needs a cable." });
    host();
    press();
    expect(count()).toBe(0);
  }));

it("is seen by its owner alone, and gives the task no more than the conversations of the work it took", () =>
  world(async (w) => {
    const { call, page, enter, move } = await setup(w);
    enter("gamma");
    enter("delta");
    await call("message", { agent: "gamma", to: "delta", text: "Private." });
    await call("agreement", { agent: "gamma", conversation: "C-2", terms: "Private." });
    w.cmd("U1", "C1", "project add acme/app");
    w.slackSays.members.C1 = ["U1", "U2"];
    await w.learn("C1", "U2");
    await move();
    expect(page("U2")).toContain("alpha");
    expect(page("U2")).not.toContain("H-1");
    const stranger = await w.as("U2");
    expect((await stranger("get_task", { task_id: "T-1" })).ok).toBe(false);
    const asLead = await taskLead(w, call);
    for (const [tool, args] of [
      ["conversation", { conversation: "C-2" }],
      ["agreement", { id: "A-2" }],
      ["message", { conversation: "C-2", text: "Wrong thread." }],
      ["message", { conversation: "C-1", to: "gamma", text: "Wrong lead." }],
    ] as const)
      expect((await asLead(tool, args)).ok).toBe(false);
    // A run that was cut off keeps nothing of it.
    expect((await call("claim", { ...offer, epoch: 1 })).ok).toBe(true);
    expect((await asLead("agreement", answer)).ok).toBe(false);
  }));

it("keeps the result until the owner takes it back or closes it, and only then is forgotten", () =>
  world(async (w) => {
    const { end, card, press, news } = await moved(w);
    const kept = () => first(w.c, "SELECT 1 FROM handoffs WHERE number=1");
    const later = () => {
      nextDue(w.c);
      w.clock.at += DAY_MS / 2;
      sweep(w.c, DAY_MS, null);
    };
    press("close", "H-1"); // still at work
    await end();
    later();
    press("close", "H-1", "desk", "U2"); // not theirs
    expect(await card()).toContain('"back"');
    press("close", "H-1");
    expect(w.cmd("U1", "D1", "back H-1")).toContain("No such");
    expect((await news()).body).not.toContain("Do not go on with it");
    later();
    later();
    later();
    expect(kept()).toBeUndefined();
  }));

it("gives the work back only once all that was opened under it has ended, and names what it left", () =>
  world(async (w) => {
    const { call, end, press, card, inbox } = await moved(w);
    const lead = await taskLead(w, call);
    const part = { ask: "Measure it.", parent_id: "T-1", assignee: "desk" };
    expect(await lead("create_task", part)).toMatchObject({ ok: true });
    expect(await call("claim", { agent: "desk", task_id: "T-2" })).toMatchObject({ ok: true });
    await end();
    expect(await card()).not.toContain('"back"');
    press("back", "H-1");
    expect((await inbox("alpha")).join()).not.toContain("hypha/t-1");
    await call("complete", { agent: "desk", task_id: "T-2", epoch: 1, state: "canceled", result: "Half measured." });
    await card();
    press("back", "H-1");
    const own = (await inbox("alpha")).at(-1);
    for (const said of ["hypha/t-2", "> Half measured."]) expect(own).toContain(said);
  }));

it("takes unread conversation mail both ways once, in order and with the original senders", () =>
  world(async (w) => {
    const { call, host, press, take, end } = await setup(w);
    const mail = async (agent: string, ack: number[] = []) =>
      (await call("inbox", { agent, ack })).items.filter((i: any) => i.body.conversation === "C-1");
    const said = (items: any[]) => items.map((i) => [i.body.from, i.body.text]);
    const send = (text: string) => call("message", { agent: "beta", conversation: "C-1", text });
    await mail(
      "alpha",
      (await mail("alpha")).map((i: any) => i.id),
    );
    host();
    await call("handoff", ready);
    press();
    await send("First.");
    people.sawPerson(w.c, "U2", "Sam");
    conversations.reply(w.c, "C-1", "U2", "Second.");
    expect((await take()).ok).toBe(true);
    expect(await mail("alpha")).toEqual([]);
    const held = await mail("desk");
    expect(said(held)).toEqual([
      ["beta", "First."],
      ["Sam", "Second."],
    ]);
    await mail("desk", [held[0].id]);
    await send("Third.");
    await end();
    expect(await mail("desk")).toEqual([]);
    // They are new to a session that passes over items older than the last it was shown.
    const shown = Math.max(...(await call("inbox", { agent: "alpha" })).items.map((i: any) => i.id));
    press("back", "H-1");
    const returned = await mail("alpha");
    expect(said(returned)).toEqual([
      ["Sam", "Second."],
      ["beta", "Third."],
    ]);
    expect(returned[0].id).toBeGreaterThan(shown);
  }));
