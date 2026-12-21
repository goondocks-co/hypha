import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, acp } from "../src/drivers/acp";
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

it("adds only the requested effort to a native command", () => {
  const s = { ...setup(), model: "example" };
  for (const [driver, flag, value] of [
    [claude, "--effort", "high"],
    [codex, "-c", "model_reasoning_effort=high"],
  ] as const) {
    const cmd = driver.turn({ ...s, effort: "high" }, "go");
    const i = cmd.indexOf(value);
    expect(cmd.splice(i - 1, 2)).toEqual([flag, value]);
    expect(cmd).toEqual(driver.turn(s, "go"));
  }
  expect(pi.turn({ ...s, effort: "high" }, "go")).toEqual(pi.turn(s, "go"));
});
it("passes effort only to ACP agents that take it", () => {
  const s = setup();
  for (const a of AGENTS) {
    const d = acp(a);
    const conf = () => JSON.parse(readFileSync(join(s.dir, "acp.json"), "utf8"));
    d.prepare(s);
    expect(conf().effort).toBeUndefined();
    if (a.name === "grok") expect(a.env!(conf(), {})).toEqual({});
    d.prepare({ ...s, effort: "high" });
    if (a.name === "kiro") {
      expect(a.effortArgs!(conf().effort)).toEqual(["--effort", "high"]);
      expect(a.effortArgs!("auto")).toEqual([]);
    } else if (a.name === "grok")
      expect(a.env!(conf(), {})).toEqual({ GROK_CONFIG: '{"models":{"default_reasoning_effort":"high"}}' });
    else expect(conf().effort).toBeUndefined();
  }
});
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

  it("is started for one turn that prints JSON, with two files of the task's own and nothing else of Hypha's", () => {
    const s = setup();
    pi.prepare(s);
    const cmd = pi.turn(s, "Do the thing");
    expect(cmd.slice(0, 4)).toEqual(["pi", "-p", "--mode", "json"]);
    expect(cmd.slice(-2)).toEqual(["--", "Do the thing"]);
    expect(cmd).not.toContain("--session");
    expect(cmd).not.toContain("--model");
    // Its own folders and settings are used as they are: no other folder is named to it, and nothing is turned off.
    expect(cmd.filter((a) => a.startsWith("--no-") || a === "--agent-dir" || a === "--session-dir")).toEqual([]);
    expect(readFileSync(cmd[cmd.indexOf("--append-system-prompt") + 1]!, "utf8")).toContain("Lead this task");
    const tools = cmd[cmd.indexOf("--extension") + 1]!;
    expect(tools.startsWith(s.dir)).toBe(true);
    // The token is named, not written.
    expect(readFileSync(tools, "utf8")).toContain(
      '{"url":"https://hub.example.test/mcp","headers":{"Authorization":"Bearer ${HYPHA_TASK_TOKEN}"},"exposure":"direct"}',
    );
    expect(readdirSync(s.dir).sort()).toEqual(["hypha-tools.js", "instructions.md"]);
    expect(pi.turn({ ...s, model: "some/model" }, "More", "abc").join(" ")).toContain(
      "--model some/model --session abc -- More",
    );
    expect(pi.byHand!("abc")).toBe("pi --session abc");
  });

  it("gives a prompt as a message whatever it begins with", async () => {
    const p = place();
    // To Pi a word that begins with `@` names a file to attach, also after `--`.
    const at = await p.lead.turn("@ada said: use tabs");
    expect(at).toMatchObject({ status: "ok", exitCode: 0 });
    expect(answer(at.text).prompt.trim()).toBe("@ada said: use tabs");
    expect(answer((await p.lead.turn("--model is not an option here")).text).prompt).toBe(
      "--model is not an option here",
    );
  });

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

  it("fails a turn in a session that is gone, with what Pi said, so that the host begins a new one", async () => {
    const p = place();
    const first = await p.lead.turn("one");
    rmSync(join(p.kept, `${first.session}.json`));
    const gone = await p.lead.turn("two");
    expect(gone).toMatchObject({ status: "error", exitCode: 1 });
    expect(gone.error).toContain(`No session found matching '${first.session}'`);
    p.lead.forget();
    const next = await p.lead.turn("three");
    expect(next.status).toBe("ok");
    expect(next.session).not.toBe(first.session!);
    expect(answer(next.text).before).toBe(0);
  });

  it("reads a turn: session, the last message as the answer, tokens and cost summed over the model's messages", () => {
    const usage = { input: 100, output: 20, cacheRead: 300, cacheWrite: 40, cost: { total: 0.01 } };
    const { t, steps } = feed(pi, [
      { type: "session", version: 3, id: "p-1", cwd: "/work/copy" },
      { type: "agent_start" },
      { type: "message_end", message: { role: "user", content: "Do the thing" } },
      {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Looking." }], stopReason: "toolUse", usage },
      },
      { type: "message_end", message: { role: "toolResult", content: [{ type: "text", text: "a tool's words" }] } },
      {
        type: "message_end",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hm" },
            { type: "text", text: "All done." },
          ],
          stopReason: "stop",
          usage,
        },
      },
      { type: "agent_end", messages: [], willRetry: false },
      { type: "agent_settled", aborted: false },
    ]);
    expect(t.costUsd).toBeCloseTo(0.02);
    expect(t).toMatchObject({
      text: "All done.",
      session: "p-1",
      status: "ok",
      usage: { input: 200, cached: 600, written: 80, output: 40 },
    });
    expect(t.error).toBeUndefined();
    expect(steps).toEqual([]);
  });

  it("says a turn failed when the model's last answer did, and not when Pi tried again and it went through", async () => {
    const failed = { role: "assistant", content: [], stopReason: "error", errorMessage: "529 overloaded" };
    expect(
      feed(pi, [
        { type: "message_end", message: failed },
        { type: "agent_end", messages: [], willRetry: false },
      ]).t,
    ).toMatchObject({ status: "error", error: "529 overloaded" });
    const again = feed(pi, [
      { type: "message_end", message: failed },
      { type: "agent_end", messages: [], willRetry: true },
    ]).t;
    expect(again.status).toBeUndefined(); // nothing is settled while Pi will try again
    expect(
      feed(pi, [
        { type: "message_end", message: failed },
        { type: "agent_end", messages: [], willRetry: true },
        {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "Done." }], stopReason: "stop" },
        },
        { type: "agent_end", messages: [], willRetry: false },
        { type: "agent_settled", aborted: false },
      ]).t,
    ).toEqual({ text: "Done.", status: "ok" });
    expect(feed(pi, [{ type: "agent_settled", aborted: true }]).t).toMatchObject({
      status: "error",
      error: "the turn was aborted",
    });
    expect((await place().lead.turn("fail")).error).toBe("the provider said no");
  });

  it("ends a running turn when interrupted, and keeps its session", async () => {
    const started = Promise.withResolvers<void>();
    const p = place();
    const l = lead(pi, p.s, p.start, { session: () => started.resolve() });
    const done = l.turn("hang");
    await started.promise;
    l.interrupt();
    expect(await done).toMatchObject({ status: "interrupted" });
    expect(l.session).toMatch(/^pi-/);
  });

  it("is ready when it lists a model it could use, and not when it says there are none", () => {
    expect(pi.signedIn).toEqual(["pi", "--list-models"]);
    expect(
      pi.ready!(
        "provider        model               context  max-out\nopenai-codex    gpt-5.6-sol         1.1M     128K\n",
      ),
    ).toBe(true);
    expect(
      pi.ready!("No models available. Use /login to log into a provider via OAuth or API key. See:\n  docs\n"),
    ).toBe(false);
    expect(pi.ready!("")).toBe(false);
    // Not started inside a sandbox, and on no key: its owner's own work alone.
    expect(pi).toMatchObject({ open: true, reports: { cost: true, running: false } });
    expect(pi.key).toBeUndefined();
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
