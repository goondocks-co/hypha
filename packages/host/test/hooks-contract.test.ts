// A plugin's hooks file is a contract across versions. It is written when the plugin is installed, and the
// program its lines call is updated on its own: so the hooks file of an earlier release has to go on working
// with every later program. The files here are the ones release 0.5 ships, kept as text. They are never made
// again from the program: a change to the program that these lines no longer work with fails here.
//
// (The other way round, a later plugin's lines with an earlier program, is the program's to bear: what it does
// not know it does nothing for. See "a hook line of a later plugin" in session.test.ts, and the lines' own
// answer to a program that has no `session` at all in session-hooks.test.ts.)
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import root from "../../../package.json";
import { EVENTS, SESSION_DRIVERS } from "../src/drivers/session";
import { newer } from "../src/update";
import { SHELLS, machine } from "./standin";

type Hook = { command: string; commandWindows?: string };
type Hooks = Record<string, { matcher?: string; hooks: Hook[] }[]>;
const shipped = (harness: string) =>
  (JSON.parse(readFileSync(join(import.meta.dir, "hooks-0.5", `${harness}.json`), "utf8")) as { hooks: Hooks }).hooks;

it("holds the hooks files of 0.5 as they were shipped", () => {
  // Until 0.5.0 is out they are what the program prints, and are made again with it. From that release on
  // they are that release's, whatever the program prints by then.
  const out = !newer("0.5.0", root.version);
  for (const harness of ["claude", "codex"]) {
    const lines = Object.values(shipped(harness)).flatMap((groups) => groups.flatMap((g) => g.hooks));
    expect(lines.length).toBeGreaterThan(3);
    // Every line is one call of the program for an event it knows and a harness it knows, and nothing else.
    for (const l of lines)
      for (const line of [l.command, ...(l.commandWindows ? [l.commandWindows] : [])]) {
        const calls = [...line.matchAll(/hypha-host session (\S+) --harness (\S+?)(?=[;\s}]|$)/g)];
        expect(calls.length).toBeGreaterThan(0);
        for (const [, event, name] of calls) expect([EVENTS.includes(event as never), name]).toEqual([true, harness]);
      }
    if (!out) expect({ hooks: shipped(harness) }).toEqual(SESSION_DRIVERS[harness]!.hooks() as { hooks: Hooks });
  }
});

describe.each(SHELLS.map((s) => [s.name, s] as const))(
  "the hooks files of 0.5, run in %s by this program",
  (_, shell) => {
    let m: ReturnType<typeof machine>;
    beforeEach(() => void (m = machine()));
    afterEach(async () => {
      await m.gone();
      expect(m.hub.unrecorded).toEqual([]);
    });
    const line = (harness: string, event: string, n = 0) => {
      const h = shipped(harness)[event]![0]!.hooks[n]!;
      return shell.kind === "sh" ? h.command : (h.commandWindows ?? h.command);
    };

    it("list a Claude Code session, show it what arrives, wake it when idle, and say that it ended", async () => {
      const { hub } = m;
      const started = await m.run(shell, line("claude", "SessionStart"));
      expect([started.code, started.out.startsWith('You are in Hypha as agent "app-ann"')]).toEqual([0, true]);
      hub.given = ["an offer waiting"];
      const prompt = await m.run(shell, line("claude", "UserPromptSubmit"));
      expect([prompt.code, prompt.out.includes("You are offered T-1.")]).toEqual([0, true]);
      const woken = await m.run(shell, line("claude", "Stop"));
      expect([woken.code, woken.err.includes("You are offered T-1.")]).toEqual([2, true]);
      hub.given = ["a session listed"];
      expect((await m.run(shell, line("claude", "SessionEnd"))).code).toBe(0);
      expect(hub.calls.at(-1)!.fields).toMatchObject({ ended: "1" });
    }, 120_000);

    it("list a Codex thread, show it what arrives as Codex takes it, and say that it ended", async () => {
      const { hub } = m,
        env = { CODEX_HOME: join(m.top, "no-such-codex-home") };
      const started = await m.run(shell, line("codex", "SessionStart"), {}, env);
      expect([started.code, started.out.startsWith('You are in Hypha as agent "app-ann"')]).toEqual([0, true]);
      hub.given = ["an offer waiting"];
      const prompt = await m.run(shell, line("codex", "UserPromptSubmit"), {}, env);
      expect(JSON.parse(prompt.out).hookSpecificOutput.additionalContext).toContain("You are offered T-1.");
      hub.given = ["a session listed"];
      expect((await m.run(shell, line("codex", "SessionEnd"), {}, env)).code).toBe(0);
      expect(hub.calls.at(-1)!.fields).toMatchObject({ ended: "1" });
    }, 120_000);
  },
);
