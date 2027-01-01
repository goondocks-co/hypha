// Claude Code's sessions. A hook's input is one JSON object; its plain output on the first hook and the prompt
// hook is given to the model; a background hook that ends with code 2 wakes an idle session with what it wrote
// on stderr; and the plugin's connection to the hub's tools signs in with this machine's sign-in, which the
// `headers` action hands it.
import { join } from "node:path";
import { questions } from "./questions";
import { appendFileSync, readFileSync } from "node:fs";
import main from "./guide/claude.md" with { type: "text" };
import tools from "./guide/claude-tools.md" with { type: "text" };
import { either, headers } from "./hook-command";
import type { Input, SessionDriver } from "./index";

/** The text of a tool's answer. Claude Code gives an MCP tool's answer as its list of parts, or as one string. */
function text(response: unknown): string | undefined {
  if (typeof response === "string") return response;
  const parts = Array.isArray(response) ? response : (response as { content?: unknown } | null)?.content;
  if (!Array.isArray(parts)) return undefined;
  return (parts as { type?: string; text?: string }[]).find((p) => p?.type === "text" && typeof p.text === "string")
    ?.text;
}

// An open session still runs the hooks of the plugin it started with.
// Leave ten seconds to close the question before Claude Code ends the hook.
function limit(root?: string) {
  if (root) {
    try {
      const file = JSON.parse(readFileSync(join(root, "hooks", "hooks.json"), "utf8"));
      const seconds = file.hooks.PermissionRequest[0].hooks[0].timeout;
      if (Number.isSafeInteger(seconds) && seconds > 0) return Math.max(0, seconds - 10) * 1000;
    } catch {
      // The earlier plugin allowed ten minutes.
    }
  }
  return 590_000;
}

export const claude: SessionDriver = {
  name: "claude",
  title: "Claude Code",
  words: { link: "/hypha:link", reread: "load the Hypha skill again (`hypha:hypha`)" },
  guide: { main, tools },

  current: (env) => ({
    session: env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID || "",
    // A background session has nobody at it when it starts, and is still one its person opens and talks to.
    headless:
      (env.CLAUDE_CODE_SESSION_ATTENDED === "0" && !env.CLAUDE_JOB_DIR) ||
      /^sdk(?:-|$)/.test(env.CLAUDE_CODE_ENTRYPOINT ?? ""),
  }),

  read(_event, stdin, env) {
    const j = JSON.parse(stdin || "{}") as Record<string, unknown>,
      args = j.tool_input as { agent?: unknown; task_id?: unknown; questions?: unknown } | undefined,
      answer = text(j.tool_response);
    const input: Input = {
      session: typeof j.session_id === "string" ? j.session_id : "",
      cwd: typeof j.cwd === "string" && j.cwd ? j.cwd : process.cwd(),
      stop: j.hook_event_name === "Stop",
      ...(typeof j.last_assistant_message === "string" && { last: j.last_assistant_message }),
      ...(typeof j.prompt_id === "string" && { prompt: j.prompt_id }),
      compacted: j.source === "compact",
      typed: typeof j.prompt === "string" && !/^\s*(<task-notification>|\[SYSTEM NOTIFICATION)/.test(j.prompt),
      headless: this.current(env).headless === true,
      // `claude -p`. A program that uses the SDK can keep a session open between turns, and calls itself otherwise.
      once: env.CLAUDE_CODE_ENTRYPOINT === "sdk-cli",
      helper: typeof j.agent_id === "string" && j.agent_id !== "",
    };
    if (
      j.hook_event_name === "PermissionRequest" &&
      typeof j.tool_name === "string" &&
      j.tool_name &&
      args &&
      typeof args === "object" &&
      !Array.isArray(args)
    ) {
      const reason = j.permission_reason ?? j.permission_decision_reason ?? j.decision_reason ?? j.reason;
      const tool = j.tool_name,
        automatic = j.permission_mode === "bypassPermissions";
      const set = tool === "AskUserQuestion" ? questions(args.questions, "question") : undefined;
      input.permission = {
        question: {
          tool,
          input: args,
          automatic,
          ...(typeof reason === "string" && { reason }),
          ...(input.helper && { worker: String(j.agent_id) }),
          ...(set && { questions: set.list }),
        },
        limit: automatic ? 115_000 : limit(env.CLAUDE_PLUGIN_ROOT),
        answer(value, out) {
          if (tool === "ExitPlanMode" || (tool === "AskUserQuestion" && !set)) return false;
          const decision = Array.isArray(value)
            ? {
                behavior: "allow",
                updatedInput: {
                  ...args,
                  answers: Object.fromEntries(set!.keys.map((key, i) => [key, value[i]!.join(", ")])),
                },
              }
            : value === "allow"
              ? { behavior: value }
              : { behavior: value, message: "Denied in Slack." };
          out(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }) + "\n");
          return true;
        },
      };
    }
    if (j.hook_event_name === "PermissionDenied" && typeof j.tool_name === "string") {
      const does = j.tool_input as { command?: unknown } | undefined;
      input.blocked = {
        call: typeof does?.command === "string" ? does.command : `${j.tool_name} ${JSON.stringify(does ?? {})}`,
        why: typeof j.reason === "string" ? j.reason : "",
      };
    }
    const skill = (j.tool_input as { skill?: unknown } | undefined)?.skill;
    if (j.tool_name === "Skill" && typeof skill === "string") input.skill = skill;
    if (typeof args?.agent === "string" && typeof args.task_id === "string" && answer !== undefined)
      input.claim = { agent: args.agent, task: args.task_id, answer };
    return input;
  },

  // The first hook's and the prompt hook's plain output is the model's. After a tool, only this is.
  say: (event, text) =>
    event === "skill"
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } }) + "\n"
      : text + "\n",

  // Claude Code reads this file into the environment of every command the session runs, so what it launches
  // knows who launched it. Other marks already there are kept. It is the one file of a harness's own that
  // this program writes: Claude Code makes it for the session and hands it to the session's first hook for
  // this, and it goes with the session. Everything else Hypha keeps is in its own two folders.
  started(mark, env) {
    if (!env.CLAUDE_ENV_FILE) return;
    const rest = (env.BAGGAGE ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !/^hypha\.(agent|sid)=/.test(s) && /^[\w.%=;:/+-]+$/.test(s));
    appendFileSync(
      env.CLAUDE_ENV_FILE,
      `export BAGGAGE="${[`hypha.agent=${mark.agent}`, `hypha.sid=${mark.sid}`, ...rest].join(",")}"\n`,
    );
  },

  wakes: () => true,

  // The words go on stderr, and the hook line ends with 2 when the program says it woke the session: that is
  // what wakes Claude Code, and shows it what the hook wrote.
  wake: {
    async show(text) {
      await Bun.write(Bun.stderr, text + "\n");
    },
  },

  signIn: "machine",
  setting: (env) => env.CLAUDE_PLUGIN_OPTION_HUB || undefined,
  // Claude Code says in the environment of a headers command which connection it is for.
  connectsTo: (env) => env.CLAUDE_CODE_MCP_SERVER_URL || undefined,

  // The address is the person's setting, which Claude Code writes in before it connects, as it does the
  // project's folder; the sign-in is this machine's, asked for each time a connection is made.
  connector: () => ({
    mcpServers: {
      hypha: {
        type: "http",
        url: "${user_config.hub}/mcp",
        headersHelper: headers("claude", '"${CLAUDE_PROJECT_DIR}"'),
      },
    },
  }),

  hooks() {
    const run = (event: string, more: Record<string, unknown> = {}) => ({
      type: "command",
      command: either(event, "claude", event === "wake" || event === "rearm" ? 2 : undefined),
      ...more,
    });
    // A waiter lives as long as its session. Claude Code ends such a hook at its timeout: 20 days, as a timer of more
    // than 24 would go off at once.
    const days = 20 * 86_400,
      wait = run("wake", { timeout: days, async: true, asyncRewake: true });
    return {
      hooks: {
        SessionStart: [{ hooks: [run("declare", { timeout: 15 }), wait] }],
        UserPromptSubmit: [{ hooks: [run("context", { timeout: 15 })] }],
        PermissionRequest: [{ hooks: [run("permission", { timeout: days })] }],
        PermissionDenied: [{ hooks: [run("blocked", { timeout: 10 })] }],
        // A wake ends the background hook. Until then the shell alone checks for its mark.
        PreToolUse: [{ hooks: [run("rearm", { timeout: days, async: true, asyncRewake: true })] }],
        PostToolUse: [
          { matcher: "mcp__.*hypha__claim", hooks: [run("keep", { async: true })] },
          // Every skill the session loads comes by here; the program answers for Hypha's own and no other.
          { matcher: "Skill", hooks: [run("skill", { timeout: 10 })] },
          // Context on a real tool result can never start a turn, even after an interrupt.
          { hooks: [run("news", { timeout: 8 })] },
        ],
        Stop: [{ hooks: [wait] }],
        SessionEnd: [{ hooks: [run("end", { timeout: 3 })] }],
      },
    };
  },
};
