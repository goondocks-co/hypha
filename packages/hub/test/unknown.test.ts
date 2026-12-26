// A workspace's object is made by Slack's first word for that workspace, and by nothing else. The Worker opens
// an object by a name read from a bearer or a cookie before anything has checked it, so a name somebody made
// up must leave nothing behind: an object that never wrote is gone when it shuts down, one that wrote stays.
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { hookCall, REFUSED } from "@hypha/protocol";
import { describe, expect, it } from "vitest";

const HUB = "https://hub.test";
const MADE_UP = `hyp_${"a".repeat(64)}`;

/** What an object keeps: its own tables (not the platform's), its alarm, and the size of its database. */
const kept = (workspace: string) =>
  runInDurableObject(env.HUB.getByName(workspace), async (_obj, state) => ({
    tables: state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'")
      .toArray()
      .map((r) => String(r.name)),
    alarm: await state.storage.getAlarm(),
    size: state.storage.sql.databaseSize,
  }));
/** The same, for an object nothing was ever sent to. */
let untouched = 0;
const nothing = () => kept(`TNEVERASKED${++untouched}`);

const hook = (bearer: string, call: { method: string; path: string; body?: string }) =>
  SELF.fetch(`${HUB}${call.path}`, {
    method: call.method,
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/x-www-form-urlencoded" },
    ...(call.body !== undefined && { body: call.body }),
  });
const tool = async (bearer: string, name: string, args: unknown = {}) => {
  const res = await SELF.fetch(`${HUB}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${bearer}`,
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text(),
    json = text.startsWith("{")
      ? text
      : text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .at(-1)!
          .slice(5);
  return JSON.parse(JSON.parse(json).result.content[0].text);
};
const signed = async (path: string, body: string, type: string) => {
  const ts = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("made-up-signing-secret"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${ts}:${body}`)));
  return SELF.fetch(`${HUB}${path}`, {
    method: "POST",
    body,
    headers: {
      "content-type": type,
      "x-slack-request-timestamp": ts,
      "x-slack-signature": `v0=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`,
    },
  });
};
const command = (team: string, user: string, text: string) =>
  signed(
    "/slack/commands",
    new URLSearchParams({ team_id: team, user_id: user, text, channel_id: "D1" }).toString(),
    "application/x-www-form-urlencoded",
  );

describe("a workspace nobody has heard from", () => {
  it("is refused as signed out on the hooks' routes and over MCP, and keeps nothing", async () => {
    const bearer = `TMADEUP1.${MADE_UP}`;
    const calls = [
      hookCall("whoami", {}),
      hookCall("declare", { agent: "lead-app", kind: "session", available: "1" }), // by a name the caller brings
      hookCall("declare", { session: "s-1", kind: "session", project: "acme/app", available: "1" }), // by the hub's name
      hookCall("inbox", { agent: "lead-app" }),
      hookCall("wake", { agent: "lead-app", url: "https://wake.example.test/x", key: "k" }),
    ];
    for (const call of calls) {
      const r = await hook(bearer, call);
      expect([call.path, r.status, await r.text()]).toEqual([
        call.path,
        REFUSED.signed_out,
        "This sign-in is not valid here. Sign in again.",
      ]);
    }
    for (const [name, args] of [
      ["whoami", {}],
      ["declare", { agent: "lead-app", kind: "session" }],
      ["create_task", { agent: "lead-app", ask: "paint the shed" }],
    ] as const)
      expect(await tool(bearer, name, args)).toMatchObject({ ok: false, error: "signed_out" });

    expect(await kept("TMADEUP1")).toEqual(await nothing());
    expect(await kept("TMADEUP1")).toMatchObject({ tables: [], alarm: null });
    // Nor does the time passing make it write: there is no alarm, and one run by hand does nothing.
    await runInDurableObject(env.HUB.getByName("TMADEUP1"), (obj) => obj.alarm());
    expect(await kept("TMADEUP1")).toMatchObject({ tables: [], alarm: null });
  });

  it("is shown the sign-in page for a browser's made-up secret, and keeps nothing", async () => {
    const cookie = `__Host-hy_s=TMADEUP2.hyw_${"b".repeat(64)}`;
    const page = await SELF.fetch(`${HUB}/pipeline`, { headers: { cookie } });
    expect(page.status).toBe(401);
    expect(await page.text()).toContain("Sign in with Slack");
    const out = await SELF.fetch(`${HUB}/pipeline/out`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, origin: HUB },
    });
    expect([out.status, out.headers.get("location")]).toEqual([303, "/pipeline"]);

    expect(await kept("TMADEUP2")).toEqual(await nothing());
    expect(await kept("TMADEUP2")).toMatchObject({ tables: [], alarm: null });
  });

  it("answers what the Worker asks of it as an empty workspace would, and refuses a sign-in nobody vouched for", async () => {
    const hub = env.HUB.getByName("TMADEUP3");
    expect([await hub.known(), await hub.signedIn(MADE_UP), await hub.signIns("U1"), await hub.revoke("U1")]).toEqual([
      false,
      false,
      [],
      0,
    ]);
    // These three come only after `known` has said yes (oauth.ts, pipeline.ts). Without it, nothing is written.
    expect([
      await hub.browserSignIn("U1", "Ann", "browser"),
      await hub.keepBrowser("U1", []),
      await hub.webSignIn("U1", "Ann"),
    ]).toEqual([null, 0, null]);
    expect(await kept("TMADEUP3")).toEqual(await nothing());
  });

  it("is made by Slack's first word for it, and then works as it always did", async () => {
    const team = "TFIRSTWORD",
      bearer = `${team}.${MADE_UP}`;
    expect((await hook(bearer, hookCall("whoami", {}))).status).toBe(REFUSED.signed_out);
    expect(await kept(team)).toMatchObject({ tables: [], alarm: null });

    // What Slack did not sign makes nothing either.
    const unsigned = await SELF.fetch(`${HUB}/slack/commands`, {
      method: "POST",
      body: new URLSearchParams({ team_id: team, user_id: "U1", text: "" }),
    });
    expect(unsigned.status).toBe(401);
    expect(await kept(team)).toMatchObject({ tables: [], alarm: null });

    const said = await command(team, "U1", "");
    expect(said.status).toBe(200);
    const after = await kept(team);
    expect(after.tables).toEqual(expect.arrayContaining(["_migrations", "people", "tasks", "agents"]));
    expect(after.alarm).not.toBeNull();
    expect(await env.HUB.getByName(team).known()).toBe(true);

    // A made-up sign-in is still nobody there; a real one, by a code approved in Slack, works.
    expect((await hook(bearer, hookCall("whoami", {}))).status).toBe(REFUSED.signed_out);
    const post = (path: string, body: unknown) =>
      SELF.fetch(`${HUB}${path}`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
    const started = await post("/link/start", { label: "laptop" });
    expect(await (await command(team, "U1", `link ${started.code}`)).json()).toMatchObject({
      text: expect.stringContaining("Signed in `laptop` as you."),
    });
    const { token } = await post("/link/poll", { device: started.device });
    expect(token).toMatch(new RegExp(`^${team}\\.hyp_[0-9a-f]{64}$`));
    const who = await hook(token, hookCall("whoami", {}));
    expect([who.status, await who.text()]).toEqual([200, "laptop"]);
    expect(await tool(token, "declare", { agent: "lead-app", kind: "session" })).toMatchObject({ ok: true });
  });

  it("is made by Slack's first event or button press as well", async () => {
    const event = JSON.stringify({
      type: "event_callback",
      team_id: "TFIRSTEVENT",
      event_id: "E1",
      event: { type: "app_home_opened", user: "U1", tab: "home" },
    });
    expect((await signed("/slack/events", event, "application/json")).status).toBe(200);
    expect((await kept("TFIRSTEVENT")).tables).toContain("_migrations");

    const press = new URLSearchParams({
      payload: JSON.stringify({ type: "block_actions", team: { id: "TFIRSTPRESS" }, user: { id: "U1" }, actions: [] }),
    }).toString();
    expect((await signed("/slack/interactive", press, "application/x-www-form-urlencoded")).status).toBe(200);
    expect((await kept("TFIRSTPRESS")).tables).toContain("_migrations");
  });
});

describe("a workspace that is in use", () => {
  it("has its tables brought up to this release's when its object starts again", async () => {
    const team = "TOLDER";
    expect((await command(team, "U1", "")).status).toBe(200);
    const columns = () =>
      runInDurableObject(env.HUB.getByName(team), (_obj, state) => ({
        checkpoint: state.storage.sql
          .exec("SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'checkpoint'")
          .toArray().length,
        agreements: state.storage.sql
          .exec("SELECT 1 FROM pragma_table_info('agreements') WHERE name = 'members'")
          .toArray().length,
        session: state.storage.sql.exec("SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'session'").toArray()
          .length,
        work: state.storage.sql.exec("SELECT 1 FROM pragma_table_info('agents') WHERE name = 'working_on'").toArray()
          .length,
        done: Number(state.storage.sql.exec("SELECT MAX(version) AS v FROM _migrations").one().v),
      }));
    const now = await columns();
    expect(now).toMatchObject({ checkpoint: 1, agreements: 1, session: 1, work: 1 });

    // As a release before the last nine changes to the tables left it: without that change, and with no alarm.
    await runInDurableObject(env.HUB.getByName(team), async (_obj, state) => {
      state.storage.sql.exec(`
        DROP INDEX tasks_following;
        ALTER TABLE tasks DROP COLUMN follows;
        ALTER TABLE tasks DROP COLUMN claimed_by;
        ALTER TABLE slack_threads DROP COLUMN source;
        DROP TABLE handoff_news;
        DROP TABLE handoffs;
        ALTER TABLE tasks DROP COLUMN checkpoint;
        ALTER TABLE tasks DROP COLUMN handoff;
        DROP INDEX agreement_events;
        DROP TABLE agreements;
        DROP VIEW directory;
        ALTER TABLE agents DROP COLUMN returned_at;
        DROP TABLE peer_marks;
        DROP TABLE conversations;
        DROP TABLE participants;
        DROP INDEX conversation_events;
        DROP INDEX conversation_inbox;
        ALTER TABLE events DROP COLUMN conversation;
        ALTER TABLE inbox DROP COLUMN conversation;
        ALTER TABLE agents DROP COLUMN working_on;
        ALTER TABLE agents DROP COLUMN said_at;
        ALTER TABLE tasks DROP COLUMN session;
      `);
      state.storage.sql.exec("DELETE FROM _migrations WHERE version >= ?", now.done - 8);
      await state.storage.deleteAlarm();
    });
    expect(await columns()).toEqual({ checkpoint: 0, agreements: 0, session: 0, work: 0, done: now.done - 9 });
    await expect(
      runInDurableObject(env.HUB.getByName(team), (_obj, state) => state.abort("a new release")),
    ).rejects.toThrow();

    expect(await columns()).toEqual(now);
    expect((await kept(team)).alarm).not.toBeNull();
    // And it is the same workspace: a person Slack spoke of is still known.
    expect(await env.HUB.getByName(team).known()).toBe(true);
  });
});

describe("words kept from before they were kept as typed", () => {
  it("are read once, in the task and in its offer, and an agent's own words are left alone", async () => {
    const team = "TWORDS",
      encoded = "a &amp;&amp; b &amp;lt;",
      sql = <T>(fn: (s: SqlStorage) => T) =>
        runInDurableObject(env.HUB.getByName(team), (_obj, state) => fn(state.storage.sql));
    expect((await command(team, "U1", "")).status).toBe(200);
    await sql((s) => {
      for (const [id, by, checkpoint] of [
        ["T-1", "person:U1", null],
        ["T-2", "person:U1", "a1b2"],
        ["T-3", "agent:x", null],
      ] as const) {
        s.exec(
          `INSERT INTO tasks (id, context_id, ask, state, created_by, created_at, updated_at, traceparent, checkpoint)
          VALUES (?, ?, ?, 'submitted', ?, 1, 1, '', ?)`,
          ...[id, id, encoded, by, checkpoint],
        );
        const body = JSON.stringify({ ask: encoded, resume: false });
        s.exec("INSERT INTO inbox (agent, kind, task_id, body, at) VALUES ('x', 'offer', ?, ?, 1)", id, body);
      }
      s.exec("DROP INDEX tasks_following");
      s.exec("ALTER TABLE tasks DROP COLUMN follows");
      s.exec("ALTER TABLE tasks DROP COLUMN claimed_by");
      s.exec("ALTER TABLE slack_threads DROP COLUMN source");
      s.exec("ALTER TABLE handoffs DROP COLUMN host");
      s.exec("DELETE FROM _migrations WHERE version >= (SELECT MAX(version) - 1 FROM _migrations)");
    });
    await expect(
      runInDurableObject(env.HUB.getByName(team), (_obj, state) => state.abort("a new release")),
    ).rejects.toThrow();

    const now = await sql((s) =>
      s.exec("SELECT t.ask, i.body FROM tasks t JOIN inbox i ON i.task_id = t.id ORDER BY t.id").toArray(),
    );
    expect(now.map((r) => [r.ask, JSON.parse(String(r.body))])).toEqual(
      ["a && b &lt;", encoded, encoded].map((ask) => [ask, { ask, resume: false }]),
    );
  });
});
