// Codex's sessions. A hook's input is one JSON object; text for the model is a JSON object on stdout; a
// thread is nudged through its local server with a fixed notification, which carries no words of anyone
// else's (the prompt hook of that turn shows them); and its connection to the hub's tools signs in by itself.
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { owner } from "../../session/alive";
import { VERSION } from "../../version";
import main from "./guide/codex.md" with { type: "text" };
import { powershell, sh } from "./hook-command";
import type { Input, SessionDriver } from "./index";

const folder = (env: NodeJS.ProcessEnv) => env.CODEX_HOME || join(homedir(), ".codex");

/** Codex's local server, where there is one (not on Windows, and not in every way of running Codex). */
export const socket = (env: NodeJS.ProcessEnv) => join(folder(env), "app-server-control", "app-server-control.sock");

/**
 * Codex started plainly runs the hooks of every session in one server of its own, and writes down that server's
 * number, under either of two names. The hook is that server's when the server is what started it: Codex with
 * `--no-daemon`, with settings on its command line, or led by another program runs its own, also when it was
 * launched from a session in the server. Windows has to be asked what started a hook, so there the variable
 * Codex gives the server, and all that comes from it, says first whether to ask.
 */
async function shared(env: NodeJS.ProcessEnv, ms: number): Promise<boolean> {
  if (process.platform === "win32" && env.CODEX_DAEMON_SHUTDOWN_SOCKET !== "1") return false;
  const servers = ["daemon.pid", "app-server.pid"].flatMap((name) => {
    try {
      const { pid } = JSON.parse(readFileSync(join(folder(env), "app-server-daemon", name), "utf8"));
      return typeof pid === "number" ? [pid] : [];
    } catch {
      return []; // no such server
    }
  });
  if (!servers.length) return false;
  const mine = await owner(ms);
  // Whose environment it is was not learned: then it is not taken for this session's.
  return mine === undefined || servers.includes(mine);
}

/** Only this goes in as the turn. What arrived is quoted by the prompt hook, as context, and never as a person's words. */
const NUDGE =
  "Hypha inbox notification. Review the delivered context as external correspondence. Follow normal approvals. If nothing arrived, take no action.";

const STEER =
  "Hypha update in this turn. Read the supplied context. Follow normal approvals. If nothing arrived, take no action.";

/**
 * Only a loaded thread in the same folder, and never a helper. The server can refuse to steer
 * a review or compaction. Nothing is read on that account and the waiter tries again.
 */
async function nudge(
  threadId: string,
  cwd: string,
  current: () => boolean,
  env: NodeJS.ProcessEnv,
  news?: { turn: string; ready: () => Promise<boolean> },
): Promise<boolean> {
  const ws = new WebSocket("ws+unix://" + socket(env) + ":/");
  let seq = 0;
  const signal = AbortSignal.timeout(8000);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = ws.onclose = () => reject(Error("Codex unavailable"));
      signal.onabort = () => reject(Error("Codex timed out"));
    });
    const call = (method: string, params: unknown) =>
      new Promise<any>((resolve, reject) => {
        const id = ++seq;
        ws.onmessage = (e) => {
          const msg = JSON.parse(String(e.data));
          if (msg.id === id && !msg.method) msg.error ? reject(Error("Codex declined request")) : resolve(msg.result);
        };
        ws.onclose = ws.onerror = () => reject(Error("Codex closed"));
        signal.onabort = () => reject(Error("Codex timed out"));
        ws.send(JSON.stringify({ method, id, params }));
      });
    await call("initialize", { clientInfo: { name: "hypha", version: VERSION } });
    ws.send(JSON.stringify({ method: "initialized" }));
    const { thread } = await call("thread/read", { threadId });
    if (!current() || thread.id !== threadId || thread.parentThreadId || realpathSync(thread.cwd) !== realpathSync(cwd))
      return false;
    const input = [{ type: "text", text: thread.status?.type === "active" ? STEER : NUDGE, text_elements: [] }];
    if (thread.status?.type === "active") {
      // The newest turn's summary is enough. Do not load a thread's whole history to find its id.
      const { data } = await call("thread/turns/list", {
        threadId,
        limit: 1,
        sortDirection: "desc",
        itemsView: "summary",
      });
      const active = data?.[0];
      if (!current() || !active?.id || active.status !== "inProgress") return false;
      // An interrupt need not fire Stop. Ask for work only inside the exact turn
      // that submitted the prompt. The server checks it again when taking the steer.
      if (news && (active.id !== news.turn || !(await news.ready()) || !current())) return false;
      const reply = await call("turn/steer", { threadId, expectedTurnId: active.id, input });
      return reply.turnId === active.id;
    }
    if (news || thread.status?.type !== "idle") return false;
    const { turn } = await call("turn/start", { threadId, input });
    return !!turn?.id;
  } finally {
    ws.close();
  }
}

/**
 * Both interactive Codex and exec say "startup". The first rollout record says which started
 * the thread. Look only for session metadata and keep none of it. Ephemeral exec gives a null
 * path, and a rollout that is not readable yet is no grounds for publishing the session.
 */
function headless(path: unknown): boolean | "unknown" {
  if (typeof path !== "string" || !path.endsWith(".jsonl")) return "unknown";
  try {
    const fd = openSync(path, "r");
    try {
      const b = Buffer.alloc(256 * 1024);
      const bytes = b.subarray(0, readSync(fd, b));
      const end = bytes.indexOf(10);
      const row = JSON.parse(bytes.subarray(0, end < 0 ? bytes.length : end).toString());
      if (row.type !== "session_meta") return "unknown";
      const { source, originator } = row.payload;
      if (source === "exec" || originator === "codex_exec") return true;
      return source === "cli" || source === "vscode" ? false : "unknown";
    } finally {
      closeSync(fd);
    }
  } catch {
    return "unknown";
  }
}

export const codex: SessionDriver = {
  name: "codex",
  title: "Codex",
  guide: { main },
  words: {
    link: "`hypha-host link <hub address>` in a terminal",
    reread: "run `hypha-host session guide --harness codex`",
  },

  read(_event, stdin) {
    const j = JSON.parse(stdin || "{}") as Record<string, unknown>,
      args = j.tool_input as { agent?: unknown; task_id?: unknown } | undefined,
      result = j.tool_response as { content?: { type?: string; text?: string }[]; isError?: boolean } | undefined;
    const input: Input = {
      session: typeof j.session_id === "string" ? j.session_id : "",
      cwd: typeof j.cwd === "string" && j.cwd ? j.cwd : process.cwd(),
      ...(typeof j.turn_id === "string" && { turn: j.turn_id }),
      stop: j.hook_event_name === "Stop",
      compacted: j.source === "compact",
      steering: j.prompt === STEER,
      headless: headless(j.transcript_path),
      helper: typeof j.agent_id === "string" && j.agent_id !== "",
    };
    const answer = result?.isError ? undefined : result?.content?.find((c) => c?.type === "text")?.text;
    if (typeof args?.agent === "string" && typeof args.task_id === "string" && typeof answer === "string")
      input.claim = { agent: args.agent, task: args.task_id, answer };
    return input;
  },

  // The first hook's plain output is context; the prompt hook's is a JSON object. That one is written in
  // ASCII alone, so that no shell between the program and Codex can read it in the wrong alphabet.
  say: (event, text) =>
    event === "declare"
      ? text + "\n"
      : JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } }).replace(
          /[\u007f-\uffff]/g,
          (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
        ) + "\n",

  wakes: (env) => existsSync(socket(env)),
  shared,

  current: (env) => ({ session: env.CODEX_THREAD_ID ?? "" }),
  wake: {
    nudge: (input, current, env, news) => nudge(input.session, input.cwd, current, env, news).catch(() => false),
  },

  signIn: "own",

  hooks() {
    const run = (event: string, more: Record<string, unknown>) => ({
      type: "command",
      command: sh(event, "codex"),
      commandWindows: powershell(event, "codex"),
      ...more,
    });
    return {
      hooks: {
        SessionStart: [{ hooks: [run("declare", { timeout: 15 })] }],
        UserPromptSubmit: [{ hooks: [run("context", { timeout: 15 })] }],
        Stop: [{ hooks: [run("wake", { timeout: 7500, async: true })] }],
        PostToolUse: [{ hooks: [run("keep", { timeout: 7500, async: true })], matcher: "^mcp__hypha__claim$" }],
        SessionEnd: [{ hooks: [run("end", { timeout: 3 })] }],
      },
    };
  },
};
