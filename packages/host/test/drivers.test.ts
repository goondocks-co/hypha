import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claude } from "../src/drivers/claude";
import { codex } from "../src/drivers/codex";
import { pi } from "../src/drivers/pi";
import type { Setup, Turn } from "../src/drivers";
import { lead } from "../src/lead";
import { SH } from "./shell";

const setup = (): Setup => ({
  cwd: "/work/copy",
  dir: mkdtempSync(join(tmpdir(), "hypha-driver-")),
  instructions: 'Lead this task. Say "done" when done.',
  hub: { url: "https://hub.example.test/mcp", tokenEnv: "HYPHA_TASK_TOKEN" },
});
const feed = (d: typeof claude, lines: unknown[]) => {
  const t: Turn = { text: "" };
  const steps = lines.flatMap((l) => d.read(JSON.stringify(l), t));
  return { t, steps };
};

describe("Claude Code", () => {
  it("is started with its instructions, Hypha's tools alone, and no token on the command line or on disk", () => {
    const s = setup();
    claude.prepare(s);
    const cmd = claude.turn(s, "Do the thing");
    expect(cmd.slice(0, 3)).toEqual(["claude", "-p", "Do the thing"]);
    expect(cmd).toContain("--strict-mcp-config");
    expect(cmd).not.toContain("--resume");
    expect(cmd).not.toContain("--chrome");
    expect(claude.turn({ ...s, browser: true }, "Do the thing")).toContain("--chrome");
    expect(readFileSync(cmd[cmd.indexOf("--append-system-prompt-file") + 1]!, "utf8")).toContain("Lead this task");
    const mcp = JSON.parse(readFileSync(cmd[cmd.indexOf("--mcp-config") + 1]!, "utf8"));
    expect(mcp.mcpServers.hypha).toEqual({
      type: "http",
      url: "https://hub.example.test/mcp",
      headers: { Authorization: "Bearer ${HYPHA_TASK_TOKEN}" },
    });
    expect(claude.turn({ ...s, model: "some-model" }, "More", "abc").join(" ")).toContain(
      "--model some-model --resume abc",
    );
  });
  it("reads a turn: session, the answer, tokens and cost", () => {
    const { t, steps } = feed(claude, [
      { type: "system", subtype: "init", session_id: "s-1", mcp_servers: [{ name: "hypha", status: "connected" }] },
      {
        type: "assistant",
        session_id: "s-1",
        parent_tool_use_id: null,
        message: {
          content: [
            { type: "text", text: "Looking." },
            { type: "tool_use", name: "Bash", input: { command: "git status" } },
          ],
        },
      },
      {
        type: "assistant",
        session_id: "s-1",
        parent_tool_use_id: "tool-9",
        message: { content: [{ type: "text", text: "a helper's words" }] },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "All done.",
        session_id: "s-1",
        total_cost_usd: 0.12,
        usage: { input_tokens: 1, output_tokens: 2 },
        modelUsage: {
          a: { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40 },
          b: { inputTokens: 5, outputTokens: 6 },
        },
      },
    ]);
    expect(t).toEqual({
      text: "All done.",
      session: "s-1",
      status: "ok",
      usage: { input: 15, cached: 300, written: 40, output: 26 },
      costUsd: 0.12,
    });
    expect(steps).toEqual([]);
  });
});

// What a task with Claude Code may reach of Claude Code's own folder. The names are Claude Code's own.
describe("Claude Code's own folders for one task", () => {
  const mac = process.platform === "darwin";
  it.skipIf(!mac)("on macOS: all of it to read, and only its own sessions and the sign-in file to write", () => {
    const n = claude.narrow!("/Users/pat", "/Users/pat/code/my.app_1 two")!;
    const own = "/Users/pat/.claude";
    expect(n.sessions).toBe(`${own}/projects/-Users-pat-code-my-app-1-two`);
    expect(n.write).toEqual([n.sessions]);
    // All of the folder is read, what Claude Code kept of the owner's other work with the rest.
    expect(n).not.toHaveProperty("hide");
    expect(n.read).toEqual(["/Users/pat/Library/Keychains", own, "/Users/pat/.claude.json"]);
    expect(n.files).toEqual(
      [".credentials.json", ".storage-write.lock", ".oauth_refresh.lock"].map((f) => `${own}/${f}`),
    );
    // All of its folders are still what it is given when the rule cannot be relied on.
    expect(claude.folders("/Users/pat").write).toEqual([own, "/Users/pat/.claude.json"]);
  });
  it("another account's folder is all a task is given of the harness's folders: the default one stays shut", () => {
    const work = claude.folders("/home/pat", "/home/pat/.claude-work");
    expect(work.write).toEqual(["/home/pat/.claude-work"]);
    expect([...work.read, ...work.write]).not.toContain(join("/home/pat", ".claude"));
    expect(codex.folders("/home/pat", "/srv/codex-two")).toEqual({ read: [], write: ["/srv/codex-two"] });
    expect(codex.folders("/home/pat").write).toEqual([join("/home/pat", ".codex")]);
  });
});

describe("Codex", () => {
  it("is started with its own sandbox off, instructions and Hypha's tools as settings, and no token on the command line", () => {
    const s = setup(),
      cmd = codex.turn(s, "Do the thing");
    expect(cmd.slice(0, 4)).toEqual(["codex", "exec", "-C", "/work/copy"]);
    expect(cmd).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(cmd).toContain('developer_instructions="Lead this task. Say \\"done\\" when done."');
    expect(cmd).toContain('mcp_servers.hypha.bearer_token_env_var="HYPHA_TASK_TOKEN"');
    expect(cmd[cmd.length - 1]).toBe("Do the thing");
    expect(codex.turn(s, "More", "t-1").slice(0, 6)).toEqual(["codex", "exec", "-C", "/work/copy", "resume", "t-1"]);
  });
  it("reads a turn: session, the last message as the answer, tokens apart from cache, no cost", () => {
    const { t, steps } = feed(codex, [
      { type: "thread.started", thread_id: "t-1" },
      { type: "item.started", item: { type: "command_execution", command: "ls" } },
      { type: "item.completed", item: { type: "agent_message", text: "First." } },
      { type: "item.completed", item: { type: "agent_message", text: "Finished." } },
      { type: "turn.completed", usage: { input_tokens: 500, cached_input_tokens: 420, output_tokens: 9 } },
    ]);
    expect(t).toEqual({
      text: "Finished.",
      session: "t-1",
      status: "ok",
      usage: { input: 80, cached: 420, written: 0, output: 9 },
    });
    expect(steps).toEqual([]);
    expect(feed(codex, [{ type: "turn.failed", error: { message: "no room" } }]).t).toMatchObject({
      status: "error",
      error: "no room",
    });
  });
});

describe("Pi", () => {
  const TOKEN = `TTEST.hyp_${"7".repeat(64)}`;
  // A hub's tools, as far as a harness reaching them goes: it answers only a call that carries the task's token.
  const hub = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) =>
      req.headers.get("authorization") === `Bearer ${TOKEN}`
        ? Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } })
        : new Response("Unauthorized", { status: 401 }),
  });
  const made: string[] = [];
  afterAll(() => {
    void hub.stop(true);
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });
  /** A lead whose turns are the stand-in for Pi (pi-standin.ts), started with what the driver's command says. */
  const place = (more: Partial<Setup> = {}) => {
    const kept = mkdtempSync(join(tmpdir(), "hypha-pi-kept-")),
      s: Setup = {
        ...setup(),
        hub: { url: `http://127.0.0.1:${hub.port}/mcp`, tokenEnv: "HYPHA_TASK_TOKEN" },
        ...more,
      },
      seen: string[][] = [];
    made.push(kept, s.dir);
    const env = { ...process.env, ...pi.prepare(s), PI_STANDIN_KEPT: kept, HYPHA_TASK_TOKEN: TOKEN };
    const start = (cmd: string[]) => {
      seen.push(cmd);
      return Bun.spawn([process.execPath, join(import.meta.dir, "pi-standin.ts"), ...cmd.slice(1)], {
        cwd: s.dir,
        env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    };
    return { s, kept, seen, start, lead: lead(pi, s, start) };
  };
  const answer = (text: string) => JSON.parse(text) as Record<string, any>;

  it("reaches Hypha's tools with the task's token from its first turn, and goes on in its session", async () => {
    const p = place({ model: "some/model" });
    const first = await p.lead.turn("one");
    expect(first).toMatchObject({ status: "ok", exitCode: 0 });
    expect(answer(first.text)).toEqual({
      prompt: "one",
      before: 0,
      instructions: 'Lead this task. Say "done" when done.',
      model: "some/model",
      tools: ["hypha reached direct"],
    });
    expect(first.session).toMatch(/^pi-/);
    const second = await p.lead.turn("two");
    expect(second.session).toBe(first.session!);
    expect(answer(second.text)).toMatchObject({ prompt: "two", before: 1, tools: ["hypha reached direct"] });
    expect(p.seen[1]!.slice(-4)).toEqual(["--session", first.session!, "--", "two"]);
    // The token is on no command line and in no file of the task's.
    expect(p.seen.flat().join(" ")).not.toContain(TOKEN);
    for (const f of readdirSync(p.s.dir)) expect(readFileSync(join(p.s.dir, f), "utf8")).not.toContain(TOKEN);
  });
});

describe("a lead", () => {
  // A stand-in harness: a shell script that prints what a harness would.
  const fake = (script: string) => () =>
    Bun.spawn([SH, "-c", script], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  it("calls a turn failed when the harness ends without a result, with what it printed", async () => {
    const r = await lead(codex, setup(), fake("echo 'not signed in' >&2; exit 3")).turn("one");
    expect(r).toMatchObject({ status: "error", error: "not signed in", exitCode: 3 });
  });
});
