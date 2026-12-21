// The token deletions used by sign-ins and the task lease lifecycle.
import { rows, type Ctx } from "./db";

/** Of a person's sign-ins made through a browser, keep those with these hashes: the ones whose grant still stands. Returns how many went. */
export function keepBrowser(c: Ctx, person: string, hashes: string[]): number {
  const gone = rows(c, "SELECT hash FROM tokens WHERE person = ? AND browser = 1", person)
    .map((r) => r.hash as string)
    .filter((h) => !hashes.includes(h));
  for (const h of gone) c.sql.exec("DELETE FROM tokens WHERE hash = ?", h);
  return gone.length;
}

/** Take back a person's sign-ins: one by its label, or all of them. Returns how many went. */
export function revoke(c: Ctx, person: string, label?: string): number {
  const cur =
    label === undefined
      ? c.sql.exec("DELETE FROM tokens WHERE person = ?", person)
      : c.sql.exec("DELETE FROM tokens WHERE person = ? AND label = ?", person, label);
  return cur.rowsWritten;
}

/** A task's own tokens go when its lease ends. */
export function revokeForTask(c: Ctx, taskId: string): void {
  c.sql.exec("DELETE FROM tokens WHERE task_id = ?", taskId);
}
