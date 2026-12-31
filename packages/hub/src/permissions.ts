// A permission belongs to one hook, never a task, an inbox or the directory. Only its receipt and
// state survive a restart. The hook renews the wait with its random id, and what was pressed is kept for it here.
// permission-message.ts draws the question and sends it.
import { MAX_WAIT_MS, PERMISSION_KEPT_MS, type Given } from "@hypha/protocol";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";

export const receipt = (id: string) => "private:" + id;
export const waitKey = (id: string) => "permission:" + id;
export const lease = MAX_WAIT_MS + 35_000;

export function nextDue(c: Ctx) {
  return first(c, "SELECT MIN(due) AS at FROM permissions")?.at as number | null;
}

// Only the first press on the actual DM counts. The hook, not the press, confirms the outcome.
export function choose(c: Ctx, person: string, channel: string, ts: string, id: string, choice: string) {
  if (!ts || (choice !== "allow" && choice !== "deny")) return false;
  const taken = first(
    c,
    `UPDATE permissions SET choice=? WHERE id=? AND person=? AND buttons=1
    AND choice IS NULL AND outcome IS NULL AND due>? AND EXISTS (
      SELECT 1 FROM slack_posts WHERE id=? AND channel=? AND ts=?) RETURNING id`,
    choice,
    id,
    person,
    c.now(),
    receipt(id),
    channel,
    ts,
  );
  if (taken) ring(c, id);
  return !!taken;
}
/** The hook that asks waits in a call, or on the bell of its session. */
function ring(c: Ctx, id: string) {
  c.notify?.(waitKey(id));
  const agent = first(c, "SELECT agent FROM permissions WHERE id=?", id)?.agent;
  if (agent) c.notify?.(`agent:${agent}`);
}
/** What was given to a harness's own questions, all of them. The hook takes it from here. */
export function answers(c: Ctx, person: string, id: string, given: Given[]) {
  const taken = first(
    c,
    "UPDATE permissions SET choice=? WHERE id=? AND person=? AND choice IS NULL AND outcome IS NULL AND due>? RETURNING id",
    "answers " + JSON.stringify(given),
    id,
    person,
    c.now(),
  );
  if (taken) ring(c, id);
  return !!taken;
}

export function close(c: Ctx, person: string, session: string, end: string, id?: string) {
  const closed = rows(
    c,
    `UPDATE permissions SET outcome=CASE WHEN choice=? THEN choice WHEN ?='computer' THEN 'computer'
    WHEN ?='answers' AND choice LIKE 'answers %' THEN 'answers' ELSE 'gone' END, due=?
    WHERE person=? AND session=? AND (? IS NULL OR id=?) AND outcome IS NULL RETURNING id`,
    end,
    end,
    end,
    c.now(),
    person,
    session,
    id ?? null,
    id ?? null,
  );
  for (const r of closed) c.notify?.(waitKey(String(r.id)));
  if (closed.length) people.stale(c, person);
}

export function listed(c: Ctx, person: string, agent: string, session?: string) {
  return first(
    c,
    `SELECT session FROM agents WHERE owner=? AND name=? AND kind IN ('session','worker')
    AND session IS NOT NULL AND (? IS NULL OR session=?) AND json_extract(card,'$.ended') IS NOT 1`,
    person,
    agent,
    session ?? null,
    session ?? null,
  );
}

/** The hook is there. `asleep`: it waits on the bell and calls again only now and then. */
export function heard(c: Ctx, person: string, session: string, id: string, asleep: boolean) {
  return first(
    c,
    `UPDATE permissions SET due=? WHERE id=? AND person=? AND session=? AND outcome IS NULL AND due>?
    RETURNING choice`,
    c.now() + (asleep ? PERMISSION_KEPT_MS : lease),
    id,
    person,
    session,
    c.now(),
  );
}

export const stands = (c: Ctx, person: string, session: string, id: string) =>
  !!first(
    c,
    "SELECT 1 FROM permissions WHERE id=? AND person=? AND session=? AND outcome IS NULL",
    id,
    person,
    session,
  );

export function answer(c: Ctx, person: string, session: string, id: string) {
  return first(
    c,
    `SELECT choice FROM permissions WHERE id=? AND person=? AND session=? AND outcome IS NULL AND due>?`,
    id,
    person,
    session,
    c.now(),
  );
}
