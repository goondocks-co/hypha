// Starting an agent that runs elsewhere and only when called: a cloud agent's routine with a webhook.
// Its person gives the hub the routine's address and key once, from a machine signed in as them. When
// something arrives for the agent the hub calls that address. The call says only that something is waiting:
// the agent reads its inbox itself, so nothing a person wrote travels in a third party's webhook.
import { first, rows, type Ctx } from "./db";
import type { Result } from "@hypha/protocol";

/** The address of Hypha's own agent (own.ts), which is in this Worker and not on the network. */
export const OWN = "hypha:own";

/** An agent is called at most this often, whatever arrives. Vendors count runs. */
export const WAKE_GAP_MS = 60_000;

/** A call is made again for this long after the thing arrived, and no longer. */
export const WAKE_FOR_MS = 2 * 60 * 60_000;

/** A call the address took should bring the agent within this long. If the agent is not heard from, it is called again. */
export const WAKE_AGAIN_MS = 5 * 60_000;

/** A call the address takes and the agent does not come for is made this many times in all. Vendors count runs. */
export const WAKE_TRIES = 3;

/** What a call says. */
export interface Call {
  hypha: { agent: string; kind: unknown; task_id: unknown; do: string };
}
/** POST to an address with a key. Resolves to the HTTP status; throws when the address cannot be reached. */
export type Post = (url: string, key: string, body: unknown) => Promise<number>;

export const missing = (name: string) => ({
  ok: false as const,
  error: "not_found" as const,
  message: `There is no agent named ${name}. It must say what it is first (declare).`,
});

/** Set, change or (with no address) remove where an agent is called. Only its own person may. Set again, it is called for what is still waiting. */
export function set(
  c: Ctx,
  person: string,
  name: string,
  url: string | null,
  key: string | null,
): Result<{ agent: string; woken: boolean }> {
  name = name.toLowerCase();
  const a = first(c, "SELECT owner FROM agents WHERE name = ?", name);
  if (!a) return missing(name);
  if (a.owner !== person)
    return { ok: false, error: "not_yours", message: `The name ${name} belongs to someone else's agent.` };
  if (url && !/^https:\/\/[^\s/]+\S*$/.test(url))
    return { ok: false, error: "invalid", message: "The address must start with https://." };
  if (url && !key) return { ok: false, error: "invalid", message: "Give the key the address expects as well." };
  c.sql.exec(
    "UPDATE agents SET wake_url = ?, wake_key = ?, woken_at = 0, woken_item = 0, wake_status = NULL, wake_calls = 0, wake_due = NULL WHERE name = ?",
    url,
    url ? key : null,
    name,
  );
  return { ok: true, agent: name, woken: !!url };
}

/** Call it for what waits as if it had not been called yet: its person asks to try again. */
export function again(c: Ctx, name: string): void {
  c.sql.exec(
    "UPDATE agents SET woken_item = 0, wake_status = NULL, wake_calls = 0, wake_due = NULL WHERE name = ?",
    name,
  );
}

/** Has the agent been heard from since it was last called? */
const CAME = "a.seen_at >= a.woken_at";

/**
 * Who is owed a call, and when. Two reasons:
 * - something arrived that the agent has not been called about (a minute after its last call at the soonest);
 * - its address took the last call, it has not been heard from since, and what it was called about still
 *   waits unread: the run never started, or ended before it reached Hypha. It is called again, a few times.
 * Either way only for things that arrived in the last two hours.
 */
function owed(c: Ctx) {
  const since = c.now() - WAKE_FOR_MS,
    cols = `a.name, a.wake_url, a.wake_key, a.woken_at, a.wake_due, a.wake_status, a.wake_calls, ${CAME} AS came, MAX(i.id) AS up_to`;
  const fresh = rows(
    c,
    `SELECT ${cols} FROM directory a JOIN inbox i ON i.agent IN (a.name, a.address)
    WHERE a.wake_url IS NOT NULL AND i.acked = 0 AND i.id > a.woken_item AND i.at > ? GROUP BY a.name`,
    since,
  );
  const again = rows(
    c,
    `SELECT ${cols} FROM directory a JOIN inbox i ON i.agent IN (a.name, a.address)
    WHERE a.wake_url IS NOT NULL AND (a.wake_due IS NOT NULL OR a.wake_status BETWEEN 200 AND 299) AND NOT ${CAME} AND a.wake_calls < ?
      AND i.acked = 0 AND i.id <= a.woken_item AND i.at > ? GROUP BY a.name`,
    WAKE_TRIES,
    since,
  );
  return [
    // The hub's own agent is called at once, since no vendor counts its runs, unless its last call failed.
    ...fresh.map((r) => {
      const failed = r.wake_status !== null && Number(r.wake_status) !== 200;
      return { r, due: r.wake_url === OWN && !failed ? 0 : Number(r.woken_at) + WAKE_GAP_MS };
    }),
    ...again
      .filter((r) => !fresh.some((f) => f.name === r.name))
      .map((r) => ({ r, due: Number(r.wake_due ?? Number(r.woken_at) + WAKE_AGAIN_MS) })),
  ];
}

/** When the next call is due, or null when none is waiting. */
export function nextDue(c: Ctx): number | null {
  const due = owed(c).map((o) => o.due);
  return due.length ? Math.min(...due) : null;
}

/**
 * Call agents in batches so a slow address does not hold up the others in its batch.
 *
 * A call the address takes (2xx) is made again only if the agent does not come (see `owed`). One that did not
 * get through, or was turned away for now (429, 5xx), is made again after the gap: a wake past the vendor's
 * limit is late, not lost. One the address refuses outright (a wrong key, a routine that is gone) is not
 * repeated; how it went is kept for the agent's person to see.
 */
export async function knock(c: Ctx, post: Post): Promise<void> {
  const started = c.now();
  let batch = owed(c)
    .filter((o) => started >= o.due)
    .slice(0, 8);
  while (batch.length) {
    await Promise.all(
      batch.map(async ({ r }) => {
        const at = c.now(),
          name = r.name as string,
          item = first(c, "SELECT kind, task_id FROM inbox WHERE id = ?", r.up_to!)!;
        c.sql.exec("UPDATE agents SET woken_at = ?, wake_due = ? WHERE name = ?", at, at + WAKE_GAP_MS, name);
        const status = await post(r.wake_url as string, r.wake_key as string, {
          hypha: {
            agent: name,
            kind: item.kind,
            task_id: item.task_id,
            do: "Something is waiting for you in Hypha. Call whoami, declare and inbox, deal with every item, then end. Load the hypha skill for how.",
          },
        }).catch((e) => {
          console.error("wake", name, String(e));
          return 0;
        });
        const later = status === 0 || status === 429 || status >= 500,
          taken = status >= 200 && status < 300;
        // Taken calls are counted while the agent stays away; one it came for starts the count again.
        const calls = (r.came ? 0 : Number(r.wake_calls)) + Number(taken);
        const next = later ? at + WAKE_GAP_MS : taken && calls < WAKE_TRIES ? at + WAKE_AGAIN_MS : null;
        c.sql.exec(
          `UPDATE agents SET wake_status = ?, wake_calls = ?, wake_due = ?, woken_item = MAX(woken_item, ?)
        WHERE name = ? AND woken_at = ?`,
          status,
          calls,
          next,
          later ? 0 : r.up_to!,
          name,
          at,
        );
      }),
    );
    batch = owed(c)
      .filter((o) => started >= o.due)
      .slice(0, 8);
  }
}

/** How an agent that is started by a call is doing, in words for its person. */
export const state = (w: { status: number | null; away?: boolean }): string =>
  w.away
    ? `was called ${WAKE_TRIES} times for what is waiting and did not come: look at its routine, and that it is still connected to Hypha`
    : w.status === null || (w.status >= 200 && w.status < 300)
      ? "started when something arrives"
      : w.status === 0
        ? "started when something arrives; the last call did not get through"
        : w.status === 429 || w.status >= 500
          ? `started when something arrives; the last call was turned away for now (${w.status})`
          : `its address refused the last call (${w.status}): give Hypha the address and key again, on Home under *Your bots* or with \`hypha-host wake <its name>\``;
