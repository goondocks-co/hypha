import { env, runInDurableObject } from "cloudflare:test";
import { used } from "./used";
import { PROTOCOL_VERSION } from "@hypha/protocol";
import { expect, it } from "vitest";
import * as api from "../src/api";
import { first } from "../src/db";
import { MEMBERS_FRESH_MS } from "../src/channels";
import { peers } from "../src/peers";
import * as people from "../src/people";
import { board, channelsInView, render } from "../src/pipeline";
import * as retention from "../src/retention";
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

it("replays a dropped invitation without accepting, and restores both sides after compaction", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    await a.call("agreement", proposal);
    const inbox = () => b.call("inbox", { agent: "beta" });
    const delivery = await inbox();
    expect(delivery.items).toHaveLength(2);
    expect(await inbox()).toEqual(delivery);
    await b.call("inbox", { agent: "beta", ack: delivery.items.map((i: any) => i.id) });
    expect((await inbox()).items).toEqual([]);
    await b.call("message", { agent: "beta", conversation, text: "I accept" });
    await w.shown();
    const th = first(w.c, "SELECT channel,thread_ts FROM slack_threads WHERE context_id=?", conversation)!;
    for (const text of ["yes", "I accept"])
      slack.onEvent(w.c, { event_id: text, event: { ...th, user: "U2", type: "message", text, ts: text } });
    for (const [who, user] of [
      [a, "U1"],
      [b, "U2"],
    ] as const) {
      expect(await who.read()).toMatchObject({
        status: "waiting",
        waiting: "Waiting for acceptance from beta.",
        terms,
      });
      expect((await who.poll()).body).toContain("Nothing agreed yet. Waiting for acceptance from beta.");
      expect(page(w, user)).toContain(terms);
      expect(page(w, user)).toContain("thread/C1-");
      expect(page(w, user, "view=leads")).toContain("1 open agreement");
    }
    expect((await b.read()).history).toHaveLength(1);
    await b.answer("accept");
    const next = "Search may ship\nafter the rollout.";
    await b.answer("change", 1, { terms: next });
    for (const who of [a, b]) {
      const { body } = await who.poll();
      expect(body).toContain("A-1 in C-1");
      expect(body).toContain("Proposed v2 by beta. Waiting for acceptance from alpha.");
      expect(body).toContain("> Search may ship\n> after the rollout.");
      expect(body).toContain("Agreed v1 still stands, in the words of alpha.\n> " + terms);
    }
    expect(page(w, "U1")).toContain("Still agreed v1");
    expect(await a.answer("accept")).toMatchObject({ ok: false, message: expect.stringContaining("Search may ship") });
    const decline = await a.answer("decline", 2);
    expect(decline.agreement).toMatchObject({ status: "agreed", version: 1, terms });
    const notice = (await b.call("inbox", { agent: "beta" })).items.at(-1).body.text;
    expect(notice).toContain("Agreed v1 still stands.");
    expect(notice).toContain(terms);
    expect((await b.answer("change", 1, { terms: "Only after the release." })).agreement.version).toBe(3);
  }));

it("keeps a report separate from a check and clears it when new terms stand", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    expect((await a.answer("done")).ok).toBe(false);
    await b.answer("accept");
    const first = await a.answer("done", 1, { note: "The pull request is open." });
    expect(first.agreement.status).toBe("reported");
    expect((await a.answer("confirm", 1, { report: 1 })).ok).toBe(false);
    expect((await b.answer("not_done", 1, { report: 1 })).ok).toBe(false);
    expect((await b.answer("not_done", 1, { report: 1, note: "Still missing on main." })).agreement.status).toBe(
      "agreed",
    );
    expect((await b.answer("confirm", 1, { report: 1 })).ok).toBe(false);
    await a.answer("done");
    expect((await b.answer("confirm", 1, { report: 2 })).agreement.status).toBe("settled");
    expect((await a.call("agreement", { agent: "alpha" })).agreements).toEqual([]);
    expect(page(w, "U1", "view=agreements&state=closed")).toContain("Settled.");
    expect(page(w, "U1", "view=leads")).not.toContain("open agreement");
    const second = await a.call("agreement", { ...proposal, terms: "Release first." });
    const answer = (agent: string, say: string, version = 1, extra = {}) =>
      (agent === "alpha" ? a : b).call("agreement", { agent, id: second.agreement.id, say, version, ...extra });
    await answer("beta", "accept");
    await answer("alpha", "done");
    await answer("beta", "change", 1, { terms: "Release and announce." });
    expect((await answer("alpha", "accept", 2)).agreement.status).toBe("agreed");
    expect((await answer("beta", "confirm", 2, { report: 1 })).ok).toBe(false);
    expect((await answer("alpha", "done", 2)).agreement.report).toBe(2);
    expect((await answer("beta", "confirm", 2, { report: 1 })).message).toContain("Release and announce.");
  }));

it("requires every acceptance and every other confirmation even for simultaneous and repeated calls", () =>
  world(async (w) => {
    const { a, b, lead } = await pair(w);
    const third = await lead("U3", "gamma");
    await a.call("message", { agent: "alpha", conversation, to: "gamma", text: "Join us." });
    await a.call("agreement", proposal);
    await Promise.all([b.answer("accept"), b.answer("accept")]);
    expect(await a.read()).toMatchObject({ status: "waiting", waiting: "Waiting for acceptance from gamma." });
    expect((await a.answer("withdraw")).ok).toBe(false);
    expect((await third.answer("accept")).agreement.status).toBe("agreed");
    const reports = await Promise.all([a.answer("done"), b.answer("done")]);
    expect(reports.map((r) => r.ok)).toEqual([true, false]);
    expect((await b.answer("confirm", 1, { report: 1 })).agreement.status).toBe("reported");
    expect((await b.answer("confirm", 1, { report: 1 })).agreement.waiting).toContain("confirmation from gamma");
    const final = await third.answer("confirm", 1, { report: 1 });
    expect(final.agreement.status).toBe("settled");
    expect(final.agreement.history).toHaveLength(6);
    expect((await a.call("inbox", { agent: "alpha" })).items).toHaveLength(4);
    const two = await a.call("agreement", { ...proposal, with: ["gamma"] });
    expect(two.agreement.parties.map((p: any) => p.name)).toEqual(["alpha", "gamma"]);
    expect((await b.call("agreement", { agent: "beta", id: two.agreement.id })).ok).toBe(true);
    expect((await b.answer("accept", 1, { id: two.agreement.id })).ok).toBe(false);
  }));

it("withdraws an unanswered proposal and requires both parties to end agreed terms", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    expect((await b.answer("withdraw")).ok).toBe(false);
    expect((await a.answer("withdraw")).agreement.status).toBe("ended");
    w.clock.at += 11 * 60_000;
    const second = await a.call("agreement", proposal);
    const key = { id: second.agreement.id };
    await b.answer("accept", 1, key);
    expect((await a.answer("withdraw", 1, key)).agreement.waiting).toContain(
      "alpha asked to end v1. Waiting for withdrawal from beta.",
    );
    expect((await b.poll()).body).toContain("alpha asked to end");
    expect((await b.answer("withdraw", 1, key)).agreement.status).toBe("ended");
  }));

it("keeps a party through absence, an ending, name reuse and a return", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    const initial = await a.poll();
    w.clock.at += people.PRESENT_MS + 1;
    expect((await a.read()).parties[1].state).toBe("away");
    b.enter(true);
    expect((await a.poll(initial.mark)).body).toContain(
      "A-1 v1 in C-1 remains open. Waiting for acceptance from beta.",
    );
    b.enter(false, "beta", "next-session");
    expect((await a.read()).parties[1].state).toBe("ended");
    expect((await b.answer("accept")).ok).toBe(false);
    expect(await b.read()).toBeUndefined();
    expect((await b.call("inbox", { agent: "beta" })).items).toEqual([]);
    expect((await b.call("agreement", { agent: "beta" })).agreements).toEqual([]);
    expect(page(w, "U2", "view=leads")).not.toContain("lead=beta");
    b.enter(false, "returned");
    expect((await b.poll(undefined, "returned")).body).toContain("acceptance from returned");
    expect((await b.call("inbox", { agent: "returned" })).items[1].body.text).toContain('"agent":"returned"');
    const accepted = await b.answer("accept", 1, { agent: "returned" });
    expect(accepted.agreement.status).toBe("agreed");
    b.enter(false, "later");
    const restored = await a.read();
    expect(restored.parties[1].name).toBe("later");
    expect(restored.history[1].speaker).toBe("returned");
    // Terms say "I": whose they are is told by the name that lead has now, once it has been renamed too.
    await b.answer("change", 1, { agent: "later", terms: "I land storage first. You wait for main." });
    await a.answer("accept", 2);
    b.enter(false, "renamed");
    expect((await a.poll()).body).toContain(
      "Agreed v2, in the words of renamed. Nobody has reported it done yet.\n> I land storage first.",
    );
  }));

it.each([true, false])("uses the conversation's readers and thread with a shared channel: %s", (shared) =>
  world(async (w) => {
    const { a, b, lead } = await pair(w, shared);
    await a.call("agreement", { ...proposal, with: ["beta"] });
    await w.shown();
    const visitor = await lead("U3", "visitor");
    expect(!!(await visitor.read())).toBe(shared);
    expect((await visitor.answer("accept")).ok).toBe(false);
    expect(page(w, "U3").includes(terms)).toBe(shared);
    expect(page(w, "U4")).not.toContain(terms);
    for (const owner of ["U1", "U2"]) {
      expect(page(w, owner)).toContain(terms);
      expect(page(w, owner).includes("thread/C1-")).toBe(shared);
    }
    expect((await b.read()).status).toBe("waiting");
    const start = await b.poll();
    expect(start.body).toContain(terms);
    a.enter(true);
    const end = await b.poll(start.mark);
    expect(end.body).toContain("Ended: alpha");
    expect(end.body).toContain("A-1 v1 in C-1 remains open");
    expect((await b.poll(end.mark)).body).not.toContain("A-1");
    a.enter();
    expect((await b.poll(end.mark)).body.includes("alpha")).toBe(shared);
  }),
);

it("retains an old conversation for an away party until both sessions end", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    retention.nextDue(w.c);
    await a.call("agreement", proposal);
    b.enter(true);
    w.clock.at += 2 * retention.DAY_MS;
    a.enter();
    w.clock.at += people.PRESENT_MS;
    retention.sweep(w.c, retention.DAY_MS, null);
    expect((await a.read()).status).toBe("waiting");
    a.enter(true);
    w.clock.at += retention.DAY_MS;
    retention.sweep(w.c, retention.DAY_MS, null);
    expect(await a.read()).toBeUndefined();
    expect((await a.call("conversation", { agent: "alpha", conversation })).ok).toBe(false);
  }));

it("reconciles a lost Slack receipt and posts each answer once, in order", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    await b.answer("accept");
    await b.answer("accept");
    await b.answer("change", 1, { terms: "After shipping." });
    const posts: any[] = [];
    const send: slack.Send = async (method, body) => {
      if (method === "conversations.replies") return { ok: true, messages: posts };
      posts.push({ ...body, ts: String(posts.length + 1) });
      if (posts.length === 3) throw Error("Receipt lost");
      return { ok: true, ts: String(posts.length), channel: "C1" };
    };
    await slack.project(w.c, send);
    w.clock.at += 60000;
    await slack.project(w.c, send);
    expect(posts.slice(2).map((p) => p.text)).toEqual([
      "`alpha` proposed A-1 v1\n> " + terms,
      "`beta` accepted A-1 v1",
      "`beta` proposed a change to A-1 v2\n> After shipping.",
    ]);
  }));

it("rejects mixed forms and bad bounds and tells a returning lead how to list the rest", () =>
  world(async (w) => {
    const { a } = await pair(w);
    for (const extra of [
      { terms: " " },
      { terms: "a".repeat(1001) },
      { with: ["alpha"] },
      { with: ["beta", "beta"] },
      { with: ["stranger"] },
      { version: 1 },
      { note: "Yes" },
      { id },
      { unexpected: true },
    ])
      expect((await a.call("agreement", { ...proposal, ...extra })).ok).toBe(false);
    for (let i = 1; i <= 13; i++) await a.call("agreement", { ...proposal, terms: String(i).padEnd(1000, ".") });
    expect((await a.call("agreement", { ...proposal, terms: "1".padEnd(1000, ".") })).agreement.id).toBe("A-1");
    const { body } = await a.poll();
    expect(body).toContain('1 more. Call agreement with agent "alpha" alone');
    expect(body).not.toContain("A-1 in");
    expect((await a.call("agreement", { agent: "alpha" })).agreements[0].id).toBe("A-13");
    expect(page(w, "U1")).toContain("1–10 of 13");
    expect(page(w, "U1", "view=agreements&page=2")).toContain("11–13 of 13");
  }));

it("keeps a done report when its proposed replacement is withdrawn, and never reuses a version", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    await b.answer("accept");
    await a.answer("done");
    const change = { terms: "Check the release as well." };
    const changed = await b.answer("change", 1, change);
    expect(await b.answer("change", 1, change)).toEqual(changed);
    expect((await a.answer("done", 2)).ok).toBe(false);
    const restored = await b.answer("withdraw", 2);
    expect(restored.agreement).toMatchObject({
      status: "reported",
      version: 1,
      terms,
      waiting: expect.stringContaining("confirmation from beta"),
    });
    expect((await a.answer("change", 1, change)).agreement.version).toBe(3);
    expect((await b.answer("accept", 2)).ok).toBe(false);
    expect((await b.answer("decline", 3)).agreement.status).toBe("reported");
    expect((await b.answer("confirm", 1, { report: 1 })).agreement.status).toBe("settled");
  }));

it("orders open waits by age and keeps private terms and notes as text", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    w.clock.at += 1000;
    await a.call("agreement", { ...proposal, terms: "<b>Only on main</b>" });
    w.clock.at += 1000;
    await a.call("agreement", { ...proposal, terms: "Ship after that." });
    expect((await b.answer("accept", 1, { note: "a".repeat(501) })).ok).toBe(false);
    expect((await b.answer("accept", 1, { note: "a".repeat(500) })).ok).toBe(true);
    const html = page(w, "U1");
    expect(html).toContain("&#60;b&#62;Only on main");
    expect(html.indexOf("A-2")).toBeLessThan(html.indexOf("A-3"));
    expect(html.indexOf("A-3")).toBeLessThan(html.indexOf("A-1"));
    expect(page(w, "U1", "view=agreements&state=agreed")).not.toContain("Ship after that.");
    expect(page(w, "U1", "view=agreements&state=waiting")).not.toContain(terms);
  }));

it("keeps task credentials out of agreement reads, lists and answers", () =>
  world(async (w) => {
    const { a } = await pair(w);
    await a.call("agreement", proposal);
    await a.call("create_task", { agent: "alpha", ask: "Check it." });
    const task = { agent: "alpha", task_id: "T-1" };
    const { epoch } = await a.call("claim", task);
    const agent = "task-lead";
    const { token } = await a.call("task_token", { ...task, epoch, lead: agent });
    const who = (await people.whoIs(w.c, token))!;
    for (const args of [{ agent }, { agent, id }, { agent, id, say: "accept", version: 1 }, { ...proposal, agent }])
      expect(await api.call(w.c, who, "agreement", args)).toMatchObject({ error: "not_yours" });
  }));

it.each(["a move to a private project", "an owner leaving the channel"])(
  "keeps the exchange but withholds a party's live details after %s",
  (reason) =>
    world(async (w) => {
      const { a, b } = await pair(w);
      await a.call("agreement", proposal);
      b.enter(false, "shared-name");
      await b.answer("accept", 1, { agent: "shared-name" });
      const initial = await a.poll();
      expect(initial.body).toContain("shared-name");
      const project = reason === "a move to a private project" ? "private/site" : PROJECT;
      const agent = "hidden-name";
      b.enter(false, agent, undefined, project);
      await b.call("declare", { agent, working_on: "Private work" });
      if (project === PROJECT) w.slackSays.members.C1 = ["U1", "U3"];
      w.clock.at += MEMBERS_FRESH_MS + 1;
      a.enter();
      const hidden = /hidden-name|Private work|private\/site|undefined/;
      const check = async () => {
        const record = await a.read();
        expect(record.history[1].speaker).toBe("shared-name");
        expect(record.parties[1].name).toBe("beta");
        expect(record.parties[1]).not.toHaveProperty("state");
        expect(JSON.stringify(record)).not.toMatch(hidden);
        expect(JSON.stringify(await a.call("agreement", { agent: "alpha" }))).not.toMatch(hidden);
        const intro = (await a.poll()).body;
        expect(intro).toContain("A-1 in C-1 · alpha, beta\n");
        expect(intro).not.toMatch(hidden);
        const html = page(w, "U1");
        expect(html).not.toMatch(hidden);
        expect(html).toContain("beta");
        expect(html).not.toMatch(/U2 · (here|away)/);
        expect(board(w.c, "U1", "T0").agreements.byLead().has(agent)).toBe(false);
        const leads = page(w, "U1", "view=leads");
        expect(leads).not.toMatch(hidden);
        expect(leads).toContain("lead=alpha");
        expect(leads).not.toContain("lead=beta");
        return record;
      };
      expect((await check()).terms).toBe(terms);
      const moved = await a.poll(initial.mark);
      expect(moved.body).not.toMatch(/Ended|hidden-name/);
      // If the old name goes back into the public directory, its new holder gets no count.
      b.enter(false, "beta", "replacement");
      expect((await a.call("agreement", { ...proposal, with: [agent], terms: "A guess." })).ok).toBe(false);
      await b.call("declare", { agent: "beta", kind: "host" });
      expect(await a.call("agreement", { ...proposal, with: ["beta"] })).toMatchObject({ agreement: { id } });
      const changed = "Wait for the new release.";
      await b.answer("change", 1, { agent, terms: changed });
      expect((await a.answer("accept", 2)).agreement.by).toBe("beta");
      await b.answer("done", 2, { agent });
      expect(await check()).toMatchObject({
        terms: changed,
        version: 2,
        by: "beta",
        waiting: "beta reported v2 done (report 1). Waiting for confirmation from alpha.",
      });
      const inbox = (await a.call("inbox", { agent: "alpha" })).items;
      expect(JSON.stringify(inbox)).not.toMatch(hidden);
      expect(inbox.at(-1).body.from).toBe("beta");
      expect(inbox.at(-1).body.text).toContain("Terms from beta");
      await b.answer("withdraw", 2, { agent });
      const request = (await a.call("inbox", { agent: "alpha" })).items.at(-1).body;
      expect(request.text).toContain("beta asked to end v2");
      expect(JSON.stringify(request)).not.toMatch(hidden);
      const posts = await w.shown();
      expect(posts.join("\n")).toContain("beta");
      expect(posts.join("\n")).toContain(changed);
      expect(posts.join("\n")).not.toMatch(hidden);
      expect(posts.join("\n")).toContain("`member 2 of C-1` proposed a change");
      b.enter(true, agent, undefined, project);
      const end = await a.poll(moved.mark);
      expect(end.body).toContain("Ended: beta");
      expect(end.body).toContain("A-1 v2 in C-1 remains open.");
      expect(end.body).not.toMatch(hidden);
      expect((await a.poll(end.mark)).body).not.toMatch(/Ended|A-1/);
      expect((await a.read()).parties[1]).toMatchObject({ name: "beta", state: "ended" });
      expect(page(w, "U1")).toContain("U2 · ended");
      expect((await a.poll()).body).toContain("beta (ended)");
      b.enter(false, agent, undefined, project);
      expect((await a.poll(end.mark)).body).not.toMatch(/Joined: beta|hidden-name/);
    }),
);

it.each(["host", "lead"])("refuses a %s as a party, including by default", (kind) =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await b.call("declare", { agent: "outside", kind });
    await b.call("declare", { agent: "beta", kind });
    const expected = { error: "invalid", message: "Write to a session or use create_task to send work to a host." };
    expect(await a.call("agreement", { ...proposal, with: ["outside"] })).toMatchObject(expected);
    expect(await a.call("agreement", proposal)).toMatchObject(expected);
    expect(await a.call("agreement", { ...proposal, with: ["beta"] })).toMatchObject(expected);
    expect(await b.call("agreement", { ...proposal, agent: "beta" })).toMatchObject(expected);
    expect((await a.call("agreement", { agent: "alpha" })).agreements).toHaveLength(0);
  }),
);

it("leaves the ending of an agreement party for the next mark when twelve other lines fit first", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    const initial = await a.poll();
    for (let i = 0; i < 12; i++) await a.call("declare", { agent: "extra-" + i, card: { project: PROJECT } });
    b.enter(true);
    const full = await a.poll(initial.mark);
    expect(full.body.match(/Joined:/g)).toHaveLength(12);
    expect(full.body).not.toContain("Ended:");
    const end = await a.poll(full.mark);
    expect(end.body).toContain("Ended: beta");
    expect(end.body).toContain("A-1 v1 in C-1 remains open.");
    expect((await a.poll(end.mark)).body).not.toMatch(/Ended|A-1/);
  }));

it("does not let a lost confirmation of the first report settle the second", () =>
  world(async (w) => {
    const { a, b, lead } = await pair(w);
    const g = await lead("U3", "gamma");
    await a.call("message", { agent: "alpha", conversation, to: "gamma", text: "Join us." });
    await a.call("agreement", proposal);
    await b.answer("accept");
    await g.answer("accept");
    expect((await a.answer("done")).agreement.report).toBe(1);
    const first = () => b.answer("confirm", 1, { report: 1 });
    await first();
    await g.answer("not_done", 1, { report: 1, note: "Not yet." });
    await a.answer("done");
    expect((await b.read()).report).toBe(2);
    expect((await b.poll()).body).toContain("report 2");
    expect((await b.call("inbox", { agent: "beta" })).items.at(-1).body.text).toContain("report 2");
    expect((await b.answer("confirm")).ok).toBe(false);
    expect((await b.answer("not_done", 1, { note: "Missing." })).ok).toBe(false);
    expect((await b.answer("done", 1, { report: 2 })).ok).toBe(false);
    for (const stale of [
      await g.answer("confirm", 1, { report: 1 }),
      await g.answer("not_done", 1, { report: 1, note: "Different." }),
    ]) {
      expect(stale.ok).toBe(false);
      expect(stale.message).toContain("report 2");
      expect(stale.message).toContain(terms);
    }
    await g.answer("confirm", 1, { report: 2 });
    const before = await b.read();
    expect(before.status).toBe("reported");
    expect((await first()).agreement).toEqual(before);
    expect((await g.answer("not_done", 1, { report: 1, note: "Not yet." })).agreement.history).toEqual(before.history);
    expect((await b.answer("confirm", 1, { report: 2 })).agreement.status).toBe("settled");
  }));

it("keeps a listed pause distinct from an ending for both direct and shared replies", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    const reply = { agent: "alpha", conversation, text: "Later" };
    await b.call("declare", { agent: "beta", available: false });
    expect((await a.call("message", { ...reply, to: "beta" })).message).toContain("not reachable");
    expect((await a.call("message", reply)).skipped).toEqual([{ name: "beta", reason: "not reachable" }]);
    b.enter(true);
    expect((await a.call("message", { ...reply, to: "beta" })).recipients).toEqual([
      { name: "beta", owner: "U2", state: "ended" },
    ]);
    b.enter();
    expect((await b.call("inbox", { agent: "beta" })).items.slice(1).map((i: any) => i.body.text)).toEqual(["Later"]);
  }));

it("queues replies for a silent session after its name changes hands", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    const since = new Date(w.clock.at).toISOString();
    await w.shown();
    w.clock.at += people.NAME_KEPT_MS + 1;
    b.enter(false, "beta", "next-session");
    const reply = await a.call("message", { agent: "alpha", conversation, text: "Still here?" });
    const th = first(w.c, "SELECT channel,thread_ts FROM slack_threads WHERE context_id=?", conversation)!;
    slack.onEvent(w.c, {
      event_id: "later",
      event: { ...th, user: "U1", type: "message", text: "Take your time.", ts: "later" },
    });
    expect((await b.call("inbox", { agent: "beta" })).items).toEqual([]);
    b.enter(false, "returned");
    const items = (await b.call("inbox", { agent: "returned" })).items;
    expect(items.slice(1).map((i: any) => i.body.text)).toEqual(["Still here?", "Take your time."]);
    expect(reply.recipients).toEqual([{ name: "beta", owner: "U2", state: "away", since }]);
    expect(reply.skipped).toBeUndefined();
  }));

it.each([true, false])(
  "tells the next ending once after a return during a turn, with an intervening poll: %s",
  (between) =>
    world(async (w) => {
      const { a, b } = await pair(w);
      await a.call("agreement", proposal);
      const initial = await a.poll();
      b.enter(true);
      const ended = await a.poll(initial.mark);
      expect(ended.body).toContain("Ended: beta");
      b.enter();
      await b.call("declare", { agent: "beta", working_on: "Storage" });
      const back = await a.poll(ended.mark, "alpha", true);
      expect(back.body).toContain("Joined: beta");
      expect(back.body).toContain("> Storage");
      const seen = between ? await a.poll(back.mark) : back;
      if (between) expect(seen.body).toBe("");
      b.enter(true);
      const again = await a.poll(seen.mark);
      expect(again.body).toContain("Ended: beta");
      expect(again.body).toContain("A-1 v1 in C-1 remains open");
      expect((await a.poll(again.mark)).body).not.toContain("Ended: beta");
    }),
);

it.each([false, true])("remembers the last word of a forgotten agent without a session id, ended: %s", (ended) =>
  world(async (w) => {
    const { a } = await pair(w);
    const agent = "named";
    await a.call("declare", { agent, kind: "session", available: true, card: { project: PROJECT } });
    await a.call("message", { agent: "alpha", conversation, to: agent, text: "Join us." });
    await a.call("agreement", { ...proposal, with: [agent] });
    retention.nextDue(w.c);
    w.clock.at += 2 * retention.DAY_MS;
    await a.call("declare", { agent, available: !ended, card: { project: PROJECT, ended } });
    expect(w.cmd("U1", "C1", "forget named")).toContain("off the list");
    if (ended) expect((await a.read()).parties[1].state).toBe("ended");
    retention.sweep(w.c, retention.DAY_MS, null);
    if (ended) expect(await a.read()).toBeUndefined();
    else {
      expect(await a.read()).toMatchObject({ status: "waiting", terms });
      w.clock.at += retention.DAY_MS + 1;
      retention.sweep(w.c, retention.DAY_MS, null);
      expect(await a.read()).toBeUndefined();
    }
  }),
);

it("keeps a silent session away when another takes its name", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    const before = await a.poll();
    w.clock.at += people.NAME_KEPT_MS + 1;
    b.enter(false, "beta", "next-session");
    expect((await a.poll(before.mark)).body).not.toContain("Ended:");
    expect((await a.read()).parties[1].state).toBe("away");
    expect(page(w, "U1", "view=leads")).not.toContain("lead=beta");
    expect(page(w, "U1", "view=agreements&lead=beta")).not.toContain(terms);
    expect(page(w, "U1", "view=agreements&lead=alpha")).toContain(terms);
    expect(page(w, "U1", "view=agreements&lead=alpha&state=waiting")).toContain(terms);
  }));

it("retains an old exchange until the last party heard from falls outside retention even after both names change hands", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    retention.nextDue(w.c);
    await a.call("agreement", proposal);
    w.clock.at += retention.DAY_MS;
    b.enter();
    w.clock.at += people.NAME_KEPT_MS + 1;
    b.enter(false, "beta", "new-beta");
    a.enter(false, "alpha", "new-alpha");
    retention.sweep(w.c, retention.DAY_MS, null);
    expect(page(w, "U1")).toContain(terms);
    w.clock.at += retention.DAY_MS;
    retention.sweep(w.c, retention.DAY_MS, null);
    expect(page(w, "U1")).not.toContain(terms);
  }));

it.each(["declined", "settled"])("returns a %s proposal for ten minutes from its first call", (outcome) =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    w.clock.at += 60_000;
    if (outcome === "declined") await b.answer("decline");
    else {
      await b.answer("accept");
      await a.answer("done");
      await b.answer("confirm", 1, { report: 1 });
    }
    w.clock.at += 9 * 60_000;
    expect((await a.call("agreement", proposal)).agreement).toEqual(await a.read());
    w.clock.at += 1;
    expect((await a.call("agreement", proposal)).agreement.id).toBe("A-2");
    w.clock.at += 11 * 60_000;
    expect((await a.call("agreement", proposal)).agreement.id).toBe("A-2");
  }),
);

it.each([
  ["withdraw v2, then withdraw v1", "withdraw", "standing"],
  ["withdraw v2 twice", "withdraw", "retry"],
  ["decline v2 twice", "decline", "retry"],
  ["change from v1 to v3 twice", "decline", "change"],
  ["retry a change after its acceptance", "accept", "accepted"],
  ["the task repeats its lead's change after acceptance", "accept", "task"],
  ["retry acceptance after a change", "accept", "first"],
] as const)("recognizes the named version on a retry: %s", (_, close, action) =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    await b.answer("accept");
    const change = { terms: "Wait for the rollout." };
    await a.answer("change", 1, change);
    const end = () => (close === "withdraw" ? a : b).answer(close, 2);
    await end();
    if (action === "standing") {
      expect((await a.answer("withdraw", 1)).agreement.waiting).toContain("alpha asked to end v1");
      expect((await b.call("inbox", { agent: "beta" })).items.at(-1).body.text).toContain("asked to withdraw A-1 v1");
      return;
    }
    const third = () => a.answer("change", 1, { terms: "Wait until Monday." });
    if (action === "change") expect((await third()).agreement.version).toBe(3);
    const before = await a.read();
    if (action === "task") {
      w.host("U1", "desk", { checkpoint: true });
      w.cmd("U1", "D1", "away");
      const commit = "a".repeat(40);
      await a.call("handoff", {
        agent: "alpha",
        can_go: true,
        branch: "save/work",
        commit,
        brief: "Carry on.",
        stays: "Nothing.",
      });
      slack.onAction(w.c, {
        user: { id: "U1" },
        actions: [{ action_id: "move", value: "H-1.1" }],
        state: { values: { block: { "host-H-1.1": { selected_option: { value: "desk" } } } } },
      });
      const offer = { agent: "desk", task_id: "T-1" };
      await a.call("claim", { ...offer, checkpoint: commit });
      const lead = "desk-lead";
      const { token } = await a.call("task_token", { ...offer, epoch: 1, lead });
      const who = (await people.whoIs(w.c, token))!;
      // The terms stand, but this speaker never made the original change.
      const repeated = await api.call(w.c, who, "agreement", { agent: lead, id, say: "change", version: 1, ...change });
      expect(repeated).toMatchObject({ ok: false, message: expect.stringContaining("current version is 2") });
      expect((await b.read()).history).toEqual(before.history);
      return;
    }
    const repeat =
      action === "change"
        ? await third()
        : action === "accepted"
          ? await a.answer("change", 1, change)
          : action === "first"
            ? await b.answer("accept", 1)
            : await end();
    expect(repeat.agreement.history).toEqual(before.history);
    expect(repeat.agreement.status).toBe(before.status);
  }),
);

it.each(["accept", "decline", "withdraw", "change", "done", "confirm", "not_done"])(
  "replays only the same words for %s",
  (say) =>
    world(async (w) => {
      const { a, b } = await pair(w);
      await a.call("agreement", proposal);
      const check = say === "confirm" || say === "not_done";
      if (check || say === "done") await b.answer("accept");
      if (check) await a.answer("done");
      const speaker = say === "withdraw" || say === "done" ? a : b;
      const send = (note: string) =>
        speaker.answer(say, 1, {
          note,
          ...(check && { report: 1 }),
          ...(say === "change" && { terms: "Wait another day." }),
        });
      const first = await send("Same words.");
      expect(first.ok).toBe(true);
      expect(await send("Same words.")).toEqual(first);
      expect((await send("Other words.")).ok).toBe(false);
    }),
);

it("posts the name the thread knows when a session returns under a new name", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await a.call("agreement", proposal);
    await w.shown();
    b.enter(true);
    b.enter(false, "beta", "new-session");
    b.enter(false, "returned");
    await b.answer("accept", 1, { agent: "returned" });
    expect(await w.shown()).toEqual(["`returned` accepted A-1 v1"]);
  }));

it("hears agreement proposals and answers but leaves reads silent", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    w.clock.at += people.PRESENT_MS;
    await a.call("agreement", proposal);
    expect(people.agent(w.c, "alpha")!.here).toBe(true);
    await b.read();
    await b.call("agreement", { agent: "beta" });
    expect(people.agent(w.c, "beta")!.here).toBe(false);
    await b.answer("accept");
    expect(people.agent(w.c, "beta")!.here).toBe(true);
  }));

it("quotes the first 120 characters of another lead's terms below the ending", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    const line = "x".repeat(120);
    await a.call("agreement", { ...proposal, terms: line + "y\u0085hidden" });
    const before = await b.poll();
    a.enter(true);
    const news = (await b.poll(before.mark)).body;
    expect(news).toContain("Waiting for acceptance from beta.\n> " + line + "…");
    expect(news).not.toContain("hidden");
  }));

it("keeps refreshing a detached channel for readers of a closed agreement until retention removes it", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    await w.shown();
    expect(channelsInView(w.c)).toEqual([]);
    await a.call("agreement", proposal);
    expect(channelsInView(w.c)).toEqual(["C1"]);
    await b.answer("decline");
    w.cmd("U1", "C1", "project remove acme/app");
    retention.nextDue(w.c);
    const refresh = async () => {
      w.clock.at += MEMBERS_FRESH_MS + 1;
      for (const ch of channelsInView(w.c)) await w.learn(ch, "U3");
      return page(w, "U3", "view=agreements&state=closed");
    };
    expect(await refresh()).toContain(terms);
    w.slackSays.members.C1 = ["U1", "U2"];
    expect(await refresh()).not.toContain(terms);
    w.clock.at += 2 * retention.DAY_MS;
    retention.sweep(w.c, retention.DAY_MS, null);
    expect(channelsInView(w.c)).toEqual([]);
  }));

it("keeps a hundred closed agreements off the board and reads only one page of their histories", () =>
  world(async (w) => {
    const { a, b } = await pair(w);
    const cost = (query: string) => {
      let statements = 0;
      const sql = {
        exec(q: string, ...args: SqlStorageValue[]) {
          statements++;
          return w.c.sql.exec(q, ...args);
        },
      } as SqlStorage;
      const html = render(board({ ...w.c, sql }, "U1", "T0"), new URLSearchParams(query));
      return { statements, html };
    };
    const empty = cost("").statements;
    let ten = 0;
    for (let i = 1; i <= 100; i++) {
      w.clock.at += 11 * 60_000;
      const result = await a.call("agreement", { ...proposal, terms: "Offer " + i });
      await b.answer("decline", 1, { id: result.agreement.id });
      if (i === 10) ten = cost("view=agreements&state=closed").statements;
    }
    expect(cost("").statements).toBe(empty);
    const closed = cost("view=agreements&state=closed&page=2");
    expect(closed.statements).toBe(ten);
    expect(closed.html).toContain("11–20 of 100");
    expect(closed.html).toContain("Offer 90");
    expect(closed.html).not.toContain("Offer 91");
  }));

it("refreshes open agreements first and still comes to every detached channel", async () => {
  const hub = await used(env.HUB.getByName("TPIPEAGREEMENTS"));
  await runInDurableObject(hub, async (obj, state) => {
    const browser = (await obj.webSignIn("U1"))!;
    const asked = new Set<string>();
    Reflect.set(obj, "read", async (method: string, { channel }: { channel: string }) => {
      if (method === "conversations.members") asked.add(channel);
      return { ok: false };
    });
    const c = { sql: state.storage.sql, now: Date.now };
    const who = (await people.whoIs(c, await people.issue(c, "U2", "test")))!;
    for (const name of ["one", "two"]) people.declare(c, "U2", { name, available: true });
    for (let i = 1; i <= 23; i++) {
      const opened = await api.call(c, who, "message", { agent: "one", to: "two", text: "Wait?" });
      if (!opened.ok) throw Error(opened.message);
      const conversation = String(opened.conversation);
      c.sql.exec("INSERT OR REPLACE INTO slack_threads (context_id,channel) VALUES (?,?)", conversation, "C" + i);
      const proposed = await api.call(c, who, "agreement", { agent: "one", conversation, terms });
      expect(proposed.ok).toBe(true);
      if (i <= 2)
        expect(
          (await api.call(c, who, "agreement", { agent: "two", id: "A-" + i, version: 1, say: "decline" })).ok,
        ).toBe(true);
    }
    await obj.pipeline("TPIPEAGREEMENTS", browser, "");
    expect(asked.size).toBe(20);
    expect(asked.has("C1") || asked.has("C2")).toBe(false);
    await obj.pipeline("TPIPEAGREEMENTS", browser, "");
    expect(asked.size).toBe(23);
  });
});
