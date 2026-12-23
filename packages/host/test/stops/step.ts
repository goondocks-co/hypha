// The steps of a host in the stop test, in the order it takes them. After the one named in STOP_AT the process
// kills itself, as a crash or `kill -9` would: nothing of it runs after that. With STOP_DROP it goes on, and only
// never hears that the hub did what it was told: the line broke before the reply came.
// With STOP_FULL the disk is full instead: the change named does not happen, nor any after it, and the kill comes at the
// hub's next reply, so that whatever the host went on to do with nothing written down is what it wakes up to.
// With STOP_ONCE only that one change fails, and the host goes on: a disk that had room again, a file that was held.
import { appendFileSync } from "node:fs";

const times = new Map<string, number>();
let full = false;
/** Before a change to a file. */
export function room(what: string): void {
  const n = (times.get(what) ?? 0) + 1;
  if (process.env.STOP_ONCE && `${what} #${n}` === process.env.STOP_AT) {
    times.set(what, n);
    appendFileSync(process.env.STOP_STEPS!, process.env.STOP_AT + "\n");
    throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
  }
  if (!process.env.STOP_FULL) return;
  full ||= `${what} #${(times.get(what) ?? 0) + 1}` === process.env.STOP_AT;
  if (!full) return;
  appendFileSync(process.env.STOP_STEPS!, process.env.STOP_AT + "\n");
  throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
}
export function step(what: string): void {
  const n = (times.get(what) ?? 0) + 1;
  times.set(what, n);
  const name = `${what} #${n}`;
  appendFileSync(process.env.STOP_STEPS!, name + "\n");
  if (process.env.STOP_ONCE || (full ? !what.startsWith("hub ") : name !== process.env.STOP_AT)) return;
  if (process.env.STOP_DROP) throw new Error("fetch failed");
  process.kill(process.pid, "SIGKILL");
  for (;;); // The signal is on its way; nothing more is done.
}
