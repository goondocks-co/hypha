// The one driver for harnesses that speak the Agent Client Protocol, against a stand-in agent: a small
// program that speaks the protocol and keeps its sessions between processes, as a harness does.
import { afterAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, OURS, acpDrivers, inFolder } from "../src/drivers/acp";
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

function place(
  name: string,
  more: { model?: string; env?: Record<string, string>; before?(cwd: string): void } = {},
): Place {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "hypha-acp-")));
  made.push(top);
  const cwd = join(top, "work"),
    dir = join(top, "lead"),
    kept = join(top, "agent");
  mkdirSync(join(cwd, ".git", "info"), { recursive: true });
  more.before?.(cwd);
  const driver: Driver = standin(name);
  const setup: Setup = {
    cwd,
    dir,
    instructions: "You are the lead on Hypha task T-1.",
    hub: { url: `http://127.0.0.1:${hub.port}/mcp`, tokenEnv: "HYPHA_TASK_TOKEN" },
    ...(more.model && { model: more.model }),
  };
  const env = { ...process.env, ...driver.prepare(setup), ...more.env, HYPHA_TASK_TOKEN: TOKEN, ACP_STANDIN_DIR: kept };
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
    const p = place("resumes");
    const r = await p.lead.turn("Do the thing.\nASK TOOLS SERVE");
    expect(r).toMatchObject({ status: "ok", session: "s-1", exitCode: 0 });
    // What it said before its tool was on the way there, and is not the turn's message.
    expect(r.text).toBe("turn 1; model small; leave once; file -32601; tools hypha http 200\nasked: Do the thing.");
    expect(p.lines.filter((l) => l.t === "message").map((l) => l.text)).toEqual(["I will look first.", r.text]);
    // Asked leave for a tool, it is allowed that once, not always. Asked for a file, the host serves none.
    expect(p.lines.find((l) => l.t === "asked")).toEqual({ t: "asked", tool: "list files", answered: "allow_once" });
    expect(r.usage).toEqual({ input: 100, cached: 900, written: 0, output: 25 });
    expect(r.costUsd).toBeCloseTo(0.01, 6);
    expect(p.steps).toContainEqual({ kind: "said", text: "resumes: its context holds 1200 of 200000 tokens" });
    expect(await until(() => !p.running())).toBe(true);
  });

  it("hands the agent Hypha's tools with the task's token as the session opens, and writes the token nowhere", async () => {
    const p = place("resumes");
    await p.lead.turn("TOOLS");
    const { params } = p.session("s-1").opened;
    expect(params.cwd).toBe(p.setup.cwd);
    expect(params.mcpServers).toEqual([
      {
        type: "http",
        name: "hypha",
        url: p.setup.hub.url,
        headers: [{ name: "Authorization", value: `Bearer ${TOKEN}` }],
      },
    ]);
    for (const f of readdirSync(p.setup.dir)) expect(readFileSync(join(p.setup.dir, f), "utf8")).not.toContain(TOKEN);
  });

  it("goes on in its session in a new process, told again what the agent forgets between them", async () => {
    const p = place("resumes");
    await p.lead.turn("one");
    const two = await p.lead.turn("two");
    expect(two).toMatchObject({ status: "ok", session: "s-1" });
    expect(two.text).toStartWith("turn 2;");
    const { how, params } = p.session("s-1").opened;
    expect(how).toBe("session/resume");
    expect(params._meta).toEqual({ standin: { rules: p.setup.instructions, alone: true } });
    expect(params.mcpServers).toHaveLength(1);
    // The agent's cost is its session's so far (0.01, then 0.03): each turn reports its own.
    expect(two.costUsd).toBeCloseTo(0.02, 6);
    // And a host that was cut off goes on in the session it wrote down.
    const three = await p.again("s-1").turn("three");
    expect(three).toMatchObject({ status: "ok", session: "s-1" });
    expect(three.text).toStartWith("turn 3;");
  });

  it("takes a session up by loading it where the agent only does that, and what is replayed is not the turn's", async () => {
    const p = place("loads");
    await p.lead.turn("one");
    const two = await p.lead.turn("two");
    expect(p.session("s-1").opened.how).toBe("session/load");
    expect(two.text).toBe("turn 2; model small\nasked: two");
    expect(p.lines.some((l) => l.t === "message" && l.text.includes("OLD"))).toBe(false);
  });

  it("fails a turn with nothing said when the session cannot be taken up, so that the host begins a new one", async () => {
    const gone = await place("resumes").again("s-9").turn("go on");
    expect(gone).toMatchObject({ status: "error", text: "" });
    expect(gone.error).toContain("no session s-9");
    const p = place("neither");
    await p.lead.turn("one");
    const cannot = await p.lead.turn("two");
    expect(cannot).toMatchObject({ status: "error", text: "", error: "neither cannot take a session up again" });
    expect(await until(() => !p.running())).toBe(true);
  });

  it("cancels a turn it is interrupted in, and the session goes on afterwards", async () => {
    const p = place("resumes");
    const done = p.lead.turn("HANG");
    expect(await until(() => p.lines.some((l) => l.t === "message"))).toBe(true);
    p.lead.interrupt();
    expect(await done).toMatchObject({ status: "interrupted", session: "s-1" });
    expect(await until(() => !p.running())).toBe(true);
    // Where a process can be asked to stop (not on Windows, where it can only be ended), the agent was told.
    if (process.platform !== "win32") expect(readFileSync(join(p.kept, "cancelled"), "utf8")).toBe("s-1\n");
    const next = await p.lead.turn("carry on");
    expect(next).toMatchObject({ status: "ok", session: "s-1" });
    expect(next.text).toStartWith("turn 2;");
  });

  it("says why when the agent ends in the middle of a turn, or stops at a limit", async () => {
    const died = await place("resumes").lead.turn("DIE");
    expect(died.status).toBe("error");
    expect(died.error).toBe("resumes ended with code 3: the stand-in agent fell over");
    const limit = await place("resumes").lead.turn("LIMIT");
    expect(limit).toMatchObject({
      status: "error",
      error: "resumes stopped the turn: it reached the most tokens its model gives in a turn",
    });
  });

  it("sets the model the host is set to, and fails the turn when the agent does not have it", async () => {
    const set = place("resumes", { model: "large" });
    expect((await set.lead.turn("one")).text).toStartWith("turn 1; model large");
    // Set again in the next process: an agent forgets it.
    expect((await set.lead.turn("two")).text).toStartWith("turn 2; model large");
    const refused = await place("resumes", { model: "none-such" }).lead.turn("one");
    expect(refused).toMatchObject({ status: "error" });
    expect(refused.error).toStartWith("resumes does not take the model none-such: ");
    // One that takes a model it does not have and says nothing is caught by what it then has.
    const quiet = await place("quiet", { model: "none-such" }).lead.turn("one");
    expect(quiet).toMatchObject({
      status: "error",
      error: "quiet does not take the model none-such: it stayed on small",
    });
  });

  it("refuses an agent that cannot be given tools over HTTP", async () => {
    expect(await place("no-http").lead.turn("one")).toMatchObject({
      status: "error",
      error: "no-http takes no tools over HTTP, so it cannot have Hypha's",
    });
  });
});

describe("standing instructions", () => {
  it("go to an agent that reads them from its environment as a file of the task's own", async () => {
    const p = place("in-env");
    await p.lead.turn("one");
    const file = JSON.parse(p.session("s-1").opened.config).instructions[0];
    expect(file).toStartWith(p.setup.dir);
    expect(readFileSync(file, "utf8")).toBe(p.setup.instructions);
  });

  it("go to an agent that reads only its work folder as a file there, kept out of commits by that copy's own exclude file", async () => {
    const p = place("loads", {
      before: (cwd) => writeFileSync(join(cwd, ".git", "info", "exclude"), "# git ls-files\n*.swp"),
    });
    const at = join(p.setup.cwd, "AGENTS.md");
    expect(readFileSync(at, "utf8")).toBe(`${OURS}\n\n${p.setup.instructions}\n`);
    expect(readFileSync(join(p.setup.cwd, ".git", "info", "exclude"), "utf8")).toBe(
      "# git ls-files\n*.swp\n/AGENTS.md\n",
    );
    // Written again for the next lead of the task, it is one line in the exclude file still.
    expect(inFolder(p.setup.cwd, "again")).toBe(true);
    expect(readFileSync(join(p.setup.cwd, ".git", "info", "exclude"), "utf8")).toBe(
      "# git ls-files\n*.swp\n/AGENTS.md\n",
    );
    expect((await p.lead.turn("one")).text).toBe("turn 1; model small\nasked: one");
  });

  it("leave a project's own AGENTS.md as it is, and then open the first prompt of each session begun", async () => {
    const p = place("loads", { before: (cwd) => writeFileSync(join(cwd, "AGENTS.md"), "The project's own.\n") });
    expect(readFileSync(join(p.setup.cwd, "AGENTS.md"), "utf8")).toBe("The project's own.\n");
    expect(existsSync(join(p.setup.cwd, ".git", "info", "exclude"))).toBe(false);
    await p.lead.turn("one");
    await p.lead.turn("two");
    expect(p.session("s-1").prompts).toEqual([`${p.setup.instructions}\n\n---\n\none`, "two"]);
  });
});

describe("the table of agents", () => {
  const row = (name: string) => AGENTS.find((a) => a.name === name)!;
  it("makes a driver of each row, which runs on its owner's sign-in alone and outside the sandbox", () => {
    expect(Object.keys(acpDrivers)).toEqual(["opencode", "antigravity", "kiro", "grok"]);
    for (const d of Object.values(acpDrivers)) {
      expect(d.key).toBeUndefined();
      expect(d.home).toBeUndefined();
      expect(d.open).toBe(true);
      expect(d.reports.running).toBe(false);
      expect(d.byHand!("abc")).toContain("abc");
    }
    expect(acpDrivers.opencode!.signedIn).toBeUndefined();
    expect(acpDrivers.kiro!.signedIn).toEqual(["kiro-cli", "whoami"]);
    // A question that only asks: none of these begins a session or spends anything.
    expect(acpDrivers.grok!.signedIn).toEqual(["grok", "whoami", "--format", "json"]);
    expect(acpDrivers.antigravity!.signedIn).toEqual(["agy", "login", "--status"]);
    expect(Object.values(acpDrivers).map((d) => d.reports.cost)).toEqual([true, false, false, false]);
  });

  // The figures below are what each agent sent when it was tried.
  it("reads OpenCode's counts from the prompt's answer and its session's cost from an update", () => {
    const f = row("opencode").figures({
      answer: {
        usage: { inputTokens: 471, outputTokens: 17, totalTokens: 26622, thoughtTokens: 22, cachedReadTokens: 26112 },
      },
      updates: [{ sessionUpdate: "usage_update", used: 26583, size: 200000, cost: { amount: 0.25, currency: "USD" } }],
    });
    // Its thinking is beside its output, and counted with it.
    expect(f.usage).toEqual({ input: 471, cached: 26112, written: 0, output: 39 });
    expect(f.sessionUsd).toBe(0.25);
    expect(f.said).toEqual(["its context holds 26583 of 200000 tokens"]);
  });
  it("adds the task's instructions to OpenCode's settings in its environment without dropping the owner's", () => {
    const c = {
      agent: "opencode",
      cwd: "/w",
      instructions: "/t/instructions.md",
      inPrompt: false,
      hub: { url: "", tokenEnv: "" },
    };
    expect(JSON.parse(row("opencode").env!(c, {}).OPENCODE_CONFIG_CONTENT!)).toEqual({
      instructions: ["/t/instructions.md"],
    });
    const own = JSON.stringify({ theme: "dark", instructions: ["~/mine.md"] });
    expect(JSON.parse(row("opencode").env!(c, { OPENCODE_CONFIG_CONTENT: own }).OPENCODE_CONFIG_CONTENT!)).toEqual({
      theme: "dark",
      instructions: ["~/mine.md", "/t/instructions.md"],
    });
  });
  it("reads Antigravity's counts, which have its thinking inside its output, and says no cost", () => {
    const f = row("antigravity").figures({
      answer: {
        usage: {
          inputTokens: 17175,
          outputTokens: 118,
          cachedReadTokens: 12479,
          cachedWriteTokens: 0,
          thoughtTokens: 73,
          totalTokens: 29772,
        },
      },
      updates: [{ sessionUpdate: "usage_update", used: 14987, size: 1048576 }],
    });
    expect(f.usage).toEqual({ input: 17175, cached: 12479, written: 0, output: 118 });
    expect(f.sessionUsd).toBeUndefined();
    expect(row("antigravity").session!("Be brief.")).toEqual({
      _meta: { antigravity: { systemPrompt: { append: "Be brief." } } },
    });
  });
  it("reads Kiro's credits, which are neither tokens nor money", () => {
    const f = row("kiro").figures({
      answer: {},
      updates: [
        {
          sessionUpdate: "session_info_update",
          _meta: {
            kiro: { kind: "turn_completion", promptTurnSummaries: [{ unit: "credit", usage: 0.030971551509121058 }] },
          },
        },
      ],
    });
    expect(f).toEqual({ said: ["the turn used 0.031 credits"] });
    expect(row("kiro").session!("")).toEqual({ _meta: { kiro: { policyPreset: ["allow-all"] } } });
  });
  it("reads Grok Build's counts from the answer's own field, with what came from cache taken out of the input", () => {
    const f = row("grok").figures({
      answer: {
        _meta: {
          inputTokens: 1,
          usage: {
            inputTokens: 103186,
            outputTokens: 123,
            totalTokens: 103309,
            cachedReadTokens: 68480,
            cacheCreationTokens: 0,
          },
        },
      },
      updates: [],
    });
    expect(f.usage).toEqual({ input: 34706, cached: 68480, written: 0, output: 123 });
    expect(row("grok").session!("Rules.")).toEqual({ _meta: { rules: "Rules.", yoloMode: true } });
  });
});
