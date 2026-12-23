// The steps of a host in the stop test, in the order it takes them. After the one named in STOP_AT the process
// kills itself, as a crash or `kill -9` would: nothing of it runs after that. With STOP_DROP it goes on, and only
// never hears that the hub did what it was told: the line broke before the reply came.
import { appendFileSync } from "node:fs";

const times = new Map<string, number>();
export function step(what: string): void {
  const n = (times.get(what) ?? 0) + 1;
  times.set(what, n);
  const name = `${what} #${n}`;
  appendFileSync(process.env.STOP_STEPS!, name + "\n");
  if (name !== process.env.STOP_AT) return;
  if (process.env.STOP_DROP) throw new Error("fetch failed");
  process.kill(process.pid, "SIGKILL");
  for (;;); // The signal is on its way; nothing more is done.
}
