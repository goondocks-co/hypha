// The stand-in agent (acp-agent.ts), as a row beside the real ones.
import { join } from "node:path";
import { acp, type Agent } from "../src/drivers/acp";

const row: Agent = {
  name: "resumes",
  product: "resumes",
  // The test's own runtime, which is a program on every system: the stand-in is a file it runs.
  bin: process.execPath,
  speak: [join(import.meta.dir, "acp-agent.ts")],
  instructions: "session",
  session: (text) => ({ _meta: { standin: { rules: text, alone: true } } }),
  env: () => ({}),
  cost: true,
  figures({ answer, updates }) {
    const u = answer.usage,
      last = updates.filter((x) => x.sessionUpdate === "usage_update").pop();
    return {
      ...(u && {
        usage: {
          input: u.inputTokens,
          cached: u.cachedReadTokens,
          written: 0,
          output: u.outputTokens + u.thoughtTokens,
        },
      }),
      ...(last && { sessionUsd: last.cost.amount, said: [`its context holds ${last.used} of ${last.size} tokens`] }),
    };
  },
  byHand: (session) => `stand-in --session ${session}`,
  remove: "stand-in delete <id>",
};

export const STANDINS = [row];

/** Its driver: its turns are the client the tests start (acp-client.ts). */
export const standin = () => acp(row, [process.execPath, join(import.meta.dir, "acp-client.ts")]);
