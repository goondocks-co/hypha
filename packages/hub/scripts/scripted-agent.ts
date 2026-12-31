// Claude Code as a host sees it, with a few lines of code in the model's place: the parts an agent plays in the walks
// (walks.ts). An ask that says "Play <part>" chooses one. Everything else is real: the host starts it, it works in the
// task's own copy of the project, calls the hub's tools with the task's own token, and ends with what a lead is told
// to end with.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isTerminal } from "@hypha/protocol";
import { connect } from "../../host/src/hub";

const [notes, ...args] = process.argv.slice(2) as [string, ...string[]];
const after = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
// What a host asks of any harness before it gives it work.
if (!args.includes("stream-json")) {
  console.log(args.includes("--version") ? "2.1.0 (Claude Code)" : "OK");
  process.exit(0);
}

// Its ask alone. What the hub tells of the rest stands after it, and is not for a script to act on.
const prompt = after("-p")!.split("\n\nWhat else was going on")[0]!,
  session = after("--resume") ?? crypto.randomUUID(),
  say = (event: object) => console.log(JSON.stringify({ session_id: session, ...event }));
say({ type: "system", subtype: "init", mcp_servers: [{ name: "hypha", status: "connected" }] });

const git = (...a: string[]) => {
  const r = Bun.spawnSync(["git", ...a], { stderr: "pipe" });
  if (r.exitCode) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};
const me = ["-c", "user.name=Lead", "-c", "user.email=lead@example.invalid"];
const commit = (file: string, text: string) => {
  writeFileSync(file, `${text}\n`);
  git("add", file);
  git(...me, "commit", "-q", "-m", `Add ${file}`);
};
const until = async (there: () => boolean) => {
  while (!there()) await Bun.sleep(100);
};
/** The hub's tools, as the task's lead. */
async function tools() {
  const { url, headers } = JSON.parse(readFileSync(after("--mcp-config")!, "utf8")).mcpServers.hypha;
  const token = process.env[headers.Authorization.match(/\$\{(\w+)\}/)[1]]!;
  const hub = await connect(url, token, "scripted-agent");
  const [agent] = (await hub.call<any, any>("whoami", {} as any)).agents;
  return async (tool: string, fields: object) => {
    const r = await hub.call<any, any>(tool as any, (tool === "get_task" ? fields : { agent, ...fields }) as any);
    if (!r.ok) throw new Error(`${tool}: ${r.message}`);
    return r;
  };
}

/** The parts, by turn. What each returns is the lead's last message of that turn. */
const PARTS: Record<string, (turn: number) => Promise<string> | string> = {
  greet() {
    commit("hello.txt", "Hello.");
    return "Wrote hello.txt.\nVERDICT: done";
  },
  colour(turn) {
    if (turn === 1) return "I need a colour.\nQUESTION: Red or *blue*?\nCHOICES: Red | Blue\nVERDICT: blocked";
    commit("colour.txt", prompt.match(/\b(Red|Blue)\b/g)?.at(-1) ?? "no answer");
    return "Wrote colour.txt.\nVERDICT: done";
  },
  async endless() {
    appendFileSync(join(notes, "endless"), `${process.pid}\n`);
    await until(() => false);
    return "";
  },
  // Its first run is cut off by the end of its machine, and never does the second half. The next goes on from there.
  async two() {
    if (!existsSync("one.txt")) {
      commit("one.txt", "1");
      await until(() => false);
    }
    commit("two.txt", "2");
    return "Wrote both.\nVERDICT: done";
  },
  one: () => (commit("part-one.txt", "1"), "Part one.\nVERDICT: done"),
  // Long enough behind the first that a last part which waits for only one of them would show.
  async other() {
    await Bun.sleep(3_000);
    commit("part-other.txt", "2");
    return "The other part.\nVERDICT: done";
  },
  broken() {
    throw new Error("This part breaks.");
  },
  async join() {
    const { task } = await (await tools())("get_task", { task_id: process.env.HYPHA_TASK_ID });
    for (const id of task.from) git(...me, "merge", "-q", "--no-edit", `origin/hypha/${id.toLowerCase()}`);
    return "Brought together.\nVERDICT: done";
  },
  /** Opens parts, and one from all before it. "Parts: one on desk, other on laptop, join on desk" says which, and where. */
  async split(turn) {
    const call = await tools(),
      parent_id = process.env.HYPHA_TASK_ID!,
      from: string[] = [];
    if (turn > 1) {
      // It is told as its parts end. Some may be left, which only the last of them ends.
      const { thread } = await call("get_task", { task_id: parent_id });
      const open = thread.some((t: any) => t.id !== parent_id && !isTerminal(t.state));
      return open ? "Some parts are open.\nVERDICT: waiting" : "All parts have ended.\nVERDICT: done";
    }
    for (const [, part, assignee] of prompt.matchAll(/(\w+) on ([\w-]+)/g)) {
      const more = part === "join" ? { from } : {};
      from.push((await call("create_task", { parent_id, assignee, ask: `Play ${part}`, ...more })).task.id);
    }
    return "Opened the parts.\nVERDICT: waiting";
  },
};

// Which part, and which turn of it: kept by session, as a harness keeps its own.
const kept = join(notes, session),
  before = existsSync(kept) ? readFileSync(kept, "utf8").split(" ") : [],
  part = before[0] ?? prompt.match(/Play (\w+)/)?.[1] ?? "",
  turn = Number(before[1] ?? 0) + 1;
writeFileSync(kept, `${part} ${turn}`);
try {
  if (!PARTS[part]) throw new Error(`No part named "${part}" in: ${prompt.slice(0, 200)}`);
  const result = await PARTS[part](turn);
  say({ type: "result", subtype: "success", is_error: false, result });
  process.exit(0);
} catch (e) {
  say({ type: "result", subtype: "success", is_error: true, result: String((e as Error).message) });
  process.exit(1);
}
