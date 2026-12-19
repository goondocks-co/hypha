// A stand-in for Pi, for the tests of its driver: it takes the command line Pi takes for one turn, loads the
// extension it is given as Pi does, keeps its sessions between processes, and prints the lines Pi prints.
// What it answers says what it was given, so a test reads the answer.
//   PI_STANDIN_KEPT   the folder it keeps sessions in
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2),
  kept = process.env.PI_STANDIN_KEPT!;
const given: Record<string, string> = {};
let prompt = "";
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (a === "--") {
    // What follows is messages, but for a word that begins with `@`, which names a file to attach.
    const rest = argv.slice(i + 1);
    if (rest.some((m) => m.startsWith("@"))) {
      console.error(`File not found: ${rest.find((m) => m.startsWith("@"))!.slice(1)}`);
      process.exit(1);
    }
    prompt = rest.join("\n");
    break;
  }
  if (a === "-p") given.print = "yes";
  else if (a.startsWith("--")) given[a.slice(2)] = argv[++i] ?? "";
  else {
    console.error(`unknown option ${a}`);
    process.exit(1);
  }
}
if (given.print !== "yes" || given.mode !== "json") {
  console.error("the stand-in is only ever started for one turn that prints JSON");
  process.exit(1);
}
const say = (o: unknown) => console.log(JSON.stringify(o));
mkdirSync(kept, { recursive: true });

let id = given.session;
const file = () => join(kept, `${id}.json`);
if (id && !existsSync(file())) {
  console.error(`No session found matching '${id}'`);
  process.exit(1);
}
id ??= `pi-${crypto.randomUUID()}`;
const session: { prompts: string[] } = existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : { prompts: [] };
session.prompts.push(prompt);
writeFileSync(file(), JSON.stringify(session));
say({ type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: process.cwd() });

// The extension registers servers; a value written as ${NAME} is taken from the environment when connecting.
const servers: Record<string, any> = {};
if (given.extension) {
  const made = (await import(pathToFileURL(given.extension).href)).default;
  made({ registerMcpServer: (name: string, config: unknown) => (servers[name] = config) });
}
const filled = (v: string) => v.replace(/\$\{(\w+)\}/g, (_, name) => process.env[name] ?? "");
const tools: string[] = [];
for (const [name, c] of Object.entries(servers)) {
  const headers = Object.fromEntries(Object.entries(c.headers ?? {}).map(([k, v]) => [k, filled(String(v))]));
  const r = await fetch(c.url, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }).catch(() => null);
  tools.push(`${name} ${r?.ok ? "reached" : "refused"} ${c.exposure ?? ""}`.trim());
}

const usage = (input: number, output: number, cost: number) => ({
  input,
  output,
  cacheRead: 300,
  cacheWrite: 40,
  reasoning: 0,
  totalTokens: input + output + 340,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
});
const model = (text: string, more: Record<string, unknown> = {}) =>
  say({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "not part of the answer" },
        { type: "text", text },
      ],
      stopReason: "stop",
      usage: usage(100, 20, 0.01),
      ...more,
    },
  });

say({ type: "agent_start" });
say({ type: "turn_start" });
say({ type: "message_end", message: { role: "user", content: prompt } });
if (prompt === "hang") {
  // At work until it is ended.
  await new Promise(() => setInterval(() => {}, 1_000));
}
if (prompt === "fail") {
  model("", { stopReason: "error", errorMessage: "the provider said no", usage: usage(0, 0, 0) });
  say({ type: "agent_end", messages: [], willRetry: false });
  say({ type: "agent_settled", aborted: false });
  process.exit(0);
}
// A call that ends in a tool, then the one that answers: two messages of the model's in one turn.
model("Looking.", { stopReason: "toolUse" });
say({ type: "tool_execution_end", toolCallId: "c-1", toolName: "bash", isError: false });
const instructions = given["append-system-prompt"] ? readFileSync(given["append-system-prompt"], "utf8") : "";
model(
  JSON.stringify({
    prompt,
    before: session.prompts.length - 1,
    instructions,
    model: given.model ?? null,
    tools,
  }),
);
say({ type: "turn_end", toolResults: [] });
say({ type: "agent_end", messages: [], willRetry: false });
say({ type: "agent_settled", aborted: false });
