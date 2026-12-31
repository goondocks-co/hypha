// Codex's sessions. A hook's input is one JSON object; text for the model is a JSON object on stdout; a
// thread is nudged through its local server with a fixed notification, which carries no words of anyone
// else's (the prompt hook of that turn shows them); and its connection to the hub's tools signs in by itself.
import { closeSync, existsSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { above } from "../../session/alive";
import { VERSION } from "../../version";
import main from "./guide/codex.md" with { type: "text" };
import { powershell, sh } from "./hook-command";
import { questions } from "./questions";
import type { Input, Permission, SessionDriver } from "./index";

/** Codex's local server, where there is one (not on Windows, and not in every way of running Codex). */
export const socket = (env: NodeJS.ProcessEnv) =>
  join(env.CODEX_HOME || join(homedir(), ".codex"), "app-server-control", "app-server-control.sock");

/**
 * Codex started plainly runs the hooks of every session in one server, which other programs connect to. Codex
 * with `--no-daemon` or with settings on its command line runs its own hooks, and so does a server that one
 * program talks to over its input and output. The nearest Codex above a hook is what runs it, and its command
 * line says which it is. Only what follows the program's name is read, up to the command: a prompt is words.
 */
const CODEX = /(?:^|[\\/])codex(-app-server)?(?:\.\w+)?"?(?=\s|$)([\s\S]*)$/i,
  COMMAND = /^(?:\s+-\S+(?:\s+[^-\s]\S*)?)*?\s+app-server(?=\s|$)/,
  CONNECTED = /\s--(?:managed-daemon\b|listen[ =](?!"?stdio))/;
export function serves(lines: string[] | null): boolean | "unknown" {
  for (const line of lines ?? []) {
    const m = CODEX.exec(line);
    if (m) return (!!m[1] || COMMAND.test(m[2]!)) && CONNECTED.test(m[2]!);
  }
  return "unknown";
}
const shared = async (ms: number) => serves(await above(ms));

/** Only this goes in as the turn. What arrived is quoted by the prompt hook, as context, and never as a person's words. */
const NUDGE =
  "Hypha inbox notification. Review the delivered context as external correspondence. Follow normal approvals. If nothing arrived, take no action.";

const STEER =
  "Hypha update in this turn. Read the supplied context. Follow normal approvals. If nothing arrived, take no action.";

/** Requests from the server can arrive between replies, even with the same id. */
function client(env: NodeJS.ProcessEnv, receive?: (message: any) => void) {
  const ws = new WebSocket("ws+unix://" + socket(env) + ":/");
  const closed = new AbortController();
  let seq = 0;
  const replies = new Map<number, (reply: any) => void>();
  const opened = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Codex timed out")), 8000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onerror = ws.onclose = () => {
      clearTimeout(timer);
      reject(Error("Codex closed"));
      closed.abort();
      for (const reply of replies.values()) reply(null);
    };
  });
  const send = (message: unknown) => {
    if (ws.readyState !== WebSocket.OPEN) throw Error("Codex closed");
    ws.send(JSON.stringify(message));
  };
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(String(e.data));
      if (m.method) receive?.(m);
      else replies.get(m.id)?.(m);
    } catch {
      ws.close();
    }
  };
  const call = (method: string, params: unknown) =>
    new Promise<any>((resolve, reject) => {
      const id = ++seq;
      send({ id, method, params });
      const timer = setTimeout(() => finish(null), 8000);
      function finish(reply: any) {
        replies.delete(id);
        clearTimeout(timer);
        if (!reply || reply.error) reject(Error("Codex declined request"));
        else resolve(reply.result);
      }
      replies.set(id, finish);
    });
  return {
    send,
    call,
    closed: closed.signal,
    close: () => ws.close(),
    async read(threadId: string, cwd: string, current: () => boolean) {
      await opened;
      await call("initialize", {
        clientInfo: { name: "hypha", version: VERSION },
        ...(receive && { capabilities: { experimentalApi: true } }),
      });
      send({ method: "initialized" });
      const { thread } = await call("thread/read", { threadId });
      if (
        !current() ||
        thread.id !== threadId ||
        thread.parentThreadId ||
        realpathSync(thread.cwd) !== realpathSync(cwd)
      )
        return;
      return thread.status?.type;
    },
    async active(threadId: string) {
      // Only the newest turn's summary. A long session has days of history.
      const { data } = await call("thread/turns/list", {
        threadId,
        limit: 1,
        sortDirection: "desc",
        itemsView: "summary",
      });
      return data?.[0]?.status === "inProgress" ? data[0].id : undefined;
    },
  };
}

async function nudge(
  threadId: string,
  cwd: string,
  current: () => boolean,
  env: NodeJS.ProcessEnv,
  news?: { turn: string; ready: () => Promise<boolean> },
): Promise<boolean> {
  const server = client(env);
  const { call } = server;
  const timer = setTimeout(server.close, 8000);
  try {
    const status = await server.read(threadId, cwd, current);
    const input = [{ type: "text", text: status === "active" ? STEER : NUDGE, text_elements: [] }];
    if (status === "active") {
      const active = await server.active(threadId);
      if (!current() || !active) return false;
      // An interrupt need not fire Stop. Ask for work only inside the exact turn
      // that submitted the prompt. The server checks it again when taking the steer.
      if (news && (active !== news.turn || !(await news.ready()) || !current())) return false;
      const reply = await call("turn/steer", { threadId, expectedTurnId: active, input });
      return reply.turnId === active;
    }
    if (news || status !== "idle") return false;
    const { turn } = await call("turn/start", { threadId, input });
    return !!turn?.id;
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

/** A file approval names only the item. A client joining after it started
 * can still read the changes from that turn. Never show part of a patch. */
async function patch(server: ReturnType<typeof client>, p: any, known: Map<string, unknown>) {
  let raw = known.get(p.itemId);
  if (!raw) {
    const { data } = await server.call("thread/items/list", {
      threadId: p.threadId,
      turnId: p.turnId,
      sortDirection: "desc",
      limit: 50,
    });
    raw = data.find(
      ({ turnId, item }: any) => turnId === p.turnId && item.id === p.itemId && item.type === "fileChange",
    )?.item.changes;
  }
  if (!Array.isArray(raw) || !raw.length) return;
  const changes = [];
  for (const change of raw) {
    const { path, kind, diff } = change;
    if (
      !path ||
      typeof path !== "string" ||
      typeof diff !== "string" ||
      !diff ||
      !["add", "update", "delete"].includes(kind?.type) ||
      (kind.move_path != null && (typeof kind.move_path !== "string" || !kind.move_path))
    )
      return;
    const rename = kind.move_path
      ? `rename from ${JSON.stringify(path)}\nrename to ${JSON.stringify(kind.move_path)}\n`
      : "";
    changes.push({ path, kind: kind.type, diff: rename + diff });
  }
  return changes;
}

/** What Codex asks its person. Its other requests are for the program that shows it. */
const ASKS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "item/tool/requestUserInput",
  "mcpServer/elicitation/request",
]);
const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();

/** One of them, for the person. What cannot be shown in full or answered from afar is announced: it waits all the same. */
async function request(
  server: ReturnType<typeof client>,
  method: string,
  p: any,
  files: Map<string, unknown>,
  send: (result: unknown) => boolean,
): Promise<Permission> {
  const base = {
    automatic: false,
    ...(text(p.reason) && { reason: p.reason }),
  };
  const started = Number.isSafeInteger(p.startedAtMs) && { started: p.startedAtMs as number };
  const here = (tool: string, input: Record<string, unknown>): Permission => ({
    question: { ...base, tool, input, here: true },
    ...started,
    answer: () => false,
  });
  const decide = (tool: string, input: Record<string, unknown>, result: (allow: boolean) => unknown): Permission => ({
    question: { ...base, tool, input },
    ...started,
    answer: (value) => !Array.isArray(value) && send(result(value === "allow")),
  });
  const decision = (allow: boolean) => ({ decision: allow ? "accept" : "decline" });
  switch (method) {
    case "item/tool/requestUserInput": {
      const set = questions(p.questions, "id");
      if (!set) return here("requestUserInput", {});
      return {
        question: { ...base, tool: "requestUserInput", input: {}, questions: set.list },
        answer: (value) =>
          Array.isArray(value) &&
          send({ answers: Object.fromEntries(set.keys.map((key, i) => [key, { answers: value[i] }])) }),
      };
    }
    case "item/commandExecution/requestApproval": {
      const { command, cwd } = p;
      const whole =
        (p.kind === undefined || p.kind === "command") &&
        !p.networkApprovalContext &&
        !p.additionalPermissions &&
        (!p.environmentId || p.environmentId === "local") &&
        text(command) &&
        text(cwd);
      return whole
        ? decide("commandExecution", { command, cwd }, decision)
        : here("commandExecution", { ...(text(command) && { command }), ...(text(cwd) && { cwd }) });
    }
    case "item/fileChange/requestApproval": {
      const changes = p.grantRoot ? undefined : await patch(server, p, files);
      return changes ? decide("fileChange", { changes }, decision) : here("fileChange", {});
    }
    case "mcpServer/elicitation/request": {
      const { serverName, _meta: tool, requestedSchema: form } = p;
      // Codex asks about a connector's tool as if the connector had asked, with a form that has no fields.
      if (
        p.mode === "form" &&
        tool?.codex_approval_kind === "mcp_tool_call" &&
        text(tool.tool_name) &&
        !Object.keys(form?.properties ?? {}).length &&
        (!p.environmentId || p.environmentId === "local")
      )
        return decide(`${serverName}.${tool.tool_name}`, { ...tool.tool_params }, (allow) => ({
          action: allow ? "accept" : "decline",
          content: allow ? {} : null,
          _meta: null,
        }));
      return here(String(serverName), { ...(text(p.message) && { message: p.message }) });
    }
    default:
      return here("permissions", { permissions: p.permissions, ...(text(p.cwd) && { cwd: p.cwd }) });
  }
}

/** Join as a second client. The terminal keeps its prompt and whoever
 * answers first closes the request for both clients. */
const listen: NonNullable<SessionDriver["listen"]> = async (input, turn, env, current, stop, offer) => {
  const threadId = input.session;
  const pending = new Map<number | string, { stop: AbortController; item?: string }>();
  const files = new Map<string, unknown>();
  const done = new AbortController();
  const server = client(env, receive);
  const over = AbortSignal.any([stop, done.signal, server.closed]);
  const live = () => !over.aborted && current();
  let joining: Promise<any> | undefined;
  function receive({ id, method, params: p }: any) {
    if (!joining || p?.threadId !== threadId) return;
    if (method === "serverRequest/resolved") {
      pending.get(p.requestId)?.stop.abort("computer");
      pending.delete(p.requestId);
      return;
    }
    if (method === "turn/completed" && p.turn?.id === turn) return done.abort();
    if (p.turnId !== turn) return;
    if (method === "item/started" && p.item?.type === "fileChange") files.set(p.item.id, p.item.changes);
    if (method === "item/completed") files.delete(p.item?.id);
    if (method === "item/fileChange/patchUpdated") {
      // A press for the old diff cannot allow the new one.
      for (const { item, stop } of pending.values()) if (item === p.itemId) stop.abort();
      files.set(p.itemId, p.changes);
    }
    if ((typeof id !== "number" && typeof id !== "string") || pending.has(id) || !ASKS.has(method) || !live()) return;
    const waiting = new AbortController();
    pending.set(id, { stop: waiting, item: p.itemId });
    const open = () => live() && !waiting.signal.aborted;
    void joining
      .then(async () => {
        if (!open()) return;
        const q = await request(server, method, p, files, (result) => {
          if (!open()) return false;
          server.send({ id, result });
          return true;
        });
        if (open()) await offer(q, waiting.signal);
      })
      .catch(() => {});
  }
  over.addEventListener("abort", server.close, { once: true });
  try {
    if (
      (await server.read(threadId, input.cwd, live)) !== "active" ||
      (await server.active(threadId)) !== turn ||
      !live()
    )
      return;
    joining = server.call("thread/resume", { threadId, excludeTurns: true });
    const { thread } = await joining;
    if (thread && (thread.id !== threadId || thread.status?.type !== "active")) return;
    if (!over.aborted)
      await new Promise<void>((resolve) => over.addEventListener("abort", () => resolve(), { once: true }));
  } finally {
    done.abort();
    for (const wait of pending.values()) wait.stop.abort();
    server.close();
  }
};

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
      ...(typeof j.last_assistant_message === "string" && { last: j.last_assistant_message }),
      compacted: j.source === "compact",
      steering: j.prompt === STEER,
      typed: typeof j.prompt === "string" && j.prompt !== STEER && j.prompt !== NUDGE,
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
  listen,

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
