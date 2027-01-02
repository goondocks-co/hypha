// The hook that brings a question of its harness: it renews the wait with its random id, and what was pressed is kept for
// it here. The question itself waits on its person like any other (waiting.ts), under the same id.
import { MAX_WAIT_MS, PERMISSION_KEPT_MS } from "@hypha/protocol";
import { first, rows, type Ctx } from "./db";
import * as waiting from "./waiting";

export const waitKey = (id: string) => "permission:" + id;
export const lease = MAX_WAIT_MS + 35_000;

export function nextDue(c: Ctx) {
  return first(c, "SELECT MIN(due) AS at FROM permissions")?.at as number | null;
}

/** A hook asks once. What was written about its question stays known after it ended, so that a late call opens none anew. */
export const reserve = (c: Ctx, person: string, agent: string, session: string, id: string) =>
  !first(c, "SELECT 1 FROM slack_posts WHERE id=?", waiting.receipt(id)) &&
  !!first(
    c,
    "INSERT OR IGNORE INTO permissions(id,person,agent,session,buttons,due) VALUES(?,?,?,?,1,?) RETURNING id",
    id,
    person,
    agent,
    session,
    c.now() + lease,
  );

/** The hook that asks waits in a call, or on the bell of its session. */
function ring(c: Ctx, id: string) {
  c.notify?.(waitKey(id));
  const agent = first(c, "SELECT agent FROM permissions WHERE id=?", id)?.agent;
  if (agent) c.notify?.(`agent:${agent}`);
}
/** What its person answered. Only the first counts. The hook takes it from here, and says what came of it. */
export function answer(c: Ctx, person: string, id: string, choice: string) {
  const taken = first(
    c,
    "UPDATE permissions SET choice=? WHERE id=? AND person=? AND choice IS NULL AND outcome IS NULL AND due>? RETURNING id",
    choice,
    id,
    person,
    c.now(),
  );
  if (taken) ring(c, id);
  return !!taken;
}

const OUTCOMES: Record<string, string> = {
  allow: "Allowed",
  deny: "Denied",
  answers: "Answered",
  computer: "Answered in the session",
};
/** The hook says how it ended, or its session did. What was pressed counts only when the hook says that it arrived. */
export function close(c: Ctx, person: string, session: string, end: string, id?: string) {
  for (const r of rows(
    c,
    "DELETE FROM permissions WHERE person=? AND session=? AND (? IS NULL OR id=?) RETURNING id,choice",
    person,
    session,
    id ?? null,
    id ?? null,
  )) {
    const arrived = end === "computer" || String(r.choice ?? "").split(" ")[0] === end;
    over(c, person, String(r.id), (arrived && OUTCOMES[end]) || GONE);
  }
}
/** A hook that is not heard from any more asks nothing. */
export function expire(c: Ctx) {
  for (const r of rows(c, "DELETE FROM permissions WHERE due<=? RETURNING id,person", c.now()))
    over(c, String(r.person), String(r.id), GONE);
}
const GONE = "No longer waiting";
function over(c: Ctx, person: string, id: string, how: string) {
  c.notify?.(waitKey(id));
  waiting.hookEnds(c, person, id, how);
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

export function pressed(c: Ctx, person: string, session: string, id: string) {
  return first(
    c,
    `SELECT choice FROM permissions WHERE id=? AND person=? AND session=? AND outcome IS NULL AND due>?`,
    id,
    person,
    session,
    c.now(),
  );
}
