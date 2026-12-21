// The pipeline page: who sees what, what a card says, and how a browser gets in.
import { env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as pipeline from "../src/pipeline";
import * as tasks from "../src/tasks";
import { version as RELEASE } from "../../../package.json";
import { PROJECT, usedText, world, type World } from "./sharing";

const inChannel = (w: World, channel: string, ...people: string[]) => {
  w.slackSays.members[channel] = people;
  for (const p of people) w.slackSays.users[p] ??= {};
};
const ids = (b: pipeline.Board, stage?: string) => b.cards.filter((x) => !stage || x.stage === stage).map((x) => x.id);

describe("the pipeline", () => {
  it("puts each task where it is: waiting for a person, waiting for a host, being worked on, finished", () =>
    world(async (w) => {
      const { say, cmd, host, as, c, press } = w;
      host("U1", "host-a");
      inChannel(w, "C1", "U1", "U2");
      cmd("U1", "C1", `project add ${PROJECT}`);
      cmd("U1", "C1", "offer host-a");
      const a = await as("U1");
      const done = await say("U1", "C1", "fix the build");
      const run = await a("claim", { agent: "host-a", task_id: done.id });
      await a("post", {
        agent: "host-a",
        task_id: done.id,
        epoch: run.epoch,
        kind: "decision",
        text: "Pin the `node` version.",
      });
      await a("complete", {
        agent: "host-a",
        task_id: done.id,
        epoch: run.epoch,
        result: "Pinned.\nPR: https://git.example.test/acme/app/pull/7",
      });
      const working = await say("U1", "C1", "write the changelog");
      const held = await a("claim", { agent: "host-a", task_id: working.id });
      await a("post", { agent: "host-a", task_id: working.id, epoch: held.epoch, kind: "progress", text: "Half way." });
      const asked = await say("U2", "C1", "add a licence"); // someone else's: waits for the owner's yes
      w.slackSays.members = {}; // nobody else's host is offered where the next is asked
      const queued = tasks.create(c, { ask: "nobody is named for this", createdBy: "person:U1", project: PROJECT });
      if (!queued.ok) throw new Error(queued.message);

      await w.shown();
      const b = pipeline.board(c, "U1", "T0"),
        card = (id: string) => b.cards.find((x) => x.id === id)!;
      expect([ids(b, "needs"), ids(b, "queued"), ids(b, "working"), ids(b, "finished")]).toEqual([
        [asked.id],
        [queued.task.id],
        [working.id],
        [done.id],
      ]);
      expect(card(asked.id)).toMatchObject({ waitingFor: "U1", gate: true, question: null, on: "host-a" });
      expect(card(working.id)).toMatchObject({ on: "host-a", whose: "U1", last: "Half way.", stalled: false });
      expect(card(done.id)).toMatchObject({
        state: "completed",
        result: "Pinned.",
        link: "https://git.example.test/acme/app/pull/7",
      });
      expect(card(done.id).thread).toMatch(/^https:\/\/app\.slack\.com\/client\/T0\/C1\/thread\/C1-\d+\.0$/);

      // A holder that stopped renewing is shown as not reporting until the hub offers the task again.
      w.clock.at += 121_000;
      expect(pipeline.board(c, "U1", "T0").cards.find((x) => x.id === working.id)).toMatchObject({
        stage: "working",
        stalled: true,
      });

      const page = pipeline.render(b, null);
      expect(page).toContain("Needs a person <small>1</small>");
      expect(page).toContain("Waiting for <b>U1</b> to say whether this may run on host-a");
      expect(page).toContain('rel="noreferrer">pull request</a>');
      expect(page).not.toContain("<script");
      expect(pipeline.render(b, "acme/other")).toContain("Finished <small>0</small>");
      press("U1", asked, "decline");
    }));

  it("says under the board which release each host says it runs, and which are older than the hub", () =>
    world(async ({ host, c }) => {
      host("U1", "host-a", { version: `${RELEASE}+checkout` });
      host("U1", "host-b", { version: "0.0.1" });
      host("U1", "host-c");
      const b = pipeline.board(c, "U1", "T0");
      expect(b.hosts.map((h) => [h.name, h.release])).toEqual([
        ["host-a", `${RELEASE}+checkout`],
        ["host-b", "0.0.1, older than the hub"],
        ["host-c", ""],
      ]);
      const page = pipeline.render(b, null);
      expect(page).toContain(`host-a (U1, ${RELEASE}+checkout)`);
      expect(page).toContain("host-b (U1, 0.0.1, older than the hub)");
      expect(page).toContain("host-c (U1)");
    }));

  it("shows a person only their own work, what runs on their hosts and pools, and what was opened in channels they are in", () =>
    world(async (w) => {
      const { say, cmd, host, c } = w;
      host("U1", "host-a");
      host("U2", "host-b");
      host("UP", "pool-1", { pool: true });
      cmd("UP", "C3", "pool create team");
      cmd("UP", "C3", "pool team host add pool-1");
      cmd("UP", "C3", "pool team member add U3");
      cmd("UP", "C3", "pool attach team");
      for (const ch of ["C1", "C2", "C3"]) cmd("U1", ch, `project add ${PROJECT}`);
      inChannel(w, "C1", "U1", "U3");
      inChannel(w, "C2", "U2");
      inChannel(w, "C3", "U3");
      const t1 = await say("U1", "C1", "one"),
        t2 = await say("U2", "C2", "two"),
        t3 = await say("U3", "C3", "three");
      expect([t1.assignee, t2.assignee, t3.assignee]).toEqual(["host-a", "host-b", "pool-1"]);
      const see = async (person: string) => {
        for (const ch of pipeline.channelsInView(c)) await w.learn(ch, person);
        return ids(pipeline.board(c, person, "T0")).sort();
      };
      expect(await see("U1")).toEqual([t1.id]);
      expect(await see("U2")).toEqual([t2.id]);
      expect(await see("U3")).toEqual([t1.id, t3.id]); // in C1, and their own in C3
      expect(await see("UP")).toEqual([t3.id]); // runs the pool it is on
      expect(await see("U9")).toEqual([]);
      // Slack not answering: nobody is known to be in a channel, and each still sees what is theirs.
      w.clock.at += 6 * 60_000;
      w.slackSays.down = true;
      expect(await see("U3")).toEqual([t3.id]);
    }));

  it("shows what a task cost, and the parts opened under it", () =>
    world(async (w) => {
      const { say, cmd, host, as, c } = w;
      host("U1", "host-a");
      cmd("U1", "C1", `project add ${PROJECT}`);
      cmd("U1", "C1", "price model-x 2 0.2 10");
      const a = await as("U1"),
        t = await say("U1", "C1", "a big job"),
        run = await a("claim", { agent: "host-a", task_id: t.id });
      await a("post", {
        agent: "host-a",
        task_id: t.id,
        epoch: run.epoch,
        kind: "usage",
        text: usedText(run.epoch, 500_000),
      });
      const part = await a("create_task", {
        agent: "host-a",
        ask: "one part of it",
        assignee: "host-a",
        parent_id: t.id,
      });
      const b = pipeline.board(c, "U1", "T0");
      expect(b.cards).toHaveLength(1);
      expect(b.cards[0]).toMatchObject({ id: t.id, usd: 1, parts: [{ id: part.task.id, stage: "queued" }] });
      expect(pipeline.render(b, null)).toContain("$1.00");
    }));
});

describe("work in several tasks", () => {
  it("shows what a task is held back for, and does not call a holder late that waits for what it opened", () =>
    world(async (w) => {
      const { host, as, c } = w;
      host("U1", "host-a");
      const a = await as("U1");
      await a("declare", { agent: "ann-s", kind: "session" });
      const whole = (await a("create_task", { agent: "ann-s", ask: "the whole of it", assignee: "ann-s" })).task;
      await a("claim", { agent: "ann-s", task_id: whole.id });
      const part = (ask: string, over: Record<string, unknown> = {}) =>
        a("create_task", { agent: "ann-s", ask, parent_id: whole.id, assignee: "host-a", project: PROJECT, ...over });
      const one = (await part("one part")).task,
        two = (await part("the next part", { after: [one.id] })).task;
      const cards = () => {
        const b = pipeline.board(c, "U1", "T0");
        return { page: pipeline.render(b, null), top: b.cards[0]!, parts: b.cards[0]!.parts };
      };
      expect(cards().parts).toMatchObject([
        { id: one.id, stage: "queued", waits: [] },
        { id: two.id, stage: "queued", waits: [one.id] },
      ]);
      expect(cards().page).toContain(`<b>${two.id}</b> <i class="tag">waits for ${one.id}</i>`);
      expect(cards().page.match(/waits for/g)).toHaveLength(1);

      // Hours on, the session that opened them has said nothing: it is waiting for them, not late.
      w.clock.at += 3 * 3_600_000;
      expect(cards().top).toMatchObject({ id: whole.id, stage: "working", stalled: false });
      const run = await a("claim", { agent: "host-a", task_id: one.id });
      await a("complete", { agent: "host-a", task_id: one.id, epoch: run.epoch, result: "Done." });
      expect(cards().parts[1]).toMatchObject({ id: two.id, waits: [] });
      expect(cards().page).not.toContain("waits for");
    }));
});

describe("a browser", () => {
  const HUB = "https://hub.test";
  const b64u = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const get = (path: string, cookie = "") => SELF.fetch(`${HUB}${path}`, { redirect: "manual", headers: { cookie } });
  const jar = (res: Response, had = "") => {
    const m = new Map(
      had
        .split("; ")
        .filter(Boolean)
        .map((p) => p.split("=", 2) as [string, string]),
    );
    for (const s of res.headers.getSetCookie()) {
      const [k, v = ""] = s.split(";")[0]!.split("=", 2);
      if (v) m.set(k!, v);
      else m.delete(k!);
    }
    return [...m].map(([k, v]) => `${k}=${v}`).join("; ");
  };
  function slackSays(claims: Record<string, unknown> | null) {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url !== "https://slack.com/api/openid.connect.token") return real(input, init);
      const sent = new URLSearchParams(String(init?.body));
      if (sent.get("redirect_uri") !== `${HUB}/pipeline/callback` || !claims)
        return Response.json({ ok: false, error: "invalid_code" });
      return Response.json({
        ok: true,
        id_token: `${b64u("{}")}.${b64u(JSON.stringify({ iss: "https://slack.com", aud: "made-up-client-id", exp: Math.floor(Date.now() / 1000) + 300, ...claims }))}.unchecked`,
      });
    });
  }
  afterEach(() => vi.unstubAllGlobals());
  /** From the sign-in link to wherever the browser ends up. */
  async function signIn(
    who: { workspace: string; person: string; name?: string } | null,
    tamper: { state?: string; nonce?: string } = {},
  ) {
    const started = await get("/pipeline/in"),
      cookie = jar(started),
      toSlack = new URL(started.headers.get("location")!);
    slackSays(
      who && {
        "https://slack.com/team_id": who.workspace,
        "https://slack.com/user_id": who.person,
        name: who.name,
        nonce: tamper.nonce ?? toSlack.searchParams.get("nonce"),
      },
    );
    const back = await get(
      `/pipeline/callback?${new URLSearchParams({ code: "slack-code", state: tamper.state ?? toSlack.searchParams.get("state")! })}`,
      cookie,
    );
    return { started, toSlack, back, cookie: jar(back, cookie) };
  }

  it("is asked to sign in, signs in with Slack, reads the page, and signs out", async () => {
    await env.HUB.getByName("TPIPE").slackCommand("UPIPE", ""); // Hypha has been used in this workspace
    expect((await env.HUB.getByName("TPIPE").createTask({ ask: "paint the shed", createdBy: "person:UPIPE" })).ok).toBe(
      true,
    );

    const cold = await get("/pipeline");
    expect(cold.status).toBe(401);
    const asks = await cold.text();
    expect(asks).toContain('href="/pipeline/in"');
    expect(asks).toContain('<html lang="en">');
    // The hub's address alone leads here: it is what someone given only that address opens.
    const root = await get("/");
    expect([root.status, root.headers.get("location")]).toEqual([302, "/pipeline"]);
    // And it says, to anyone, that it is up and which release it runs: what `hypha-host hub status` reads.
    expect(await (await get("/health")).json()).toEqual({ ok: true, release: RELEASE });

    const s = await signIn({ workspace: "TPIPE", person: "UPIPE", name: "Pat" });
    expect(s.toSlack.origin + s.toSlack.pathname).toBe("https://slack.com/openid/connect/authorize");
    expect(Object.fromEntries(s.toSlack.searchParams)).toMatchObject({
      response_type: "code",
      scope: "openid profile",
      client_id: "made-up-client-id",
      redirect_uri: `${HUB}/pipeline/callback`,
    });
    expect([s.back.status, s.back.headers.get("location")]).toEqual([302, "/pipeline"]);
    const kept = s.back.headers.getSetCookie().find((x) => x.startsWith("__Host-hy_s="))!;
    for (const part of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax", "Max-Age=43200"]) expect(kept).toContain(part);
    expect(s.cookie).not.toContain("__Host-hy_in");

    const page = await get("/pipeline", s.cookie),
      html = await page.text();
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(html).toContain("Signed in as Pat");
    expect(html).toContain("paint the shed");
    expect(html).toContain("Queued <small>1</small>");

    // What the cookie carries reads this page and is no sign-in for anything else.
    const secret = s.cookie.match(/__Host-hy_s=([^;]+)/)![1]!;
    const asTool = await SELF.fetch(`${HUB}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(asTool.status).toBe(401);
    expect(
      (await SELF.fetch(`${HUB}/hook/inbox?agent=x`, { headers: { authorization: `Bearer ${secret}` } })).status,
    ).toBe(401);

    // Only the page's own form signs out. A browser names the page a form is on only when the page's referrer
    // policy lets it: under "no-referrer" it sends `Origin: null`, also from the page's own form.
    const out = (origin: string) =>
      SELF.fetch(`${HUB}/pipeline/out`, { method: "POST", redirect: "manual", headers: { cookie: s.cookie, origin } });
    expect((await get("/pipeline", s.cookie)).headers.get("referrer-policy")).toBe("same-origin");
    expect((await out("https://elsewhere.example")).status).toBe(403);
    expect((await out("null")).status).toBe(403);
    expect((await get("/pipeline", s.cookie)).status).toBe(200);
    expect((await out(HUB)).status).toBe(303);
    expect((await get("/pipeline", s.cookie)).status).toBe(401);
  });

  it("is not signed in by an answer that is not its own, by another workspace's cookie, or once every sign-in is taken back", async () => {
    await env.HUB.getByName("TPIPE2").slackCommand("UPIPE", "");
    const who = { workspace: "TPIPE2", person: "UPIPE" };
    expect((await signIn(who, { state: "someone-elses-state" })).back.status).toBe(400);
    expect((await signIn(who, { nonce: "another-nonce" })).back.status).toBe(400);
    expect((await signIn(null)).back.status).toBe(400);
    expect((await get("/pipeline/callback?code=x&state=y")).status).toBe(400); // no browser started this
    expect((await signIn({ workspace: "TNEVERUSED", person: "UPIPE" })).back.status).toBe(403);

    const s = await signIn(who);
    expect((await get("/pipeline", s.cookie)).status).toBe(200);
    expect((await get("/pipeline", s.cookie.replace("TPIPE2.", "TPIPE."))).status).toBe(401);
    await env.HUB.getByName("TPIPE2").slackCommand("UPIPE", "unlink");
    expect((await get("/pipeline", s.cookie)).status).toBe(401);
  });

  it("is given the page's address by the command", async () => {
    const r = await env.HUB.getByName("TPIPE3").slackCommand("UPIPE", "pipeline");
    expect(r).toMatchObject({ text: "", pipeline: true });
  });
});
