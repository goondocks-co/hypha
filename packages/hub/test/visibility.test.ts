// Two people meet only in a channel they share: what each may see of the other's sessions, and reach.
import { PROTOCOL_VERSION } from "@hypha/protocol";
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

it("lists another person's session, lets it be written to and offered work, only once both share the channel", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w, ["U1"]);
    w.cmd("U2", "C2", "project add " + PROJECT);
    w.slackSays.members.C2 = ["U2"];
    await ann("create_task", { agent: "alpha", ask: "Build" });
    const reach = async (name: string) => [
      await ann("message", { ...ask, to: name }),
      await ann("message", { ...ask, to: name, task_id: "T-1" }),
      await ann("create_task", { agent: "alpha", assignee: name, ask: "Look" }),
    ];
    expect((await ann("agents")).agents.map((a: any) => a.name)).toEqual(["alpha"]);
    expect(board(w.c, "U1", "T0").leads.map((a) => a.name)).toEqual(["alpha"]);
    expect(w.cmd("U1", "C1", "")).not.toContain("beta");
    // It is told what it would be told of a name nobody has, by its tools and in Slack.
    for (const name of ["beta", "nobody"])
      for (const r of await reach(name)) expect(r).toMatchObject({ ok: false, error: "not_found" });
    const hidden = await w.say("U1", "D1", "beta: Look"),
      missing = await w.say("U1", "D1", "nobody: Look");
    expect(hidden).toMatchObject({ state: "rejected", result: missing.result!.replace("nobody", "beta") });
    expect((await bob("inbox", { agent: "beta" })).items).toEqual([]);

    w.slackSays.members.C1 = ["U1", "U2"];
    w.clock.at += MEMBERS_FRESH_MS + 1;
    for (const r of await reach("beta")) expect(r).toMatchObject({ ok: true });
    expect((await w.say("U1", "D1", "beta: Look")).assignee).toBe("beta");
    // What Slack does not confirm is not known, so it is no.
    w.clock.at += MEMBERS_FRESH_MS + 1;
    w.slackSays.down = true;
    expect(await ann("create_task", { agent: "alpha", assignee: "beta", ask: "Look" })).toMatchObject({ ok: false });
  }));

it("hides what a session does now once it moves to private work or its owner leaves the channel, and says nothing of it", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    const who = (await people.whoIs(w.c, await people.issue(w.c, "U1", "test")))!;
    api.enter(w.c, who, { session: "session-one", wish: "alpha", card: { project: PROJECT } });
    await ann("declare", { agent: "alpha", working_on: "A fix" });
    const poll = async (seen?: string) => {
      const read = async () => ({ ok: true, members: w.slackSays.members.C1 });
      const r = await peers(w.c, who, "alpha", "session-one", seen, PROTOCOL_VERSION, read);
      if (!r.ok) throw new Error(r.message);
      return r;
    };
    await ann("message", ask);
    const first = await poll();
    expect(first.body).toContain("Shared work");
    const gone = async () => {
      expect((await poll(first.mark)).body).toBe("");
      const old = await ann("conversation", thread);
      expect(old.messages[0].text).toBe(ask.text); // what was said stays
      expect(old.participants[1]).toEqual({ name: "beta", owner: "U2" });
    };
    await bob("declare", { ...session("beta", "private/repo"), working_on: "Private work" });
    await gone();
    await bob("declare", { ...session("beta"), working_on: "New work" });
    w.clock.at += MEMBERS_FRESH_MS + 1;
    expect((await ann("conversation", thread)).participants[1].working_on).toBe("New work");
    w.clock.at += MEMBERS_FRESH_MS + 1;
    w.slackSays.members.C1 = ["U1"];
    await gone();
  }));

it("adds nobody to a conversation who may not see the channel it is in", () =>
  world(async (w) => {
    const { ann } = await pair(w);
    await ann("message", ask);
    const cat = await w.as("U3");
    w.cmd("U1", "C2", "project add acme/site");
    w.slackSays.members.C2 = ["U1", "U3"];
    await cat("declare", session("gamma", "acme/site"));
    expect((await ann("message", { ...thread, to: "gamma", text: "Join" })).ok).toBe(false);
    expect((await ann("conversation", thread)).participants).toHaveLength(2);
    expect((await cat("inbox", { agent: "gamma" })).items).toEqual([]);
    expect((await ann("message", { ...ask, to: "gamma" })).ok).toBe(true);
  }));

it("keeps to their owner the name of a machine, private work, and the name a session took for it", () =>
  world(async (w) => {
    const { ann, bob } = await pair(w);
    const who = (await people.whoIs(w.c, await people.issue(w.c, "U2", "test")))!;
    const enter = (wish: string, project: string) =>
      api.enter(w.c, who, {
        session: "session-bob",
        wish,
        card: { project, description: "Codex on private-laptop", harness: "codex" },
        available: true,
      });
    enter("beta", PROJECT);
    expect(JSON.stringify((await ann("agents")).agents)).not.toContain("private-laptop");
    expect(JSON.stringify((await bob("agents")).agents)).toContain("private-laptop");
    for (const kind of ["cloud", "host"])
      await bob("declare", { ...session("agent-" + kind, "private/repo"), kind, working_on: "Private" });
    expect(JSON.stringify((await ann("agents")).agents)).not.toMatch(/Private|private\/repo/);

    await ann("message", ask);
    enter("new-name", "private/repo");
    await bob("message", { ...thread, agent: "new-name", text: "Hello" });
    const sent = await ann("message", { ...thread, text: "Hello back" });
    expect(sent.recipients).toEqual([{ name: "beta", owner: "U2" }]);
    expect((await ann("inbox", { agent: "alpha" })).items[0].body.from).toBe("beta");
    expect((await w.shown()).join(" ")).not.toContain("new-name");
    expect(w.cmd("U1", "C1", "forget new-name")).toEqual(
      w.cmd("U1", "C1", "forget nobody").replace("nobody", "new-name"),
    );
  }));
