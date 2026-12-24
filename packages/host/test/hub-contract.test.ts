// A hub older than the program. The program moves to each release by itself, and a hub is updated by whoever
// deployed it, so a release's program has to work with the hub of the release before it. The hub of the oldest
// release the program is held to work with (HUB_FROM) is kept as text in hub-0.5 (see held.ts), and here the
// program is run against it: a whole task on the answers that hub gave a host, and every call checked against
// what that hub took. The session core is held the same way by its stand-in hub (standin.ts), in every test
// that uses one. What the program says when it meets a hub older still is at the end.
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { HOOK_EXCHANGES, PROTOCOL_VERSION, type InboxItem, type Result } from "@hypha/protocol";
import { mover } from "../src/auto";
import { defaults, type Config } from "../src/config";
import { host, serve, type Deps } from "../src/host";
import { HUB_FROM, behind, hubSaid, releaseOf, type Hub } from "../src/hub";
import * as record from "../src/record";
import { run } from "../src/runner";
import { VERSION } from "../src/version";
import {
  HELD,
  HELD_PROTOCOL,
  answer,
  asked,
  differs,
  heldExchange,
  heldRefused,
  heldTakes,
  heldTools,
  refuses,
  sent,
  type Kept,
} from "./held";
import { commitAndSay, harness, world } from "./lead";

const until = async (test: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (test()) return;
  throw new Error("waited too long");
};

/**
 * A hub that can say only what the hub of HELD said: each answer is one of the kept ones, chosen by where the
 * task has got to. The person's answer to a question is held back until the test lets it through.
 */
function heldHub() {
  const calls: { tool: string; args: any }[] = [],
    of = (tool: string) => calls.filter((c) => c.tool === tool).map((c) => c.args),
    dealt = new Set<number>(),
    person = Promise.withResolvers<void>();
  const ids = (name: Kept) => (answer<{ items: InboxItem[] }>(name) as { items: InboxItem[] }).items.map((i) => i.id);
  const given = (name: Kept) => ids(name).every((id) => dealt.has(id));
  const nothing = async () => {
    await Bun.sleep(15);
    return answer("inbox: nothing");
  };
  const h: Hub = {
    async close() {},
    takes: async (tool, field) => heldTakes(tool, field),
    async call(tool: string, args: any): Promise<Result<any>> {
      calls.push({ tool, args });
      asked(tool, args);
      switch (tool) {
        case "whoami":
        case "declare":
        case "agents":
        case "task_token":
        case "ask_human":
        case "complete":
        case "decline":
          return answer(tool);
        case "claim":
          return answer(of("claim").length > 1 ? "claim: taken already" : "claim");
        case "renew":
          return answer(of("complete").length ? "renew: after the end" : "renew");
        case "post":
          return answer(args.kind === "usage" ? "post" : "post: a decision");
        case "get_task":
          return answer(
            args.task_id === "T-2"
              ? "get_task: for another project"
              : of("claim").length
                ? "get_task: in hand"
                : "get_task: offered",
          );
        case "inbox": {
          for (const id of args.ack ?? []) dealt.add(id);
          if (args.agent !== "bench") return nothing();
          if (!given("inbox: an offer")) return answer("inbox: an offer");
          if (of("ask_human").length && !given("inbox: an answer")) {
            await person.promise;
            return answer("inbox: an answer");
          }
          if (of("complete").length && !given("inbox: an offer for another project"))
            return answer("inbox: an offer for another project");
          return nothing();
        }
      }
      return { ok: false, error: "not_found", message: `The hub of ${HELD} has no tool ${tool}.` };
    },
  };
  return { h, calls, of, answers: () => person.resolve() };
}

/** What a value is made of, without what it holds: the names at each level and the kind of each. */
const shape = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.slice(0, 1).map(shape)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, shape(x)]),
        )
      : v === null
        ? "null"
        : typeof v;

afterEach(() => expect(heldRefused()).toEqual([]));

describe(`the hub of ${HELD}, kept as text`, () => {
  it("is the oldest hub the program says it works with", () => {
    expect(HELD).toBe(HUB_FROM);
    expect(HELD_PROTOCOL).toBeLessThanOrEqual(PROTOCOL_VERSION);
  });

  it("has every tool the host calls", () => {
    const src = join(import.meta.dir, "../src"),
      files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
    const called = new Set<string>();
    for (const f of files)
      for (const m of readFileSync(join(src, f), "utf8").matchAll(/\.call(?:<\s*"(\w+)"|\(\s*"(\w+)")/g))
        called.add(m[1] ?? m[2]!);
    // The scan finds them: a host that could not claim or complete would be no host.
    expect([...called]).toEqual(expect.arrayContaining(["declare", "inbox", "claim", "renew", "complete"]));
    expect([...called].filter((tool) => !heldTools().includes(tool))).toEqual([]);
  });

  it("refuses what that hub refused: a tool it has not, a field it has not, a field left out", () => {
    expect(refuses("claim", { agent: "bench", task_id: "T-1" })).toBeNull();
    expect(refuses("claim", { agent: "bench", task_id: "T-1", because: "a later hub may take this" })).toContain(
      `the hub of ${HELD} refuses it`,
    );
    expect(refuses("claim", { agent: "bench" })).toContain("task_id");
    expect(refuses("pause", { agent: "bench" })).toBe(`pause: the hub of ${HELD} has no such tool`);
    // And each call kept with its answer is one it took.
    for (const tool of heldTools()) expect([tool, refuses(tool, null)]).not.toEqual([tool, null]);
    for (const name of ["declare", "inbox: an offer", "claim", "post", "complete", "decline"] as const)
      expect([name, refuses(name.split(":")[0]!, sent(name))]).toEqual([name, null]);
  });

  it("is what a session's stand-in hub is checked against: an answer that hub did not give is said", () => {
    const now = HOOK_EXCHANGES.find((x) => x.given === "an offer waiting" && x.route === "inbox")!;
    expect(heldExchange(now.route, now.fields, [now.given])).toEqual(now);
    expect(differs(now, now.fields, [now.given])).toBeNull();
    // The same call, answered in other words than that hub's.
    expect(differs({ ...now, body: "Something a later hub says." }, now.fields, [now.given])).toContain(
      `the hub of ${HELD} answered 200 "You are offered T-1.`,
    );
    // A call that hub was never recorded to answer: a field it did not know.
    expect(differs(now, { ...now.fields, since: "1" }, [now.given])).toContain("is not recorded to answer this at all");
  });

  it("gives a host a task from offer to result, with a question to a person on the way, and one to say no to", async () => {
    const lead = harness([
      "printf '%s\\n' 'SAY Two ways to do this.\\nVERDICT: blocked\\nQUESTION: Tabs or spaces?'",
      commitAndSay("Used spaces.\\nVERDICT: done"),
    ]);
    const hub = heldHub(),
      w = world(lead, hub.h),
      logs: string[] = [];
    const cfg: Config = {
      ...defaults(),
      name: "bench",
      available: true,
      lead: "stand-in",
      confine: { ...defaults().confine, on: false },
    };
    const d: Deps = {
      cfg,
      hub: hub.h,
      hubUrl: w.settings.hubUrl,
      workspace: "TTEST",
      owner: "U1",
      sandbox: null,
      cannotConfine: "made-up reason",
      projects: async () => [w.settings.project],
      leads: () => [lead],
      // The real runner, keeping its task and reporting what it used sooner than every half minute.
      start: (s, taskId) => run({ ...s, renewEveryMs: 40, usageEveryMs: 40 }, taskId),
      tasksDir: w.settings.tasksDir,
      secretsDir: w.settings.secretsDir,
      env: w.settings.env,
      log: (text) => logs.push(text),
    };
    const h = host(d);
    // A newer program is in place from the start: the host moves to it when nothing is at work. A task that
    // waits for a person is not in its way: it is written down, and the host that starts takes it up again.
    let gone = false;
    const move = mover({
      same: () => false,
      idle: () => h.quiet(),
      kept: true,
      go: () => void (gone = true),
      log: (text) => logs.push(text),
    });
    const stop = new AbortController(),
      serving = serve(h, d, stop.signal);
    try {
      // The lead has asked its question and the task waits on a person, kept all the while.
      await until(() => hub.of("ask_human").length === 1 && hub.of("renew").length >= 2);
      await until(() => h.parked().length === 1);
      expect([h.running(), h.quiet(), gone]).toEqual([["T-1"], true, false]);
      move.look();
      expect(gone).toBe(true);
      hub.answers();
      await until(() => hub.of("complete").length === 1 && hub.of("decline").length === 1);
      await h.idle();
      await until(() => h.quiet());
    } finally {
      stop.abort();
      await serving;
    }
    expect(logs.filter((l) => /^T-\d (completed|declined)/.test(l)).sort()).toEqual([
      expect.stringMatching(/^T-1 completed: Used spaces\./),
      "T-2 declined: `bench` has no checkout of acme/site. It takes work on: acme/app.",
    ]);
    expect(lead.prompts[1]).toContain("Spaces.");
    // Everything a host asks a hub through a task's life was asked, of the tools and in the words that hub took.
    expect([...new Set(hub.calls.map((c) => c.tool))].sort()).toEqual([
      "agents",
      "ask_human",
      "claim",
      "complete",
      "declare",
      "decline",
      "get_task",
      "inbox",
      "post",
      "renew",
      "task_token",
    ]);
    expect(hub.of("complete")[0]).toMatchObject({ agent: "bench", task_id: "T-1", epoch: 1, state: "completed" });
    // What it used is a text of its own inside a post, which that hub read by name: the names are the same.
    const used = hub.of("post").filter((p) => p.kind === "usage");
    expect(used.length).toBeGreaterThan(0);
    for (const u of used) {
      const mine = JSON.parse(u.text),
        theirs = JSON.parse(String(sent("post").text));
      if (!mine.counted.length) theirs.counted = [];
      expect(shape(mine)).toEqual(shape(theirs));
    }
  }, 60_000);

  it("is sent nothing new by a host that starts with work it was cut off from, and still holds on that hub", async () => {
    // A later hub gives such a task again at once to a claim that names the epoch it is held by. That hub
    // lists no such field, would refuse a claim that had one, and refuses a second plain claim as it did:
    // so the host asks it for nothing, and the task comes back when its lease has run out, as it always has.
    expect(heldTakes("claim", "epoch")).toBe(false);
    expect(refuses("claim", { agent: "bench", task_id: "T-1", epoch: 1 })).toContain(`the hub of ${HELD} refuses it`);
    expect(answer("claim: taken already")).toMatchObject({ ok: false, error: "wrong_state" });
    const lead = harness([]),
      w = world(lead, heldHub().h),
      root = join(w.settings.tasksDir, "T-1"),
      calls: { tool: string; args: any }[] = [],
      started: string[] = [];
    mkdirSync(join(root, "work"), { recursive: true });
    record.open(w.settings.tasksDir, "T-1", w.settings.log).must({
      stands: "work",
      epoch: 1,
      harness: "stand-in",
      session: "s-1",
      work: {
        root,
        dir: join(root, "work"),
        task: "T-1",
        resumed: false,
        hostGit: "h",
        branch: "b",
        base: "main",
        baseAt: "c",
        from: [],
        shared: {},
      } as record.Rec["work"],
    });
    const hub: Hub = {
      async close() {},
      takes: async (tool, field) => heldTakes(tool, field),
      async call(tool: string, args: any): Promise<Result<any>> {
        calls.push({ tool, args });
        asked(tool, args);
        // The task as that hub showed it while the host held it: working, held by this host at epoch 1.
        return tool === "get_task" ? answer("get_task: in hand") : answer("declare");
      },
    };
    const h = host({
      cfg: { ...defaults(), name: "bench", available: true, lead: "stand-in" },
      hub,
      hubUrl: w.settings.hubUrl,
      workspace: "TTEST",
      owner: "U1",
      sandbox: null,
      cannotConfine: "made-up reason",
      projects: async () => [w.settings.project],
      leads: () => [lead],
      start: (s, taskId) => (started.push(taskId), run(s, taskId)),
      tasksDir: w.settings.tasksDir,
      secretsDir: w.settings.secretsDir,
      env: w.settings.env,
      log: () => {},
    });
    await h.restore();
    expect(calls).toEqual([{ tool: "get_task", args: { task_id: "T-1" } }]);
    expect([started, h.running(), record.look(w.settings.tasksDir, "T-1")?.epoch]).toEqual([[], [], 1]);
  });

  it("names the person a machine is signed in as, which a host asks before anything else", () => {
    expect(answer<{ person: string }>("whoami")).toMatchObject({ ok: true, person: "U1" });
  });
});

describe("a hub older than the program works with", () => {
  it("is said in plain words with what to do, and a hub that is not is not", () => {
    expect(behind("0.4.0")).toBe(
      `This hub says it is Hypha 0.4.0. This hypha-host (${VERSION}) works with hubs from ${HUB_FROM} on, so some of what it asks may be refused or go unanswered. Whoever deployed the hub updates it with hypha-host hub update; the first time, hypha-host hub install takes over the hub that is there ("The hub" in the setup guide says more).`,
    );
    expect(behind("0.5.0-rc.1")).not.toBeNull();
    for (const release of [HUB_FROM, "0.5.1", "0.6.0", "1.0.0-beta.1", null, "", "a made-up name"])
      expect([release, behind(release)]).toEqual([release, null]);
  });

  it("is asked again on a running host, at most once a minute, so its page stops saying so once the hub is updated", async () => {
    let at = 0,
      asks = 0,
      says: string | null = "0.4.0";
    const hub = hubSaid(
      "0.4.0",
      async () => {
        asks++;
        return says;
      },
      () => at,
    );
    expect([await hub.release(), !!hub.old(), asks]).toEqual(["0.4.0", true, 0]);
    at = 59_000;
    expect([await hub.release(), asks]).toEqual(["0.4.0", 0]);
    // It did not answer: what it said before stands, and it is asked again a minute on.
    at = 60_000;
    says = null;
    expect([await hub.release(), !!hub.old(), asks]).toEqual(["0.4.0", true, 1]);
    at = 100_000;
    expect([await hub.release(), asks]).toEqual(["0.4.0", 1]);
    // Whoever deployed it has updated it: said no longer, and it is not asked again.
    at = 120_000;
    says = "0.6.0";
    expect([await hub.release(), hub.old(), asks]).toEqual(["0.6.0", null, 2]);
    at = 600_000;
    expect([await hub.release(), asks]).toEqual(["0.6.0", 2]);
    // One that was never too old is never asked.
    const fine = hubSaid(
      HUB_FROM,
      async () => "0.1.0",
      () => at + 600_000,
    );
    expect([await fine.release(), fine.old()]).toEqual([HUB_FROM, null]);
  });

  it("is found by asking a hub what it is, as a connection's first words, and nothing is guessed when it does not say", async () => {
    let answers: () => Response = () => new Response("no", { status: 500 });
    const asks: { auth: string | null; protocol: string | null; body: any }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        asks.push({
          auth: req.headers.get("authorization"),
          protocol: req.headers.get("hypha-protocol"),
          body: await req.json(),
        });
        return answers();
      },
    });
    const said = { jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "hypha", version: "0.5.0" } } },
      url = `${server.url.origin}/mcp`;
    try {
      answers = () => Response.json(said);
      expect(await releaseOf(url, "TTEST.hyp_made_up")).toBe("0.5.0");
      expect(asks[0]).toMatchObject({
        auth: "Bearer TTEST.hyp_made_up",
        protocol: String(PROTOCOL_VERSION),
        body: { method: "initialize", params: { clientInfo: { name: "hypha-host" } } },
      });
      // As the one event of a stream, which is how a hub on Cloudflare may answer.
      answers = () =>
        new Response(`event: message\ndata: ${JSON.stringify(said)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      expect(await releaseOf(url, "TTEST.hyp_made_up")).toBe("0.5.0");
      for (const other of [
        () => new Response("Not found", { status: 404 }),
        () => Response.json({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "hypha" } } }),
        () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "no" } }),
        () => new Response("event: message\n\n", { headers: { "content-type": "text/event-stream" } }),
      ]) {
        answers = other;
        expect(await releaseOf(url, "TTEST.hyp_made_up")).toBeNull();
      }
    } finally {
      await server.stop(true);
    }
    // Nothing listening, and one that never answers.
    expect(await releaseOf("http://127.0.0.1:9/mcp", "TTEST.hyp_made_up")).toBeNull();
    const silent = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      expect(await releaseOf(`${silent.url.origin}/mcp`, "TTEST.hyp_made_up", 150)).toBeNull();
    } finally {
      await silent.stop(true);
    }
  });
});
