// What waits on a person, whatever it is: a question or an approval in a task, a session that can go no further
// without them, a question of its harness, a permission a session asks for. Home, the hub's page and Hypha's own agent
// all read this list. A session says itself that it waits (call_person), or its turn ended with a question it told nobody
// of (/hook/asks). It is over once its person writes to it, there or in Slack.
import type { Given, Question, Task } from "@hypha/protocol";
import * as card from "./card";
import { first, rows, type Ctx, type Row } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import * as tasks from "./tasks";

/** Under which id the message about it is kept. */
export const receipt = (id: string) => `private:wait:${id}`;
/** How long a session has waited before its person is written to: whoever sits before it has answered by then. */
export const QUIET_MS = 2 * 60_000;

export type Wait = {
  at: number;
  /** The task, or the session by its name, and what it is needed for in its own words. */
  who: string;
  project: string;
  words: string;
  task?: Task;
  /** A session's: what it asks, and under which id it is answered, when it can be from here. */
  asks?: card.Asks;
  id?: string;
  /** A task's: the question it stands at, and its choices. */
  about?: string;
  choices?: string[];
};

/** The question a task last asked a person, as the event that asked it. */
export const asking = (c: Ctx, taskId: string): { id: number; choices: string[]; at?: number } => {
  const r = first(
    c,
    "SELECT id, at, data FROM events WHERE task_id = ? AND type IN ('asked', 'gate_asked') ORDER BY id DESC LIMIT 1",
    taskId,
  );
  return r
    ? { id: Number(r.id), at: Number(r.at), choices: JSON.parse(String(r.data)).choices ?? [] }
    : { id: 0, choices: [] };
};

/** The session, under the name it goes by now, while it has not ended. */
export function running(c: Ctx, person: string, session: unknown) {
  const name = first(c, "SELECT name FROM agents WHERE owner=? AND session=?", person, String(session))?.name,
    a = name ? people.agent(c, String(name)) : undefined;
  return a && !a.card.ended ? a : undefined;
}

export const asks = (r: Row): card.Asks => {
  const { questions = [], given = [], exact } = JSON.parse(String(r.asks ?? "{}")) as Partial<card.Asks>;
  return { text: String(r.words), questions, given, ...(exact && { exact }) };
};
/** A harness's question takes its answer from its hook, a message reaches only a session that takes them. */
const answerable = (r: Row, a: people.Agent) => !!r.hook || people.reachable(a);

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
      const asked = asking(c, task.id);
      return {
        at: asked.at ?? task.updatedAt,
        who: task.id,
        project: task.project ?? "",
        words: task.question ?? "",
        about: `${task.id} ${asked.id}`,
        choices: asked.choices,
        task,
      };
    });
  const sessions = rows(c, "SELECT * FROM waits WHERE person=? AND over IS NULL", person).flatMap((r): Wait[] => {
    const a = running(c, person, r.session),
      asked = asks(r);
    return a && (r.hook || directory.state(a, c.now()) !== "quiet")
      ? [
          {
            at: Number(r.at),
            who: a.name,
            project: directory.projectOf(a),
            // What it would do is for its person alone to read, where they can allow it.
            words: asked.exact
              ? `${asked.exact.title}. ${asked.exact.how || "It is allowed or denied under Waiting on you, on Home or the hub, which show what it is."}`
              : card.plain(asked),
            asks: asked,
            ...(answerable(r, a) && { id: String(r.id) }),
          },
        ]
      : [];
  });
  return [...questions, ...sessions].sort((a, b) => a.at - b.at);
}

const sessionOf = (c: Ctx, person: string, agent: string) =>
  first(c, "SELECT session FROM agents WHERE owner=? AND name=?", person, agent.toLowerCase())?.session as
    string | null | undefined;
type Asked = { text: string; questions?: Question[] | undefined; exact?: card.Exact };
type How = { guessed?: boolean; hook?: string };

/** A session waits for its person. False: there is no such session of theirs. */
export function begin(c: Ctx, person: string, agent: string, asked: Asked, how: How = {}): boolean {
  const session = sessionOf(c, person, agent);
  if (!session || !running(c, person, session)) return false;
  const { text, questions = [], exact } = asked,
    kept = JSON.stringify(questions);
  if (!how.hook) {
    const now = first(
      c,
      "SELECT words,guessed,json_extract(asks,'$.questions') AS q FROM waits WHERE session=? AND person=? AND over IS NULL AND hook IS NULL",
      session,
      person,
    );
    // Said again in the same words it is the same wait. And what a session said itself stands before what its turn ended with.
    if (now && ((how.guessed && !now.guessed) || (now.words === text && now.q === kept))) return true;
    end(c, person, session, "Asked again below");
  }
  c.sql.exec(
    "INSERT INTO waits(id,person,agent,session,words,asks,guessed,hook,at,due) VALUES(?,?,?,?,?,?,?,?,?,?)",
    how.hook ?? crypto.randomUUID(),
    person,
    agent.toLowerCase(),
    session,
    text,
    JSON.stringify({ questions, given: questions.map(() => null), exact }),
    Number(!!how.guessed),
    how.hook ?? null,
    c.now(),
    // The hook of a harness has waited beside its question already.
    c.now() + (how.hook ? 0 : QUIET_MS),
  );
  people.stale(c, person);
  return true;
}

/** What the session waited for has come some other way. `guessed`: only what it did not say itself is over. */
export function met(c: Ctx, person: string, agent: string, guessed = false): boolean {
  const session = sessionOf(c, person, agent);
  if (!session) return false;
  if (!guessed || first(c, "SELECT 1 FROM waits WHERE session=? AND over IS NULL AND guessed=1", session))
    end(c, person, session, "No longer waiting");
  return true;
}

/** One that still waits for this person, by its id. */
export function open(c: Ctx, person: string, id: string) {
  const r = first(c, "SELECT * FROM waits WHERE id=? AND person=? AND over IS NULL", id, person),
    a = r && running(c, person, r.session);
  return r && a && answerable(r, a) ? { agent: a, asks: asks(r), hook: r.hook as string | null } : undefined;
}
/** Keep what was given to its questions so far. The message about it is drawn anew. */
export function give(c: Ctx, id: string, a: card.Asks) {
  const { questions, given, exact } = a;
  c.sql.exec(
    // One that was not written about yet is written about when that is due, with what was given.
    "UPDATE waits SET asks=?, due=CASE WHEN EXISTS (SELECT 1 FROM slack_posts WHERE id='private:wait:'||waits.id) THEN ? ELSE due END WHERE id=?",
    JSON.stringify({ questions, given, exact }),
    c.now(),
    id,
  );
}

const asksOf = (c: Ctx, person: string, address: string) => {
  const r = first(
    c,
    `SELECT w.* FROM waits w JOIN directory d ON d.session=w.session AND d.owner=w.person
    WHERE d.address=? AND w.person=? AND w.over IS NULL AND w.hook IS NULL`,
    address,
    person,
  );
  return r && asks(r);
};
/** What a session waits for, in its own words, while it does. */
export function wordsOf(c: Ctx, person: string, address: string) {
  const a = asksOf(c, person, address);
  return a && card.plain(a);
}
/** The same, as the session gets it back with the answer. Where that is long, the reasons and what its choices mean are left out first. */
export function askedOf(c: Ctx, person: string, address: string) {
  const a = asksOf(c, person, address),
    words = a && card.plain(a);
  return words && words.length > 3000
    ? card.plain({ ...a, questions: a.questions.map((q) => ({ ...q, ask: card.parts(q).question, notes: undefined })) })
    : words;
}

/** Its person wrote to it in Slack or on the hub. */
export function answered(c: Ctx, person: string, address: string, said: string) {
  const session = first(c, "SELECT session FROM directory WHERE owner=? AND address=?", person, address)?.session;
  if (session) end(c, person, String(session), "Answered", said);
}

/** It no longer waits. `how` is what the message about it then says, where one was sent. */
export function end(c: Ctx, person: string, session: string, how: string, said?: string): boolean {
  return close(c, person, how, "session=? AND hook IS NULL", session, said);
}
/** The question this hook brought is on the list. */
export const hooked = (c: Ctx, hook: string) => !!first(c, "SELECT 1 FROM waits WHERE hook=?", hook);
/** A harness's question is over: as its hook says, or because it is not heard from. */
export const hookEnds = (c: Ctx, person: string, hook: string, how: string) => close(c, person, how, "hook=?", hook);

function close(c: Ctx, person: string, how: string, which: string, value: string, said?: string) {
  const over = rows(
    c,
    `UPDATE waits SET over=?, said=?, at=?, due=? WHERE ${which} AND person=? AND over IS NULL RETURNING id`,
    how,
    said ?? null,
    c.now(), // from here on: when it ended
    c.now(),
    value,
    person,
  );
  if (over.length) people.stale(c, person);
  return over.length > 0;
}
export type { Given };
