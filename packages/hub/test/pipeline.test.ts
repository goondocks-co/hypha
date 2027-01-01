// The pipeline page: who sees what, what a card says, and how a browser gets in.
import { createExecutionContext, env, SELF } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import * as pipeline from "../src/pipeline";
import * as tasks from "../src/tasks";
import { version as RELEASE } from "../../../package.json";
import { PROJECT, world, type World } from "./sharing";

const inChannel = (w: World, channel: string, ...people: string[]) => {
  w.slackSays.members[channel] = people;
  for (const p of people) w.slackSays.users[p] ??= {};
};
const ids = (b: pipeline.Board, stage?: string) => b.cards.filter((x) => !stage || x.stage === stage).map((x) => x.id);

describe("the pipeline", () => {
  it("puts each task where it is: waiting for a person, waiting for a host, being worked on, finished", () =>
    world(async (w) => {
      const { say, cmd, host, as, c } = w;
      host("U1", "host-a");
      inChannel(w, "C1", "U1", "U2");
      cmd("U1", "C1", `project add ${PROJECT}`);
      cmd("U1", "C1", "offer host-a");
      const a = await as("U1");
      const done = await say("U1", "C1", "fix the build");
      const run = await a("claim", { agent: "host-a", task_id: done.id });
      const result = "Pinned.\nPR: https://git.example.test/acme/app/pull/7";
      await a("complete", { agent: "host-a", task_id: done.id, epoch: run.epoch, result });
      const working = await say("U1", "C1", "write the changelog");
      await a("claim", { agent: "host-a", task_id: working.id });
      const asked = await say("U2", "C1", "add a licence"); // someone else's: waits for the owner's yes
      const queued = tasks.create(c, { ask: "nobody is named for this", createdBy: "person:U1", project: PROJECT });
      if (!queued.ok) throw new Error(queued.message);
      const b = pipeline.board(c, "U1", "T0"),
        card = (id: string) => b.cards.find((x) => x.id === id)!;
      expect([ids(b, "needs"), ids(b, "queued"), ids(b, "working"), ids(b, "finished")]).toEqual([
        [asked.id],
        [queued.task.id],
        [working.id],
        [done.id],
      ]);
      expect(card(asked.id)).toMatchObject({ waitingFor: "U1", gate: true });
      expect(card(done.id)).toMatchObject({ result: "Pinned.", link: "https://git.example.test/acme/app/pull/7" });
      // A holder that stopped renewing is shown as not reporting until the hub offers the task again.
      w.clock.at += 121_000;
      const later = pipeline.board(c, "U1", "T0").cards.find((x) => x.id === working.id);
      expect(later).toMatchObject({ stage: "working", stalled: true });
    }));

  it("keeps private work out of the host row, menus, counts and picker of everyone else", () =>
    world(async ({ c, host, as }) => {
      host("U1", "host-a");
      const job = { createdBy: "person:U1" as const, ask: "private job", project: "private/repo", assignee: "host-a" };
      const made = tasks.create(c, job);
      if (!made.ok) throw new Error(made.message);
      await (
        await as("U1")
      )("claim", { agent: "host-a", task_id: made.task.id });
      const page = (person: string, view: string) =>
        pipeline.render(pipeline.board(c, person, "T0"), new URLSearchParams({ view }));
      expect(page("U1", "hosts")).toContain("private job");
      for (const view of ["board", "finished", "hosts"]) {
        expect(page("U2", view)).not.toMatch(/private|T-1/);
        expect(page("U2", view)).toContain("Board <b>0</b>");
      }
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
      expect(html).not.toContain(raw);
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
    page = "/pipeline/in",
  ) {
    const started = await get(page),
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
    const hub = env.HUB.getByName("TPIPE");
    await hub.slackCommand("UPIPE", ""); // Hypha has been used in this workspace
    await hub.createTask({ ask: "paint the shed", createdBy: "person:UPIPE" });
    expect((await get("/pipeline")).status).toBe(401);
    expect(await (await get("/health")).json()).toEqual({ ok: true, release: RELEASE });

    const s = await signIn({ workspace: "TPIPE", person: "UPIPE", name: "Pat" });
    expect([s.back.status, s.back.headers.get("location")]).toEqual([302, "/pipeline"]);
    const kept = s.back.headers.getSetCookie().find((x) => x.startsWith("__Host-hy_s="))!;
    for (const part of ["HttpOnly", "Secure", "SameSite=Lax"]) expect(kept).toContain(part);
    const page = await get("/pipeline", s.cookie),
      html = await page.text();
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(html).toContain("Signed in as <strong>Pat");
    expect(html).toContain("paint the shed");

    // A link from Slack signs a browser in without asking Slack: once, and not one that is someone's already.
    const link = async (person: string) => {
      const { text } = await hub.slackCommand(person, "hub", "", "TPIPE", undefined, HUB);
      return new URL(text.match(/<([^|]+)\|/)![1]!);
    };
    const open = (at: URL, cookie = "", origin = HUB) =>
      SELF.fetch(`${HUB}${at.pathname}?to=leads`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, origin },
        body: new URLSearchParams({ code: at.hash.slice(1) }),
      });
    const his = await link("UPIPE"),
      hers = await link("UOTHER");
    expect(his.search).toBe(""); // the secret is only where a browser keeps it to itself
    expect((await get(his.pathname)).status).toBe(200); // fetching the address does not use it up
    expect((await open(his, "", "https://elsewhere.example")).status).toBe(403);
    const opened = await open(his);
    expect([opened.status, opened.headers.get("location")]).toEqual([303, "/pipeline?view=leads"]);
    expect(await (await get("/pipeline", jar(opened))).text()).toContain("Signed in as <strong>Pat");
    expect((await open(his)).status).toBe(401);
    expect(jar(await open(hers, s.cookie), s.cookie)).toBe(s.cookie);
    expect((await open(hers)).status).toBe(401);
    // A link is not itself a sign-in, and goes when its person's sign-ins are all taken back.
    const unused = await link("UOTHER");
    expect((await get("/pipeline", `__Host-hy_s=${unused.hash.slice(1)}`)).status).toBe(401);
    await hub.slackCommand("UOTHER", "unlink");
    expect((await open(unused)).status).toBe(401);

    expect((await get("/pipeline?view=constructor&project=%FF&state=%&page=--", s.cookie)).status).toBe(200);
    // Left open, it is loaded again often at first and seldom after a while.
    const next = async (left: string) =>
      (await (await get(`/pipeline?view=leads${left}`, s.cookie)).text()).match(/refresh" content="(\d+)/)?.[1];
    expect([await next(""), await next("&left=600")]).toEqual(["30", "300"]);

    // What the cookie carries reads this page and is no sign-in for anything else.
    const headers = { authorization: `Bearer ${s.cookie.match(/__Host-hy_s=([^;]+)/)![1]!}` };
    expect((await SELF.fetch(`${HUB}/mcp`, { method: "POST", headers, body: "{}" })).status).toBe(401);
    expect((await SELF.fetch(`${HUB}/hook/inbox?agent=x`, { headers })).status).toBe(401);

    // How the hub is set up is shown to nobody else once Slack is connected: not to a stranger, not to a member. For
    // those who run it, it is one of the pages, with the same menu.
    const bindings = { ...env, SLACK_BOT_TOKEN: "made-up-bot-token" };
    const setup = async (cookie = "") => {
      const ask = (to: string) =>
        worker.fetch(new Request(`${HUB}${to}`, { headers: { cookie } }), bindings, createExecutionContext());
      let r = await ask("/setup");
      if (r.status === 302) r = await ask(r.headers.get("location")!);
      const html = await r.text();
      return [r.status, html.includes("request_url"), /view=board.*view=settings/s.test(html)];
    };
    expect(await setup()).toEqual([200, true, false]); // nobody could sign in yet
    await env.OAUTH_KV.put("setup:in-use", "yes");
    expect(await setup()).toEqual([401, false, false]);
    const member = await signIn({ workspace: "TPIPE", person: "UOTHER" }, {}, "/pipeline/in?to=settings");
    expect(member.back.headers.get("location")).toBe("/pipeline?view=settings");
    expect(await setup(member.cookie)).toEqual([403, false, false]);
    expect(await setup(s.cookie)).toEqual([200, true, true]);
    await env.OAUTH_KV.delete("setup:in-use");

    // Only the page's own form signs out.
    const out = (origin: string) =>
      SELF.fetch(`${HUB}/pipeline/out`, { method: "POST", redirect: "manual", headers: { cookie: s.cookie, origin } });
    expect((await out("https://elsewhere.example")).status).toBe(403);
    expect((await get("/pipeline", s.cookie)).status).toBe(200);
    expect((await out(HUB)).status).toBe(303);
    expect((await get("/pipeline", s.cookie)).status).toBe(401);
  });

  it("lets a person arrange the routines and memory of their own agent, from the hub's own page only", async () => {
    await env.HUB.getByName("TMINE").slackCommand("UPAT", "");
    // The page that was asked for is the one they come back to, and never one elsewhere.
    expect(await (await get("/pipeline?view=memory")).text()).toContain("/pipeline/in?to=memory");
    const asked = await signIn({ workspace: "TMINE", person: "UPAT" }, {}, "/pipeline/in?to=memory"),
      other = await signIn({ workspace: "TMINE", person: "UPAT" }, {}, "/pipeline/in?to=//elsewhere.example");
    expect([asked, other].map((s) => s.back.headers.get("location"))).toEqual(["/pipeline?view=memory", "/pipeline"]);
    const pat = asked.cookie,
      lee = (await signIn({ workspace: "TMINE", person: "ULEE" })).cookie;
    const press = (cookie: string, fields: [string, string][], origin = HUB) =>
      SELF.fetch(`${HUB}/pipeline/do`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, origin },
        body: new URLSearchParams(fields),
      });
    const see = async (cookie: string, view: string) => (await get(`/pipeline?view=${view}`, cookie)).text();
    const act = (act: string, id: string): [string, string][] => [
      ["do", act],
      ["id", id],
    ];
    const routine: [string, string][] = [
      ...act("routine-add", "R-one"),
      ["title", "Morning <b>"],
      ["what", "Say what waits on me."],
    ];
    expect(await see(pat, "routines")).toContain("Talk with Hypha is off");
    for (const cookie of [pat, lee]) expect((await press(cookie, act("own-on", "own"))).status).toBe(303);

    // Another site, and nobody.
    const at: [string, string][] = [
      ["when", "minutes"],
      ["at", "09:00"],
      ["minutes", "30"],
    ];
    expect((await press(pat, [...routine, ...at], "https://elsewhere.example")).status).toBe(403);
    expect((await press("", [...routine, ...at])).status).toBe(401);
    // What does not fit comes back as it was typed, and what is sent twice is there once.
    const wrong = await press(pat, [...routine, ["at", ""], ["minutes", ""]]);
    expect([wrong.status, (await wrong.text()).includes("Say what waits on me.</textarea>")]).toEqual([400, true]);
    // A time of day needs their clock, and Slack does not say it here.
    const unknown = await press(pat, [...routine, ["at", "08:30"], ["days", "1"], ["days", "2"]]);
    expect(await unknown.text()).toMatch(
      /did not go through[^]*Say what waits on me\.<\/textarea>[^]*value="2" checked/,
    );
    for (let i = 0; i < 2; i++) expect((await press(pat, [...routine, ...at])).status).toBe(303);
    const added = await see(pat, "routines");
    expect(added.match(/routine-pause/g)).toHaveLength(1);
    expect(added).toContain("Morning &#60;b&#62;");
    expect(added).toMatch(/Every 30 minutes[^]*Next [^]*Made by you/);

    // What was typed is kept, on its own page of the list and also when its routine is gone. A new one is another one.
    for (let i = 0; i < 20; i++) await press(pat, [...act("routine-add", `R-n${i}`), ["what", `Look ${i}`], ...at]);
    const last = await (await press(pat, [...act("routine-edit", "R-n19"), ["what", "Kept"], ["when", "at"]])).text(),
      lost = await (await press(pat, [...act("routine-edit", "R-gone"), ["what", "Kept"], ...at])).text();
    expect(last).toMatch(/Give either a time[^]*>Kept<\/textarea>/);
    expect(last.match(/value="R-n19"/g)?.length).toBeGreaterThan(1);
    expect(lost).toMatch(/was removed in the meantime[^]*>Kept<\/textarea>/);
    expect(lost).not.toContain('value="R-gone"');
    for (let i = 0; i < 20; i++) await press(pat, act("routine-remove", `R-n${i}`));

    await press(pat, act("routine-pause", "R-one"));
    expect(await see(pat, "routines")).toContain('aria-checked="false"');
    await press(pat, [...act("note-add", "N-one"), ["words", "Only failing checks are news."]]);
    expect(await see(pat, "memory")).toMatch(/Only failing checks are news\.[^]*In your own words/);

    // A bot, with the form that Slack has: what it offers is all that can be chosen, and the next step comes after it.
    const bot = (more: [string, string][]): [string, string][] => [
      ["do", "form"],
      ["open", "bot-add"],
      ["form", "bot"],
      ["f|maker|bot-maker|s", "muse"],
      ["f|name|name|t", "shop-keeper"],
      ...more,
    ];
    const refused = await press(pat, bot([["f|every|every|s", "7"]]));
    expect([refused.status, (await refused.text()).includes("no longer there")]).toEqual([400, true]);
    const next = await press(pat, bot([["f|every|every|s", "30"]]));
    expect([next.status, await next.text()]).toEqual([
      200,
      expect.stringMatching(/Tell the bot[^]*your name is shop-keeper[^]*every 30 minutes/),
    ]);
    expect(await see(pat, "bots")).toMatch(/shop-keeper[^]*Meta Muse[^]*Continue/);
    await press(lee, act("bot-remove", "shop-keeper"));
    expect(await see(lee, "form&open=bot-edit&about=shop-keeper")).toContain("no longer on your list");
    expect(await see(pat, "bots")).toContain("shop-keeper");

    // Somebody else neither sees nor reaches them.
    for (const [what, id] of [
      ["routine-remove", "R-one"],
      ["note-remove", "N-one"],
    ] as const)
      await press(lee, act(what, id));
    expect((await see(lee, "routines")) + (await see(lee, "memory"))).not.toMatch(/Morning|failing checks/);
    expect(await see(pat, "memory")).toContain("Only failing checks are news.");
    await press(pat, act("note-remove", "N-one"));
    await press(pat, act("routine-remove", "R-one"));
    expect((await see(pat, "memory")) + (await see(pat, "routines"))).not.toMatch(/failing checks|Morning/);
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
});
