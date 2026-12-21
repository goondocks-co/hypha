// Pi as a lead: `pi -p --mode json`, continued with `--session`. Tried with 1.10.0.
//
// Pi does not speak the Agent Client Protocol itself, so it is not a row in that driver's table (acp.ts): it
// is led on its own commands, as Claude Code and Codex are. What it is given for a task is two files in the
// task's own folder, named on its command line. Nothing is written in Pi's folders or in the project's copy.
import { piList } from "./model-lists";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_PRODUCTS } from "@hypha/protocol";
import type { Driver, Setup, Step, Turn } from "./index";

const files = (s: Setup) => ({ instructions: join(s.dir, "instructions.md"), tools: join(s.dir, "hypha-tools.js") });

const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * Hypha's tools, as a Pi extension: Pi's way to be given an MCP server for one run with nothing saved. The
 * token is named, not written: Pi puts its value in when it connects, from its own environment. `direct`:
 * the tools are said to the model as Pi's own are, not left for it to look up.
 */
export const extension = (hub: Setup["hub"]): string =>
  `// Written by Hypha for one task: Hypha's tools for the lead. Loaded with \`pi -e\`, and saved nowhere by Pi.
export default function (pi) {
  pi.registerMcpServer("hypha", ${JSON.stringify({
    url: hub.url,
    headers: { Authorization: `Bearer \${${hub.tokenEnv}}` },
    exposure: "direct",
  })});
}
`;

const PI_MODELS = ["pi", "--list-models"];

export const pi: Driver = {
  name: "pi",
  product: HARNESS_PRODUCTS.pi,
  bin: "pi",
  models: { command: PI_MODELS, read: piList, open: true },
  // A turn's figures are that turn's alone, one for each message of the model's. The cost is Pi's own
  // reckoning from its price list, which for a subscription is not what anyone is billed.
  reports: { cost: true, running: false },

  // Pi is signed in to model providers, and which one it uses is its owner's setting: there is no one
  // provider to ask about, and `pi auth check` asks about one that is named. So it is asked for the models
  // it could use now, which starts no session, and it ends with 0 whether or not there are any.
  signedIn: PI_MODELS,
  // It says in a line of its own when there are none, and lists them otherwise.
  ready: (printed) => printed.trim() !== "" && !/^\s*No models available/m.test(printed),

  // Not started inside the sandbox yet, nor on a lent key: it leads only the owner's work outside the sandbox,
  // using the sign-ins Pi already has.
  open: true,
  folders: () => ({ read: [], write: [] }),
  reach: [],
  tmpEnv: [],

  prepare(s: Setup) {
    const f = files(s);
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(f.instructions, s.instructions);
    writeFileSync(f.tools, extension(s.hub));
    return {};
  },

  byHand: (session: string) => `pi --session ${session}`,

  turn(s: Setup, prompt: string, session?: string) {
    const f = files(s);
    return [
      "pi",
      "-p",
      "--mode",
      "json",
      // Beside Pi's own system prompt and whatever the project's context files say.
      "--append-system-prompt",
      f.instructions,
      "--extension",
      f.tools,
      ...(s.model ? ["--model", s.model] : []),
      // By its id, which fails when the session is gone: `--session-id` would begin an empty one in its place.
      ...(session ? ["--session", session] : []),
      // The prompt is a message whatever it begins with: after `--` a dash is no option, and a word that
      // begins with `@` would still be read as a file to attach, so such a prompt is given a line before it.
      "--",
      prompt.startsWith("@") ? `\n${prompt}` : prompt,
    ];
  },

  read(line: string, turn: Turn): Step[] {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return [];
    }
    if (!ev || typeof ev !== "object") return [];
    // The first line of a run names its session, a new one or the one taken up again.
    if (ev.type === "session" && typeof ev.id === "string") turn.session = ev.id;
    const m = ev.type === "message_end" ? ev.message : undefined;
    if (m?.role === "assistant") {
      // What it said last is its answer: what came before a tool was on the way there.
      const text = (Array.isArray(m.content) ? m.content : [])
        .filter((b: any) => b?.type === "text" && typeof b.text === "string")
        .map((b: any) => b.text)
        .join("")
        .trim();
      if (text) turn.text = text;
      // Each message of the model's carries what that one call used: the turn's figure is their sum. What
      // came from cache is beside the input, not in it.
      const u = m.usage;
      if (u && typeof u === "object") {
        const was = turn.usage ?? { input: 0, cached: 0, written: 0, output: 0 };
        turn.usage = {
          input: was.input + n(u.input),
          cached: was.cached + n(u.cacheRead),
          written: was.written + n(u.cacheWrite),
          output: was.output + n(u.output),
        };
        if (typeof u.cost?.total === "number") turn.costUsd = (turn.costUsd ?? 0) + u.cost.total;
      }
      // A call that failed may be tried again by Pi itself: only the last one says how the turn went.
      if (m.stopReason === "error" || m.stopReason === "aborted")
        turn.error = String(m.errorMessage ?? `the model's answer ended as ${m.stopReason}`).slice(0, 500);
      else delete turn.error;
    }
    // `agent_end` closes one run of the model, after which Pi may still try again or make room and go on;
    // `agent_settled` says it will do no more. A Pi that says only the first is believed at that.
    if ((ev.type === "agent_end" && ev.willRetry !== true) || ev.type === "agent_settled") {
      if (ev.aborted === true && !turn.error) turn.error = "the turn was aborted";
      turn.status = turn.error ? "error" : "ok";
    }
    return [];
  },
};
