// The Claude Code plugin holds nothing that runs: a hooks file whose every command is one call of
// `hypha-host session`, three commands and a skill that tell the model to call it, and the connector to the
// hub's tools. The skill holds nothing to go by either: what a session is told of Hypha is the program's, which
// updates itself, so that no open session waits for its plugin to be loaded again. What a session does in Hypha is the program's, and is tested there
// (packages/host/test/session.test.ts). Here: the files are the ones the program makes for Claude Code, and
// the lines as shipped take a session through its day, in each shell Claude Code may run them in.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { version } from "../../../package.json";
import { TOOLS } from "../../protocol/src";
import { SESSION_DRIVERS } from "../../host/src/drivers/session";
import { CONNECTOR_SHELLS, SHELLS, TOKEN, machine } from "../../host/test/standin";

const root = join(import.meta.dir, ".."),
  read = (file: string) => readFileSync(join(root, file), "utf8"),
  claude = SESSION_DRIVERS.claude!;

it("ships the hooks file and the connector the program makes for Claude Code", () => {
  // `hypha-host session hooks --harness claude` and `... connector --harness claude` print them.
  expect(JSON.parse(read("hooks/hooks.json"))).toEqual(claude.hooks() as object);
  expect(JSON.parse(read(".mcp.json"))).toEqual(claude.connector!() as object);
});

it("publishes the root package version in the plugin manifest", () => {
  expect(JSON.parse(read(".claude-plugin/plugin.json")).version).toBe(version);
});

it("holds nothing of its own to run, and tells the model to call the program", () => {
  const files = (readdirSync(root, { recursive: true }) as string[])
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => !/^(node_modules|test)(\/|$)|^(package|tsconfig)\.json$/.test(f) && /\.[a-z]+$/.test(f));
  expect(files.sort()).toEqual([
    ".claude-plugin/plugin.json",
    ".mcp.json",
    "commands/join.md",
    "commands/link.md",
    "commands/status.md",
    "hooks/hooks.json",
    "skills/hypha/SKILL.md",
  ]);
  expect(read("commands/join.md")).toContain("`hypha-host session join --harness claude $ARGUMENTS`");
  expect(read("commands/status.md")).toContain(
    '`hypha-host session status --harness claude "${CLAUDE_SESSION_ID}" "${user_config.hub}"`',
  );
  expect(read("commands/link.md")).toContain('`hypha-host link "${user_config.hub}"`');
  const skill = read("skills/hypha/SKILL.md");
  expect(skill).toContain("    hypha-host session guide --harness claude\n");
  // It asks for nothing to be allowed: a skill that does has to be allowed itself before it loads.
  expect(skill).not.toContain("allowed-tools");
  // And nothing of what to do with the hub's tools, which would be older than the program one day.
  for (const tool of Object.keys(TOOLS)) expect(skill).not.toContain(`\`${tool}\``);
  expect(claude.guide.main).toContain("`create_task`");
  // Claude Code gives a model a longer one only in part.
  expect(claude.guide.main.length).toBeLessThan(9_000);
  for (const file of files.filter((f) => f !== "hooks/hooks.json" && f !== ".mcp.json")) {
    expect(read(file)).not.toMatch(/CLAUDE_PLUGIN_ROOT|scripts\/|\bcurl\b/);
    // Where the program is when a shell does not find it, for every command that runs it.
    if (/^(commands|skills)\//.test(file)) expect(read(file)).toContain("~/.local/bin/hypha-host");
  }
});

describe.each(SHELLS.map((s) => [s.name, s] as const))(
  "a session's day, by the lines as shipped, in %s",
  (_, shell) => {
    const hooks = JSON.parse(read("hooks/hooks.json")).hooks as Record<
      string,
      { matcher?: string; hooks: { command: string; async?: boolean; asyncRewake?: boolean; timeout?: number }[] }[]
    >;
    const line = (event: string, n = 0) => hooks[event]![0]!.hooks[n]!.command;
    let m: ReturnType<typeof machine>;
    beforeEach(() => void (m = machine()));
    afterEach(async () => {
      await m.gone();
      expect(m.hub.unrecorded).toEqual([]);
    });

    it("is listed and named as it starts, shown what arrives with a prompt, woken when idle, and said to have ended", async () => {
      const { hub } = m;
      const started = await m.run(shell, line("SessionStart"));
      expect(started.code).toBe(0);
      expect(started.out).toStartWith('You are in Hypha as agent "app-ann"');
      expect(hub.calls[0]!.fields).toMatchObject({ harness: "claude", kind: "session", project: "acme/app" });

      hub.given = ["an offer waiting"];
      const prompt = await m.run(shell, line("UserPromptSubmit"));
      expect(prompt.code).toBe(0);
      expect(prompt.out).toContain("You are offered T-1.");
      expect(hub.routes().slice(-2)).toEqual(["inbox", "ack"]);

      // Idle: the background hook ends with the code that wakes Claude Code, the words on stderr.
      expect(hooks.Stop![0]!.hooks[0]).toMatchObject({ async: true, asyncRewake: true, timeout: 1_728_000 });
      expect(line("SessionStart", 1)).toBe(line("Stop"));
      hub.offerId = "2";
      const woken = await m.run(shell, line("Stop"));
      expect(woken.code).toBe(2);
      expect(woken.err).toContain("You are offered T-1.");
      hub.given = ["nothing waiting"];
      const waiter = m.start(shell, line("Stop"));
      await m.until(() => hub.routes().filter((r) => r === "inbox").length >= 3);

      hub.given = ["a session listed", "nothing waiting"];
      expect((await m.run(shell, line("SessionEnd"))).code).toBe(0);
      expect(hub.calls.findLast((c) => c.route === "declare")!.fields).toMatchObject({ ended: "1", available: "0" });
      expect(await waiter.done).toMatchObject({ code: 0, err: "" }); // and its waiter goes with it
    }, 120_000);

    it("keeps a task the session claimed, by the hook after the claim tool", async () => {
      const { hub } = m;
      await m.run(shell, line("SessionStart"));
      expect("mcp__plugin_hypha_hypha__claim").toMatch(new RegExp(hooks.PostToolUse![0]!.matcher!));
      hub.given = ["a claim held"];
      const keeper = m.start(
        shell,
        line("PostToolUse"),
        {
          tool_name: "mcp__plugin_hypha_hypha__claim",
          tool_input: { agent: "app-ann", task_id: "T-1" },
          tool_response: [{ type: "text", text: JSON.stringify({ ok: true, epoch: 1 }) }],
        },
        { HYPHA_KEEP_S: "0.1" },
      );
      // The keeper is watched too: one that ended before it renewed twice is the failure, with what it said,
      // and not half a minute of waiting for calls that will not come.
      let ended: { code: number; err: string } | undefined;
      void keeper.done.then((r) => (ended = r));
      const renewed = () => hub.routes().filter((r) => r === "renew").length >= 2;
      await m.until(
        () => renewed() || !!ended,
        30_000,
        () => `the keeper is still running, and the hub was called for ${hub.routes().join(", ") || "nothing"}`,
      );
      if (!renewed())
        throw new Error(
          `the keeper ended with code ${ended!.code} before it renewed twice (${hub.routes().join(", ")}): ${ended!.err.slice(0, 600)}`,
        );
      hub.given = ["a claim ended"];
      expect((await keeper.done).code).toBe(0);
    }, 120_000);

    it("is given what to do in Hypha when it loads the skill, by the hook after the Skill tool, and nothing for another skill", async () => {
      expect(hooks.PostToolUse![1]!.matcher).toBe("Skill");
      const after = hooks.PostToolUse![1]!.hooks[0]!.command;
      // As Claude Code names a plugin's skill, with no session started: the words need none.
      const loaded = await m.run(shell, after, { tool_name: "Skill", tool_input: { skill: "hypha:hypha" } });
      expect(loaded.code).toBe(0);
      expect(JSON.parse(loaded.out).hookSpecificOutput).toEqual({
        hookEventName: "PostToolUse",
        additionalContext: claude.guide.main,
      });
      const other = await m.run(shell, after, { tool_name: "Skill", tool_input: { skill: "another:skill" } });
      expect([other.code, other.out]).toEqual([0, ""]);
      expect(m.hub.calls).toEqual([]);
    }, 120_000);
  },
);

describe.each(CONNECTOR_SHELLS.map((s) => [s.name, s] as const))(
  "the connector's line as shipped, in %s",
  (_, shell) => {
    let m: ReturnType<typeof machine>;
    beforeEach(() => void (m = machine()));
    afterEach(() => m.gone());

    it("gives the connection this machine's sign-in, for the hub that issued it and no other", async () => {
      // Claude Code writes the project's folder into the line before it runs it (with / on every system), and
      // says in the environment where the connection goes.
      const helper = (JSON.parse(read(".mcp.json")).mcpServers.hypha.headersHelper as string).replaceAll(
        "${CLAUDE_PROJECT_DIR}",
        m.app.replaceAll("\\", "/"),
      );
      const to = (url: string) => m.run(shell, helper, {}, { CLAUDE_CODE_MCP_SERVER_URL: url });
      expect(JSON.parse((await to(m.hub.origin + "/mcp")).out)).toEqual({ Authorization: `Bearer ${TOKEN}` });
      expect(JSON.parse((await to("https://another-hub.example/mcp")).out)).toEqual({});
      expect(m.hub.calls).toEqual([]);
    }, 120_000);
  },
);
