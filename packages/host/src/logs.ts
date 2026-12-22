// A task's lead log: `T-n.lead.jsonl` beside the task's folder, every line its lead printed (runner.ts). It
// is what a person reads when a task went wrong, so it outlives the task's folder. Nothing took it away, and
// a host that ran for a year held one for every task it ever had. One that has not been written to for a
// month, and whose task has no folder here any more, goes when the host starts, which is at least as often
// as the program is updated. So does what had arrived for such a task (mail.ts), which is left behind when the
// machine is linked to another hub: what is of the hub it is linked to now stays until that hub says the task ended.
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isOf, type Place } from "./mail";

const KEPT_MS = 30 * 24 * 60 * 60 * 1000,
  LOG = /^(T-\d+)\.(?:lead\.jsonl|[0-9a-f]{12}\.mail\.json(?:\.tmp|\.\d+\.unread)?)$/;

/** Take away the lead logs and the mail nobody has written to for a month. How many files went. Only files of that name are touched. */
export function forgetOld(p: Place, now = Date.now()): number {
  const { tasksDir } = p;
  if (!existsSync(tasksDir)) return 0;
  let gone = 0;
  for (const name of readdirSync(tasksDir)) {
    const task = LOG.exec(name)?.[1];
    if (!task || isOf(p, name) || existsSync(join(tasksDir, task))) continue;
    try {
      const f = join(tasksDir, name);
      if (now - statSync(f).mtimeMs < KEPT_MS) continue;
      rmSync(f, { force: true });
      gone++;
    } catch {
      // One that cannot be read or removed stays; the next start tries again.
    }
  }
  return gone;
}
