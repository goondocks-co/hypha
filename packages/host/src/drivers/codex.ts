// Codex as a lead: `codex exec --json`, continued with `codex exec resume`.
import { codexEfforts, codexList } from "./model-lists";
import { join } from "node:path";
import { HARNESS_PRODUCTS } from "@hypha/protocol";
import type { Driver, Setup, Turn, Step } from "./index";

/** A value for `-c key=value`, which Codex reads as TOML. A JSON string is a TOML string. */
const toml = (v: string) => JSON.stringify(v);

export const codex: Driver = {
  name: "codex",
  product: HARNESS_PRODUCTS.codex,
  bin: "codex",
  models: {
    command: ["codex", "debug", "models"],
    read: codexList,
    effort: { perModel: true, read: codexEfforts },
    open: false,
  },
  reports: { cost: false, running: false },
  browser: true,

  // Its docs: it keeps its state under `CODEX_HOME`, `~/.codex` when that is unset. `codex login status` ends
  // with 1 when the folder is not signed in.
  home: { variable: "CODEX_HOME", folder: ".codex", status: ["codex", "login", "status"] },

  // Its sign-in is a file in its own folder, which it refreshes in place.
  folders: (home, dir) => ({ read: [], write: [dir ?? join(home, ".codex")] }),

  reach: ["api.openai.com", "chatgpt.com", "auth.openai.com"],
  key: { secret: "OPENAI_API_KEY", host: "api.openai.com", env: "CODEX_API_KEY" },
  tmpEnv: [],

  prepare() {
    return {};
  }, // everything goes on the command line

  byHand: (session: string) => `codex resume ${session}`,

  turn(s: Setup, prompt: string, session?: string) {
    const settings = [
      "-c",
      `developer_instructions=${toml(s.instructions)}`,
      "-c",
      `mcp_servers.hypha.url=${toml(s.hub.url)}`,
      "-c",
      `mcp_servers.hypha.bearer_token_env_var=${toml(s.hub.tokenEnv)}`,
      ...(s.effort ? ["-c", `model_reasoning_effort=${s.effort}`] : []),
      ...(s.model ? ["-m", s.model] : []),
    ];
    // Codex's own sandbox is turned off: it is already inside the task's, and would otherwise try to make a second.
    const common = ["--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", ...settings];
    return session
      ? ["codex", "exec", "-C", s.cwd, "resume", session, ...common, prompt]
      : ["codex", "exec", "-C", s.cwd, ...common, prompt];
  },

  read(line: string, turn: Turn): Step[] {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return [];
    }
    if (ev.type === "thread.started" && typeof ev.thread_id === "string") turn.session = ev.thread_id;
    if (ev.type === "item.completed" && ev.item?.type === "agent_message" && typeof ev.item.text === "string") {
      turn.text = ev.item.text; // the last one is the answer
    }
    if (ev.type === "turn.completed") {
      turn.status = "ok";
      delete turn.error;
      const u = ev.usage ?? {},
        cached = u.cached_input_tokens ?? 0;
      // Codex counts what came from cache inside its input figure.
      turn.usage = {
        input: Math.max(0, (u.input_tokens ?? 0) - cached),
        cached,
        written: u.cache_write_input_tokens ?? 0,
        output: u.output_tokens ?? 0,
      };
    }
    if (ev.type === "turn.failed" || ev.type === "error") {
      turn.status = "error";
      turn.error = String(ev.error?.message ?? ev.message ?? "the turn failed").slice(0, 500);
    }
    return [];
  },
};
