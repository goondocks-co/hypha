import { PROTOCOL_VERSION } from "@hypha/protocol";
import { expect, it } from "vitest";
import * as api from "../src/api";
import { first } from "../src/db";
import { MEMBERS_FRESH_MS } from "../src/channels";
import { peers } from "../src/peers";
import * as people from "../src/people";
import { board, render } from "../src/pipeline";
import * as slack from "../src/slack";
import { PROJECT, world, type World } from "./sharing";

const id = "A-1",
  conversation = "C-1",
  terms = "Storage lands on main before search integrates.";
const proposal = { agent: "alpha", conversation, terms };
const page = (w: World, user: string, q = "view=agreements") => render(board(w.c, user, "T0"), new URLSearchParams(q));

async function pair(w: World, shared = true) {
  w.cmd("U1", "C1", "project add acme/app");
  w.slackSays.members.C1 = shared ? ["U1", "U2", "U3"] : ["U1", "U3"];
  const lead = async (person: string, agent: string) => {
    const who = (await people.whoIs(w.c, await people.issue(w.c, person, "test")))!;
    const session = agent + "-session";
    const enter = (ended = false, wish = agent, key = session, project = PROJECT) =>
      api.enter(w.c, who, {
        session: key,
        wish,
        kind: "session",
        available: !ended,
        card: { project, ended },
      });
    enter();
    const call = await w.as(person);
    const poll = async (seen?: string, name = agent, turn = false) => {
      const r = await peers(
        w.c,
        who,
        name,
        session,
        seen,
        PROTOCOL_VERSION,
        async () => ({
          ok: true,
          members: w.slackSays.members.C1 ?? [],
        }),
        turn,
      );
      if (!r.ok) throw Error(r.message);
      return r;
    };
    const read = async () => (await call("agreement", { agent, id })).agreement;
    const answer = (say: string, version = 1, extra = {}) => call("agreement", { agent, id, say, version, ...extra });
    return { enter, call, poll, read, answer };
  };
  const a = await lead("U1", "alpha"),
    b = await lead("U2", "beta");
  // Without a shared channel, only Bob can invite his own session. His cloud agent
  // is listed even then and can start an exchange without a Slack thread.
  if (!shared) await b.call("declare", { agent: "cloud", kind: "cloud", available: true });
  const to = shared ? "beta" : "cloud";
  expect(await a.call("message", { agent: "alpha", to, text: "Can we agree on the order?" })).toMatchObject({
    conversation,
  });
  if (!shared) await b.call("message", { agent: "cloud", conversation, to: "beta", text: "Join us." });
  return { a, b, lead };
}

it("stands only once accepted as such: talk accepts nothing, and refused new terms leave the old ones standing", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    expect((await b.call("inbox", { agent: "beta" })).items.at(-1).body.text).toContain(terms);
    // "I accept" in a message or typed in Slack is talk.
    await b.call("message", { agent: "beta", conversation, text: "I accept" });
    await w.shown();
    const th = first(w.c, "SELECT channel,thread_ts FROM slack_threads WHERE context_id=?", conversation)!;
    slack.onEvent(w.c, { event_id: "yes", event: { ...th, user: "U2", type: "message", text: "yes", ts: "1" } });
    for (const [who, user] of [
      [a, "U1"],
      [b, "U2"],
    ] as const) {
      expect(await who.read()).toMatchObject({ status: "waiting", terms });
      expect((await who.poll()).body).toContain("Nothing agreed yet. Waiting for acceptance from beta.");
      expect(page(w, user)).toContain(terms);
    }
    await b.answer("accept");
    await b.answer("change", 1, { terms: "Search may ship after the rollout." });
    const { body } = await a.poll();
    expect(body).toContain("Proposed v2 by beta");
    expect(body).toContain("Agreed v1 still stands, in the words of alpha.\n> " + terms);
    expect((await a.answer("accept")).ok).toBe(false); // v1 is not what is asked now
    expect((await a.answer("decline", 2)).agreement).toMatchObject({ status: "agreed", version: 1, terms });
  }));

it("is settled only by the other's check of what was reported on the terms that stand", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    expect((await a.answer("done")).ok).toBe(false);
    await b.answer("accept");
    expect((await a.answer("done")).agreement.status).toBe("reported");
    expect((await a.answer("confirm", 1, { report: 1 })).ok).toBe(false);
    const not = { report: 1, note: "Still missing on main." };
    expect((await b.answer("not_done", 1, not)).agreement.status).toBe("agreed");
    expect((await b.answer("confirm", 1, { report: 1 })).ok).toBe(false);
    await a.answer("done");
    // New terms make a report on the old ones worth nothing.
    await b.answer("change", 1, { terms: "Release and announce." });
    expect((await a.answer("accept", 2)).agreement.status).toBe("agreed");
    expect((await b.answer("confirm", 2, { report: 2 })).ok).toBe(false);
    await a.answer("done", 2);
    expect((await b.answer("confirm", 2, { report: 3 })).agreement.status).toBe("settled");
    expect((await a.call("agreement", { agent: "alpha" })).agreements).toEqual([]);
  }));

it("needs the yes and the check of each of its parties, and takes no answer from anyone else", () =>
  world(async (w) => {
    const { a, b, lead } = await pair(w);
    const third = await lead("U3", "gamma");
    await a.call("message", { agent: "alpha", conversation, to: "gamma", text: "Join us." });
    await a.call("agreement", proposal);
    await Promise.all([b.answer("accept"), b.answer("accept")]);
    expect(await a.read()).toMatchObject({ status: "waiting" });
    expect((await third.answer("accept")).agreement.status).toBe("agreed");
    const reports = await Promise.all([a.answer("done"), b.answer("done")]);
    expect(reports.map((r) => r.ok)).toEqual([true, false]);
    expect((await b.answer("confirm", 1, { report: 1 })).agreement.status).toBe("reported");
    expect((await third.answer("confirm", 1, { report: 1 })).agreement.status).toBe("settled");
    const two = (await a.call("agreement", { ...proposal, with: ["gamma"] })).agreement;
    expect((await b.answer("accept", 1, { id: two.id })).ok).toBe(false);
  }));

it("ends an open proposal by its author's word, and agreed terms only by both", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    expect((await b.answer("withdraw")).ok).toBe(false);
    expect((await a.answer("withdraw")).agreement.status).toBe("ended");
    w.clock.at += 11 * 60_000;
    const key = { id: (await a.call("agreement", proposal)).agreement.id };
    await b.answer("accept", 1, key);
    expect((await a.answer("withdraw", 1, key)).agreement.status).not.toBe("ended");
    expect((await b.answer("withdraw", 1, key)).agreement.status).toBe("ended");
  }));

it("stays with the session that is its party, through its end and a return under another name", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    b.enter(true);
    b.enter(false, "beta", "next-session"); // another session has the name now
    expect((await b.answer("accept")).ok).toBe(false);
    expect(await b.read()).toBeUndefined();
    b.enter(false, "returned");
    expect((await b.poll(undefined, "returned")).body).toContain("acceptance from returned");
    expect((await b.answer("accept", 1, { agent: "returned" })).agreement.status).toBe("agreed");
    expect((await a.read()).parties[1].name).toBe("returned");
  }));

it.each([true, false])(
  "is read by whoever may read its conversation, and answered by its parties alone (channel: %s)",
  (shared) =>
    world(async (w) => {
      const { a, lead } = await pair(w, shared);
      await a.call("agreement", { ...proposal, with: ["beta"] });
      const visitor = await lead("U3", "visitor");
      expect(!!(await visitor.read())).toBe(shared);
      expect((await visitor.answer("accept")).ok).toBe(false);
      expect(page(w, "U3").includes(terms)).toBe(shared);
      expect(page(w, "U4")).not.toContain(terms);
      for (const owner of ["U1", "U2"]) expect(page(w, owner)).toContain(terms);
    }),
);

it.each(["a move to a private project", "an owner leaving the channel"])(
  "goes on after %s, without the party's new name or work being told",
  (reason) =>
    world(async (w) => {
      const { a, b } = await pair(w);
      await a.call("agreement", proposal);
      await b.answer("accept");
      const project = reason === "a move to a private project" ? "private/site" : PROJECT;
      const agent = "hidden-name";
      b.enter(false, agent, undefined, project);
      await b.call("declare", { agent, working_on: "Private work" });
      if (project === PROJECT) w.slackSays.members.C1 = ["U1", "U3"];
      w.clock.at += MEMBERS_FRESH_MS + 1;
      a.enter();
      const changed = "Wait for the new release.";
      await b.answer("change", 1, { agent, terms: changed });
      expect((await a.answer("accept", 2)).agreement).toMatchObject({ status: "agreed", by: "beta", terms: changed });
      const seen = [
        await a.read(),
        await a.call("agreement", { agent: "alpha" }),
        await a.call("inbox", { agent: "alpha" }),
        await a.poll(),
        page(w, "U1"),
        page(w, "U1", "view=leads"),
        await w.shown(),
      ];
      expect(JSON.stringify(seen)).toContain(changed);
      expect(JSON.stringify(seen)).not.toMatch(/hidden-name|Private work|private\/site/);
    }),
);
