import { afterAll, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { name } from "../session";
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
let deny = false;
const hub = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.headers.get("authorization") !== "Bearer W.fixture") return new Response(null, { status: 401 });
    const url = new URL(req.url),
      path = url.pathname;
    calls.push({
      path,
      form: Object.fromEntries(req.method === "POST" ? new URLSearchParams(await req.text()) : url.searchParams),
    });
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
      action.replace("join:", ""),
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
  deny = false;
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
