// The one driver for harnesses that speak the Agent Client Protocol, against a stand-in agent: a small
// program that speaks the protocol and keeps its sessions between processes, as a harness does.
import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Driver, Setup, Step } from "../src/drivers";
import { lead, type Lead } from "../src/lead";
import { standin } from "./acp-standin";

const TOKEN = `TTEST.hyp_${"7".repeat(64)}`;
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

/** A hub's tools, as far as an agent reaching them goes: it says whether the task's token came with the call. */
const hub = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) =>
    req.headers.get("authorization") === `Bearer ${TOKEN}`
      ? Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } })
      : new Response("Unauthorized", { status: 401 }),
});
afterAll(() => hub.stop(true));

interface Place {
  setup: Setup;
  /** Where the stand-in keeps its sessions. */
  kept: string;
  steps: Step[];
  lines: any[];
  lead: Lead;
  /** A lead begun again, as a host that was cut off begins one: in the session given. */
  again(from?: string): Lead;
  /** A session as the stand-in kept it. */
  session(id: string): any;
  /** Is anything the stand-in started for a turn still running? */
  running(): boolean;
}

function place(): Place {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "hypha-acp-")));
  made.push(top);
  const cwd = join(top, "work"),
    dir = join(top, "lead"),
    kept = join(top, "agent");
  mkdirSync(join(cwd, ".git", "info"), { recursive: true });
  const driver: Driver = standin();
  const setup: Setup = {
    cwd,
    dir,
    instructions: "You are the lead on Hypha task T-1.",
    hub: { url: `http://127.0.0.1:${hub.port}/mcp`, tokenEnv: "HYPHA_TASK_TOKEN" },
  };
  const env = { ...process.env, ...driver.prepare(setup), HYPHA_TASK_TOKEN: TOKEN, ACP_STANDIN_DIR: kept };
  const steps: Step[] = [],
    lines: any[] = [];
  const begin = (from?: string) =>
    lead(
      driver,
      setup,
      (command) => Bun.spawn(command, { cwd: dir, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" }),
      { step: (s) => steps.push(s), line: (l) => lines.push(JSON.parse(l)) },
      from,
    );
  return {
    setup,
    kept,
    steps,
    lines,
    lead: begin(),
    again: begin,
    session: (id) => JSON.parse(readFileSync(join(kept, `${id}.json`), "utf8")),
    running() {
      const pids = existsSync(join(kept, "pids"))
        ? readFileSync(join(kept, "pids"), "utf8").split("\n").filter(Boolean)
        : [];
      return pids.some((pid) => {
        try {
          process.kill(Number(pid), 0);
          return true;
        } catch {
          return false;
        }
      });
    },
  };
}

/** Wait until something holds: a process that was ended is gone a moment later, not at once. */
async function until(holds: () => boolean, ms = 20_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (holds()) return true;
  return holds();
}

describe("a lead that speaks the Agent Client Protocol", () => {
  it("runs a turn: its session, its last message, its figures, and the agent ended with the turn", async () => {
    const p = place();
    const r = await p.lead.turn("Do the thing.\nASK TOOLS SERVE");
    expect(r).toMatchObject({ status: "ok", session: "s-1", exitCode: 0 });
    // What it said before its tool was on the way there, and is not the turn's message.
    expect(r.text).toBe("turn 1; leave once; file -32601; tools hypha http 200\nasked: Do the thing.");
    expect(p.lines.filter((l) => l.t === "message").map((l) => l.text)).toEqual(["I will look first.", r.text]);
    // Asked leave for a tool, it is allowed that once, not always. Asked for a file, the host serves none.
    expect(p.lines.find((l) => l.t === "asked")).toEqual({ t: "asked", tool: "list files", answered: "allow_once" });
    expect(r.usage).toEqual({ input: 100, cached: 900, written: 0, output: 25 });
    expect(r.costUsd).toBeCloseTo(0.01, 6);
    expect(p.steps).toContainEqual({ kind: "said", text: "resumes: its context holds 1200 of 200000 tokens" });
    expect(await until(() => !p.running())).toBe(true);
  });

  it("goes on in its session in a new process, told again what the agent forgets between them", async () => {
    const p = place();
    await p.lead.turn("one");
    const two = await p.lead.turn("two");
    expect(two).toMatchObject({ status: "ok", session: "s-1" });
    expect(two.text).toStartWith("turn 2\n");
    const { how, params } = p.session("s-1").opened;
    expect(how).toBe("session/resume");
    expect(params._meta).toEqual({ standin: { rules: p.setup.instructions, alone: true } });
    expect(params.mcpServers).toHaveLength(1);
    // The agent's cost is its session's so far (0.01, then 0.03): each turn reports its own.
    expect(two.costUsd).toBeCloseTo(0.02, 6);
    // And a host that was cut off goes on in the session it wrote down.
    const three = await p.again("s-1").turn("three");
    expect(three).toMatchObject({ status: "ok", session: "s-1" });
    expect(three.text).toStartWith("turn 3\n");
  });

  it("cancels a turn it is interrupted in, and the session goes on afterwards", async () => {
    const p = place();
    const done = p.lead.turn("HANG");
    expect(await until(() => p.lines.some((l) => l.t === "message"))).toBe(true);
    p.lead.interrupt();
    expect(await done).toMatchObject({ status: "interrupted", session: "s-1" });
    expect(await until(() => !p.running())).toBe(true);
    // Where a process can be asked to stop (not on Windows, where it can only be ended), the agent was told.
    if (process.platform !== "win32") expect(readFileSync(join(p.kept, "cancelled"), "utf8")).toBe("s-1\n");
    const next = await p.lead.turn("carry on");
    expect(next).toMatchObject({ status: "ok", session: "s-1" });
    expect(next.text).toStartWith("turn 2\n");
  });
});
