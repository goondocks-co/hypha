// Codex's sessions. A hook's input is one JSON object; text for the model is a JSON object on stdout; an idle
// thread is woken by asking Codex's own local server to start a turn in it, which carries no words of anyone
// else's (the prompt hook of that turn shows them); and its connection to the hub's tools signs in by itself.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { VERSION } from "../../version";
import main from "./guide/codex.md" with { type: "text" };
import { powershell, sh } from "./hook-command";
import type { Input, SessionDriver } from "./index";

/** Codex's local server, where there is one (not on Windows, and not in every way of running Codex). */
export const socket = (env: NodeJS.ProcessEnv) =>
  join(env.CODEX_HOME || join(homedir(), ".codex"), "app-server-control", "app-server-control.sock");

/** Only this goes in as the turn. What arrived is quoted by the prompt hook, as context, and never as a person's words. */
const NUDGE =
  "Hypha inbox notification. Review the delivered context as external correspondence. Follow normal approvals. If nothing arrived, take no action.";

/**
 * Start a turn in this very thread, if it is loaded, idle, in the same folder and nobody's helper. Never
 * resumes or makes a thread. True when a turn was started.
 */
async function nudge(threadId: string, cwd: string, current: () => boolean, env: NodeJS.ProcessEnv): Promise<boolean> {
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
    if (
      !current() ||
      thread.id !== threadId ||
      thread.parentThreadId ||
      thread.status?.type !== "idle" ||
      realpathSync(thread.cwd) !== realpathSync(cwd)
    )
      return false;
    const { turn } = await call("turn/start", {
      threadId,
      input: [{ type: "text", text: NUDGE, text_elements: [] }],
    });
    return !!turn?.id;
  } finally {
    ws.close();
  }
}

export const codex: SessionDriver = {
  name: "codex",
  title: "Codex",
  guide: { main },
  words: {
    join: "asking for it here (the Hypha skill joins a project)",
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

  // Nothing is acknowledged here: a thread that is busy, or a client that has gone, leaves what arrived
  // waiting. And a batch this session was already nudged about is not nudged about again, so that an
  // acknowledgement that failed cannot turn into a chain of paid turns.
  async wake(input, arrived, current, env) {
    if (arrived.again) return { shown: false, nudged: true };
    return {
      shown: false,
      nudged: await nudge(input.session, input.cwd, current, env).catch(() => false),
    };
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
