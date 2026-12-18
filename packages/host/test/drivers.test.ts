import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claude } from "../src/drivers/claude";
import { codex } from "../src/drivers/codex";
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
  it("says when Hypha's tools did not connect, and when a turn failed", () => {
    expect(
      feed(claude, [{ type: "system", subtype: "init", mcp_servers: [{ name: "hypha", status: "failed" }] }]).steps,
    ).toEqual([{ kind: "tools", missing: ["hypha (failed)"] }]);
    expect(
      feed(claude, [{ type: "result", subtype: "error_max_budget_usd", is_error: true, result: "" }]).t,
    ).toMatchObject({ status: "error", error: "error_max_budget_usd" });
    expect(
      feed(claude, [{ type: "result", subtype: "success", is_error: true, result: "Not signed in" }]).t,
    ).toMatchObject({ status: "error", error: "Not signed in" });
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
  it.skipIf(!mac)("on macOS: not for a work folder whose session folder Claude Code names by another rule", () => {
    expect(claude.narrow!("/Users/pat", `/Users/pat/code/${"long-".repeat(40)}`)).toBeNull();
    expect(claude.narrow!("/Users/pat", "/Users/pat/code/caf\u00e9")).toBeNull();
    expect(claude.narrow!("/Users/pat", "relative/path")).toBeNull();
  });
  it.skipIf(mac)("on Linux and Windows: all of its folders, as before", () => {
    expect(claude.narrow!("/home/pat", "/home/pat/code/app")).toBeNull();
  });
  it.skipIf(!mac)(
    "on macOS, on another account: the same of that account's folder, where its `.claude.json` is too",
    () => {
      const dir = "/Users/pat/.claude-work";
      const n = claude.narrow!("/Users/pat", "/Users/pat/code/app", dir)!;
      expect(n.sessions).toBe(`${dir}/projects/-Users-pat-code-app`);
      expect(n.write).toEqual([n.sessions]);
      expect(n.read).toEqual(["/Users/pat/Library/Keychains", dir]);
      expect(n.files).toEqual(
        [".credentials.json", ".storage-write.lock", ".oauth_refresh.lock"].map((f) => `${dir}/${f}`),
      );
    },
  );
  it("another account's folder is all a task is given of the harness's folders: the default one stays shut", () => {
    const work = claude.folders("/home/pat", "/home/pat/.claude-work");
    expect(work.write).toEqual(["/home/pat/.claude-work"]);
    expect([...work.read, ...work.write]).not.toContain(join("/home/pat", ".claude"));
    expect(codex.folders("/home/pat", "/srv/codex-two")).toEqual({ read: [], write: ["/srv/codex-two"] });
    expect(codex.folders("/home/pat").write).toEqual([join("/home/pat", ".codex")]);
  });
  it("Codex is given all of its folders everywhere", () => {
    expect(codex.narrow).toBeUndefined();
    expect(codex.probe).toBeUndefined();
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

describe("a lead", () => {
  // A stand-in harness: a shell script that prints what a harness would.
  const fake = (script: string) => () =>
    Bun.spawn([SH, "-c", script], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const out = (o: unknown) => `echo '${JSON.stringify(o)}'`;
  it("runs a turn and keeps the session for the next", async () => {
    const s = setup(),
      seen: string[][] = [];
    const l = lead(codex, s, (cmd) => {
      seen.push(cmd);
      return fake(
        `${out({ type: "thread.started", thread_id: "t-7" })}; ${out({ type: "item.completed", item: { type: "agent_message", text: "ok" } })}; ${out({ type: "turn.completed", usage: {} })}`,
      )();
    });
    expect(await l.turn("one")).toMatchObject({ status: "ok", text: "ok", session: "t-7", exitCode: 0 });
    await l.turn("two");
    expect(seen[0]).not.toContain("resume");
    expect(seen[1]!.slice(4, 6)).toEqual(["resume", "t-7"]);
  });
  it("begins a new session when the one it would continue is no longer there", async () => {
    const seen: string[][] = [],
      asked: string[] = [];
    let there = true;
    const l = lead(
      codex,
      setup(),
      (cmd) => {
        seen.push(cmd);
        return fake(
          `${out({ type: "thread.started", thread_id: `t-${seen.length}` })}; ${out({ type: "item.completed", item: { type: "agent_message", text: "ok" } })}; ${out({ type: "turn.completed", usage: {} })}`,
        )();
      },
      {
        kept(session) {
          asked.push(session);
          return there;
        },
      },
    );
    await l.turn("one"); // a first turn has nothing to continue: nothing is asked
    await l.turn("two");
    there = false;
    expect(await l.turn("three")).toMatchObject({ status: "ok", session: "t-3" });
    expect(asked).toEqual(["t-1", "t-2"]);
    expect(seen.map((cmd) => cmd.includes("resume"))).toEqual([false, true, false]);
  });
  it("calls a turn failed when the harness ends without a result, with what it printed", async () => {
    const r = await lead(codex, setup(), fake("echo 'not signed in' >&2; exit 3")).turn("one");
    expect(r).toMatchObject({ status: "error", error: "not signed in", exitCode: 3 });
  });
  it("ends a running turn when interrupted", async () => {
    const started = Promise.withResolvers<void>();
    const l = lead(codex, setup(), fake(`${out({ type: "thread.started", thread_id: "t-8" })}; exec sleep 30`), {
      line: () => started.resolve(),
    });
    const done = l.turn("one");
    await started.promise;
    l.interrupt();
    expect(await done).toMatchObject({ status: "interrupted", session: "t-8" });
  });
});
