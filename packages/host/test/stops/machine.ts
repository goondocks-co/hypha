// One machine's host for the stop test (../stops.test.ts), as a process of its own so that it can be killed: the
// host's real modules, a hub spoken to over HTTP, and a stand-in harness (lead.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TOOLS, type Result } from "@hypha/protocol";
import type { Driver } from "../../src/drivers";
import type { Hub } from "../../src/hub";
import { step } from "./step";

const { STOP_HUB: at, STOP_TOP: top, STOP_TASKS: tasksDir } = process.env as Record<string, string>,
  src = join(import.meta.dir, "../../src");
// The host's waits are for hubs and people that take minutes. Here they take a fiftieth of it.
Object.assign(globalThis, {
  quickly: (f: () => void, ms = 0) => setTimeout(f, ms / 50),
  often: (f: () => void, ms = 0) => setInterval(f, ms / 50),
});
Bun.plugin({
  name: "steps",
  setup(b) {
    b.onLoad({ filter: /packages[\\/]host[\\/]src[\\/][^\\/]+\.ts$/ }, ({ path }) => {
      let text = readFileSync(path, "utf8").replaceAll(
        'from "node:fs"',
        `from ${JSON.stringify(join(import.meta.dir, "fs.ts"))}`,
      );
      if (/[\\/](?:host|runner)\.ts$/.test(path))
        text = text.replace(/(?<![\w.<] ?|typeof )set(Timeout|Interval)\(/g, (_, k) =>
          k === "Timeout" ? "quickly(" : "often(",
        );
      return { contents: text, loader: "ts" };
    });
  },
});

const { host, serve } = await import(join(src, "host.ts")),
  { run } = await import(join(src, "runner.ts")),
  { defaults } = await import(join(src, "config.ts"));

const hub: Hub = {
  takes: async (tool, field) => field in ((TOOLS[tool].input as unknown as { shape: object }).shape ?? {}),
  async call(tool: string, args: object): Promise<Result<any>> {
    const r = (await (
      await fetch(`${at}/call`, { method: "POST", body: JSON.stringify({ tool, args }) })
    ).json()) as Result<{ items?: unknown[] }>;
    const { kind, ack } = args as { kind?: string; ack?: unknown[] };
    // The hub has done it, and the host does not know yet. A look at an empty inbox changes nothing.
    if (tool !== "inbox" || ack?.length || (r.ok && r.items?.length)) step(`hub ${tool}${kind ? ` ${kind}` : ""}`);
    return r;
  },
  async close() {},
};
const lead: Driver = {
  name: "stand-in",
  product: "Stand-in",
  bin: "bun",
  reports: { cost: false, running: false },
  folders: () => ({ read: [], write: [] }),
  tmpEnv: [],
  reach: [],
  prepare: () => ({}),
  turn: (_s, prompt, session) => [process.execPath, join(import.meta.dir, "lead.ts"), prompt, session ?? ""],
  read(line, turn) {
    if (line.startsWith("SESSION ")) turn.session = line.slice(8);
    if (line.startsWith("SAY ")) {
      turn.text = JSON.parse(line.slice(4));
      turn.status = "ok";
      turn.usage = { input: 10, cached: 0, written: 0, output: 5 };
    }
    return [];
  },
};
const cfg = { ...defaults(), name: "bench", available: true };
cfg.confine.on = false;
const log = (t: string) => console.log(t);
const h = host({
  cfg,
  hub,
  hubUrl: `${at}/mcp`,
  workspace: "T1",
  owner: "U1",
  sandbox: null,
  cannotConfine: null,
  projects: async () => [{ name: "acme/app", path: join(top!, "code"), remote: join(top!, "acme", "app.git") }],
  leads: () => [lead],
  start: (s: any, id: string, waited: any) => run({ ...s, lookEveryMs: 1_000, usageEveryMs: 1_000 }, id, waited),
  tasksDir,
  secretsDir: join(top!, "secrets"),
  env: { PATH: process.env.PATH!, HOME: top!, STOP_HUB: at!, STOP_TOP: top! },
  log,
});
const clearUp = async (): Promise<void> => {
  await h.clearLeft().catch((e: unknown) => log(`clearing up: ${e}`));
  setTimeout(clearUp, 300);
};
void clearUp();
const stop = new AbortController();
process.on("SIGTERM", async () => {
  stop.abort();
  await h.leave("this host was stopped");
  process.exit(0);
});
// It goes when the test that started it has: one that was broken off cannot stop it.
const parent = process.ppid;
setInterval(() => process.ppid === parent || process.kill(process.pid, "SIGKILL"), 500);
await serve(h, { hub, cfg, log }, stop.signal);
await new Promise(() => {});
