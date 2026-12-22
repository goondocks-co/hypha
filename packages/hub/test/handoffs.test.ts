import { expect, it } from "vitest";
import * as api from "../src/api";
import { first, rows } from "../src/db";
import * as people from "../src/people";
import * as slack from "../src/slack";
import { peers } from "../src/peers";
import { board, render } from "../src/pipeline";
import { tick } from "../src/tasks";
import { DAY_MS, nextDue, sweep } from "../src/retention";
import { PROJECT, world, type World } from "./sharing";
import { cards, commit, left, others, request, successor } from "./handoff-contract";

const ready = {
  agent: "alpha",
  can_go: true,
  brief: "Build the index.",
  branch: "save/storage",
  commit,
  stays: "the sign-in",
};
const offer = { agent: "desk", task_id: "T-1" };
const answer = { agent: "alpha", id: "A-1", say: "done", version: 1 };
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
  let shown: unknown,
    posts = 0;
  const card = async () => {
    await slack.project(c, async (method, body) => {
      if (body.text === "Your handoffs") {
        if (method === "chat.postMessage") {
          posts++;
          expect(body.channel).toBe("U1");
        }
        shown = body.blocks;
      }
      return { ok: true, ts: "10.1", channel: "D1" };
    });
    expect(posts).toBe(1);
    return shown;
  };
  const news = async (name = "alpha", seen?: string, turn = false) => {
    const r = await peers(c, who, name, name + "-session", seen, 1, async () => ({ ok: true }), turn);
    if (!r.ok) throw Error(r.message);
    return r;
  };
  const host = () => w.host("U1", "desk", { checkpoint: true });
  const take = () => call("claim", { ...offer, checkpoint: commit });
  const end = () => call("complete", { ...offer, epoch: 1, state: "completed", result: "Index built." });
  const page = (viewer = "U1") => render(board(c, viewer, "T0"), new URLSearchParams("view=leads"));
  return { enter, call, away, press, count, inbox, card, news, host, take, end, page };
}
it("records one card from the first question through an explicit return, with the original voices intact", () =>
  world(async (w) => {
    const { call, away, press, count, inbox, card, news, host, take, end, page } = await setup(w);
    away();
    expect((await inbox("alpha")).filter((s: string) => s === request)).toHaveLength(1);
    expect(await inbox("beta")).not.toContain(request);
    expect(await card()).toEqual(cards.waiting);
    await call("handoff", { agent: "alpha", can_go: false, why: "Needs the device." });
    expect(await card()).toEqual(cards.stays);
    expect(await call("handoff", ready)).toMatchObject({ ok: true });
    away();
    expect(await inbox("alpha")).not.toContain(request);
    expect(await card()).toEqual(cards.nowhere);
    host();
    away();
    expect(await card()).toEqual(cards.ready.map((x) => JSON.parse(JSON.stringify(x).replaceAll("H-1.1", "H-1.2"))));
    const mark = (await news()).mark;
    press("move", "H-1.2");
    expect(await card()).toEqual(cards.offered);
    await Promise.all([1, 2].map(async () => press("move", "H-1.2")));
    expect(count()).toBe(1);
    expect(JSON.stringify(await card())).toContain("Already opened T-1");
    expect((await call("claim", offer)).ok).toBe(false);
    expect((await news()).body).not.toContain(left);
    expect(await take()).toMatchObject({ ok: true, task: { ask: successor } });
    expect(await card()).toEqual(cards.moved);
    expect((await news("alpha", mark, true)).body.split("\n")[0]).toBe(left);
    expect((await news("alpha", mark)).body.split("\n")[0]).toBe(left);
    expect((await news()).body.split("\n")[0]).toBe(left);
    expect(page()).toContain("H-1 moved to T-1");
    expect(page()).toContain("H-1 from alpha");
    expect((await inbox("beta")).filter((s: string) => s === others)).toHaveLength(1);
    expect(await call("agreement", answer)).toMatchObject({ ok: false, message: expect.stringContaining("T-1") });
    const token = await call("task_token", { ...offer, epoch: 1, lead: "desk-lead" });
    const who = (await people.whoIs(w.c, token.token))!;
    const lead = (tool: string, args: object) => api.call(w.c, who, tool, { ...args, agent: "desk-lead" });
    expect(await lead("agreement", { id: "A-1" })).toMatchObject({ agreement: { status: "agreed", by: "alpha" } });
    expect(await lead("conversation", { conversation: "C-1" })).toMatchObject({ messages: [{ from: "alpha" }] });
    expect(await lead("message", { conversation: "C-1", text: "I have it." })).toMatchObject({ ok: true });
    expect(await lead("message", { to: "beta", text: "new" })).toMatchObject({ ok: false });
    expect(await lead("agreement", answer)).toMatchObject({ agreement: { status: "reported" } });
    expect(
      await call("message", { agent: "beta", to: "T-1", conversation: "C-1", text: "Check the index." }),
    ).toMatchObject({ ok: true });
    await call("message", { agent: "alpha", to: "desk", task_id: "T-1", text: "Local change." });
    expect((await inbox("desk")).join(" ")).toContain("Check the index.");
    expect(await inbox("desk")).toContain("Local change.");
    const finish = () => slack.onCommand(w.c, "U1", "back H-1", "D1", [], "first");
    expect(finish().text).toContain("Asked T-1");
    expect(await card()).toEqual(cards.finishing);
    expect((await inbox("desk")).join(" ")).toContain("Bring your branch up to date");
    expect((await end()).ok).toBe(true);
    expect(await card()).toEqual(cards.ended);
    expect(finish().text).toContain("Already received");
    press("finish", "H-1");
    expect((await news()).body).toContain(left);
    press("back", "H-1");
    expect(await card()).toEqual(cards.returned);
    expect((await news()).body).not.toContain(left);
    expect((await inbox("alpha")).join(" ")).toContain("hypha/t-1");
    const { messages } = await call("conversation", { agent: "beta", conversation: "C-1" });
    expect(messages[1].from).toBe("T-1");
    expect(messages[2].to).toBe("T-1");
    expect((await call("agreement", { agent: "alpha", id: "A-1" })).agreement.history.at(-1).speaker).toBe("T-1");
  }));
it("lets only the owner choose a present capable host and try again after a decline or silence", () =>
  world(async (w) => {
    const { call, press, count, card, host, news, page } = await setup(w);
    await call("handoff", ready);
    host();
    w.host("U2", "other", { checkpoint: true });
    press("move", "H-1.1", "desk", "U2");
    press("move", "H-1.1", "other");
    expect(count()).toBe(0);
    expect(page("U2")).not.toContain("H-1");
    w.host("U1", "old");
    press("move", "H-1.1", "old");
    expect(JSON.stringify(await card())).toContain("old cannot start from a checkpoint. Run hypha-host update");
    w.clock.at += 180000;
    press();
    expect(count()).toBe(0);
    expect(page()).toContain("This session may still be working");
    expect(page()).toContain("Nothing to move");
    host();
    press();
    await call("decline", { ...offer, reason: "Missing commit." });
    expect(JSON.stringify(await card())).toContain("Missing commit. alpha remains responsible.");
    press();
    expect(count()).toBe(1);
    press("move-all", "H-1.2");
    expect(count()).toBe(2);
    w.clock.at += 86400000;
    tick(w.c);
    expect(JSON.stringify(await card())).toContain("Nobody took it");
    expect((await news()).body).not.toContain(left);
  }));
it("refuses a handback to a replacement session and accepts the original after a rename", () =>
  world(async (w) => {
    const { call, press, card, host, take, end, enter } = await setup(w);
    host();
    await call("handoff", ready);
    press();
    await take();
    enter("alpha", true);
    await end();
    expect(await card()).toEqual(cards.gone);
    enter("alpha", false, "new-session");
    expect(w.cmd("U1", "D1", "back H-1")).toContain("ended");
    expect(w.cmd("U2", "D1", "back H-1")).toContain("No such");
    expect((await call("agreement", answer)).ok).toBe(false);
    enter("returned", false, "alpha-session");
    expect(w.cmd("U1", "D1", "back H-1")).toContain("hypha/t-1");
    expect((await call("agreement", { ...answer, agent: "returned" })).ok).toBe(true);
  }));
it("offers nothing to a worker, another owner or a lead that cannot travel", () =>
  world(async (w) => {
    const { call, enter, host, press, count, inbox } = await setup(w);
    enter("gamma");
    const other = await w.as("U2");
    await other("declare", { agent: "outsider", kind: "session", available: true });
    await call("declare", { agent: "helper", kind: "worker", available: true });
    w.cmd("U1", "D1", "away");
    expect(await inbox("gamma")).toContain(request);
    expect(await inbox("beta")).toContain(request);
    expect(await inbox("helper")).not.toContain(request);
    expect((await other("inbox", { agent: "outsider" })).items).toEqual([]);
    expect((await other("handoff", ready)).ok).toBe(false);
    for (const bad of [
      { commit: "abc" },
      { branch: "main" },
      { brief: "x".repeat(6001) },
      { stays: "" },
      { branch: "../x" },
      { branch: "/bad" },
    ])
      expect((await call("handoff", { ...ready, ...bad })).ok).toBe(false);
    await call("handoff", { agent: "gamma", can_go: false, why: "Needs a cable." });
    host();
    press("move", "H-3.1");
    expect(count()).toBe(0);
    expect(first(w.c, "SELECT count(*) AS n FROM handoffs")?.n).toBe(3);
  }));

it("uses only the latest checkpoint, keeps each selected host and never offers an unselected lead", () =>
  world(async (w) => {
    const { enter, call, press, count, host, away, card } = await setup(w);
    enter("gamma");
    enter("delta");
    away();
    host();
    w.host("U1", "studio", { checkpoint: true });
    await call("handoff", ready);
    expect(await card()).toEqual(expect.arrayContaining([cards.ready[1]]));
    press();
    const revised = { ...ready, commit: "b".repeat(40) };
    await call("handoff", revised);
    expect(w.get("T-1").state).toBe("canceled");
    expect((await call("claim", { ...offer, checkpoint: commit })).ok).toBe(false);
    press();
    expect(count()).toBe(1);
    for (const agent of ["delta", "gamma"]) await call("handoff", { ...ready, agent });
    const shown = JSON.stringify(await card());
    expect(shown).toContain("H-1.3 H-2.1 H-3.1");
    slack.onAction(w.c, {
      user: { id: "U1" },
      actions: [{ action_id: "move-all", value: "H-1.3 H-2.1 H-3.1" }],
      state: {
        values: {
          a: { "host-H-1.3": { selected_option: { value: "studio" } } },
          b: { "host-H-2.1": { selected_option: { value: "desk" } } },
        },
      },
    });
    expect(count()).toBe(3);
    expect(w.get("T-2")).toMatchObject({ assignee: "studio", checkpoint: { commit: revised.commit } });
    expect(w.get("T-3").assignee).toBe("desk");
  }));

it("keeps the brief private, gives other leads news once, and confines a task to its own places", () =>
  world(async (w) => {
    const { call, press, host, take, news, page, inbox, enter } = await setup(w);
    enter("gamma");
    enter("delta");
    const mark = (await news("gamma")).mark;
    await call("message", { agent: "gamma", to: "delta", text: "Private." });
    await call("agreement", { agent: "gamma", conversation: "C-2", terms: "Private." });
    w.cmd("U1", "C1", "project add acme/app");
    w.slackSays.members.C1 = ["U1", "U2"];
    await w.learn("C1", "U2");
    host();
    await call("handoff", ready);
    press();
    await take();
    expect(page("U2")).toContain("alpha");
    expect(page("U2")).not.toContain("H-1");
    const stranger = await w.as("U2");
    expect((await stranger("get_task", { task_id: "T-1" })).ok).toBe(false);
    expect(await inbox("gamma")).toEqual([]);
    const seen = await news("gamma", mark);
    expect(seen.body).toContain("T-1 now holds alpha's work.");
    expect((await news("gamma", seen.mark)).body).not.toContain("T-1 now holds");
    const token = await call("task_token", { ...offer, epoch: 1, lead: "desk-lead" });
    const who = (await people.whoIs(w.c, token.token))!;
    const asLead = (tool: string, args: object) => api.call(w.c, who, tool, { ...args, agent: "desk-lead" });
    expect((await asLead("conversation", { conversation: "C-2" })).ok).toBe(false);
    expect((await asLead("agreement", { id: "A-2" })).ok).toBe(false);
    expect((await asLead("message", { conversation: "C-2", text: "Wrong thread." })).ok).toBe(false);
    expect((await asLead("message", { conversation: "C-1", to: "gamma", text: "Wrong lead." })).ok).toBe(false);
    expect(
      (await call("message", { agent: "beta", conversation: "C-1", to: "alpha", text: "Do not rejoin." })).ok,
    ).toBe(false);
    expect((await call("claim", { ...offer, epoch: 1 })).ok).toBe(true);
    expect((await asLead("agreement", answer)).ok).toBe(false);
    expect((await inbox("beta")).filter((s: string) => s === others)).toHaveLength(1);
  }));

it("shows the declined offer and waits for a fresh choice", () =>
  world(async (w) => {
    const { call, press, host, card } = await setup(w);
    host();
    await call("handoff", ready);
    expect(await card()).toEqual(cards.ready);
    press();
    await call("decline", { ...offer, reason: "Missing commit." });
    expect(await card()).toEqual(cards.declined);
  }));

it("keeps a large roster on one DM with a second page", () =>
  world(async (w) => {
    const { enter, away, card, press } = await setup(w);
    for (let i = 0; i < 50; i++) enter("team-" + i);
    away();
    const firstPage = (await card()) as object[];
    expect(firstPage.length).toBeLessThanOrEqual(50);
    expect(JSON.stringify(firstPage)).toContain("Next");
    press("next", "H-1 1");
    expect(JSON.stringify(await card())).toContain("H-51");
  }));

it("keeps the result until the owner takes it back and then retires the card with its last handoff", () =>
  world(async (w) => {
    const { host, call, press, take, end, card } = await setup(w);
    host();
    await call("handoff", ready);
    press();
    await take();
    await end();
    await card();
    const later = () => {
      nextDue(w.c);
      w.clock.at += 2 * DAY_MS;
      sweep(w.c, DAY_MS, null);
    };
    later();
    expect(w.cmd("U1", "D1", "back H-1")).toContain("Index built.");
    expect(await card()).toEqual(cards.returned);
    later();
    expect(first(w.c, "SELECT 1 FROM slack_threads WHERE context_id='H-1'")).toBeUndefined();
    expect(first(w.c, "SELECT 1 FROM handoffs WHERE number=1")).toBeUndefined();
  }));
