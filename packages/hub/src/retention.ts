// Workspace housekeeping. Each statement touches at most one batch, even if one task has years of history.
import { BUDGET_WINDOW_MS, TERMINAL_STATES } from "@hypha/protocol";
import { MEMBERS_FRESH_MS, PERSON_FRESH_MS } from "./channels";
import { expire } from "./handoffs";
import { first, rows, type Ctx } from "./db";

export const DAY_MS = 86_400_000;
const SWEEP_INTERVAL_MS = 3_600_000;
const CONTINUE_MS = 1_000;
const BATCH = 100;
const TERMINAL = TERMINAL_STATES.map((s) => `'${s}'`).join(", ");

export function nextDue(c: Ctx): number {
  const at = first(c, "SELECT v FROM meta WHERE k = 'retention_due'")?.v;
  if (at !== undefined) return Number(at);
  const due = c.now() + SWEEP_INTERVAL_MS;
  c.sql.exec("INSERT INTO meta (k, v) VALUES ('retention_due', ?)", String(due));
  return due;
}

/** Called inside the alarm's synchronous storage transaction. */
export function sweep(c: Ctx, retainMs: number, projectingThread: string | null): void {
  const now = c.now();
  if (now < nextDue(c)) return;
  const cutoff = now - retainMs;
  const expired = expire(c, null, cutoff, BATCH);
  const handoffs = dropHandoffs(c, cutoff, projectingThread);
  const old = dropTasks(c, cutoff, projectingThread);
  const conversations = dropConversations(c, cutoff, projectingThread);
  const accounting = dropUsage(c, now - Math.max(retainMs, BUDGET_WINDOW_MS));
  const transient = dropTransient(c, now, cutoff);
  c.sql.exec(
    "UPDATE meta SET v = ? WHERE k = 'retention_due'",
    String(
      now + (expired || handoffs || old || conversations || accounting || transient ? CONTINUE_MS : SWEEP_INTERVAL_MS),
    ),
  );
}

// Several leads share one card. Keep the thread and its place on the page until the last handoff closes.
function dropHandoffs(c: Ctx, cutoff: number, projectingThread: string | null): boolean {
  const expired = rows(
    c,
    `DELETE FROM handoffs WHERE number IN (SELECT number FROM handoffs
    WHERE closed < ? AND card IS NOT ? AND NOT EXISTS
    (SELECT 1 FROM slack_outbox WHERE context_id=handoffs.card) LIMIT ${BATCH}) RETURNING card`,
    cutoff,
    projectingThread,
  );
  for (const card of new Set(expired.map((r) => String(r.card)))) {
    if (first(c, "SELECT 1 FROM handoffs WHERE card=?", card)) continue;
    c.sql.exec("DELETE FROM slack_threads WHERE context_id=?", card);
    c.sql.exec("DELETE FROM meta WHERE k=?", "handoff_page:" + card);
  }
  return expired.length === BATCH;
}

function dropTasks(c: Ctx, cutoff: number, projectingThread: string | null): boolean {
  // Finished work that was changed since is kept with the last change: whose it is, and what it was, stand there.
  // A Slack send can be suspended on the network. Let it finish updating this thread's delivery state first.
  const candidates = rows(
    c,
    `SELECT id FROM tasks WHERE state IN (${TERMINAL}) AND updated_at < ?
    AND NOT EXISTS (SELECT 1 FROM handoffs WHERE task=tasks.context_id AND moved IS NOT NULL AND closed IS NULL)
    AND NOT EXISTS (SELECT 1 FROM tasks later WHERE later.context_id=tasks.context_id AND later.follows IS NOT NULL
      AND (later.updated_at >= ? OR later.state NOT IN (${TERMINAL})))
    AND context_id IS NOT ? ORDER BY updated_at, id LIMIT ${BATCH}`,
    cutoff,
    cutoff,
    projectingThread,
  );
  const deferred =
    projectingThread !== null &&
    !!first(
      c,
      `SELECT 1 FROM tasks WHERE context_id = ?
    AND state IN (${TERMINAL}) AND updated_at < ? LIMIT 1`,
      projectingThread,
      cutoff,
    );
  if (!candidates.length) return deferred;
  const ids = JSON.stringify(candidates.map((r) => r.id));
  const selected = "SELECT value FROM json_each(?)";
  const events = `SELECT id FROM events WHERE task_id IN (${selected}) ORDER BY task_id, id LIMIT ${BATCH}`;
  c.sql.exec(`DELETE FROM slack_posts WHERE id IN (SELECT 'event:' || id FROM (${events}))`, ids);
  c.sql.exec(`DELETE FROM slack_outbox WHERE event_id IN (${events})`, ids);
  c.sql.exec(`DELETE FROM events WHERE id IN (${events})`, ids);
  c.sql.exec(
    `DELETE FROM inbox WHERE id IN (
    SELECT id FROM inbox WHERE task_id IN (${selected}) LIMIT ${BATCH})`,
    ids,
  );
  c.sql.exec(
    `DELETE FROM tokens WHERE rowid IN (
    SELECT rowid FROM tokens WHERE task_id IN (${selected}) LIMIT ${BATCH})`,
    ids,
  );
  // Keep surviving children in their thread and attach them to the nearest parent that remains.
  c.sql.exec(
    `UPDATE tasks AS child SET parent_id = (SELECT parent_id FROM tasks WHERE id = child.parent_id)
    WHERE rowid IN (SELECT rowid FROM tasks WHERE parent_id IN (${selected}) LIMIT ${BATCH})`,
    ids,
  );
  const deleted = rows(
    c,
    `DELETE FROM tasks WHERE id IN (${selected})
    AND NOT EXISTS (SELECT 1 FROM events WHERE task_id = tasks.id)
    AND NOT EXISTS (SELECT 1 FROM inbox WHERE task_id = tasks.id)
    AND NOT EXISTS (SELECT 1 FROM tokens WHERE task_id = tasks.id)
    AND NOT EXISTS (SELECT 1 FROM tasks child WHERE child.parent_id = tasks.id)
    RETURNING id, context_id`,
    ids,
  );
  for (const context of new Set(deleted.map((r) => r.context_id as string))) {
    if (first(c, "SELECT 1 FROM tasks WHERE context_id = ? LIMIT 1", context)) continue;
    c.sql.exec("DELETE FROM slack_threads WHERE context_id = ?", context);
    c.sql.exec("DELETE FROM slack_posts WHERE id = 'root:' || ?", context);
  }
  const gone = JSON.stringify(deleted.map((r) => r.id));
  c.sql.exec("DELETE FROM meta WHERE k IN (SELECT 'asked:' || value FROM json_each(?))", gone);
  c.sql.exec(`DELETE FROM meta WHERE k = 'slack_skipped' AND json_extract(v, '$.task') IN (${selected})`, gone);
  return deferred || candidates.length === BATCH || deleted.length < candidates.length;
}

function dropConversations(c: Ctx, cutoff: number, projectingThread: string | null): boolean {
  const old = rows(
    c,
    `SELECT id FROM conversations WHERE last_at < ? AND NOT EXISTS
    (SELECT 1 FROM participants p JOIN handoffs h ON h.task=p.address WHERE p.conversation=conversations.id AND h.closed IS NULL) AND (closing=1 OR NOT EXISTS (
    SELECT 1 FROM agreements a JOIN json_each(a.members) m JOIN participants p ON p.member=m.value
    LEFT JOIN directory d ON d.address=p.address WHERE a.conversation=conversations.id AND a.closed=0
    AND coalesce(d.seen_at,p.last_seen) >= ?
    AND CASE WHEN d.name IS NULL THEN NOT p.ended
      ELSE d.kind!='session' OR d.available OR json_type(d.card,'$.ended') IS NOT 'true' END))
    ORDER BY last_at LIMIT ${BATCH}`,
    cutoff,
    cutoff,
  );
  let more = old.length === BATCH;
  for (const { id } of old) {
    if (id === projectingThread) {
      more = true;
      continue;
    }
    // A long conversation can take several sweeps. Close it before the first batch so a new message
    // cannot bring back half a conversation.
    c.sql.exec("UPDATE conversations SET closing=1 WHERE id=?", id!);
    const batch = `SELECT id FROM events WHERE conversation=? ORDER BY id LIMIT ${BATCH}`;
    c.sql.exec(`DELETE FROM slack_posts WHERE id IN (SELECT 'event:' || id FROM (${batch}))`, id!);
    c.sql.exec(`DELETE FROM slack_outbox WHERE event_id IN (${batch})`, id!);
    c.sql.exec(`DELETE FROM events WHERE id IN (${batch})`, id!);
    c.sql.exec(`DELETE FROM inbox WHERE id IN (SELECT id FROM inbox WHERE conversation=? LIMIT ${BATCH})`, id!);
    c.sql.exec("DELETE FROM slack_threads WHERE context_id=?", id!);
    c.sql.exec("DELETE FROM slack_posts WHERE id='root:' || ?", id!);
    c.sql.exec(
      `DELETE FROM agreements WHERE number IN (SELECT number FROM agreements WHERE conversation=? LIMIT ${BATCH})`,
      id!,
    );
    c.sql.exec(
      `DELETE FROM participants WHERE rowid IN (SELECT rowid FROM participants WHERE conversation=? LIMIT ${BATCH})`,
      id!,
    );
    // Look for what is left. The count of rows written takes in the indexes too, so it says nothing of a batch.
    const gone = rows(
      c,
      `DELETE FROM conversations WHERE id=?
      AND NOT EXISTS (SELECT 1 FROM events WHERE conversation=conversations.id)
      AND NOT EXISTS (SELECT 1 FROM agreements WHERE conversation=conversations.id)
      AND NOT EXISTS (SELECT 1 FROM inbox WHERE conversation=conversations.id)
      AND NOT EXISTS (SELECT 1 FROM participants WHERE conversation=conversations.id) RETURNING id`,
      id!,
    );
    if (!gone.length) more = true;
  }
  return more;
}

function dropUsage(c: Ctx, cutoff: number): boolean {
  const oldRuns = `SELECT task_id, run FROM usage_runs WHERE at < ? ORDER BY at LIMIT ${BATCH}`;
  const counts = c.sql.exec(
    `DELETE FROM usage_counted WHERE rowid IN (SELECT rowid FROM usage_counted
    WHERE (task_id, run) IN (${oldRuns}) LIMIT ${BATCH})`,
    cutoff,
  ).rowsWritten;
  const runs = c.sql.exec(
    `DELETE FROM usage_runs WHERE (task_id, run) IN (${oldRuns})
    AND NOT EXISTS (SELECT 1 FROM usage_counted WHERE task_id = usage_runs.task_id AND run = usage_runs.run)`,
    cutoff,
  ).rowsWritten;
  // A keyed run still controls the harness fallback for other runs of the same task.
  const keys = c.sql.exec(`DELETE FROM usage_keyed_runs WHERE rowid IN (SELECT rowid FROM usage_keyed_runs k
    WHERE NOT EXISTS (SELECT 1 FROM usage_runs WHERE task_id = k.task_id)
    AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = k.task_id) LIMIT ${BATCH})`).rowsWritten;
  return counts >= BATCH || runs >= BATCH || keys >= BATCH;
}

function dropTransient(c: Ctx, now: number, cutoff: number): boolean {
  const batches: [string, string, number][] = [
    ["events", "conversation GLOB 'H-*' AND at < ? AND id NOT IN (SELECT event_id FROM slack_outbox)", cutoff],
    // A lead that comes back after a week must still learn that its work moved, for as long as that is so.
    [
      "inbox",
      `conversation GLOB 'H-*' AND at < ? AND NOT (acked = 0 AND EXISTS
       (SELECT 1 FROM handoffs WHERE 'H-' || number = inbox.conversation AND closed IS NULL))`,
      cutoff,
    ],
    ["handoff_news", "at < ?", cutoff],
    ["peer_marks", "at < ?", Math.max(cutoff, now - 7 * DAY_MS)],
    ["events", "task_id IS NULL AND conversation IS NULL AND at < ?", cutoff],
    ["inbox", "task_id IS NULL AND conversation IS NULL AND at < ?", cutoff],
    ["slack_seen", "at < ?", now - DAY_MS],
    ["slack_inbox", "input IS NULL AND at < ?", now - DAY_MS],
    ["web_sessions", "expires <= ?", now],
    [
      "slack_members",
      `channel IN (SELECT channel FROM slack_channels WHERE read_at < ? ORDER BY read_at LIMIT ${BATCH})`,
      now - MEMBERS_FRESH_MS,
    ],
    [
      "slack_channels",
      "read_at < ? AND NOT EXISTS (SELECT 1 FROM slack_members WHERE channel = slack_channels.channel)",
      now - MEMBERS_FRESH_MS,
    ],
    ["slack_users", "read_at < ?", now - PERSON_FRESH_MS],
    // Reconciliation needs a marker for as long as Slack can still retry its delivery.
    [
      "slack_posts",
      `at < ? AND (id GLOB 'own:*' OR (id GLOB 'private:*' AND NOT EXISTS
      (SELECT 1 FROM waits WHERE id = substr(slack_posts.id, 14)) AND NOT EXISTS
      (SELECT 1 FROM permissions WHERE id = substr(slack_posts.id, 9))) OR (id GLOB 'root:*' AND NOT EXISTS
      (SELECT 1 FROM tasks WHERE context_id = substr(slack_posts.id, 6)) AND NOT EXISTS
      (SELECT 1 FROM slack_outbox WHERE context_id = substr(slack_posts.id, 6)))
      OR (id GLOB 'event:*' AND NOT EXISTS
      (SELECT 1 FROM slack_outbox WHERE event_id = CAST(substr(slack_posts.id, 7) AS INTEGER))))`,
      now - DAY_MS,
    ],
  ];
  let more = false;
  for (const [table, where, at] of batches) {
    const deleted = c.sql.exec(
      `DELETE FROM ${table} WHERE rowid IN (
      SELECT rowid FROM ${table} WHERE ${where} LIMIT ${BATCH})`,
      at,
    ).rowsWritten;
    more = deleted >= BATCH || more;
  }
  return more;
}

/** Note a delivery from Slack for one day. True when it was noted before, also when a retry arrives ahead of the sweep. */
export function seen(c: Ctx, id: string): boolean {
  return !c.sql.exec(
    `INSERT INTO slack_seen (event_id, at) VALUES (?, ?)
    ON CONFLICT (event_id) DO UPDATE SET at = excluded.at WHERE slack_seen.at < ?`,
    id,
    c.now(),
    c.now() - DAY_MS,
  ).rowsWritten;
}
