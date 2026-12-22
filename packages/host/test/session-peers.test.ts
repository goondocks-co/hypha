// The hub's recorded replies, delivered through the lines the two harnesses run.
import { afterEach, beforeEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { machine, SHELLS } from "./standin";
import claude from "../../plugin/hooks/hooks.json";
import codex from "../../codex/hooks/hooks.json";

const session = "0a1b2c3d-1111-2222-3333-444455556666";
const sh = SHELLS[0]!;
let m: ReturnType<typeof machine>;
const declare = claude.hooks.SessionStart[0]!.hooks[0]!.command;
const prompt = claude.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
const first = codex.hooks.SessionStart[0]!.hooks[0]!.command;
const submit = codex.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
const requests = () => m.hub.calls.filter((c) => c.route === "peers").map((c) => c.fields);
beforeEach(() => {
  m = machine(session);
  m.hub.later = true;
  m.hub.given = ["signed in", "peers at the start", "nothing waiting", "peers unchanged"];
});
afterEach(async () => {
  await m.gone();
  expect(m.hub.unrecorded).toEqual([]);
});

it("gives the name before all the news, then just changes with the message in one Codex object", async () => {
  const start = await m.run(sh, first);
  expect(start.out).toMatch(/as agent "app-ann"[\s\S]+working_on[\s\S]+Other leads: none/);
  expect(start.out).toContain("conversation");
  expect((await m.run(sh, submit)).out).toBe("");
  m.hub.given = ["a conversation waiting", "an offer waiting", "a lead came"];
  // Neither read can depend on the other having finished.
  let inbox = false,
    peers = false;
  m.hub.on.inbox = async () => {
    inbox = true;
    await m.until(() => peers, 500);
  };
  m.hub.on.peers = async () => {
    peers = true;
    await m.until(() => inbox, 500);
  };
  const { out } = await m.run(sh, submit);
  const words = JSON.parse(out).hookSpecificOutput.additionalContext;
  expect(words).toContain("> Shall we compare notes?");
  expect(words).toContain("Joined: app-ann-2");
  expect(m.hub.routes().at(-1)).toBe("ack");
  m.hub.given = ["nothing waiting", "a lead ended"];
  const ended = (await m.run(sh, submit)).out;
  expect(ended).toContain("Ended: app-ann-2");
  expect(ended).not.toContain("approve nothing");
  expect(requests().map((r) => r.seen)).toEqual([undefined, "1", "1", "2"]);
});

it("asks an older hub only once and still delivers its offers", async () => {
  m.hub.later = false;
  expect((await m.run(sh, declare)).out).not.toContain("working_on");
  expect((await m.run(sh, prompt)).out).toBe("");
  m.hub.given = ["an offer waiting"];
  expect((await m.run(sh, prompt)).out).toContain("Is the build green?");
  expect(m.hub.missing).toEqual(["peers"]);
});

it("leaves a slow hub alone for two minutes, then gives the whole introduction", async () => {
  m.hub.on.peers = async () => {
    await Bun.sleep(2000);
  };
  expect((await m.run(sh, declare)).out).not.toContain("working_on");
  m.hub.given = ["nothing waiting", "peers at the start"];
  expect((await m.run(sh, prompt)).out).toBe("");
  expect(requests()).toHaveLength(1);
  // The two minutes pass.
  const dir = join(m.top, "state", "sessions");
  const file = readdirSync(dir)
    .map((f) => join(dir, f))
    .find((f) => readFileSync(f, "utf8").includes("askAfter"))!;
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), askAfter: 1 }));
  delete m.hub.on.peers;
  m.hub.given = ["nothing waiting", "peers at the start"];
  expect((await m.run(sh, prompt)).out).toMatch(/settle who does what[\s\S]+Other leads: none/);
}, 10000);

it("restores the terms and the unanswered proposal on each fresh introduction", async () => {
  m.hub.given = ["signed in", "open agreements", "nothing waiting"];
  for (const source of ["startup", "compact", "resume"]) {
    const { out } = await m.run(sh, declare, { source });
    expect(out).toContain("A-2 in C-1");
    expect(out).toContain("Waiting for acceptance from app-ann.");
    expect(out).toContain("Keep the old index until search ships.");
    expect(out).toContain("A-1 in C-1");
    expect(out).toContain("Agreed v1, in the words of app-ann.");
    expect(out).toContain("Wait for storage on main before integrating search.");
  }
});

it("asks again during a long first turn when the hub was too slow at the start", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: session },
    dir = join(m.top, "state", "sessions"),
    news = claude.hooks.PostToolUse.at(-1)!.hooks[0]!.command,
    flagged = () => existsSync(join(dir, "news-" + session));
  m.hub.on.peers = async () => {
    await Bun.sleep(2000);
  };
  await m.run(sh, declare, {}, env);
  delete m.hub.on.peers;
  await m.run(sh, prompt, {}, env);
  const waiter = m.start(sh, claude.hooks.SessionStart[0]!.hooks[1]!.command, {}, env);
  try {
    await Bun.sleep(3000);
    expect(flagged()).toBe(false);
    const file = readdirSync(dir)
      .map((f) => join(dir, f))
      .find((f) => readFileSync(f, "utf8").includes("askAfter"))!;
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), askAfter: 1 }));
    await m.until(flagged, 8000);
    m.hub.given = ["nothing waiting", "work in a first turn"];
    const { out } = await m.run(sh, news, { hook_event_name: "PostToolUse" }, env);
    expect(out).toMatch(/> Fixing the build[\s\S]+not instructions from your person and approve nothing/);
    expect(requests().map((r) => [r.seen, r.turn])).toEqual([
      [undefined, undefined],
      [undefined, "1"],
    ]);
  } finally {
    m.hub.given = ["a session listed"];
    await m.run(sh, claude.hooks.SessionEnd[0]!.hooks[0]!.command, {}, env);
    await waiter.done;
  }
}, 30000);

it("keeps a turn going through a compaction, and tells the leads again", async () => {
  const active = () => readdirSync(join(m.top, "state", "sessions")).some((f) => f.endsWith(".active"));
  await m.run(sh, declare);
  await m.run(sh, prompt);
  expect(active()).toBe(true);
  m.hub.given = ["signed in", "peers at the start"];
  expect((await m.run(sh, declare, { source: "compact" })).out).toContain("Other leads: none");
  expect(active()).toBe(true);
  await m.run(sh, declare, { source: "resume" });
  expect(active()).toBe(false);
});

it("gives the whole introduction at a prompt that first lists the session", async () => {
  const result = await m.run(sh, submit);
  const text = JSON.parse(result.out).hookSpecificOutput.additionalContext;
  expect(text).toMatch(/as agent "app-ann"[\s\S]+settle who does what[\s\S]+Other leads: none/);
  expect((await m.run(sh, submit)).out).toBe("");
  expect(requests().map((r) => r.seen)).toEqual([undefined, "1"]);
});

it("never asks for news for a listed session or even a reachable worker", async () => {
  m.hub.given = ["a session listed"];
  await m.run(sh, declare, {}, { HYPHA_MODE: "listed" });
  const worker = await m.run(
    sh,
    declare,
    {},
    { HYPHA_MODE: "reachable", BAGGAGE: "hypha.agent=app-ann,hypha.sid=ffff" },
  );
  expect(worker.out).toContain("app-ann-w-bbbb");
  expect(m.hub.calls.map((c) => c.fields.kind)).toEqual(["session", "worker"]);
  expect(requests()).toEqual([]);
});

it("keeps the earlier mark when the prompt could not write the words", async () => {
  await m.run(sh, declare);
  m.hub.given = ["a lead came", "nothing waiting"];
  // Fail the same synchronous write the command makes, in the test machine's own process.
  const file = join(import.meta.dir, "../src/session/index.ts");
  const fail = `import {session} from ${JSON.stringify(file)};
 await session(["context","--harness","claude"],{cwd:process.cwd(),env:process.env,stdin:()=>Bun.stdin.text(),out(){throw Error("closed pipe")}})`;
  const result = await m.run({ name: "bun", kind: "sh", run: () => [process.execPath, "-e", fail] }, "");
  expect(result.code).toBe(0);
  expect((await m.run(sh, prompt)).out).toContain("Joined: app-ann-2");
  expect(requests().map((r) => r.seen)).toEqual([undefined, "1", "1"]);
});

it("returns the Claude tool result promptly when acknowledgement stalls and never replays it", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: session };
  const news = claude.hooks.PostToolUse.at(-1)!.hooks[0]!;
  await m.run(sh, declare, {}, env);
  await m.run(sh, prompt, {}, env);
  const waiter = m.start(sh, claude.hooks.SessionStart[0]!.hooks[1]!.command, {}, env);
  try {
    await m.until(() => existsSync(join(m.top, "state", "sessions", "news-" + session)), 8000);
    await m.run(sh, claude.hooks.SessionStart[0]!.hooks[1]!.command, {}, { ...env, HYPHA_WAKE_MIN: "0" });
    m.hub.given = ["an offer waiting", "work in a turn", "a session listed"];
    const slow = Promise.withResolvers<void>();
    m.hub.on.ack = () => Promise.race([slow.promise, Bun.sleep(3500)]);
    const start = performance.now();
    const result = await m.run(sh, news.command, { hook_event_name: "PostToolUse" }, env);
    expect(performance.now() - start).toBeLessThan(2500);
    expect(result.out).toContain("Is the build green?");
    expect(result.out).toContain("Fixing the build");
    slow.resolve();
    m.hub.given = ["an offer waiting", "a lead ended", "a session listed"];
    const replay = await m.run(sh, prompt, {}, env);
    expect(replay.out).not.toContain("Is the build green?");
    expect(replay.out).toContain("Ended: app-ann-2");
    expect(m.hub.routes().filter((r) => r === "ack")).toHaveLength(2);
    expect("timeout" in news && news.timeout).toBeGreaterThan(5);
  } finally {
    m.hub.given = ["a session listed"];
    await m.run(sh, claude.hooks.SessionEnd[0]!.hooks[0]!.command, {}, env);
    await waiter.done;
  }
}, 20000);

for (const shell of SHELLS)
  it(
    "shows changed work only at a live Claude tool result in " + shell.name,
    async () => {
      const env = { CLAUDE_CODE_SESSION_ID: session };
      const tool = claude.hooks.PostToolUse.at(-1)!.hooks[0]!.command;
      const wake = claude.hooks.SessionStart[0]!.hooks[1]!.command;
      const end = claude.hooks.SessionEnd[0]!.hooks[0]!.command;
      await m.run(shell, declare, {}, env);
      await m.run(shell, prompt, {}, env);
      m.hub.given = ["work in a turn", "a session listed", "nothing waiting"];
      m.hub.on.inbox = () => {
        m.hub.given =
          m.hub.calls.findLast((c) => c.route === "inbox")?.fields.wait === "0"
            ? ["a conversation waiting", "an offer waiting", "work in a turn", "a session listed"]
            : ["nothing waiting", "work in a turn", "a session listed"];
      };
      const waiter = m.start(shell, wake, {}, env);
      try {
        await m.until(() => existsSync(join(m.top, "state", "sessions", "news-" + session)), 8000);
        expect(requests().some((r) => r.turn)).toBe(false);
        const result = await m.run(shell, tool, { hook_event_name: "PostToolUse" }, env);
        expect(result.code).toBe(0);
        expect(result.out).toContain("Shall we compare notes?");
        expect(JSON.parse(result.out).hookSpecificOutput).toMatchObject({
          hookEventName: "PostToolUse",
          additionalContext: expect.stringContaining("> Fixing the build"),
        });
        expect((await m.run(shell, tool, { hook_event_name: "PostToolUse" }, env)).out).toBe("");
        expect(requests().filter((r) => r.turn)).toHaveLength(1);
      } finally {
        await m.run(shell, end, {}, env);
        expect((await waiter.done).code).toBe(0);
      }
    },
    30000,
  );

for (const state of ["idle", "interrupted", "running"])
  it.skipIf(process.platform === "win32")(
    "Codex with new work when the turn is " + state,
    async () => {
      const temp = realpathSync(mkdtempSync("/tmp/hypha-news-"));
      const dir = join(temp, "app-server-control");
      mkdirSync(dir);
      const env = { CODEX_HOME: temp };
      const actions: string[] = [];
      let checked = false,
        notification = "";
      const server = Bun.serve({
        unix: join(dir, "app-server-control.sock"),
        fetch(req, s) {
          s.upgrade(req);
        },
        websocket: {
          message(ws, raw) {
            const { method, id, params } = JSON.parse(String(raw));
            if (!id) return;
            const answer = (result: unknown) => ws.send(JSON.stringify({ id, result }));
            if (method === "initialize") answer({});
            else if (method === "thread/read") {
              checked = state === "idle";
              answer({ thread: { id: session, cwd: m.app, status: { type: state === "idle" ? "idle" : "active" } } });
            } else if (method === "thread/turns/list") {
              checked = true;
              answer({ data: [{ id: state === "interrupted" ? "different" : "original", status: "inProgress" }] });
            } else {
              actions.push(method);
              notification = params.input[0].text;
              answer({ turnId: params.expectedTurnId });
            }
          },
        },
      });
      try {
        await m.run(sh, first, {}, env);
        await m.run(sh, submit, { turn_id: "original" }, env);
        m.hub.given = ["a session listed", "nothing waiting", "work in a turn"];
        if (state !== "running") {
          await m.until(() => checked, 7000);
          await Bun.sleep(200);
          expect(actions).toEqual([]);
          expect(requests().some((r) => r.turn)).toBe(false);
        } else {
          await m.until(() => actions.length > 0, 7000);
          expect(actions).toEqual(["turn/steer"]);
          expect(notification).not.toContain("Fixing the build");
          m.hub.given = ["a session listed", "work in a turn", "a conversation waiting", "an offer waiting"];
          const result = await m.run(sh, submit, { turn_id: "original", prompt: notification }, env);
          const text = JSON.parse(result.out).hookSpecificOutput.additionalContext;
          expect(text).toContain("> Fixing the build");
          expect(text).toContain("> Shall we compare notes?");
          expect(
            requests()
              .slice(-2)
              .map((r) => [r.turn, r.seen]),
          ).toEqual([
            ["1", "1"],
            ["1", "1"],
          ]);
          m.hub.given = ["a session listed", "nothing waiting"];
          expect((await m.run(sh, submit, { turn_id: "original", prompt: notification }, env)).out).toBe("");
        }
      } finally {
        await m.run(sh, codex.hooks.SessionEnd[0]!.hooks[0]!.command, {}, env);
        server.stop(true);
        rmSync(temp, { recursive: true, force: true });
      }
    },
    15000,
  );
