// Run the shipped lines against a changing inbox. Unlike a single recorded exchange,
// the next poll can see an old item and a new one together, before an ack arrives.
import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { session as run } from "../src/session";
import { BELL, PEERS_SEEN, GIVEN_NAME, TO_ACK, HOOK, HOOK_EXCHANGES } from "@hypha/protocol";
import { machine, SHELLS } from "./standin";
import claude from "../../plugin/hooks/hooks.json";
import codex from "../../codex/hooks/hooks.json";

const session = "0a1b2c3d-1111-2222-3333-444455556666";
let m: ReturnType<typeof machine>, inbox: ReturnType<typeof mailbox>;
function mailbox() {
  const calls: Record<string, string>[] = [];
  const asked: Record<string, string>[] = [],
    permissions: Record<string, string>[] = [];
  const box = { peers: 404, news: "", reply: (fields: Record<string, string>) => "deny", bell: false };
  const read: string[] = [];
  const pending = new Map<string, string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    websocket: {
      message() {},
      open(ws) {
        ws.subscribe("ring");
      },
    },
    async fetch(req, s) {
      const path = new URL(req.url).pathname;
      if (path === BELL.path && box.bell && s.upgrade(req)) return;
      if (path === HOOK.inbox.path) {
        if (!pending.size) return new Response(null, { status: 204 });
        return new Response([...pending.values()].join("\n\n"), {
          headers: { [TO_ACK]: [...pending.keys()].join(",") },
        });
      }
      const fields = Object.fromEntries(new URLSearchParams(await req.text()));
      if (path === HOOK.asks.path) {
        asked.push(fields);
        return new Response("ok");
      }
      if (path === HOOK.permission.path) {
        permissions.push(fields);
        return new Response(fields.end ? "ok" : fields.id + " " + box.reply(fields));
      }
      if (path === HOOK.ack.path) {
        read.push(fields.ids!);
        for (const id of fields.ids!.split(",")) pending.delete(id);
        return new Response("ok");
      }
      if (path === HOOK.declare.path) {
        calls.push(fields);
        const answer = HOOK_EXCHANGES.find((x) => x.route === "declare" && x.given === "signed in")!;
        return new Response(answer.body, { headers: { [GIVEN_NAME]: answer.headers![GIVEN_NAME]! } });
      }
      if (path === HOOK.peers.path && box.news) return new Response(box.news, { headers: { [PEERS_SEEN]: "mark" } });
      return new Response("later", { status: path === HOOK.peers.path ? box.peers : 404 });
    },
  });
  writeFileSync(join(m.top, "home", "url"), server.url.origin);
  return Object.assign(box, {
    calls,
    asked,
    permissions,
    ring: () => server.publish("ring", BELL.ring),
    read,
    pending,
    stop: () => server.stop(true),
  });
}
beforeEach(() => {
  m = machine(session);
  inbox = mailbox();
});
afterEach(async () => {
  inbox.stop();
  await m.gone();
});
const shell = SHELLS[0]!;
const declare = claude.hooks.SessionStart[0]!.hooks[0]!.command;
const prompt = claude.hooks.UserPromptSubmit[0]!.hooks[0]!.command;
const wake = claude.hooks.SessionStart[0]!.hooks[1]!.command;
const rearm = claude.hooks.PreToolUse[0]!.hooks[0]!.command;
const stop = "Stop work on T-1 now and report what you have with complete. The reason given:\n> Enough.";
const message = (n: number) =>
  `bob wrote to you in T-1. Answer with the message tool (to: "bob", task_id: "T-1"):\n> Question ${n}`;

it("gives Claude Code the choices and words its person sent back, only for a complete answer", async () => {
  await m.run(shell, declare);
  const tool_input = {
    questions: [
      { question: "Which fruit?", options: [{ label: "Pear" }, { label: "Apple" }] },
      {
        question: "Which colors?",
        options: [{ label: "Red", description: "Choose Red" }, { label: "Green" }],
        multiSelect: true,
      },
      { question: "What else?" },
    ],
  };
  const before = { HYPHA_HOME: process.env.HYPHA_HOME, HYPHA_STATE: process.env.HYPHA_STATE };
  process.env.HYPHA_HOME = join(m.top, "home");
  process.env.HYPHA_STATE = join(m.top, "state");
  const ask = async (reply: string) => {
    let out = "";
    inbox.reply = () => reply;
    jest.useFakeTimers();
    const result = run(["permission", "--harness", "claude"], {
      cwd: m.app,
      env: {},
      out: (text) => (out += text),
      stdin: async () =>
        JSON.stringify({
          session_id: session,
          cwd: m.app,
          hook_event_name: "PermissionRequest",
          tool_name: "AskUserQuestion",
          tool_input,
        }),
    });
    // Let the hook read its input and start waiting before moving the clock.
    await Promise.resolve();
    await Promise.resolve();
    jest.advanceTimersByTime(20_000);
    jest.useRealTimers();
    await result;
    return out;
  };
  try {
    inbox.bell = true;
    const result = ask("wait again");
    await m.until(() => inbox.permissions.length === 1, 3000);
    inbox.reply = () => 'answers [[0],[0,1],"A note"]';
    inbox.ring();
    expect(JSON.parse(await result).hookSpecificOutput.decision).toEqual({
      behavior: "allow",
      updatedInput: {
        ...tool_input,
        answers: { "Which fruit?": "Pear", "Which colors?": "Red, Green", "What else?": "A note" },
      },
    });
    const [first, again, end] = inbox.permissions;
    expect(first!.wait).toBe("0");
    expect(JSON.parse(first!.question!).questions[1]).toMatchObject({ choices: ["Red", "Green"], several: true });
    expect(again!.question).toBe(first!.question);
    expect(end).toMatchObject({ question: first!.question, end: "answers" });
    inbox.bell = false;
    expect(await ask('answers [[2],[1],"A note"]')).toBe("");
    expect(inbox.permissions.at(-1)!.end).toBe("gone");
  } finally {
    jest.useRealTimers();
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});

it("sends the closing question and clears it once, even without a local server", async () => {
  const env = { CODEX_HOME: join(m.top, "absent") };
  const transcript_path = join(m.top, "turn.jsonl");
  writeFileSync(transcript_path, JSON.stringify({ type: "session_meta", payload: { source: "cli" } }));
  await m.run(shell, codex.hooks.SessionStart[0]!.hooks[0]!.command, { transcript_path }, env);
  const finish = (last_assistant_message: string) =>
    m.run(
      shell,
      codex.hooks.Stop[0]!.hooks[0]!.command,
      { hook_event_name: "Stop", last_assistant_message, transcript_path },
      env,
    );
  const quiet = "Earlier?\n\nSee https://example.org/path? and `why? here`.";
  await finish(quiet);
  expect(inbox.asked).toHaveLength(0);
  const words = "The check passed.\n\n**Ship it?** Or wait.\n\n- Ship\n- Wait";
  await finish("x".repeat(1200) + "\n\n" + words + "\n\n```\nexample\n```");
  await finish(quiet);
  await finish(quiet);
  expect(inbox.asked.map((a) => a.words)).toEqual([words, undefined]);

  // Claude Code's own check refused a call. Its person hears of it when the turn ends on it, and not when it went on.
  await m.run(shell, declare);
  const refused = async (prompt_id: string, last_assistant_message: string) => {
    const call = { tool_name: "Bash", tool_input: { command: "gh pr merge 7" }, reason: "[Merge Without Review]" };
    await m.run(shell, claude.hooks.PermissionDenied[0]!.hooks[0]!.command, {
      hook_event_name: "PermissionDenied",
      prompt_id,
      ...call,
    });
    return m.start(shell, claude.hooks.Stop[0]!.hooks[0]!.command, {
      hook_event_name: "Stop",
      prompt_id,
      last_assistant_message,
    });
  };
  const waiters = [await refused("p1", "Auto mode blocked the merge, so it is still open.")];
  await m.until(() => inbox.asked.length === 3);
  expect(inbox.asked[2]!.words).toMatch(/gh pr merge 7[^]*Merge Without Review[^]*in the session/);
  waiters.push(await refused("p2", "Merged it another way. All done."));
  await m.until(() => inbox.asked.length === 4);
  expect(inbox.asked[3]!.words).toBeUndefined();
  await m.run(shell, claude.hooks.SessionEnd[0]!.hooks[0]!.command);
  await Promise.all(waiters.map((w) => w.done));
}, 30_000);

it("keeps the parent after Claude installs its own baggage, through resume and opting out", async () => {
  const envFile = join(m.top, "exports");
  const parent = { BAGGAGE: "hypha.agent=parent,hypha.sid=9999", CLAUDE_ENV_FILE: envFile };
  await m.run(shell, declare, {}, parent);
  const own = { BAGGAGE: readFileSync(envFile, "utf8").split('"')[1]! };
  expect(own.BAGGAGE).toContain("hypha.sid=0a1b");
  await m.run(shell, prompt, {}, own);
  expect(inbox.calls).toHaveLength(1);
  await m.run(shell, declare, { source: "compact" }, own);
  await m.run(shell, claude.hooks.SessionEnd[0]!.hooks[0]!.command, {}, own);
  await m.run(shell, declare, { source: "resume" });
  const starts = inbox.calls.filter((x) => !x.ended);
  expect(starts).toHaveLength(3);
  for (const start of starts) expect(start).toMatchObject({ kind: "worker", lead: "parent", available: "0" });
  writeFileSync(join(m.top, "home", "projects"), "acme/app\toff\n");
  expect((await m.run(shell, prompt, {}, own)).out).toBe("");
  expect(inbox.calls.at(-1)).toMatchObject({ ended: "1", kind: "worker" });
});

it("takes nothing of one session from the environment of Codex's shared server, and lets it only limit a project", async () => {
  const line = codex.hooks.SessionStart[0]!.hooks[0]!.command;
  // What the terminal that started the server was launched with: another agent's marks, and a name.
  const other = { BAGGAGE: "hypha.agent=first,hypha.sid=1234", ROUTR_WORKER: "1", HYPHA_AGENT: "night-shift" };
  const server = ["app-server", "--remote-control", "--listen", "unix://", "--managed-daemon"],
    own = ["--no-daemon"];
  const launch = async (as: string[], env: Record<string, string>) => {
    const before = inbox.calls.length;
    // On Windows all that a session in the server starts inherits this, a Codex of its own included.
    const codexs = { CODEX_DAEMON_SHUTDOWN_SOCKET: "1", ...env };
    await m.run(shell, line, { session_id: "codex-" + crypto.randomUUID() }, codexs, as);
    // Each harness is gone by the next: that its session ended is said then.
    return inbox.calls.slice(before).filter((c) => !c.ended);
  };
  // A Codex that runs its own hooks: what its terminal says is its own.
  expect(await launch(own, other)).toMatchObject([{ kind: "worker", lead: "first", available: "0" }]);
  expect(await launch(own, { HYPHA_TASK_ID: "T-1" })).toEqual([]);
  const [lead] = await launch(server, { ...other, HYPHA_TASK_ID: "T-1" });
  expect(lead).toMatchObject({ kind: "session", available: "1" });
  expect(lead!.lead).toBeUndefined();
  expect(lead!.agent).toBeUndefined();

  // A mode there limits what the project allows, and never adds to it.
  expect(await launch(server, { HYPHA_MODE: "off" })).toEqual([]);
  writeFileSync(join(m.top, "home", "projects"), "acme/app\toff\n");
  expect(await launch(server, { HYPHA_MODE: "reachable" })).toEqual([]);
}, 90_000);

it("shows a batch once across a prompt, a waiter and a replay that adds another message", async () => {
  await m.run(shell, declare);
  inbox.pending.set("1", message(1));
  const waiter = m.start(shell, wake),
    response = await m.run(shell, prompt);
  await m.until(() => inbox.read.length > 0);
  inbox.pending.set("1", message(1));
  inbox.pending.set("2", message(2));
  const next = await m.run(shell, prompt);
  await m.run(shell, claude.hooks.SessionEnd[0]!.hooks[0]!.command);
  const all = response.out + next.out + (await waiter.done).err;
  for (const n of [1, 2]) expect(all.split(message(n))).toHaveLength(2);
}, 30000);

it("wakes one of two waiters with a message, and passes a stop on during a turn at once", async () => {
  const env = { CLAUDE_CODE_SESSION_ID: session };
  await m.run(shell, declare, {}, env);
  const waiters = [m.start(shell, wake, {}, env), m.start(shell, wake, {}, env)];
  await Promise.race(waiters.map((w) => w.done)); // the later one has taken the earlier one's place
  inbox.pending.set("1", message(1));
  const two = await Promise.all(waiters.map((w) => w.done));
  expect(two.map((x) => x.code).sort()).toEqual([0, 2]);
  expect(two.map((x) => x.err).join("")).toContain(message(1));
  inbox.pending.set("4", stop);
  const started = Date.now();
  expect((await m.run(shell, rearm, {}, env)).err).toContain(stop);
  expect(Date.now() - started).toBeLessThan(15_000); // other messages are gathered for longer than this
  expect(inbox.read).toEqual(["1", "4"]);
}, 40000);

it.skipIf(process.platform === "win32")(
  "steers a busy Codex thread, waits through a refusal and starts a turn only when idle",
  async () => {
    // Keep the Unix socket below the system limit even with a long temporary folder.
    const temp = realpathSync(mkdtempSync("/tmp/hypha-codex-"));
    const env = { CODEX_HOME: temp };
    const dir = join(env.CODEX_HOME, "app-server-control");
    mkdirSync(dir, { recursive: true });
    const unix = join(dir, "app-server-control.sock");
    const actions: string[] = [],
      params: Record<string, unknown>[] = [];
    let idle = false;
    const server = Bun.serve({
      unix,
      fetch(req, s) {
        s.upgrade(req);
      },
      websocket: {
        message(ws, raw) {
          const call = JSON.parse(String(raw));
          const { method, id } = call;
          if (!id) return;
          const answer = (result: unknown) => ws.send(JSON.stringify({ id, result }));
          if (method === "initialize") answer({});
          else if (method === "thread/read")
            answer({ thread: { id: session, cwd: m.app, status: { type: idle ? "idle" : "active" } } });
          else if (method === "thread/turns/list") answer({ data: [{ id: "running", status: "inProgress" }] });
          else {
            actions.push(method);
            params.push(call.params);
            if (actions.length === 1)
              ws.send(JSON.stringify({ id, error: { data: { activeTurnNotSteerable: { turnKind: "review" } } } }));
            else answer(idle ? { turn: { id: "next" } } : { turnId: "running" });
          }
        },
      },
    });
    const hooks = codex.hooks;
    try {
      await m.run(shell, hooks.SessionStart[0]!.hooks[0]!.command, {}, env);
      inbox.pending.set("1", message(1));
      expect(hooks.SessionStart[0]!.hooks).toHaveLength(1);
      await m.until(() => actions.length === 1, 5000);
      expect(inbox.read).toEqual([]);
      const show = async (n: number, words: string) => {
        await m.until(() => actions.length >= n, 26000);
        expect(inbox.read.length).toBe(n - 2);
        const result = await m.run(shell, hooks.UserPromptSubmit[0]!.hooks[0]!.command, {}, env);
        expect(JSON.parse(result.out).hookSpecificOutput.additionalContext).toContain(words);
      };
      await show(2, message(1));
      inbox.pending.set("3", stop);
      await show(3, stop);
      idle = true;
      inbox.pending.set("4", stop);
      await show(4, stop);
      expect(actions).toEqual(["turn/steer", "turn/steer", "turn/steer", "turn/start"]);
      for (const p of params.slice(0, 3)) expect(p).toMatchObject({ threadId: session, expectedTurnId: "running" });
      expect(JSON.stringify(params)).not.toContain("Question");
      expect(inbox.read).toEqual(["1", "3", "4"]);
    } finally {
      server.stop(true);
      rmSync(temp, { recursive: true, force: true });
    }
  },
  50000,
);
it.skipIf(process.platform === "win32")("answers only the Codex approval still open at the terminal", async () => {
  const temp = mkdtempSync("/tmp/hypha-ask-");
  const dir = join(temp, "app-server-control");
  mkdirSync(dir);
  const replies: unknown[] = [];
  let resolve = () => {};
  const server = Bun.serve({
    unix: join(dir, "app-server-control.sock"),
    fetch(req, s) {
      s.upgrade(req);
    },
    websocket: {
      message(ws, raw) {
        const { id, method, result } = JSON.parse(String(raw));
        const send = (msg: unknown) => ws.send(JSON.stringify(msg));
        const thread = { id: session, cwd: m.app, status: { type: "active" } };
        if (!method) replies.push({ id, result });
        else if (method === "initialize") send({ id, result: {} });
        else if (method === "thread/read") send({ id, result: { thread } });
        else if (method === "thread/turns/list") send({ id, result: { data: [{ id: "turn", status: "inProgress" }] } });
        else if (method === "thread/resume") {
          send({ id, result: { thread } });
          resolve = () => {
            send({ method: "serverRequest/resolved", params: { threadId: session, requestId: 1 } });
          };
          for (const n of [0, 1, 2])
            send({
              method: "item/commandExecution/requestApproval",
              id: n,
              params: {
                threadId: session,
                turnId: "turn",
                itemId: "item" + n,
                startedAtMs: Date.now() - 21000,
                cwd: m.app,
                command: "echo " + n,
                kind: n === 2 ? "writeStdin" : "command",
              },
            });
          send({
            method: "mcpServer/elicitation/request",
            id: 3,
            params: {
              threadId: session,
              turnId: "turn",
              serverName: "trial",
              mode: "form",
              message: "Allow it?",
              requestedSchema: { type: "object", properties: {} },
              _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "paint", tool_params: { colour: "red" } },
            },
          });
        }
      },
    },
  });
  const env = { CODEX_HOME: temp };
  try {
    inbox.bell = true;
    inbox.reply = (fields) => {
      const { input, tool, here } = JSON.parse(fields.question!);
      if (input.command === "echo 1") resolve();
      else if (!here) return tool === "trial.paint" ? "deny" : "allow";
      return "wait again";
    };
    await m.run(shell, codex.hooks.SessionStart[0]!.hooks[0]!.command, {}, env);
    await m.run(shell, codex.hooks.UserPromptSubmit[0]!.hooks[0]!.command, { turn_id: "turn" }, env);
    await m.until(() => inbox.permissions.filter((p) => p.end).length >= 3 && replies.length > 1, 30_000);
    expect(replies).toEqual([
      { id: 0, result: { decision: "accept" } },
      { id: 3, result: { action: "decline", content: null, _meta: null } },
    ]);
    expect(inbox.permissions.flatMap((p) => (p.end ? [p.end] : [])).sort()).toEqual(["allow", "computer", "deny"]);
    // The one that only the terminal can answer is announced all the same.
    expect(inbox.permissions.filter((p) => !p.end)).toHaveLength(4);
  } finally {
    await m.run(shell, codex.hooks.SessionEnd[0]!.hooks[0]!.command, {}, env);
    server.stop(true);
    rmSync(temp, { recursive: true, force: true });
  }
});
