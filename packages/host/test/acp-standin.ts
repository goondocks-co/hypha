// Rows for the stand-in agent (acp-agent.ts), one for each way a real agent differs: how it takes a session
// up again, and how it takes its instructions.
import { join } from "node:path";
import { acp, type Agent } from "../src/drivers/acp";

const row = (name: string, can: string, more: Partial<Agent> = {}): Agent => ({
  name,
  product: name,
  // The test's own runtime, which is a program on every system: the stand-in is a file it runs.
  bin: process.execPath,
  speak: [join(import.meta.dir, "acp-agent.ts")],
  instructions: "session",
  session: (text) => ({ _meta: { standin: { rules: text, alone: true } } }),
  env: () => ({ ACP_STANDIN_CAN: can }),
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
  ...more,
});

export const STANDINS: Agent[] = [
  row("resumes", "resume"),
  row("loads", "load", { instructions: "file", session: () => ({}) }),
  row("neither", ""),
  row("quiet", "resume,quiet-model"),
  row("no-http", "resume,no-http"),
  row("in-env", "resume", {
    instructions: "env",
    session: () => ({}),
    env: (c) => ({
      ACP_STANDIN_CAN: "resume",
      STANDIN_CONFIG_CONTENT: JSON.stringify({ instructions: [c.instructions] }),
    }),
  }),
];

/** The driver for one of them: its turns are the client the tests start (acp-client.ts). */
export const standin = (name: string) =>
  acp(
    STANDINS.find((a) => a.name === name)!,
    [process.execPath, join(import.meta.dir, "acp-client.ts")],
  );
