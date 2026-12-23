// The stand-in harness of the stop test: one turn. Its session remembers what it was told in the turns that ended,
// and nothing of one that was cut off, so whatever the host did not give again is not in its result.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [prompt = "", from] = process.argv.slice(2),
  { STOP_HUB: at, STOP_TOP: top, HYPHA_TASK_ID: task, HYPHA_TASK_TOKEN: token } = process.env as Record<string, string>,
  id = from || `s-${process.pid}-${Date.now()}`,
  file = join(top!, "sessions", `${id}.json`);
mkdirSync(join(top!, "sessions"), { recursive: true });
const kept: string[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
console.log(`SESSION ${id}`);
const knows = new Set([...kept, ...(prompt.match(/\b(?:TOLD|ANSWER|RESULT)-\d+\b/g) ?? [])]);
const hub = async (tool: string, args: object) =>
  (
    await fetch(`${at}/call`, {
      method: "POST",
      headers: { token: token!.split(".")[1]! },
      body: JSON.stringify({ tool, args }),
    })
  ).json() as any;

const git = (...a: string[]) => {
  const r = Bun.spawnSync(["git", ...a]);
  if (r.exitCode) throw new Error(r.stderr.toString());
  return r.stdout.toString();
};
if (!existsSync("made.txt")) {
  writeFileSync("made.txt", "made\n");
  await Bun.sleep(150); // Long enough for what a person says meanwhile to arrive.
}
// Each turn has work of its own, so that what is done after a stop has to reach the remote too.
const mark = `turn ${process.pid} ${Date.now()}`;
appendFileSync("notes.txt", `${mark}\n`);
git("add", "-A");
git("commit", "-q", "-m", "add to it");
writeFileSync(join(top!, "last"), mark);
const {
  task: { ask },
  thread,
} = await hub("get_task", { task_id: task });
let text = `I know ${[...knows].sort().join(" ") || "nothing"}.\nVERDICT: done`;
if (ask.includes("Ask a person") && ![...knows].some((w) => w.startsWith("ANSWER")))
  text = "I have to know.\nVERDICT: blocked\nQUESTION: Which one?";
if (ask.includes("Open two tasks")) {
  const mine = thread.filter((x: any) => x.parentId === task);
  for (let n = mine.length; n < 2; n++)
    await hub("create_task", { agent: "bench-lead", ask: `Part ${n + 1}`, assignee: "other", project: "acme/app" });
  if (![1, 2].every((n) => knows.has(`RESULT-${n}`))) text = "They are at it.\nVERDICT: waiting";
}
writeFileSync(file, JSON.stringify([...knows]));
appendFileSync(join(top!, "turns"), `${prompt.replaceAll("\n", " | ")}\n`);
console.log(`SAY ${JSON.stringify(text)}`);
