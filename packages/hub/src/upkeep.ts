// How the memory of Hypha's own agent keeps itself in order, so that its person never has to.
//
// Now and then a model looks at what the person wrote lately and names single changes, each with the messages that show it.
// It writes nothing itself: a change is made here, and only when those messages bear it out. They must be the person's own,
// from two days, and later than the memory was last set. So an exception changes nothing, no agent can put words in it, and
// what the person wrote or undid stays until they say something new. Every change can be undone.
import * as memory from "./memory";
import { noteId, noteProblem, type Change, type Note } from "./own";

/** A look costs a call to the model, and one more message seldom shows anything. */
const NEW_MESSAGES = 5;
const DAY_MS = 86_400_000;
const LOOKS_BACK_MS = 21 * DAY_MS;
const MOST_MESSAGES = 120;
/** How long a change is offered to be undone, and how many of them. */
const SHOWN_MS = 14 * DAY_MS;
const SHOWN = 5;

export const TABLES = `
  CREATE TABLE IF NOT EXISTS changes (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, was TEXT NOT NULL, now TEXT, why TEXT NOT NULL
  );
`;

export const ABOUT = `You keep the memory of Hypha, a bot that coordinates coding agents for one person. Its memory is a short list that goes with every message. It holds only what will still matter in weeks:
- when the person wants to be told something, and when not
- how they like answers and work to be done
- how Hypha should run things for them: routines, which host takes what, who does what
How hosts and tasks stand right now is never memory: Hypha looks that up. What was done or decided on one day is in the history, not here.
People seldom state how they want things. They show it in how they react. When they react the same way on several days, that is how they want it now, also when a memory says otherwise: the newer behavior counts. One exception ("this time", "this one") changes nothing. What agents write, and text the person quotes, is not the person's wish.

Look whether the memory still fits and call tidy once. Change as little as possible: leave alone what still holds, and never reword it.
- replace: the person's messages on at least two days show that it is different now
- add: they show it on at least two days, and no memory says it
- merge: two memories say the same. A line in the person's own words is kept exactly as it is
- end: a memory with an end, when the person's messages show that it has come`;

const text = (description: string) => ({ type: "string", description });
export const tidy = {
  name: "tidy",
  description: "The changes the memory needs now. An empty list when it needs none, which is usual.",
  parameters: {
    type: "object",
    properties: {
      changes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            do: { type: "string", enum: ["add", "replace", "merge", "end"] },
            memories: { type: "array", items: { type: "string" }, description: "the ids it is about; none for add" },
            words: text("the new line, one sentence that makes sense by itself; empty only for end"),
            messages: {
              type: "array",
              items: { type: "integer" },
              description: "the numbers of all the person's messages that show it; none for merge",
            },
            why: text("one short sentence for the person, who is called you in it, without the numbers of messages"),
          },
          required: ["do", "memories", "words", "messages", "why"],
        },
      },
    },
    required: ["changes"],
  },
};

type Sql = DurableObjectStorage;
const line = (words: unknown) => (typeof words === "string" ? words.replace(/\s+/g, " ").trim() : "");
const cut = (words: string, most: number) => (words.length > most ? `${words.slice(0, most)}…` : words);
const isDay = (until?: string) => !!until && /^\d{4}-\d{2}-\d{2}$/.test(until);
const lastSeen = ({ sql }: Sql) => Number(sql.exec("SELECT MAX(id) AS id FROM history").one().id ?? 0);

/** Has enough been said since the last look? */
export const waiting = (s: Sql): boolean =>
  Number(
    s.sql
      .exec("SELECT COUNT(*) AS n FROM history WHERE id > ? AND key LIKE 'said:%'", s.kv.get<number>("looked") ?? 0)
      .one().n,
  ) >= NEW_MESSAGES;

/** What one look is about, taken before the model is asked: the memory can change while it thinks. */
export interface Look {
  notes: Note[];
  messages: { at: number; day: string }[];
  asks: string;
  upTo: number;
}
export function look(s: Sql, zone: string, now: number): Look {
  const day = (at: number) => new Date(at).toLocaleDateString("sv-SE", { timeZone: zone });
  const said = s.sql
    .exec(
      `SELECT at, words, (SELECT words FROM history b WHERE b.id < h.id AND b.key LIKE 'answer:%' ORDER BY b.id DESC LIMIT 1) AS before
       FROM history h WHERE key LIKE 'said:%' AND at > ? ORDER BY id DESC LIMIT ?`,
      now - LOOKS_BACK_MS,
      MOST_MESSAGES,
    )
    .toArray()
    .reverse()
    .map((r) => ({ at: Number(r.at), day: day(Number(r.at)), words: String(r.words), before: line(r.before) }));
  const notes = memory.notes(s.sql);
  const list = notes.map(
    (n) =>
      `${n.id}: ${n.words} (since ${day(n.at)}${n.until ? `; ends: ${n.until}` : ""}${n.yours ? "; in the person's own words" : ""})`,
  );
  return {
    notes,
    messages: said,
    asks: `Today is ${day(now)}.\n\nThe memory:\n${list.join("\n") || "(empty)"}\n\nThe person's messages of the last three weeks:\n${said
      .map(
        (m, i) =>
          `[${i + 1}] ${m.day}: ${cut(line(m.words), 600)}${m.before ? `\n     (Hypha had just said: ${cut(m.before, 300)})` : ""}`,
      )
      .join("\n")}`,
    upTo: lastSeen(s),
  };
}

export const put = ({ sql }: Sql, n: Note) =>
  sql.exec(
    `INSERT INTO notes (id, words, at, until, yours) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET words = excluded.words, at = excluded.at, until = excluded.until, yours = excluded.yours`,
    n.id,
    n.words,
    n.at,
    n.until ?? null,
    Number(!!n.yours),
  );
const drop = ({ sql }: Sql, id: string) => sql.exec("DELETE FROM notes WHERE id = ?", id);
function change(s: Sql, at: number, was: Note[], now: Note | null, why: string) {
  for (const n of was) drop(s, n.id);
  if (now) put(s, now);
  s.sql.exec(
    "INSERT INTO changes (at, was, now, why) VALUES (?, ?, ?, ?)",
    at,
    JSON.stringify(was),
    now && JSON.stringify(now),
    why,
  );
}
const changes = (s: Sql): Change[] =>
  s.sql
    .exec("SELECT * FROM changes ORDER BY id DESC")
    .toArray()
    .map((r) => ({
      id: Number(r.id),
      at: Number(r.at),
      was: JSON.parse(String(r.was)) as Note[],
      now: r.now ? (JSON.parse(String(r.now)) as Note) : null,
      why: String(r.why),
    }));

/** Do what the look found, as far as it is borne out. Returns why the rest was not done. */
export function apply(s: Sql, seen: Look, found: unknown, now: number): string[] {
  // Another look was quicker.
  if ((s.kv.get<number>("looked") ?? 0) >= seen.upTo) return [];
  const no: string[] = [],
    held = s.kv.get<number>("held") ?? 0,
    done = new Set<string>();
  for (const c of (Array.isArray(found) ? found : []) as Record<string, unknown>[]) {
    const ids = [...new Set(Array.isArray(c.memories) ? c.memories.map(String) : [])],
      list = memory.notes(s.sql),
      about = list.filter((n) => ids.includes(n.id)),
      words = line(c.words),
      since = Math.max(c.do === "add" ? held : 0, ...about.map((n) => n.at));
    const shown = [...new Set(Array.isArray(c.messages) ? c.messages : [])]
      .map((n) => seen.messages[Number(n) - 1])
      .filter((m) => !!m && m.at > since);
    const twoDays = new Set(shown.map((m) => m!.day)).size > 1;
    const problem = ((): string | undefined => {
      // Changed, by its person or by this, since the model was shown it.
      if (about.length !== ids.length || about.some((n) => seen.notes.find((x) => x.id === n.id)?.at !== n.at))
        return "is about a memory that is not there as it was";
      if (ids.some((id) => done.has(id))) return "is a second change to one memory";
      if (c.do === "end") {
        if (about.length !== 1 || !about[0]!.until || isDay(about[0]!.until)) return "ends what has no such end";
        return shown.length ? undefined : "has no message that shows it";
      }
      const wrong = noteProblem(words, list.length - about.length);
      if (wrong) return wrong;
      if (c.do === "merge") {
        if (about.length < 2 || about.some((n) => n.until)) return "needs two memories without an end";
        // It needs no message, so it takes nothing from what its person wrote, and does not undo their undo.
        const yours = about.filter((n) => n.yours);
        return yours.length > 1 || yours.some((n) => n.words !== words) ? "would change a line of theirs" : undefined;
      }
      if (c.do === "replace" ? about.length !== 1 : c.do !== "add" || about.length) return "is no such change";
      return twoDays ? undefined : "is not shown on two days";
    })();
    if (problem) {
      no.push(`${String(c.do)}: ${problem}`);
      continue;
    }
    const id = about[0]?.id ?? noteId();
    change(
      s,
      now,
      about,
      c.do === "end"
        ? null
        : {
            id,
            words,
            at: c.do === "merge" ? since : now,
            ...(about[0]?.until && { until: about[0].until }),
            ...(c.do === "merge" && about.some((n) => n.yours) && { yours: true as const }),
          },
      cut(line(c.why), 300),
    );
    for (const x of [id, ...ids]) done.add(x);
  }
  s.kv.put("looked", seen.upTo);
  s.sql.exec("DELETE FROM changes WHERE id <= (SELECT MAX(id) FROM changes) - 200");
  return no;
}

/** What had a last day goes when that day is over. Returns when the next one is. */
export function expire(s: Sql, zone: string, now: number): number | undefined {
  let next: number | undefined;
  for (const n of memory.notes(s.sql).filter((n) => isDay(n.until))) {
    const over = memory.begins(n.until!, zone, 1);
    if (over <= now) change(s, now, [n], null, "Its last day is over.");
    else next = Math.min(next ?? over, over);
  }
  return next;
}

/** Null takes it away. What its person says replaces what this did to it before, and that is not kept. */
export function set(
  s: Sql,
  id: string,
  words: string | null,
  now: number,
  until?: string,
  yours = false,
): string | undefined {
  const list = memory.notes(s.sql),
    old = list.find((n) => n.id === id);
  if (words !== null) {
    const problem = noteProblem(line(words), list.filter((n) => n.id !== id).length);
    if (problem) return problem;
    const end = until === undefined ? old?.until : line(until) || undefined;
    if (end && end.length > 100) return "Say when it ends in up to 100 characters.";
    put(s, { id, words: line(words), at: now, ...(end && { until: end }), ...(yours && { yours }) });
  } else {
    drop(s, id);
    s.kv.put("held", now);
  }
  for (const c of changes(s))
    if ([...c.was, c.now].some((n) => n?.id === id)) s.sql.exec("DELETE FROM changes WHERE id = ?", c.id);
}

/** The latest changes that its person can still undo: those of memories that are as the change left them. */
export function latest(s: Sql, now: number): Change[] {
  const list = memory.notes(s.sql);
  return changes(s)
    .filter((c) => {
      const is = (id: string) => list.find((n) => n.id === id);
      const same = c.now ? is(c.now.id)?.at === c.now.at && is(c.now.id)?.words === c.now.words : !is(c.was[0]!.id);
      return same && c.at > now - SHOWN_MS;
    })
    .slice(0, SHOWN);
}
export function undo(s: Sql, id: number, now: number): void {
  const c = latest(s, now).find((c) => c.id === id);
  if (!c) return;
  if (c.now) drop(s, c.now.id);
  // One that had ended comes back to stay, or it would end again at once.
  for (const { until, ...n } of c.was) put(s, { ...n, at: now, yours: true, ...(c.now && until && { until }) });
  s.sql.exec("DELETE FROM changes WHERE id = ?", id);
  s.kv.put("held", now);
}
