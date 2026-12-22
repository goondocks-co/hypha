// The routes a harness's hooks call: forms in, plain words out, and nothing a tool call could not do.
import { env, runInDurableObject, SELF } from "cloudflare:test";
import { PROJECT, shareProject } from "./sharing";
import {
  CORE_AGENT,
  GIVEN_NAME,
  HOOK_EXCHANGES,
  HOOK_SITUATIONS,
  PEERS_SEEN,
  PROTOCOL_VERSION,
  REFUSED,
  SAID_PROTOCOL,
  SESSION_ONE,
  SESSION_TWO,
  hookCall,
  recorded,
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
  const ann = await signIn("U1");
  return {
    share: () => runInDurableObject(hub, (_, state) => shareProject({ sql: state.storage.sql, now: Date.now })),
    ann: as(ann),
    annBearer: ann,
    bob: as(await signIn("U2")),
    as,
    ws,
    plugin: (said: Record<string, string>) => as(ann, said),
  };
}

describe("what hooks call", () => {
  it("lists a session from a form, with what it is", async () => {
    const { ann } = await world();
    const r = await ann.post("/hook/declare", {
      agent: "lead-app",
      kind: "session",
      project: "acme/app",
      description: "Claude Code on a laptop",
      available: "1",
    });
    expect([r.status, await r.text()]).toEqual([200, "ok"]);
    const [me] = (await ann.call("agents", {})).agents;
    expect(me).toMatchObject({
      name: "lead-app",
      kind: "session",
      available: true,
      card: { project: "acme/app", description: "Claude Code on a laptop" },
    });
  });

  it("marks a listed or reachable session away on close and restores it on resume", async () => {
    const { ann } = await world();
    for (const available of ["0", "1"]) {
      const form = { agent: "codex-app", kind: "session", available, project: "acme/app" };
      await ann.post("/hook/declare", form);
      expect((await ann.call("agents", {})).agents[0]).toMatchObject({ here: true, available: available === "1" });
      await ann.post("/hook/declare", { ...form, available: "0", ended: "1" });
      expect((await ann.call("agents", {})).agents[0]).toMatchObject({ here: false, available: false });
    }
  });

  it("gives what arrived as words, and again until the hook says it was read", async () => {
    const { ann, bob, share } = await world();
    await share();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session", project: PROJECT, available: "1" });
    expect((await ann.get("/hook/inbox?agent=lead-app")).status).toBe(204);
    await bob.call("declare", { agent: "bob-session", kind: "session" });
    const made = await bob.call("create_task", {
      agent: "bob-session",
      ask: "Is the build green?\nSay which job fails.",
      assignee: "lead-app",
    });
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

  it("says where work that builds on other tasks' work begins, in the words of its offer", async () => {
    const { ann, bob, share } = await world();
    await share();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session", project: PROJECT, available: "1" });
    await bob.call("declare", { agent: "bob-session", kind: "session" });
    for (const ask of ["One part", "Other part"]) {
      const { task } = await bob.call("create_task", { agent: "bob-session", ask, assignee: "bob-session" });
      const { epoch } = await bob.call("claim", { agent: "bob-session", task_id: task.id });
      await bob.call("complete", { agent: "bob-session", task_id: task.id, epoch, result: "Done." });
    }
    await bob.call("create_task", {
      agent: "bob-session",
      ask: "Bring the two together.",
      assignee: "lead-app",
      from: ["T-1", "T-2"],
    });
    expect(await (await ann.get("/hook/inbox?agent=lead-app")).text()).toBe(
      "You are offered T-3. It builds on other tasks' work: start its branch from `hypha/t-1` and merge `hypha/t-2` into it. Take it with claim, or say no with decline and the reason:\n> Bring the two together.",
    );
  });

  it("keeps a task a session holds, until the task ends or is no longer its own", async () => {
    const { ann, bob } = await world();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session", available: "1" });
    await ann.call("declare", { agent: "other-app", kind: "session" });
    const made = await ann.call("create_task", { agent: "other-app", ask: "Tidy the notes.", assignee: "lead-app" });
    const { epoch, expires } = await ann.call("claim", { agent: "lead-app", task_id: made.task.id });
    const form = { agent: "lead-app", task: made.task.id, epoch: String(epoch) };
    expect((await ann.post("/hook/renew", form)).status).toBe(200);
    expect((await ann.call("get_task", { task_id: made.task.id })).task.lease.expires).toBeGreaterThanOrEqual(expires);
    expect((await ann.post("/hook/renew", { ...form, epoch: String(epoch + 1) })).status).toBe(400); // not the claim it made
    expect((await bob.post("/hook/renew", form)).status).toBe(403);
    await ann.call("complete", { agent: "lead-app", task_id: made.task.id, epoch, result: "Done." });
    expect((await ann.post("/hook/renew", form)).status).toBe(400); // ended: the keeper stops
  });

  it("is for the signed-in owner of the name only", async () => {
    const { ann, bob } = await world();
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session" });
    expect((await bob.get("/hook/inbox?agent=lead-app")).status).toBe(403);
    expect((await bob.post("/hook/declare", { agent: "lead-app" })).status).toBe(403);
    expect((await SELF.fetch("https://hub.example.test/hook/inbox?agent=lead-app")).status).toBe(401);
    expect(
      (
        await SELF.fetch("https://hub.example.test/hook/inbox?agent=lead-app", {
          headers: { authorization: `Bearer THOOK0.hyp_${"0".repeat(64)}` },
        })
      ).status,
    ).toBe(401);
  });

  it("tells a plugin older than the hub what to run to update it, and takes one that says nothing as current", async () => {
    const { ann, plugin } = await world();
    const form = { agent: "lead-app", kind: "session" };
    expect((await ann.post("/hook/declare", form)).status).toBe(200); // says nothing: the first plugins
    const now = { "hypha-protocol": String(PROTOCOL_VERSION), "user-agent": "hypha-plugin-claude/9.9.9" };
    expect((await plugin(now).post("/hook/declare", form)).status).toBe(200);
    const old = (agent: string) => plugin({ "hypha-protocol": String(PROTOCOL_VERSION - 1), "user-agent": agent });
    const claude = await old("hypha-plugin-claude/0.3.1").post("/hook/declare", form),
      words = await claude.text();
    expect(claude.status).toBe(426);
    expect(words).toContain(`This hub speaks protocol ${PROTOCOL_VERSION}; the caller speaks ${PROTOCOL_VERSION - 1}.`);
    expect(words).toContain("Run `claude plugin marketplace update hypha`, then `claude plugin update hypha@hypha`");
    expect(words).not.toContain("codex");
    expect(words).not.toContain("\n"); // one line: a hook shows it to a person as it is
    const codex = await old("hypha-plugin-codex/0.1.1").get("/hook/inbox?agent=lead-app");
    expect(codex.status).toBe(426);
    expect(await codex.text()).toContain(
      "Run `codex plugin marketplace upgrade hypha`, then `codex plugin add hypha@hypha`",
    );
    // Every route refuses it, and a caller that does not say what it is is told both.
    for (const r of [
      await old("curl/8").post("/hook/ack", { agent: "lead-app", ids: "1" }),
      await old("curl/8").post("/hook/renew", { agent: "lead-app", task: "T-1", epoch: "1" }),
    ]) {
      expect(r.status).toBe(426);
      expect(await r.text()).toMatch(
        /^.*Run `hypha-host update`. With a plugin of 0\.4\.0 or earlier: for Claude Code run .*; for Codex run .*, and start a new session\.$/,
      );
    }
    // A number that is not one is no protocol at all.
    expect((await plugin({ "hypha-protocol": "soon" }).post("/hook/declare", form)).status).toBe(426);
  });

  it("says whether a sign-in is good, by its label, and lists nothing for having been asked", async () => {
    const { ann, plugin } = await world();
    const r = await ann.get("/hook/whoami");
    expect([r.status, await r.text()]).toEqual([200, "test"]);
    expect((await ann.call("agents", {})).agents).toEqual([]);
    expect((await SELF.fetch("https://hub.example.test/hook/whoami")).status).toBe(401);
    const old = await plugin({ "hypha-protocol": String(PROTOCOL_VERSION - 1) }).get("/hook/whoami");
    expect([old.status, await old.text()]).toEqual([426, expect.stringContaining("claude plugin update hypha@hypha")]);
  });

  it("tells a session core older than the hub the one command that updates it, on every route", async () => {
    const { plugin } = await world();
    const core = plugin({
      [SAID_PROTOCOL]: String(PROTOCOL_VERSION - 1),
      "user-agent": `${CORE_AGENT}0.4.0 (session; codex)`,
    });
    for (const r of [
      await core.get("/hook/whoami"),
      await core.get("/hook/inbox?agent=app-ann"),
      await core.post("/hook/declare", { session: SESSION_ONE, kind: "session" }),
      await core.post("/hook/renew", { agent: "app-ann", task: "T-1", epoch: "1" }),
    ]) {
      const words = await r.text();
      expect([r.status, words]).toEqual([
        426,
        expect.stringContaining("Run `hypha-host update`, and start a new session."),
      ]);
      expect(words).not.toContain("plugin");
    }
  });

  it("tells a signed-in task lead that setting a wake address is outside its scope", async () => {
    const { ann, as, ws } = await world();
    const made = await ann.call("create_task", { agent: "host-a", ask: "One" });
    const { epoch } = await ann.call("claim", { agent: "host-a", task_id: made.task.id });
    const { token } = await ann.call("task_token", { agent: "host-a", task_id: made.task.id, epoch, lead: "lead-a" });
    const response = await as(`${ws}.${token}`).post("/hook/wake", { agent: "lead-a" });
    expect(response.status).toBe(403);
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

  it("cover every situation, and name each call once", () => {
    for (const s of HOOK_SITUATIONS) expect(HOOK_EXCHANGES.some((x) => x.given === s)).toBe(true);
    for (const x of HOOK_EXCHANGES) expect(recorded(x.route, x.fields, [x.given])).toBe(x);
  });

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

  it("is found out by a hook that was waiting under it when it went, which is given nothing", async () => {
    const { ann, bob, share } = await world();
    await share();
    await ann.post("/hook/declare", { ...one, available: "1" });
    const waiting = ann.get(`/hook/inbox?agent=app-ann&session=${SESSION_ONE}&wait=20`);
    // The machine saw the session's process go and said so, while a hook of it was still waiting; the next
    // session took the name; and then something arrived under it.
    await ann.post("/hook/declare", { ...one, available: "0", ended: "1" });
    await ann.post("/hook/declare", { ...two, available: "1" });
    await bob.call("declare", { agent: "bob-session", kind: "session" });
    await bob.call("create_task", { agent: "bob-session", ask: "Is the build green?", assignee: "app-ann" });
    const r = await waiting;
    expect(r.status).toBe(409);
    expect(r.headers.get("x-hypha-ack")).toBeNull();
    expect((await ann.get(`/hook/inbox?agent=app-ann&session=${SESSION_TWO}`)).status).toBe(200);
  }, 30_000);

  it("is asked under as before by a caller that says no session, as the plugins of 0.4.0 do", async () => {
    const { ann } = await world();
    await ann.post("/hook/declare", { ...one, available: "1" });
    await ann.post("/hook/declare", { ...one, available: "0", ended: "1" });
    await ann.post("/hook/declare", { ...two, available: "1" });
    expect((await ann.get("/hook/inbox?agent=app-ann")).status).toBe(204);
    expect((await ann.post("/hook/ack", { agent: "app-ann", ids: "1" })).status).toBe(200);
    // And a name no session was given is nobody else's, whatever session is said with it.
    await ann.post("/hook/declare", { agent: "lead-app", kind: "session", available: "1" });
    expect((await ann.get(`/hook/inbox?agent=lead-app&session=${SESSION_ONE}`)).status).toBe(204);
  });
});

describe("a session's name", () => {
  const first = { session: SESSION_ONE, login: "ann", harness: "claude", kind: "session", project: "acme/app" };
  const named = async (who: { post: (p: string, f: Record<string, string>) => Promise<Response> }, form: object) => {
    const r = await who.post("/hook/declare", { available: "1", ...form } as Record<string, string>);
    return r.ok ? r.headers.get(GIVEN_NAME) : `${r.status} ${await r.text()}`;
  };

  it("is free for the next session once its session says it ended, and is its own again on resume", async () => {
    const { ann } = await world();
    const second = { ...first, session: SESSION_TWO };
    expect(await named(ann, first)).toBe("app-ann");
    expect(await named(ann, second)).toBe("app-ann-2");
    expect(await named(ann, first)).toBe("app-ann"); // said again: the same
    await ann.post("/hook/declare", { ...first, available: "0", ended: "1" });
    expect((await ann.call("agents", {})).agents.map((a: any) => [a.name, a.here])).toEqual([
      ["app-ann", false],
      ["app-ann-2", true],
    ]);
    expect(await named(ann, second)).toBe("app-ann-2"); // a session keeps its name for its life
    // The session that ended comes back (a resume): its name is still its own.
    expect(await named(ann, first)).toBe("app-ann");
    // It ends again, and a third session starts: the freed name is the third's now, and the first's when it
    // comes back is the next one.
    await ann.post("/hook/declare", { ...first, available: "0", ended: "1" });
    expect(await named(ann, { ...first, session: "cccc3333cccc3333" })).toBe("app-ann");
    expect(await named(ann, first)).toBe("app-ann-3");
  });

  it("is never another person's, an agent's that is not a session, or longer than a name may be", async () => {
    const { ann, bob } = await world();
    expect(await named(bob, { ...first, session: SESSION_TWO })).toBe("app-ann"); // Bob's login is ann too
    expect(await named(ann, first)).toBe("app-ann-2");
    await ann.call("declare", { agent: "notes-ann", kind: "host" });
    expect(await named(ann, { ...first, session: "dddd4444dddd4444", project: "acme/notes" })).toBe("notes-ann-2");
    expect(await named(ann, { ...first, session: "eeee5555eeee5555", agent: "notes-ann" })).toBe(
      "403 The name notes-ann is your host's. Ask for another for this session.",
    );
    expect((await ann.call("agents", {})).agents.find((a: any) => a.name === "notes-ann").kind).toBe("host");
    const long = await named(ann, { ...first, session: "ffff6666ffff6666", project: "acme/" + "x".repeat(60) });
    expect(long).toMatch(/^x{33}-ann$/);
    // What a project or a login may hold that a name may not.
    expect(await named(ann, { ...first, session: "aaaa7777aaaa7777", project: "Acme/My_App.js", login: "Ann.B" })).toBe(
      "my-app-js-ann-b",
    );
    expect(await named(ann, { session: "aaaa8888aaaa8888", kind: "session" })).toBe("me");
  });

  it("is asked for by a session's own id, which is all a caller may bring in its place", async () => {
    const { ann } = await world();
    expect(await named(ann, { ...first, session: "short" })).toMatch(/^400 session: /);
    expect(await named(ann, { ...first, kind: "host" })).toMatch(/^400 kind: /);
    expect(await named(ann, { ...first, kind: "worker", lead: "app-ann", session: SESSION_TWO })).toBe(
      "app-ann-w-bbbb",
    );
    const [worker] = (await ann.call("agents", {})).agents;
    expect(worker).toMatchObject({ kind: "worker", card: { lead: "app-ann", harness: "claude", project: "acme/app" } });
  });
});

it("refuses peer news under a name that changed hands, and gives the new holder a fresh mark", async () => {
  const { ann } = await world();
  const fields = { kind: "session", project: "acme/app", login: "ann", session: SESSION_ONE, available: "1" };
  await ann.post("/hook/declare", fields);
  const path = (session: string) => `/hook/peers?agent=app-ann&session=${session}`;
  const initial = await ann.get(path(SESSION_ONE));
  expect(initial.status).toBe(200);
  const seen = initial.headers.get(PEERS_SEEN);
  await ann.post("/hook/declare", { ...fields, available: "0", ended: "1" });
  await ann.post("/hook/declare", { ...fields, session: SESSION_TWO });
  expect((await ann.get(path(SESSION_ONE))).status).toBe(REFUSED.renamed);
  const next = await ann.get(path(SESSION_TWO) + "&seen=" + seen);
  expect(next.status).toBe(200);
  expect(next.headers.get(PEERS_SEEN)).not.toBe(seen);
});

it("answers a wake change for a hidden session just as for a missing name", async () => {
  const { ann, bob } = await world();
  await ann.post("/hook/declare", { agent: "private-session", kind: "session", project: PROJECT });
  const attempt = async (agent: string) => {
    const r = await bob.post("/hook/wake", { agent });
    return [r.status, (await r.text()).replace(agent, "name")];
  };
  expect(await attempt("private-session")).toEqual(await attempt("missing-session"));
});
