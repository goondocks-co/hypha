// A stand-in agent for the tests of the ACP driver: a small program that speaks the Agent Client Protocol on
// its own input and output, as a harness does. It keeps its sessions as files in the folder named in
// ACP_STANDIN_DIR, so that a session outlives the process, as a harness's does. What a turn does is in the
// prompt's own words:
//   ASK    ask leave for a tool before going on, and say what was answered
//   TOOLS  call the first tool server it was handed, and say how that went
//   SERVE  ask the client for a file, which a host does not serve, and say what came back
//   HANG   say a word and wait to be cancelled
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.ACP_STANDIN_DIR!;
mkdirSync(dir, { recursive: true });
appendFileSync(join(dir, "pids"), `${process.pid}\n`);

interface Kept {
  id: string;
  /** What it was last opened with: the client's own words. */
  opened: { how: string; params: Record<string, any> };
  prompts: string[];
  usd: number;
}
const file = (id: string) => join(dir, `${id}.json`);
const keep = (s: Kept) => writeFileSync(file(s.id), JSON.stringify(s));
const kept = (id: string): Kept | null => (existsSync(file(id)) ? JSON.parse(readFileSync(file(id), "utf8")) : null);

const send = (m: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const update = (sessionId: string, u: Record<string, unknown>) =>
  send({ method: "session/update", params: { sessionId, update: u } });
const chunk = (sessionId: string, text: string) =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

let next = 1000;
const waiting = new Map<number, (m: any) => void>();
/** Ask the client something, and wait for what it answers. */
const ask = (method: string, params: unknown) =>
  new Promise<any>((done) => {
    const id = next++;
    waiting.set(id, done);
    send({ id, method, params });
  });

let hanging: { id: number; session: string } | undefined;

async function prompt(id: number, p: any) {
  const s = kept(p.sessionId)!,
    text: string = p.prompt.map((b: any) => b.text ?? "").join("");
  s.prompts.push(text);
  s.usd += 0.01 * s.prompts.length;
  keep(s);
  // More than the standard, as every agent sends: a client passes it over.
  send({ method: "_standin/session_notification", params: { sessionId: s.id } });
  update(s.id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } });
  chunk(s.id, "I will look ");
  chunk(s.id, "first.");
  update(s.id, {
    sessionUpdate: "tool_call",
    toolCallId: "c1",
    title: "list files",
    kind: "execute",
    status: "pending",
  });
  const said: string[] = [`turn ${s.prompts.length}`];
  if (text.includes("ASK")) {
    const a = await ask("session/request_permission", {
      sessionId: s.id,
      toolCall: { toolCallId: "c1", title: "list files" },
      options: [
        { optionId: "always", kind: "allow_always", name: "Always" },
        { optionId: "no", kind: "reject_once", name: "No" },
        { optionId: "once", kind: "allow_once", name: "Once" },
      ],
    });
    said.push(`leave ${a.result?.outcome?.optionId ?? a.result?.outcome?.outcome ?? a.error?.message}`);
  }
  if (text.includes("SERVE")) {
    const a = await ask("fs/read_text_file", { sessionId: s.id, path: "/etc/hosts" });
    said.push(`file ${a.error?.code ?? "served"}`);
  }
  if (text.includes("TOOLS")) {
    const server = s.opened.params.mcpServers?.[0];
    const r = await fetch(server.url, {
      method: "POST",
      headers: Object.fromEntries(server.headers.map((h: any) => [h.name, h.value])),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }).catch((e) => ({ status: String(e) }));
    said.push(`tools ${server.name} ${server.type} ${r.status}`);
  }
  update(s.id, { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
  if (text.includes("HANG")) {
    chunk(s.id, "Working on it.");
    hanging = { id, session: s.id };
    return;
  }
  chunk(s.id, `${said.join("; ")}\n`);
  chunk(s.id, `asked: ${text.split("\n")[0]}`);
  update(s.id, {
    sessionUpdate: "usage_update",
    used: 1200 * s.prompts.length,
    size: 200000,
    cost: { amount: s.usd, currency: "USD" },
  });
  send({
    id,
    result: {
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 20, thoughtTokens: 5, cachedReadTokens: 900, totalTokens: 1025 },
    },
  });
}

async function handle(m: any) {
  if (m.id !== undefined && !m.method) return void waiting.get(m.id)?.(m);
  const { id, method, params: p } = m;
  const fail = (code: number, message: string) => send({ id, error: { code, message } });
  if (method === "initialize")
    return send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "stand-in", version: "0" },
        agentCapabilities: {
          loadSession: false,
          mcpCapabilities: { http: true, sse: false },
          sessionCapabilities: { resume: {} },
        },
      },
    });
  const opened = (how: string) => ({ how, params: p });
  if (method === "session/new") {
    const n = readFileSync(join(dir, "pids"), "utf8").split("\n").filter(Boolean).length;
    const s: Kept = { id: `s-${n}`, opened: opened(method), prompts: [], usd: 0 };
    keep(s);
    return send({ id, result: { sessionId: s.id } });
  }
  if (method === "session/resume") {
    const s = kept(p.sessionId);
    if (!s) return fail(-32002, `no session ${p.sessionId}`);
    keep({ ...s, opened: opened(method) });
    return send({ id, result: {} });
  }
  if (method === "session/prompt") return prompt(id, p);
  if (method === "session/cancel" && hanging) {
    appendFileSync(join(dir, "cancelled"), `${hanging.session}\n`);
    send({ id: hanging.id, result: { stopReason: "cancelled" } });
    hanging = undefined;
    return;
  }
  if (id !== undefined) fail(-32601, "Method not found");
}

let rest = "";
const dec = new TextDecoder();
for await (const bytes of Bun.stdin.stream()) {
  rest += dec.decode(bytes, { stream: true });
  for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
    const line = rest.slice(0, at);
    rest = rest.slice(at + 1);
    if (line.trim()) void handle(JSON.parse(line));
  }
}
