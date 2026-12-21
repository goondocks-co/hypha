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

      const page = pipeline.render(b);
      expect(page).toContain('Needs a person <span class="count">1</span>');
      expect(page).toContain("Waiting for <b>U1</b> to say whether this may run on host-a");
      expect(pipeline.render(b, new URLSearchParams("view=finished"))).toContain('rel="noreferrer">Pull request</a>');
      expect(page).not.toContain("<script");
      expect(page).toContain("Finished <b>1</b>");
      host("U1", "other-host", { projects: ["acme/other"] });
      const other = pipeline.render(pipeline.board(c, "U1", "T0"), new URLSearchParams("project=acme%2Fother"));
      expect(other).toContain("Finished <b>0</b>");
      expect(other).toContain("Nothing in flight");
      expect(other).not.toContain("write the changelog");
      press("U1", asked, "decline");
    }));

  it("shows three cards and expands only the requested column", () =>
    world(async ({ c }) => {
      for (let i = 0; i < 5; i++)
        tasks.create(c, { createdBy: "person:U1", ask: "queued task " + i, project: PROJECT });
      const b = pipeline.board(c, "U1", "T0");
      const first = pipeline.render(b);
      expect(first.match(/<article/g)).toHaveLength(3);
      expect(first).toContain("Show 2 more");
      expect(first).toContain("view=board&#38;more=queued");
      const full = pipeline.render(b, new URLSearchParams("more=queued"));
      expect(full.match(/<article/g)).toHaveLength(5);
      expect(full).not.toContain("Show 2 more");
      expect(
        pipeline.render(b, new URLSearchParams("view=bogus&project=unknown&more=no&result=bad&state=no&page=-4")),
      ).toBe(first);
    }));

  it("pages finished work newest first and keeps the result when changing projects", () =>
    world(async ({ c, clock }) => {
      for (let i = 1; i <= 13; i++) {
        clock.at += 1000;
        const made = tasks.create(c, { createdBy: "person:U1", ask: "job " + i, project: PROJECT });
        if (!made.ok) throw new Error(made.message);
        c.sql.exec("UPDATE tasks SET state = ? WHERE id = ?", i < 12 ? "failed" : "completed", made.task.id);
      }
      const b = pipeline.board(c, "U1", "T0");
      const page = (rest = "") => pipeline.render(b, new URLSearchParams("view=finished" + rest));
      const first = page();
      expect(first).toContain("<h1>Finished</h1>");
      expect(first.match(/class="entry"/g)).toHaveLength(10);
      expect(first).toContain("1–10 of 13");
      expect(first.indexOf("job 13")).toBeLessThan(first.indexOf("job 12"));
      expect(first).not.toContain("Newer</a>");
      expect(first).toContain("Older →</a>");
      const last = page("&page=2");
      expect(last).toContain("11–13 of 13");
      expect(last).toContain("Newer</a>");
      expect(last).not.toContain("Older →</a>");
      expect(page("&page=99")).toBe(last);
      expect(page("&page=2x")).toBe(first);
      const failed = page("&result=failed");
      expect(failed).toContain("Failed <b>11</b>");
      expect(failed).toContain("Done <b>2</b>");
      expect(failed).not.toContain("job 13");
      expect(failed).toContain("view=finished&#38;result=failed&#38;page=2");
      expect(failed).toContain("view=finished&#38;project=" + encodeURIComponent(PROJECT) + "&#38;result=failed");
      expect(pipeline.render(b)).not.toContain("job 13");
    }));

  it("links to Hosts without a fraction when there are no hosts", () =>
    world(async ({ c }) => {
      const page = pipeline.render(pipeline.board(c, "U1", "T0"));
      expect(page).toContain('href="/pipeline?view=hosts">No hosts yet →</a>');
      expect(page).not.toContain("0 of 0");
    }));

  it("leaves out the warning when no host is older", () =>
    world(async ({ c, host }) => {
      host("U1", "current", { version: RELEASE });
      const b = pipeline.board(c, "U1", "T0");
      expect(pipeline.render(b)).toContain("1 of 1 host taking work · 0 away");
      const page = pipeline.render(b, new URLSearchParams("view=hosts"));
      expect(page).toContain(`Hub ${RELEASE} · Only work you can see is shown.`);
      expect(page).not.toContain("older than the hub");
    }));

  it("shows harness product names and escapes unrecognized harness IDs on Hosts", () =>
    world(async ({ c, host }) => {
      const harnesses = [
        "claude",
        "codex",
        "opencode",
        "antigravity",
        "kiro",
        "grok",
        "pi",
        "Future<&>",
        "constructor",
      ];
      host("U1", "first", { harnesses });
      const b = pipeline.board(c, "U1", "T0");
      expect(b.hosts[0]?.harnesses).toEqual(harnesses);
      expect(pipeline.render(b, new URLSearchParams("view=hosts"))).toContain(
        '<div data-label="Leads with">Claude Code, Codex, OpenCode, Antigravity, Kiro, Grok Build, Pi, Future&#60;&#38;&#62;, constructor</div>',
      );
    }));

  it("counts hosts by state and offers even a project with only a host", () =>
    world(async ({ c, host, clock }) => {
      const page = (rest = "") =>
        pipeline.render(pipeline.board(c, "U1", "T0"), new URLSearchParams("view=hosts" + rest));
      expect(page()).toContain("No hosts");
      host("U1", "first", { projects: ["other/app"], harnesses: ["Codex", "Claude"] });
      expect(page()).toContain("Hosts <b>1</b>");
      expect(page()).toContain("Codex, Claude");
      clock.at += 6 * 60000;
      for (let i = 1; i < 30; i++) host("U1", "machine-" + i);
      c.sql.exec("UPDATE agents SET available=0 WHERE name='machine-1'");
      expect(page().match(/class="entry"/g)).toHaveLength(30);
      const away = page("&state=away");
      for (const label of [
        "Taking work <b>28",
        "Not taking work <b>1",
        "Away <b>1",
        "All <b>30",
        "view=hosts&#38;project=other%2Fapp&#38;state=away",
      ])
        expect(away).toContain(label);
      expect(away).not.toContain("machine-1");
      expect(page("&project=other%2Fapp")).toContain("Hosts <b>1</b>");
    }));

  it("keeps a private lease out of the host row, menus, counts and picker", () =>
    world(async ({ c, host, as }) => {
      host("U1", "host-a");
      const made = tasks.create(c, {
        createdBy: "person:U1",
        ask: "private job",
        project: "private/repo",
        assignee: "host-a",
      });
      if (!made.ok) throw new Error(made.message);
      const a = await as("U1");
      await a("claim", { agent: "host-a", task_id: made.task.id });
      const page = (person: string, view: string) =>
        pipeline.render(pipeline.board(c, person, "T0"), new URLSearchParams({ view }));
      expect(page("U1", "hosts")).toContain("private job");
      const mine = pipeline.render(
        pipeline.board(c, "U1", "T0"),
        new URLSearchParams("view=hosts&project=private%2Frepo"),
      );
      expect(mine).toContain("private job");
      expect(mine).toContain("view=finished&#38;project=private%2Frepo");
      for (const view of ["board", "finished", "hosts"]) {
        const html = page("U2", view);
        expect(html).not.toContain("private");
        expect(html).not.toContain(made.task.id);
        expect(html).toContain("Board <b>0</b>");
        expect(html).toContain("Finished <b>0</b>");
      }
      expect(page("U2", "board")).toContain('Working <span class="count">0');
      expect(page("U2", "hosts")).toContain("None visible");
    }));

  it("escapes task, host and project text in markup and addresses", () =>
    world(async ({ c, host }) => {
      const raw = '<"&',
        safe = "&#60;&#34;&#38;";
      host("U1", "host-a", { projects: [raw] });
      tasks.create(c, { createdBy: "person:U1", ask: "ask" + raw, project: PROJECT });
      const b = pipeline.board(c, "U1", "T0");
      b.hosts[0]!.name = "host" + raw;
      expect(pipeline.render(b)).toContain("ask" + safe);
      const html = pipeline.render(b, new URLSearchParams({ view: "hosts", project: raw }));
      expect(html).toContain("host" + safe);
      expect(html).toContain(`aria-label="Project, ${safe}">${safe}</summary>`);
      expect(html).toContain("view=board&#38;project=%3C%22%26");
      expect(html).not.toContain(raw);
    }));

  it("compares host releases with the hub", () =>
    world(async ({ host, c }) => {
      host("U1", "host-a", { version: `${RELEASE}+checkout` });
      host("U1", "host-b", { version: "0.0.1" });
      host("U1", "host-c");
      host("U1", "host-d", { version: "999.0.0" });
      const b = pipeline.board(c, "U1", "T0");
      expect(b.hosts.map((h) => [h.name, h.release])).toEqual([
        ["host-a", `${RELEASE}+checkout`],
        ["host-b", "0.0.1"],
        ["host-c", null],
        ["host-d", "999.0.0"],
      ]);
      const html = pipeline.render(b, new URLSearchParams("view=hosts"));
      for (const pair of ["host-a", "host-b", "host-c", "host-d"])
        expect(html).toContain(pair + "</strong><small>U1</small>");
      expect(html).toContain(`${RELEASE}+checkout</div>`);
      expect(html).toContain('0.0.1<small class="warn">Older than the hub');
      expect(html).toContain('999.0.0<small class="warn">Newer than the hub');
      expect(html).toContain("1 older than the hub");
      expect(html).toContain("Not reported");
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
      expect(pipeline.render(b)).toContain("$1.00");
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
        return { page: pipeline.render(b), top: b.cards[0]!, parts: b.cards[0]!.parts };
      };
      expect(cards().parts).toMatchObject([
        { id: one.id, stage: "queued", waits: [] },
        { id: two.id, stage: "queued", waits: [one.id] },
      ]);
      expect(cards().page).toContain(`${two.id}</b><span class="tag warn">Waits for ${one.id}</span>`);
      expect(cards().page.match(/Waits for/g)).toHaveLength(1);
      const picked = pipeline.render(pipeline.board(c, "U1", "T0"), new URLSearchParams({ project: PROJECT }));
      expect(picked).toContain('Queued <span class="count">2');
      expect(picked).not.toContain("the whole of it");

      // Hours on, the session that opened them has said nothing: it is waiting for them, not late.
      w.clock.at += 3 * 3_600_000;
      expect(cards().top).toMatchObject({ id: whole.id, stage: "working", stalled: false });
      const run = await a("claim", { agent: "host-a", task_id: one.id });
      await a("complete", { agent: "host-a", task_id: one.id, epoch: run.epoch, result: "Done." });
      expect(cards().parts[1]).toMatchObject({ id: two.id, waits: [] });
      expect(cards().page).not.toContain("Waits for");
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

  it("shows the sign-in card and keeps request text out of its error note", async () => {
    const start = await get("/pipeline");
    const bad = await get("/pipeline/callback?error=%3Cbad%3E%26%22");
    const elsewhere = await signIn({ workspace: "TUNUSED", person: "U1" });
    const url = new URL("/pipeline/in", HUB);
    const unset = await pipeline.web(new Request(url), { ...env, SLACK_CLIENT_ID: "" }, url, async () => null);
    expect([start.status, bad.status, elsewhere.back.status, unset!.status]).toEqual([401, 400, 403, 503]);
    for (const response of [start, bad, elsewhere.back, unset!]) {
      const html = await response.text();
      expect(html).toContain('<span class="cap">Hub</span>Sign-in</div></header>');
      expect(html).toContain('<main class="notice card">');
      expect(html).not.toContain("<nav");
      expect(html).not.toContain("<bad>");
      if (response === bad) expect(html).toContain("That sign-in did not finish. Start again.");
      if (response === start) expect(html).toContain('class="button go" href="/pipeline/in"');
      else expect(html).toContain("Sign-in failed");
    }
  });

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
    expect(html).toContain("Signed in as <strong>Pat");
    const junk = await get("/pipeline?view=constructor&project=%FF&state=%&result=x&page=--&more=*", s.cookie);
    expect(junk.status).toBe(200);
    expect((await junk.text()).split("<main>")[1]?.split("<time>")[0]).toBe(
      html.split("<main>")[1]?.split("<time>")[0],
    );
    expect(html).toContain("paint the shed");
    expect(html).toContain('Queued <span class="count">1</span>');
    const leads = await (await get("/pipeline?view=leads", s.cookie)).text();
    expect(leads).toContain("<h1>Leads</h1>");
    const hosts = await (await get("/pipeline?view=hosts&state=away", s.cookie)).text();
    expect(hosts).toContain("<h1>Hosts</h1>");
    expect(hosts).toContain('<meta http-equiv="refresh" content="30">');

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
