import { PROTOCOL_VERSION } from "@hypha/protocol";
import { expect, it } from "vitest";
import * as api from "../src/api";
import * as briefing from "../src/briefing";
import * as people from "../src/people";
import * as tasks from "../src/tasks";
import { peers } from "../src/peers";
import { board, keep, render } from "../src/pipeline";
import { world, PROJECT, type World } from "./sharing";

const lead = (agent: string) => ({ agent, available: true, card: { project: PROJECT } });
const page = (w: World, viewer: string, query = "") =>
  render(board(w.c, viewer, "T0"), new URLSearchParams("view=leads" + query));

async function reader(w: World) {
  const who = (await people.whoIs(w.c, await people.issue(w.c, "U1", "test")))!;
  const session = "ann-session",
    agent = "app-ann";
  api.enter(w.c, who, { session, wish: agent, card: { project: PROJECT }, available: true });
  const ann = await w.as("U1");
  const poll = async (seen?: string, turn = false) => {
    const result = await peers(
      w.c,
      who,
      agent,
      session,
      seen,
      PROTOCOL_VERSION,
      async () => ({ ok: true, members: ["U1", "U2"] }),
      turn,
    );
    if (!result.ok) throw new Error(result.message);
    return result;
  };
  return { ann, agent, poll };
}

it("advances a mark in a turn only for work it told, leaving silent arrivals, endings and reminders", () =>
  world(async (w) => {
    const { ann, poll } = await reader(w);
    await ann("declare", lead("departing"));
    await ann("declare", { ...lead("changing"), working_on: "Old work" });
    await ann("declare", { agent: "far", available: true, card: { project: "acme/other" } });
    const bo = await w.as("U2");
    await bo("declare", { agent: "not-hers", available: true, card: { project: "acme/other" } });
    const initial = await poll();
    expect(initial.body).toContain("Your person's leads on other projects: far (acme/other). ");

    // What a host starts, and a bot, hear the same with what they start on. Somebody else's work hears of this project only.
    await ann("declare", { agent: "mac", kind: "host", available: true, card: { projects: [PROJECT] } });
    await ann("declare", { agent: "bot", kind: "cloud", available: true, card: { project: PROJECT } });
    await ann("create_task", { agent: "app-ann", project: PROJECT, ask: "Hers", assignee: "mac" });
    await ann("create_task", { agent: "app-ann", project: PROJECT, ask: "The bot's", assignee: "bot" });
    const hers = await ann("claim", { agent: "mac", task_id: "T-1" });
    for (const told of [hers, await ann("inbox", { agent: "bot" })])
      expect(told.briefing).toMatch(
        /changing \(yours, here, reachable\) is working on:\n> Old work[^]*far \(acme\/other\)/,
      );
    await bo("declare", lead("app-bo"));
    await bo("create_task", { agent: "app-bo", project: PROJECT, ask: "His" });
    const his = briefing.text(w.c, "U1", "mac", PROJECT, [tasks.get(w.c, "T-3")!]);
    expect(his).toContain("app-bo");
    expect(his).not.toMatch(/far|changing/); // no channel says that he may see her work
    // A bot reads all that waits in one go: with his among it, hers does not tell more.
    const both = ["T-1", "T-3"].map((id) => tasks.get(w.c, id)!);
    expect(briefing.text(w.c, "U1", "mac", PROJECT, both)).not.toMatch(/far|changing/);
    await ann("declare", { agent: "departing", available: false, card: { project: PROJECT, ended: true } });
    await ann("declare", lead("newcomer"));
    expect((await poll(initial.mark, true)).body).toBe("");
    await ann("declare", { agent: "changing", working_on: "New work" });
    const mid = await poll(initial.mark, true);
    expect(mid.body).toBe("Changed: changing (yours, here, reachable) is working on:\n> New work");
    expect((await poll(mid.mark, true)).body).toBe("");
    const later = await poll(mid.mark);
    expect(later.body).toContain("Joined: newcomer");
    expect(later.body).toContain("Ended: departing");
    expect(later.body).toContain("Use declare with working_on");
    expect(later.body).not.toContain("changing");
    // Not at every prompt: again after half an hour.
    const quiet = await poll(later.mark);
    expect(quiet.body).toBe("");
    w.clock.at += 1800000;
    const again = await poll(later.mark);
    expect(again.body).toBe("You have not said what you are working on. Use declare with working_on.");
    expect((await poll(again.mark)).body).toBe("");
  }));

it("shows leads, workers, tasks and thread links only in the viewer's own scope", () =>
  world(async (w) => {
    const ann = await w.as("U1"),
      bob = await w.as("U2");
    await ann("declare", { ...lead("alpha"), working_on: "A <change>" });
    await ann("declare", { ...lead("beta") });
    await ann("declare", { agent: "helper", kind: "worker", card: { project: PROJECT, lead: "alpha" } });
    await ann("create_task", { agent: "alpha", project: PROJECT, ask: "A private task" });
    await ann("claim", { agent: "alpha", task_id: "T-1" });
    await ann("message", { agent: "alpha", to: "beta", text: "Private conversation" });
    await w.shown();
    keep(w.c, "slack", "https://acme.slack.com");
    const mine = page(w, "U1");
    expect(mine).toContain("1 worker");
    expect(mine).not.toContain("helper");
    expect(mine).toContain("A &#60;change&#62;");
    expect(mine).toContain("T-1");
    expect(mine).toMatch(/https:\/\/acme\.slack\.com\/archives\/U1\/p\d+\?thread_ts=/);
    expect(page(w, "U2")).toContain("No leads yet");
    await bob("declare", { agent: "solo", card: { project: "another/repo" } });
    const alone = page(w, "U2");
    expect(alone).toContain("solo");
    expect(alone).not.toMatch(/alpha|beta|acme|worker|T-1|archives\/U1/);
    w.cmd("U1", "C1", "project add acme/app");
    w.slackSays.members.C1 = ["U1", "U2"];
    await w.learn("C1", "U2");
    const shared = page(w, "U2", "&project=ACME%2FAPP");
    expect(shared).toContain("alpha");
    expect(shared).toContain("1 worker");
    expect(shared).not.toMatch(/solo|T-1|thread\/U1|Private conversation/);
    await ann("declare", lead("gamma"));
    await ann("message", { agent: "alpha", to: "gamma", text: "Shared" });
    await w.shown();
    expect(page(w, "U2")).toMatch(/archives\/C1\/p.*?gamma<\/a>/);
  }));
