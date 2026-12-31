// The routes a harness's hooks call: forms in, plain words out, and nothing a tool call could not do.
import { env, evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { PROJECT, shareProject } from "./sharing";
import {
  BELL,
  CORE_AGENT,
  GIVEN_NAME,
  HOOK_EXCHANGES,
  PROTOCOL_VERSION,
  SAID_PROTOCOL,
  SESSION_ONE,
  SESSION_TWO,
  hookCall,
  type HookSituation,
} from "@hypha/protocol";
import { describe, expect, it } from "vitest";

let n = 0;
async function world() {
  const ws = `THOOK${++n}`,
    hub = env.HUB.getByName(ws);
  const signIn = async (person: string) => `${ws}.${await hub.issue(person, "test")}`;
  /** `said`: what a plugin says of itself on every call (its protocol, and what it is). */
  const as = (bearer: string, said: Record<string, string> = {}) => ({
    post: (path: string, form: Record<string, string>) =>
      SELF.fetch(`https://hub.example.test${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/x-www-form-urlencoded", ...said },
        body: new URLSearchParams(form),
      }),
    get: (path: string) =>
      SELF.fetch(`https://hub.example.test${path}`, { headers: { authorization: `Bearer ${bearer}`, ...said } }),
    call: (tool: string, args: unknown) => hub.call(bearer.split(".")[1]!, tool, args) as Promise<any>,
  });
  const ann = await signIn("U1"),
    bob = await signIn("U2");
  return {
    share: () => runInDurableObject(hub, (_, state) => shareProject({ sql: state.storage.sql, now: Date.now })),
    ann: as(ann),
    annBearer: ann,
    bob: as(bob),
    bobBearer: bob,
    as,
    ws,
    plugin: (said: Record<string, string>) => as(ann, said),
  };
}

describe("what hooks call", () => {
  it("rings when something arrives though the hub slept, gives it as words, and again until the hook says it was read", async () => {
    const { ann, annBearer, bob, share, ws } = await world();
    await share();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session", project: PROJECT, available: "1" });
    expect((await ann.get("/hook/inbox?agent=lead-app")).status).toBe(204);
    await bob.call("declare", { agent: "bob-session", kind: "session" });
    const { webSocket: bell } = await SELF.fetch(`https://hub.example.test${BELL.path}?agent=lead-app`, {
      headers: { authorization: `Bearer ${annBearer}`, upgrade: "websocket" },
    });
    bell!.accept();
    const rang = new Promise((done) => bell!.addEventListener("message", (e) => done(e.data)));
    await evictDurableObject(env.HUB.getByName(ws));
    const made = await bob.call("create_task", {
      agent: "bob-session",
      ask: "Is the build green?\nSay which job fails.",
      assignee: "lead-app",
    });
    expect(await rang).toBe(BELL.ring);
    const first = await ann.get("/hook/inbox?agent=lead-app"),
      words = await first.text();
    expect(words).toContain(`You are offered ${made.task.id}. Take it with claim`);
    expect(words).toContain("> Is the build green?\n> Say which job fails.");
    const ids = first.headers.get("x-hypha-ack")!;
    expect(ids).toMatch(/^\d+$/);
    expect(await (await ann.get("/hook/inbox?agent=lead-app")).text()).toBe(words); // not yet said to be read
    expect((await ann.post("/hook/ack", { agent: "lead-app", ids })).status).toBe(200);
    expect((await ann.get("/hook/inbox?agent=lead-app")).status).toBe(204);
  });

  it("is for the signed-in owner of the name only", async () => {
    const { ann, as, bob, bobBearer, ws } = await world();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session" });
    expect((await bob.get("/hook/inbox?agent=lead-app")).status).toBe(403);
    expect((await bob.post("/hook/declare", { agent: "lead-app" })).status).toBe(403);
    expect((await as(bobBearer, { upgrade: "websocket" }).get(`${BELL.path}?agent=lead-app`)).status).toBe(403);
    // Nor can another person have its owner told that a sign-in ends. Told again, it is still one message.
    const ends = { agent: "lead-app", day: "2027-01-27", left: "30" };
    expect((await bob.post("/hook/ends", ends)).status).toBe(403);
    for (let i = 0; i < 2; i++) expect(await (await ann.post("/hook/ends", ends)).text()).toBe("told");
    expect(await (await ann.post("/hook/ended", { ...ends, of: "codex" })).text()).toBe("told");
    expect(
      await runInDurableObject(env.HUB.getByName(ws), (_, state) =>
        state.storage.sql.exec("SELECT id FROM slack_posts").toArray(),
      ),
    ).toEqual([{ id: "ends:lead-app:2027-01-27:0:codex" }, { id: "ends:lead-app:2027-01-27:30" }]);
    expect((await SELF.fetch("https://hub.example.test/hook/inbox?agent=lead-app")).status).toBe(401);
    expect(
      (
        await SELF.fetch("https://hub.example.test/hook/inbox?agent=lead-app", {
          headers: { authorization: `Bearer THOOK0.hyp_${"0".repeat(64)}` },
        })
      ).status,
    ).toBe(401);
  });
});

// packages/protocol/src/hook.ts records what these routes answer, and the session core is tested against a
// stand-in that can only replay that record. Here each recorded exchange is asked of the real hub, in the
// situation it names, and must be answered exactly so.
describe("the recorded exchanges", () => {
  const listed = HOOK_EXCHANGES.find((x) => x.given === "signed in" && x.route === "declare")!.fields;

  /** Put a fresh workspace in the situation. Ann is U1, Bob is U2; both sign-ins are labelled "test". */
  async function build(given: HookSituation, w: Awaited<ReturnType<typeof world>>): Promise<void> {
    const { ann, bob } = w;
    const session = () => ann.post("/hook/declare", listed);
    const offer = async () => {
      await w.share();
      await session();
      await bob.call("declare", { agent: "bob-session", kind: "session" });
      await bob.call("create_task", { agent: "bob-session", ask: "Is the build green?", assignee: "app-ann" });
    };
    switch (given) {
      case "signed in":
      case "signed out":
      case "an older core":
      case "an older Claude Code plugin":
      case "an older Codex plugin":
        return;
      case "open agreements":
      case "agreement proposal":
      case "agreement change":
      case "agreement decline":
      case "agreement accept":
      case "agreement done":
      case "agreement not_done":
      case "agreement confirm":
      case "agreement withdraw": {
        await session();
        await ann.post("/hook/declare", { ...listed, session: SESSION_TWO });
        const me = "app-ann",
          other = "app-ann-2",
          conversation = "C-1";
        await ann.call("message", { agent: me, to: other, text: "What has to land first?" });
        const say = given.slice("agreement ".length);
        const theirs = ["proposal", "done", "withdraw"].includes(say);
        await ann.call("agreement", {
          agent: theirs ? other : me,
          conversation,
          terms: "Wait for storage on main before integrating search.",
        });
        const answer = (agent: string, say: string, extra = {}) =>
          ann.call("agreement", { agent, id: "A-1", version: 1, say, ...extra });
        if (given === "open agreements") {
          await answer(other, "accept");
          await ann.call("agreement", { agent: other, conversation, terms: "Keep the old index until search ships." });
          return;
        }
        if (say === "proposal") return;
        if (theirs) await ann.call("inbox", { agent: me, ack: [2] });
        if (say === "done") await answer(me, "accept");
        if (say === "confirm" || say === "not_done") {
          await answer(other, "accept");
          await ann.call("inbox", { agent: me, ack: [3] });
          await answer(me, "done");
        }
        await answer(
          other,
          say,
          say === "change"
            ? { terms: "Wait for the release." }
            : say === "not_done"
              ? { report: 1, note: "Only open." }
              : say === "confirm"
                ? { report: 1 }
                : {},
        );
        return;
      }
      case "peers at the start":
      case "work in a turn":
      case "work in a first turn":
      case "a silent arrival in a turn":
      case "a reminder alone":
      case "peers unchanged":
      case "a lead came":
      case "a lead ended":
      case "a conversation waiting": {
        await session();
        const peers = `/hook/peers?agent=app-ann&session=${SESSION_ONE}`;
        if (given === "peers at the start") return;
        if (given !== "work in a first turn") await ann.get(peers);
        if (given === "a reminder alone") return;
        if (given === "peers unchanged")
          return void (await ann.call("declare", { agent: "app-ann", working_on: "The tests" }));
        const other = { ...listed, session: SESSION_TWO };
        await ann.post("/hook/declare", other);
        if (given.startsWith("work in a"))
          await ann.call("declare", { agent: "app-ann-2", working_on: "Fixing the build" });
        if (given === "a lead ended") {
          await ann.get(peers + "&seen=1");
          await ann.post("/hook/declare", { ...other, available: "0", ended: "1" });
        }
        if (given === "a conversation waiting")
          await ann.call("message", { agent: "app-ann-2", to: "app-ann", text: "Shall we compare notes?" });
        return;
      }
      case "a session listed":
      case "nothing waiting":
        return void (await session());
      case "the name is held":
        return void (await ann.post("/hook/declare", { ...listed, session: SESSION_TWO }));
      case "the name went to another session":
      case "named again":
        await session();
        await ann.post("/hook/declare", { ...listed, available: "0", ended: "1" });
        await ann.post("/hook/declare", { ...listed, session: SESSION_TWO });
        return given === "named again" ? void (await session()) : undefined;
      case "the name is someone else's":
        return void (await bob.call("declare", { agent: "night-shift", kind: "session" }));
      case "an offer waiting":
        return offer();
      case "a claim held":
        await offer();
        return void (await ann.call("claim", { agent: "app-ann", task_id: "T-1" }));
      case "a claim ended": {
        await offer();
        const { epoch } = await ann.call("claim", { agent: "app-ann", task_id: "T-1" });
        return void (await ann.call("complete", { agent: "app-ann", task_id: "T-1", epoch, result: "Green." }));
      }
    }
  }

  it.each(HOOK_EXCHANGES.map((x) => [`${x.given}: ${x.shows}`, x] as const))("%s", async (_, x) => {
    const w = await world();
    await build(x.given, w);
    const bearer = x.given === "signed out" ? `${w.ws}.hyp_${"0".repeat(64)}` : w.annBearer;
    const call = hookCall(x.route, x.fields);
    const r = await SELF.fetch(`https://hub.example.test${call.path}`, {
      method: call.method,
      headers: {
        authorization: `Bearer ${bearer}`,
        [SAID_PROTOCOL]: x.says?.protocol ?? String(PROTOCOL_VERSION),
        "user-agent": x.says?.agent ?? `${CORE_AGENT}0.0.0 (session; claude)`,
        ...(call.body !== undefined && { "content-type": "application/x-www-form-urlencoded" }),
      },
      ...(call.body !== undefined && { body: call.body }),
    });
    expect([r.status, await r.text()]).toEqual([x.status, x.body]);
    for (const [k, v] of Object.entries(x.headers ?? {})) expect(r.headers.get(k)).toBe(v);
  });
});

describe("a name that went to another session", () => {
  const one = { session: SESSION_ONE, login: "ann", harness: "claude", kind: "session", project: "acme/app" },
    two = { ...one, session: SESSION_TWO };

  it("is the second session's alone: the first is refused under it, reads and acknowledges nothing, and is named anew", async () => {
    const { ann, bob, share } = await world();
    await share();
    await ann.post("/hook/declare", { ...one, available: "1" });
    await ann.post("/hook/declare", { ...one, available: "0", ended: "1" });
    expect((await ann.post("/hook/declare", { ...two, available: "1" })).headers.get(GIVEN_NAME)).toBe("app-ann");
    await bob.call("declare", { agent: "bob-session", kind: "session" });
    await bob.call("create_task", { agent: "bob-session", ask: "Is the build green?", assignee: "app-ann" });
    const asked = (session: string) => ann.get(`/hook/inbox?agent=app-ann&session=${session}`);
    // The first, which did not go after all, asks under the name it had.
    const first = await asked(SESSION_ONE);
    expect([first.status, await first.text()]).toEqual([
      409,
      "The name app-ann is another of your sessions' now. This session is given a name of its own when it next says it is here.",
    ]);
    expect(first.headers.get("x-hypha-ack")).toBeNull();
    expect((await ann.post("/hook/ack", { agent: "app-ann", session: SESSION_ONE, ids: "1" })).status).toBe(409);
    expect(
      (await ann.post("/hook/renew", { agent: "app-ann", session: SESSION_ONE, task: "T-1", epoch: "1" })).status,
    ).toBe(409);
    // Nothing of it was read or marked: the second is given it, and says so.
    const second = await asked(SESSION_TWO);
    expect([second.status, second.headers.get("x-hypha-ack")]).toEqual([200, "1"]);
    expect((await ann.post("/hook/ack", { agent: "app-ann", session: SESSION_TWO, ids: "1" })).status).toBe(200);
    expect((await asked(SESSION_TWO)).status).toBe(204);
    // The first says it is here again, is given the next name, and asks under that.
    expect((await ann.post("/hook/declare", { ...one, available: "1" })).headers.get(GIVEN_NAME)).toBe("app-ann-2");
    expect((await ann.get(`/hook/inbox?agent=app-ann-2&session=${SESSION_ONE}`)).status).toBe(204);
  });
});

describe("a session's name", () => {
  const first = { session: SESSION_ONE, login: "ann", harness: "claude", kind: "session", project: "acme/app" };
  const named = async (who: { post: (p: string, f: Record<string, string>) => Promise<Response> }, form: object) => {
    const r = await who.post("/hook/declare", { available: "1", ...form } as Record<string, string>);
    return r.ok ? r.headers.get(GIVEN_NAME) : `${r.status} ${await r.text()}`;
  };

  it("is never another person's, an agent's that is not a session, or longer than a name may be", async () => {
    const { ann, bob } = await world();
    expect(await named(bob, { ...first, session: SESSION_TWO })).toBe("app-ann"); // Bob's login is ann too
    expect(await named(ann, first)).toBe("app-ann-2");
    await ann.call("declare", { agent: "notes-ann", kind: "host" });
    expect(await named(ann, { ...first, session: "dddd4444dddd4444", project: "acme/notes" })).toBe("notes-ann-2");
    expect(await named(ann, { ...first, session: "eeee5555eeee5555", agent: "notes-ann" })).toBe(
      "403 The name notes-ann is your host's. Ask for another for this session.",
    );
    // Nor is it to be had by an agent that names itself.
    const card = { project: "acme/notes" };
    for (const as of [{ kind: "cloud", card }, { card }, { available: true }])
      expect(await ann.call("declare", { agent: "notes-ann", ...as })).toMatchObject({ error: "not_yours" });
    expect((await ann.call("agents", {})).agents.find((a: any) => a.name === "notes-ann")).toMatchObject({
      kind: "host",
      card: {},
    });
    const long = await named(ann, { ...first, session: "ffff6666ffff6666", project: "acme/" + "x".repeat(60) });
    expect(long).toMatch(/^x{33}-ann$/);
    // What a project or a login may hold that a name may not.
    expect(await named(ann, { ...first, session: "aaaa7777aaaa7777", project: "Acme/My_App.js", login: "Ann.B" })).toBe(
      "my-app-js-ann-b",
    );
    expect(await named(ann, { session: "aaaa8888aaaa8888", kind: "session" })).toBe("me");
  });
});
