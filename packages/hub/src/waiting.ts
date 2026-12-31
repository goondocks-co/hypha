// What waits on a person, whatever it is: a question or an approval in a task, a session that can go no further
// without them, a permission a session asks for. Home, the hub's page and Hypha's own agent all read this list.
// A session says itself that it waits (call_person). It is over once its person writes to it, there or in Slack.
import type { Task } from "@hypha/protocol";
import { first, rows, type Ctx } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import * as tasks from "./tasks";

/** How long a session has waited before its person is written to: whoever sits before it has answered by then. */
export const QUIET_MS = 2 * 60_000;

export type Wait = {
  at: number;
  /** The task, or the session by its name, and what it is needed for in its own words. */
  who: string;
  project: string;
  words: string;
  task?: Task;
  /** Where the session is written to, when it takes messages. */
  write?: string;
  permission?: true;
};

/** The session, under the name it goes by now, while it has not ended. */
export function running(c: Ctx, person: string, session: unknown) {
  const name = first(c, "SELECT name FROM agents WHERE owner=? AND session=?", person, String(session))?.name,
    a = name ? people.agent(c, String(name)) : undefined;
  return a && !a.card.ended ? a : undefined;
}

/** All of it, what has waited longest first. A new one goes below, so that no button moves from under the pointer. */
export function list(c: Ctx, person: string, sees: (c: Ctx, person: string, t: Task) => boolean): Wait[] {
  const names = new Set(people.agentsOf(c, person)),
    mine = (a: string | null | undefined) => !!a && (a === `person:${person}` || names.has(a.replace(/^agent:/, ""))),
    thread = (t: Task) => (t.id === t.contextId ? t : tasks.get(c, t.contextId));
  // A question is for whoever the work is for: the person who opened the task or its thread. Whether work
  // may run on a host is a question for that host's owner.
  const questions = rows(c, `SELECT id FROM tasks WHERE state IN ('input-required','auth-required')`)
    .map((r) => tasks.get(c, String(r.id))!)
    .filter((t) => (t.gate ? mine(t.gate) : mine(t.createdBy) || mine(thread(t)?.createdBy)) && sees(c, person, t))
    .map((task): Wait => {
      const at = first(
        c,
        "SELECT at FROM events WHERE task_id=? AND type IN ('asked','gate_asked') ORDER BY id DESC LIMIT 1",
        task.id,
      )?.at;
      return {
        at: Number(at ?? task.updatedAt),
        who: task.id,
        project: task.project ?? "",
        words: task.question ?? "",
        task,
      };
    });
  const sessions = rows(c, "SELECT * FROM waits WHERE person=? AND over IS NULL", person).flatMap((r): Wait[] => {
    const a = running(c, person, r.session);
    return a && directory.state(a, c.now()) !== "quiet"
      ? [
          {
            at: Number(r.at),
            who: a.name,
            project: directory.projectOf(a),
            words: String(r.words),
            ...(people.reachable(a) && { write: directory.address(c, a.name)! }),
          },
        ]
      : [];
  });
  // Its words are only in the message it was asked with: none are kept.
  const permissions = rows(c, "SELECT session FROM permissions WHERE person=? AND outcome IS NULL", person).flatMap(
    (r): Wait[] => {
      const a = running(c, person, r.session);
      const words = "Asks for your permission. The question is in your messages with Hypha.";
      return a ? [{ at: Infinity, who: a.name, project: directory.projectOf(a), words, permission: true }] : [];
    },
  );
  return [...questions, ...sessions, ...permissions].sort((a, b) => (a.at === b.at ? 0 : a.at - b.at));
}

/** A session waits for its person. False: there is no such session of theirs. */
export function begin(c: Ctx, person: string, agent: string, words: string): boolean {
  const session = first(c, "SELECT session FROM agents WHERE owner=? AND name=?", person, agent.toLowerCase())
    ?.session as string | null;
  if (!session || !running(c, person, session)) return false;
  // Said again in the same words it is the same wait.
  if (first(c, "SELECT 1 FROM waits WHERE session=? AND person=? AND words=? AND over IS NULL", session, person, words))
    return true;
  end(c, person, session, "Asked again below.");
  c.sql.exec(
    "INSERT INTO waits(id,person,agent,session,words,at,due) VALUES(?,?,?,?,?,?,?)",
    crypto.randomUUID(),
    person,
    agent.toLowerCase(),
    session,
    words,
    c.now(),
    c.now() + QUIET_MS,
  );
  people.stale(c, person);
  return true;
}

/** What the session waited for has come some other way. */
export function met(c: Ctx, person: string, agent: string): boolean {
  const session = first(c, "SELECT session FROM agents WHERE owner=? AND name=?", person, agent.toLowerCase())?.session;
  if (!session) return false;
  end(c, person, String(session), "No longer waiting.");
  return true;
}

/** What a session waits for, in its own words, while it does. */
export const wordsOf = (c: Ctx, person: string, address: string) =>
  first(
    c,
    `SELECT w.words FROM waits w JOIN directory d ON d.session=w.session AND d.owner=w.person
    WHERE d.address=? AND w.person=? AND w.over IS NULL`,
    address,
    person,
  )?.words as string | undefined;

/** Its person wrote to it in Slack or on the hub. */
export function answered(c: Ctx, person: string, address: string) {
  const session = first(c, "SELECT session FROM directory WHERE owner=? AND address=?", person, address)?.session;
  if (session) end(c, person, String(session), "Answered.");
}

/** It no longer waits. `how` is what the message about it then says, where one was sent. */
export function end(c: Ctx, person: string, session: string, how: string): boolean {
  const over = rows(
    c,
    "UPDATE waits SET over=?, at=?, due=? WHERE session=? AND person=? AND over IS NULL RETURNING id",
    how,
    c.now(), // from here on: when it ended
    c.now(),
    session,
    person,
  );
  if (over.length) people.stale(c, person);
  return over.length > 0;
}
