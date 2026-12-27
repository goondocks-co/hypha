// The agent that answers for a machine, with a stand-in harness and hub: what a turn is given, and when a message counts as read.
import { expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../src/config";
import type { Driver } from "../src/drivers";
import type { Hub } from "../src/hub";
import { machineAgent, type StandingDeps } from "../src/standing";

const said = (id: number, text: string) => ({ id, kind: "message", taskId: null, body: { text, conversation: "C-1" } });

it("answers in one session from message to message, and counts one as read only when its turn has ended", async () => {
  const pending: any[] = [said(1, "What can you do?")],
    calls: { tool: string; args: any }[] = [],
    turns: { prompt: string; session?: string }[] = [],
    stop = new AbortController();
  let fails = 0;
  const hub = {
    async call(tool: string, args: any) {
      calls.push({ tool, args });
      if (tool !== "inbox") return { ok: true };
      for (const id of args.ack)
        pending.splice(
          pending.findIndex((x) => x.id === id),
          1,
        );
      // A host that stopped in the middle is given again what it had not said was read.
      if (args.ack[0] === 1) pending.push(said(2, "And now?"), { id: 3, kind: "offer", taskId: "T-7", body: {} });
      if (args.ack[0] === 2) pending.push(said(4, "Still there?"));
      if (args.ack[0] === 4) stop.abort();
      return { ok: true, items: [...pending] };
    },
  } as unknown as Hub;
  const driver = {
    name: "claude",
    bin: "claude",
    prepare: () => ({}),
    turn: (_: unknown, prompt: string, session?: string) => (turns.push({ prompt, ...(session && { session }) }), []),
    read(line: string, turn: any) {
      Object.assign(turn, JSON.parse(line));
      return [];
    },
  } as unknown as Driver;
  const d: StandingDeps = {
    cfg: { ...defaults(), name: "mac", available: true },
    hub,
    hubUrl: "https://hub.example.test/mcp",
    token: "w.made-up",
    driver: () => driver,
    account: () => null,
    env: {},
    start() {
      // The third message finds its session gone, and is answered in a new one.
      const gone = turns.length === 3 && !fails++;
      const line = gone
        ? { status: "error", error: "no such session" }
        : { status: "ok", text: `noted ${turns.length}`, session: "s1" };
      return Bun.spawn([process.execPath, "-e", `console.log(${JSON.stringify(JSON.stringify(line))})`], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    },
    end: (p) => p.kill(),
    dir: mkdtempSync(join(tmpdir(), "hypha-agent-")),
    log() {},
  };
  const agent = machineAgent(d);
  await agent.declare();
  expect(calls[0]!.args).toMatchObject({ agent: "mac-agent", available: true, card: { host: "mac" } });
  await agent.serve(stop.signal, () => Promise.resolve());

  expect(turns.map((t) => t.session)).toEqual([undefined, "s1", "s1", undefined]);
  for (const [i, text] of ["What can you do?", "And now?", "Still there?", "Still there?"].entries())
    expect(turns[i]!.prompt).toContain(text);
  expect(turns[3]!.prompt).toContain("noted 2"); // a new session begins with what the one before had noted
  expect(calls.filter((x) => x.tool === "decline").map((x) => x.args.task_id)).toEqual(["T-7"]); // work is the machine's

  // A machine that takes no work, or keeps its owner's work in the sandbox, has none.
  d.cfg.available = false;
  expect(agent.answering()).toBeNull();
  await agent.declare();
  expect(calls.at(-1)!.args).toMatchObject({ kind: "standing", available: false });
});
