// What a hub answers a host through one task's life, call by call, and what its tools take.
//
// A host's program moves to each release by itself; a hub is updated by whoever deployed it. So a program is
// often newer than its hub, and the host's tests run this program against the answers of the oldest hub release
// it is held to work with, kept as text: packages/host/test/hub-<release>/tools.json. This is where that text
// comes from and what keeps it honest: the same calls are made here to the real hub, and it must still take
// every call and give every answer the text holds. It may take and give more. An answer taken away or changed
// is one a released program reads: that is a change of protocol (PROTOCOL_VERSION), not of a test.
//
// To keep the answers of a later hub release: check that release out, set KEEP below to true, run this file,
// and save what it prints as the host tests' hub-<that release>/tools.json (see HUB_FROM in the host).
import { env, runInDurableObject } from "cloudflare:test";
import { used } from "./used";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PROTOCOL_VERSION, HUB_TOOLS as TOOLS, type ToolName } from "@hypha/protocol";
import root from "../../../package.json";
import kept from "../../host/test/hub-0.5/tools.json";
import * as api from "../src/api";
import type { Ctx } from "../src/db";
import * as people from "../src/people";
import * as tasks from "../src/tasks";

const KEEP = false;

type Answers = Record<string, { tool: string; args: unknown; answer: any }>;

/** One task from offer to result, and one said no to, as packages/host makes the calls. */
async function play(): Promise<Answers> {
  const stub = await used(env.HUB.getByName("held"));
  return runInDurableObject(stub, async (_obj, state) => {
    const clock = { at: 1_800_000_000_000 },
      c: Ctx = { sql: state.storage.sql, now: () => clock.at };
    const who = (await people.whoIs(c, await people.issue(c, "U1", "test")))!;
    const out: Answers = {};
    const call = async (name: string, tool: string, args: unknown) => {
      const answer = await api.call(c, who, tool, args);
      out[name] = { tool, args, answer };
      return answer as any;
    };
    await call("whoami", "whoami", {});
    await call("declare", "declare", {
      agent: "bench",
      kind: "host",
      available: true,
      card: {
        description: "Takes work on 1 project, led by stand-in.",
        projects: ["acme/app"],
        harnesses: ["stand-in"],
        lead: "stand-in",
        tasks: { limit: 2, running: 0, waiting: 0 },
        confined: false,
        canConfine: false,
        pool: false,
        platform: "linux",
      },
    });
    await call("inbox: nothing", "inbox", { agent: "bench", ack: [], wait_s: 0 });
    // A session of the same person's opens the work, so the host asks whose that agent is.
    await api.call(c, who, "declare", { agent: "app-ann", kind: "session" });
    await api.call(c, who, "create_task", {
      agent: "app-ann",
      ask: "Add a file called made.txt",
      project: "acme/app",
      assignee: "bench",
    });
    const offered = await call("inbox: an offer", "inbox", { agent: "bench", ack: [], wait_s: 0 });
    await call("get_task: offered", "get_task", { task_id: "T-1" });
    await call("agents", "agents", {});
    const { epoch } = await call("claim", "claim", { agent: "bench", task_id: "T-1" });
    const held = { agent: "bench", task_id: "T-1", epoch };
    await call("claim: taken already", "claim", { agent: "bench", task_id: "T-1" });
    await call("inbox: the offer dealt with", "inbox", { agent: "bench", ack: [offered.items[0].id], wait_s: 0 });
    await call("task_token", "task_token", { ...held, lead: "bench-lead" });
    clock.at += 30_000;
    await call("renew", "renew", held);
    await call("post", "post", {
      ...held,
      kind: "usage",
      text: JSON.stringify({
        run: epoch,
        counted: [
          {
            secret: "EXAMPLE_API_KEY",
            host: "api.example.test",
            model: "made-up-model",
            input: 10,
            cached: 0,
            written: 0,
            output: 5,
            calls: 1,
          },
        ],
        reported: { harness: "stand-in", input: 10, cached: 0, written: 0, output: 5, costUsd: null },
      }),
    });
    await call("post: a decision", "post", { ...held, kind: "decision", text: "Use a text file." });
    await call("ask_human", "ask_human", { ...held, question: "Tabs or spaces?" });
    tasks.answer(c, "T-1", "person:U1", "Spaces.");
    const answered = await call("inbox: an answer", "inbox", { agent: "bench", ack: [], wait_s: 0 });
    await call("inbox: the answer dealt with", "inbox", { agent: "bench", ack: [answered.items[0].id], wait_s: 0 });
    await call("get_task: in hand", "get_task", { task_id: "T-1" });
    await call("complete", "complete", { ...held, state: "completed", result: "Used spaces." });
    await call("renew: after the end", "renew", held);
    // Work for a project the host has no checkout of: it says no, and why.
    await api.call(c, who, "create_task", {
      agent: "app-ann",
      ask: "Fix the site",
      project: "acme/site",
      assignee: "bench",
    });
    await call("inbox: an offer for another project", "inbox", { agent: "bench", ack: [], wait_s: 0 });
    await call("get_task: for another project", "get_task", { task_id: "T-2" });
    await call("decline", "decline", {
      agent: "bench",
      task_id: "T-2",
      reason: "`bench` has no checkout of acme/site.",
    });
    return out;
  });
}

/** What is made up anew each time is not part of an answer: the lead's own access to its task, and a task's trace. */
const steady = (a: Answers): Answers =>
  JSON.parse(JSON.stringify(a), (k, v) =>
    typeof v !== "string"
      ? v
      : k === "token"
        ? "hyt_made_up"
        : k === "traceparent"
          ? "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01"
          : v,
  );

describe("what a host is answered", () => {
  it("is still everything the kept answers of 0.5 hold, for the same calls", async () => {
    const now = steady(await play());
    const all = {
      release: root.version,
      protocol: PROTOCOL_VERSION,
      tools: Object.fromEntries(
        (Object.keys(TOOLS) as ToolName[]).map((name) => [name, z.toJSONSchema(TOOLS[name].input)]),
      ),
      answers: now,
    };
    if (KEEP) console.log(`KEPT ${JSON.stringify(all)}`);
    expect(all.protocol).toBe(kept.protocol);
    // Every call the text holds is one this hub still takes, as it was made.
    for (const [name, k] of Object.entries(kept.answers as Answers)) {
      expect([name, TOOLS[k.tool as ToolName].input.safeParse(k.args).success]).toEqual([name, true]);
      expect([name, now[name]?.answer]).toMatchObject([name, k.answer]);
    }
  });
});
