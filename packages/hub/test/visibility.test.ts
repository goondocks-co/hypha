import { BREAKER_COUNT, PROTOCOL_VERSION } from "@hypha/protocol";
import { expect, it } from "vitest";
import * as api from "../src/api";
import { MEMBERS_FRESH_MS } from "../src/channels";
import { peers } from "../src/peers";
import * as people from "../src/people";
import { board } from "../src/pipeline";
import { PROJECT, world, type World } from "./sharing";

const ask = { agent: "alpha", to: "beta", text: "Compare notes" };
const thread = { agent: "alpha", conversation: "C-1" };
const session = (agent: string, project = PROJECT) => ({ agent, available: true, card: { project } });

async function pair(w: World, members = ["U1", "U2"]) {
  const ann = await w.as("U1"),
    bob = await w.as("U2");
  w.cmd("U1", "C1", "project add " + PROJECT);
  w.slackSays.members.C1 = members;
  await ann("declare", session("alpha"));
  await bob("declare", { ...session("beta"), working_on: "Shared work" });
  return { ann, bob };
}

it("requires both owners in the same attached channel for the directory, Leads, contact and /hypha", () =>
  world(async (w) => {
    const { ann } = await pair(w, ["U1"]);
    w.cmd("U2", "C2", "project add " + PROJECT);
    w.slackSays.members.C2 = ["U2"];
    expect((await ann("agents")).agents.map((a: any) => a.name)).toEqual(["alpha"]);
    expect(board(w.c, "U1", "T0").leads.map((a) => a.name)).toEqual(["alpha"]);
    expect(w.cmd("U1", "C1", "")).not.toContain("beta");
    expect(await ann("message", ask)).toMatchObject({ error: "not_found" });
  }));

it("says nothing about an owner leaving the shared channel, even as an ending", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    const who = (await people.whoIs(w.c, await people.issue(w.c, "U1", "test")))!;
    api.enter(w.c, who, { session: "session-one", wish: "alpha", card: { project: PROJECT } });
    await ann("declare", { agent: "alpha", working_on: "A fix" });
    const poll = async (seen?: string) => {
      const r = await peers(w.c, who, "alpha", "session-one", seen, PROTOCOL_VERSION, async () => ({
        ok: true,
        members: w.slackSays.members.C1,
      }));
      if (!r.ok) throw new Error(r.message);
      return r;
    };
    const first = await poll();
    expect(first.body).toContain("beta");
    await bob("declare", session("beta", "private/repo"));
    expect((await poll(first.mark)).body).toBe("");
    await bob("declare", session("beta"));
    w.clock.at += MEMBERS_FRESH_MS + 1;
    w.slackSays.members.C1 = ["U1"];
    expect((await poll(first.mark)).body).toBe("");
    expect((await poll()).body).not.toContain("beta");
  }));

it("keeps other kinds listed without private work or its time", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w, ["U1"]);
    for (const kind of ["cloud", "lead", "host"])
      await bob("declare", { ...session("agent-" + kind), kind, working_on: "Private" });
    const listed = (await ann("agents")).agents.filter((a: any) => a.name.startsWith("agent-"));
    expect(listed).toHaveLength(3);
    for (const a of listed) {
      expect(a).not.toHaveProperty("working_on");
      expect(a).not.toHaveProperty("said_at");
      expect(a.card).not.toHaveProperty("project");
    }
  }));

it("keeps the exchange but hides live details when its participant moves or loses the shared channel", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    await ann("message", ask);
    await bob("declare", { ...session("beta", "private/repo"), working_on: "Private work" });
    const old = await ann("conversation", thread);
    expect(old.messages[0].text).toBe(ask.text);
    expect(old.participants[1]).toEqual({ name: "beta", owner: "U2" });
    expect((await ann("conversation", { agent: "alpha" })).conversations[0].participants).toEqual(old.participants);
    await bob("declare", { ...session("beta"), working_on: "New work" });
    w.clock.at += MEMBERS_FRESH_MS + 1;
    expect((await ann("conversation", thread)).participants[1].working_on).toBe("New work");
    w.clock.at += MEMBERS_FRESH_MS + 1;
    w.slackSays.members.C1 = ["U1"];
    expect((await ann("conversation", { agent: "alpha" })).conversations[0].participants[1]).toEqual(
      old.participants[1],
    );
    expect((await ann("conversation", thread)).participants[1]).toEqual(old.participants[1]);
  }));

it("introduces only the lines shared with the channel when the conversation opened", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    await ann("declare", { ...session("alpha", "private/other"), working_on: "Private already" });
    await ann("message", ask);
    await bob("declare", { ...session("beta", "private/repo"), working_on: "Private later" });
    const [root] = await w.shown();
    expect(root).toContain("Shared work");
    expect(root).not.toContain("Private");
  }));

for (const dm of [false, true])
  it("checks a new participant against the original " + (dm ? "DM" : "channel"), () =>
    world(async (w) => {
      const { ann } = await pair(w, dm ? [] : ["U1", "U2"]);
      if (dm) await ann("declare", session("second"));
      await ann("message", { ...ask, to: dm ? "second" : "beta" });
      await w.shown();
      const cat = await w.as("U3");
      w.cmd("U1", "C2", "project add acme/site");
      w.slackSays.members.C2 = ["U1", "U3"];
      await cat("declare", session("gamma", "acme/site"));
      const invite = { ...thread, to: "gamma", text: "Join" };
      expect((await ann("message", invite)).message).toMatch(/start another conversation/i);
      expect((await ann("conversation", thread)).participants).toHaveLength(2);
      expect((await cat("inbox", { agent: "gamma" })).items).toEqual([]);
      expect((await ann("message", { ...ask, to: "gamma" })).ok).toBe(true);
    }),
  );

it("does not send conversation mail to a host or task lead", () =>
  world(async (w) => {
    const { ann } = await pair(w);
    for (const kind of ["lead", "host"]) {
      await ann("declare", { ...session("agent-" + kind), kind });
      expect((await ann("message", { ...ask, to: "agent-" + kind })).message).toMatch(/session.*create_task/);
    }
    expect((await ann("conversation", { agent: "alpha" })).conversations).toEqual([]);
  }));

it("reports skipped listed participants and keeps mail for ended sessions", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    await ann("declare", session("gamma"));
    await ann("message", ask);
    await ann("message", { ...thread, to: "gamma", text: "Join" });
    await bob("declare", { agent: "beta", available: false });
    await ann("declare", { agent: "gamma", available: false, card: { project: PROJECT, ended: true } });
    const sent = await ann("message", { ...thread, text: "Another" });
    expect(sent.recipients).toEqual([{ name: "gamma", owner: "yours", state: "ended" }]);
    expect(sent.skipped).toEqual([{ name: "beta", reason: "not reachable" }]);
    expect((await bob("inbox", { agent: "beta" })).items.map((i: any) => i.body.text)).toEqual([ask.text]);
    await ann("declare", session("gamma"));
    expect((await ann("inbox", { agent: "gamma" })).items.at(-1).body.text).toBe("Another");
  }));

it("lets either owner alone reset a conversation without a Slack thread", () =>
  world(async (w) => {
    const ann = await w.as("U1"),
      bob = await w.as("U2");
    await ann("declare", session("alpha"));
    await bob("declare", { ...session("beta"), kind: "cloud" });
    for (let i = 0; i < BREAKER_COUNT; i++) expect((await ann("message", ask)).ok).toBe(true);
    expect((await ann("message", ask)).message).toContain("/hypha go C-1");
    expect(w.cmd("U3", "C1", "go C-1")).toEqual(w.cmd("U3", "C1", "go C-9"));
    expect((await ann("message", ask)).error).toBe("too_busy");
    for (const user of ["U2", "U1"]) expect(w.cmd(user, "C1", "go c-1")).toBe("C-1 may continue.");
    expect((await ann("message", ask)).ok).toBe(true);
    expect(await w.shown()).toEqual([]);
  }));

it("treats hidden and missing task destinations alike in Slack, then checks again", () =>
  world(async (w) => {
    const { bob } = await pair(w, ["U1"]);
    const hidden = await w.say("U1", "D1", "beta: Look");
    const missing = await w.say("U1", "D1", "nobody: Look");
    expect(hidden).toMatchObject({
      state: "rejected",
      project: null,
      assignee: null,
      result: missing.result!.replace("nobody", "beta"),
    });
    expect(await w.say("U1", "C3", "beta, Look")).toMatchObject({ ask: "beta, Look", assignee: null, project: null });
    expect((await bob("inbox", { agent: "beta" })).items).toEqual([]);
    w.slackSays.members.C1 = ["U1", "U2"];
    w.clock.at += MEMBERS_FRESH_MS + 1;
    expect((await w.say("U1", "D1", "beta: Look")).assignee).toBe("beta");
  }));

it("refuses a hidden or missing create_task assignee and refreshes before offering", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w, ["U1"]);
    const create = (assignee: string) => ann("create_task", { agent: "alpha", assignee, ask: "Look" });
    expect(await create("beta")).toMatchObject({ error: "not_found" });
    expect(await create("nobody")).toMatchObject({ error: "not_found" });
    expect((await bob("inbox", { agent: "beta" })).items).toEqual([]);
    w.slackSays.members.C1 = ["U1", "U2"];
    w.clock.at += MEMBERS_FRESH_MS + 1;
    expect(await create("beta")).toMatchObject({ ok: true });
    w.clock.at += MEMBERS_FRESH_MS + 1;
    w.slackSays.down = true;
    expect((await create("beta")).error).toBe("not_found");
  }));

it("keeps machine names to the owner, and forget treats hidden names as missing", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    await bob("declare", {
      agent: "beta",
      card: { project: PROJECT, description: "Codex on private-laptop", harness: "codex" },
    });
    expect(JSON.stringify((await ann("agents")).agents)).not.toContain("private-laptop");
    expect(JSON.stringify((await bob("agents")).agents)).toContain("private-laptop");
    await bob("declare", session("beta", "acme/private"));
    expect(w.cmd("U1", "C1", "forget beta")).toEqual(w.cmd("U1", "C1", "forget nobody").replace("nobody", "beta"));
  }));

it("keeps a private launcher's name off a visible worker's card", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    await bob("declare", {
      agent: "helper",
      kind: "worker",
      card: { project: PROJECT, lead: "beta", description: "Claude on laptop" },
    });
    const helper = async () => (await ann("agents")).agents.find((a: any) => a.name === "helper").card;
    expect((await helper()).lead).toBe("beta");
    await bob("declare", session("beta", "acme/private"));
    expect(await helper()).toEqual({ project: PROJECT });
  }));

it("keeps a participant's private new name out of old messages, the inbox, Slack and receipts", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    const who = (await people.whoIs(w.c, await people.issue(w.c, "U2", "test")))!;
    const enter = (wish: string, project: string) =>
      api.enter(w.c, who, { session: "session-bob", wish, card: { project }, available: true });
    enter("beta", PROJECT);
    await ann("message", ask);
    enter("new-name", "private/repo");
    await bob("message", { ...thread, agent: "new-name", text: "Hello" });
    const sent = await ann("message", { ...thread, text: "Hello back" });
    expect(sent.recipients).toEqual([{ name: "beta", owner: "U2" }]);
    expect((await ann("conversation", thread)).messages.at(-2).from).toBe("beta");
    expect((await ann("inbox", { agent: "alpha" })).items[0].body.from).toBe("beta");
    expect((await w.shown()).join(" ")).not.toContain("new-name");
  }));

it("cannot use a task message to reach a hidden session by name", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w, ["U1"]);
    const { task } = await ann("create_task", { agent: "alpha", ask: "Build" });
    const send = (to: string) => ann("message", { ...ask, to, task_id: task.id });
    expect(await send("beta")).toMatchObject({ error: "not_found" });
    expect(await send("missing")).toMatchObject({ error: "not_found" });
    expect((await bob("inbox", { agent: "beta" })).items).toEqual([]);
    w.clock.at += MEMBERS_FRESH_MS + 1;
    w.slackSays.members.C1 = ["U1", "U2"];
    expect(await send("beta")).toEqual({ ok: true });
  }));

it("keeps a private host checkout from confirming a guessed project in a Slack task", () =>
  world(async (w) => {
    w.host("U2", "machine", { projects: ["acme/private"] });
    const t = await w.say("U1", "D1", "Check acme/private");
    expect(t.project).toBeNull();
  }));

it("skips a former session that now only takes tasks", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    await ann("message", ask);
    await bob("declare", { agent: "beta", kind: "host", available: true });
    const result = await ann("message", { ...thread, text: "Hello" });
    expect(result.recipients).toEqual([]);
    expect(result.skipped[0].reason).toMatch(/create_task/);
    expect((await bob("inbox", { agent: "beta" })).items).toHaveLength(1);
  }));
