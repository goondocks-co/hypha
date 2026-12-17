// The Codex plugin holds nothing that runs: a hooks file whose every command is one call of
// `hypha-host session`, and a skill that tells the model to call it. What a session does in Hypha is the
// program's, and is tested there (packages/host/test/session.test.ts). Here: the hooks file is the one the
// program makes for Codex, and its lines as shipped take a session through its day: `command` in a POSIX
// shell, `commandWindows` in PowerShell.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { version } from "../../../package.json";
import { SESSION_DRIVERS } from "../../host/src/drivers/session";
import { SHELLS, machine } from "../../host/test/standin";

const root = join(import.meta.dir, ".."),
  read = (file: string) => readFileSync(join(root, file), "utf8");

it("ships the hooks file the program makes for Codex", () => {
  // `hypha-host session hooks --harness codex` prints it.
  expect(JSON.parse(read("hooks/hooks.json"))).toEqual(SESSION_DRIVERS.codex!.hooks() as object);
});

it("publishes the root package version in the plugin manifest", () => {
  expect(JSON.parse(read(".codex-plugin/plugin.json")).version).toBe(version);
});

it("holds nothing of its own to run, and tells the model to call the program", () => {
  const files = (readdirSync(root, { recursive: true }) as string[])
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => !/^(node_modules|test)(\/|$)|^(package|tsconfig)\.json$/.test(f) && /\.[a-z]+$/.test(f));
  expect(files.sort()).toEqual([".codex-plugin/plugin.json", "hooks/hooks.json", "skills/hypha/SKILL.md"]);
  // The skill is one instruction to ask the program what to do, so the words are never older than the program.
  const skill = read("skills/hypha/SKILL.md"),
    guide = SESSION_DRIVERS.codex!.guide.main;
  expect(skill).toContain("    hypha-host session guide --harness codex\n");
  expect(skill).toContain("~/.local/bin/hypha-host");
  expect(skill).not.toMatch(/\bbun\b|session\.ts|create_task/);
  expect(guide).toContain("hypha-host session join --harness codex reachable");
  expect(guide).toContain("hypha-host session status --harness codex");
  expect(guide).toContain("~/.local/bin/hypha-host");
  expect(guide).not.toMatch(/\bbun\b|session\.ts/);
});

describe.each(SHELLS.map((s) => [s.name, s] as const))("a thread's day, by the lines as shipped, in %s", (_, shell) => {
  const hooks = JSON.parse(read("hooks/hooks.json")).hooks as Record<
    string,
    { matcher?: string; hooks: { command: string; commandWindows: string; async?: boolean; timeout?: number }[] }[]
  >;
  const line = (event: string) => hooks[event]![0]!.hooks[0]![shell.kind === "sh" ? "command" : "commandWindows"];
  // No Codex is running here, so there is no local server of its to wake a thread through.
  const env = { CODEX_HOME: join(root, "no-such-codex-home") };
  let m: ReturnType<typeof machine>;
  beforeEach(() => void (m = machine("019f0000-aaaa-7bbb-8ccc-ddddeeeeffff")));
  afterEach(async () => {
    await m.gone();
    expect(m.hub.unrecorded).toEqual([]);
  });

  it("is listed and named as it starts, shown what arrives with a prompt as Codex takes it, and said to have ended", async () => {
    const { hub } = m;
    const started = await m.run(shell, line("SessionStart"), {}, env);
    expect(started.code).toBe(0);
    expect(started.out).toStartWith('You are in Hypha as agent "app-ann"');
    expect(hub.calls[0]!.fields).toMatchObject({ harness: "codex", kind: "session", project: "acme/app" });

    hub.given = ["an offer waiting"];
    const prompt = await m.run(shell, line("UserPromptSubmit"), {}, env);
    expect(prompt.code).toBe(0);
    expect(JSON.parse(prompt.out).hookSpecificOutput).toEqual({
      hookEventName: "UserPromptSubmit",
      additionalContext: expect.stringContaining("You are offered T-1."),
    });
    expect(hub.routes().slice(-2)).toEqual(["inbox", "ack"]);

    // Idle, with no Codex to ask: no waiter runs, and what arrives waits for the next prompt.
    expect(hooks.Stop![0]!.hooks[0]).toMatchObject({ async: true, timeout: 7500 });
    const asked = hub.calls.length;
    expect(await m.run(shell, line("Stop"), {}, env)).toEqual({ code: 0, out: "", err: "" });
    expect(hub.calls.length).toBe(asked);

    hub.given = ["a session listed"];
    expect((await m.run(shell, line("SessionEnd"), {}, env)).code).toBe(0);
    expect(hub.calls.at(-1)!.fields).toMatchObject({ ended: "1", available: "0" });
  }, 120_000);

  it("keeps a task the thread claimed, by the hook after the claim tool", async () => {
    const { hub } = m;
    await m.run(shell, line("SessionStart"), {}, env);
    expect("mcp__hypha__claim").toMatch(new RegExp(hooks.PostToolUse![0]!.matcher!));
    hub.given = ["a claim held"];
    const keeper = m.start(
      shell,
      line("PostToolUse"),
      {
        tool_name: "mcp__hypha__claim",
        tool_input: { agent: "app-ann", task_id: "T-1" },
        tool_response: { content: [{ type: "text", text: JSON.stringify({ ok: true, epoch: 1 }) }], isError: false },
      },
      { ...env, HYPHA_KEEP_S: "0.1" },
    );
    await m.until(() => hub.routes().filter((r) => r === "renew").length >= 2);
    hub.given = ["a claim ended"];
    expect((await keeper.done).code).toBe(0);
  }, 120_000);
});
