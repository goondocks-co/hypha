import { afterAll, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../.codex-plugin/plugin.json";
import { PROTOCOL_VERSION } from "../../protocol/src/index";
import { name, PROTOCOL } from "../session";
import { claim } from "../hook";

const root = mkdtempSync(join(tmpdir(), "hy-cx-")),
  cwd = join(root, "repo"),
  home = join(root, "hypha");
mkdirSync(cwd);
mkdirSync(home);
for (const args of [["init"], ["remote", "add", "origin", "git@example.org:team/app.git"]]) {
  if (!Bun.spawnSync(["git", ...args], { cwd }).success) throw Error("git fixture failed");
}
const input = { cwd, session_id: "abc-0123456789", hook_event_name: "SessionStart" };
const agent = name("team/app", input.session_id);
const calls: { path: string; form: Record<string, string> }[] = [];
const said: (string | null)[][] = []; // what each call said of its caller: the protocol, and what it is
let deny = false,
  refusal: { status: number; text: string } | null = null;
const hub = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url),
      path = url.pathname;
    if (path === "/health") return Response.json({ ok: true });
    if (req.headers.get("authorization") !== "Bearer W.fixture")
      return new Response("This sign-in is not valid here. Sign in again.", { status: 401 });
    calls.push({
      path,
      form: Object.fromEntries(req.method === "POST" ? new URLSearchParams(await req.text()) : url.searchParams),
    });
    said.push([req.headers.get("hypha-protocol"), req.headers.get("user-agent")]);
    if (refusal) return new Response(refusal.text, { status: refusal.status });
    if (path === "/hook/whoami") return new Response("pat@laptop");
    if (path === "/hook/inbox") return new Response("> External text", { headers: { "x-hypha-ack": "11,14" } });
    if (path === "/hook/renew") return new Response(null, { status: calls.length === 1 ? 503 : 400 });
    return new Response(null, { status: deny ? 403 : 200 });
  },
});
const env = {
  ...process.env,
  HOME: root,
  HYPHA_HOME: home,
  CODEX_HOME: root,
  HYPHA_MODE: "",
  HYPHA_AGENT: "",
  HYPHA_TASK_ID: "",
  HYPHA_KEEP_S: "1",
};
const run = async (action: string, data = {}, overrides = {}) => {
  const p = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      join(import.meta.dir, "..", action.startsWith("join:") ? "session.ts" : "hook.ts"),
      ...action.replace("join:", "").split(":"),
    ],
    {
      cwd,
      env: { ...env, ...overrides },
      stdin: new Blob([JSON.stringify({ ...input, ...data })]),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const out = await new Response(p.stdout).text();
  expect(await p.exited).toBe(0);
  return out;
};
beforeEach(() => {
  rmSync(join(home, "codex"), { recursive: true, force: true });
  writeFileSync(join(home, "url"), hub.url.origin);
  writeFileSync(join(home, "token"), "W.fixture");
  calls.length = 0;
  said.length = 0;
  deny = false;
  refusal = null;
});
afterAll(() => {
  hub.stop(true);
  rmSync(root, { recursive: true, force: true });
});

it("requires opt-in and skips host tasks, subagents and off projects", async () => {
  await run("declare");
  await run("join:reachable");
  await run("declare", { agent_id: "helper" });
  await run("declare", {}, { HYPHA_TASK_ID: "T-7" });
  await run("join:off");
  await run("declare");
  expect(calls).toEqual([]);
});
it("lists without fetching and separates simultaneous threads", async () => {
  await run("join:listed");
  await run("declare");
  await run("context");
  await run("wake");
  expect(calls).toHaveLength(1);
  expect(calls[0]?.form).toMatchObject({ agent, kind: "session", available: "0", project: "team/app" });
  await run("declare", { session_id: "other-thread" });
  expect(calls[1]?.form.agent).not.toBe(agent);
  await run("end");
  expect(calls.at(-1)?.form).toMatchObject({ agent, available: "0", ended: "1", project: "team/app" });
});
it("binds delivery to successful registration and acknowledges only the delivered ids", async () => {
  await run("join:reachable");
  deny = true;
  await run("declare");
  await run("context");
  expect(calls).toHaveLength(1);
  deny = false;
  expect(await run("declare")).toContain(agent);
  expect(calls[1]?.form.available).toBe("1");
  const text = JSON.parse(await run("context")).hookSpecificOutput.additionalContext;
  expect(text).toContain("> External text");
  expect(calls.at(-1)).toEqual({ path: "/hook/ack", form: { agent, ids: "11,14" } });
  await run("end");
  expect(calls.at(-1)?.form).toMatchObject({ agent, available: "0", ended: "1", project: "team/app" });
  calls.length = 0;
  await run("context");
  expect(calls).toHaveLength(0);
});
// The plugin is installed as its own folder, so it cannot read the number from the protocol package. This is
// what keeps its copy from drifting.
it("speaks the protocol the hub does", () => {
  expect(PROTOCOL).toBe(PROTOCOL_VERSION);
});
it("says which protocol it speaks and what it is on every call", async () => {
  await run("join:reachable");
  await run("declare");
  await run("context");
  await run("keep", held);
  await run("end");
  expect([...new Set(calls.map((c) => c.path))].sort()).toEqual(
    ["/hook/ack", "/hook/declare", "/hook/inbox", "/hook/renew"].sort(),
  );
  expect(said).toEqual(Array(calls.length).fill([String(PROTOCOL_VERSION), `hypha-plugin-codex/${manifest.version}`]));
});
it("passes on what the hub said when it refuses, and what to do where that is known", async () => {
  await run("join:reachable");
  const update =
    "This hub speaks protocol 2; the caller speaks 1. Update it. Run `codex plugin marketplace upgrade hypha`, then `codex plugin add hypha@hypha`, and start a new session.";
  refusal = { status: 426, text: update };
  expect(await run("declare")).toBe(`Hypha would not list this session. Tell the person what it said: ${update}\n`);
  refusal = { status: 400, text: "An agent's name is 2 to 40 lower-case letters.\nChoose another." };
  expect(await run("declare")).toContain(
    "what it said: An agent's name is 2 to 40 lower-case letters. Choose another.",
  );
  refusal = { status: 401, text: "This sign-in is not valid here. Sign in again." };
  expect(await run("declare")).toContain("Sign in again. Run hypha-host link");
  refusal = { status: 403, text: "The name x belongs to someone else's agent." };
  expect(await run("declare")).toContain("someone else's agent. Another name can be set with HYPHA_AGENT.");
  refusal = { status: 503, text: "<html>upstream error</html>" };
  expect(await run("declare")).toBe("Hypha answered with an error (503), so it did not list this session.\n");
  // Once listed, a refusal of the inbox is said with the prompt it came on. A hub that is down is not.
  refusal = null;
  await run("declare");
  refusal = { status: 426, text: update };
  const shown = JSON.parse(await run("context")).hookSpecificOutput.additionalContext;
  expect(shown).toContain("Hypha would not give this session what arrived for it");
  expect(shown).toContain(update);
  refusal = { status: 503, text: "down" };
  expect(await run("context")).toBe("");
});
it("says in a line each what has to be right for a session to be in Hypha, and never the sign-in", async () => {
  const lines = async (overrides = {}, thread = "") =>
    (await run("join:status" + (thread ? ":" + thread : ""), {}, overrides)).trim().split("\n");
  const first = await lines();
  expect(first[0]).toStartWith("Tools: ");
  expect(first[0]).toContain(`bun ${Bun.version}`);
  expect(first.slice(1)).toEqual([
    `Hub: ${hub.url.origin} (answers)`,
    "Sign-in: accepted (it is the one labelled pat@laptop)",
    "Project: team/app",
    "Mode: off, so nothing is shared. The Hypha skill joins this project.",
    "Name: codex-app-<the last ten characters of the thread's id>",
    "Idle wake: Codex's local server is not there, so what arrives is shown with the next prompt",
    `Plugin: ${manifest.version}, protocol ${PROTOCOL_VERSION}`,
  ]);
  expect(calls).toEqual([{ path: "/hook/whoami", form: {} }]); // nothing about the project, and nothing listed
  await run("join:reachable");
  const joined = await lines({ HYPHA_MODE: "listed" }, input.session_id);
  expect(joined[4]).toBe("Mode: listed (from HYPHA_MODE, for this session; the project's choice is: reachable)");
  expect(joined[5]).toBe(`Name: ${agent}`);
  writeFileSync(join(home, "token"), "W.taken-back");
  const out = await lines();
  expect(out[2]).toBe(
    "Sign-in: refused. The hub said: This sign-in is not valid here. Sign in again. Run hypha-host link with your hub URL.",
  );
  expect(out.join("\n")).not.toContain("W.taken-back");
  writeFileSync(join(home, "token"), "W.fixture");
  refusal = { status: 426, text: "This hub speaks protocol 2; the caller speaks 1. Update it." };
  expect((await lines())[2]).toContain("refused. The hub said: This hub speaks protocol 2");
  refusal = null;
  writeFileSync(join(home, "url"), "http://127.0.0.1:9");
  expect((await lines()).slice(1, 3)).toEqual([
    "Hub: http://127.0.0.1:9 (does not answer: check the address and the network)",
    "Sign-in: not checked, because the hub did not answer.",
  ]);
});
const held = {
  ...input,
  tool_name: "mcp__hypha__claim",
  tool_input: { agent, task_id: "T-9" },
  tool_response: { content: [{ type: "text", text: '{"ok":true,"epoch":8}' }] },
};
it("ignores unrelated tools, agents, failed claims and nested text", () => {
  for (const change of [
    { tool_name: "mcp__other__claim" },
    { tool_input: { agent: "other", task_id: "T-9" } },
    { tool_response: { ...held.tool_response, isError: true } },
    { tool_response: { content: [{ type: "text", text: '{"ok":false,"other":{"ok":true,"epoch":42}}' }] } },
  ]) {
    expect(claim({ ...held, ...change }, agent)).toBeUndefined();
  }
});
it("renews the exact claim, retries transient errors and stops on refusal", async () => {
  await run("join:reachable");
  await run("declare");
  calls.length = 0;
  await run("keep", held);
  expect(calls).toEqual(Array(2).fill({ path: "/hook/renew", form: { agent, task: "T-9", epoch: "8" } }));
});
it.skipIf(process.platform === "win32")(
  "wakes only the same idle thread and never acknowledges a wake request",
  async () => {
    const dir = join(root, "app-server-control");
    mkdirSync(dir);
    let status = "active",
      reads = 0;
    const turns: any[] = [];
    const server = Bun.serve({
      unix: join(dir, "app-server-control.sock"),
      fetch(req, s) {
        if (!s.upgrade(req)) return new Response(null, { status: 400 });
      },
      websocket: {
        message(ws, data) {
          const { id, method, params } = JSON.parse(String(data));
          if (method === "initialized") return;
          if (method === "thread/read") {
            reads++;
            expect(params.threadId).toBe(input.session_id);
          }
          if (method === "turn/start") turns.push(params);
          ws.send(
            JSON.stringify({
              id,
              result: { thread: { id: input.session_id, cwd, status: { type: status } }, turn: { id: "turn" } },
            }),
          );
        },
      },
    });
    try {
      await run("join:reachable");
      await run("declare");
      const waiting = run("wake", {}, { HYPHA_WAKE_MIN: "0.15" });
      for (let i = 0; i < 100 && !reads; i++) await Bun.sleep(20);
      expect(reads).toBe(1);
      await Bun.sleep(100);
      expect(turns).toHaveLength(0);
      status = "idle";
      await waiting;
      await run("wake", {}, { HYPHA_WAKE_MIN: "0.05" });
      expect(turns).toHaveLength(1);
      expect(turns[0].threadId).toBe(input.session_id);
      expect(JSON.stringify(turns)).not.toContain("External text");
      expect(calls.some((c) => c.path === "/hook/ack")).toBe(false);
    } finally {
      server.stop(true);
    }
  },
);
