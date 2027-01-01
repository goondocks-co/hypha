// The hub's side of Hypha's own agent (bot.ts): who has turned it on, what of Slack goes to it, and what it is shown.
// It is listed as an agent of its person's and seen by nobody else. It runs only when something arrives, as a cloud agent
// does (wake.ts): its address is this Worker.
import type { Board } from "./pipeline";
import type { Said } from "./memory";
import { TERMINAL_STATES } from "@hypha/protocol";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";
import * as routing from "./routing";
import * as tasks from "./tasks";
import { OWN } from "./wake";

const MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";
/**
 * The model it answers with, or nothing where this hub has no such agent. A hub that updated itself from a release before
 * 0.24.1 has neither the models nor the agent's class yet, and gets both with the next (deploy/hub/release.js).
 */
export const model = (env: Env): string | undefined =>
  (env.AI || env.AI_API) && env.AGENT_MODEL !== "off" ? env.AGENT_MODEL || MODEL : undefined;

export const nameFor = (person: string) => `hypha-${person.toLowerCase()}`;

/** Is this the name of someone's? Where people read it, it is called Hypha. */
export const is = (c: Ctx, name: string): boolean =>
  !!first(c, "SELECT 1 FROM agents WHERE name = ? AND name = 'hypha-' || lower(owner)", name);

/** Has this person turned it on? */
export const on = (c: Ctx, person: string): boolean =>
  !!first(c, "SELECT 1 FROM agents WHERE name = ? AND owner = ? AND wake_url = ?", nameFor(person), person, OWN);

/** Everyone who has it on. */
export const all = (c: Ctx): string[] =>
  rows(c, "SELECT owner FROM agents WHERE wake_url = ?", OWN).map((r) => String(r.owner));

/** Was this opened by such an agent that is off now? Then nobody but the hub tells its person what came of it. */
export const left = (c: Ctx, by: string): boolean =>
  !!first(
    c,
    "SELECT 1 FROM agents WHERE 'agent:' || name = ? AND name = 'hypha-' || lower(owner) AND wake_url IS NULL",
    by,
  );

export function turn(c: Ctx, person: string, to: "on" | "off"): void {
  const name = nameFor(person);
  // What came for it before is not news any more, or is not for it.
  c.sql.exec("DELETE FROM inbox WHERE agent = ?", name);
  if (to === "off") {
    // A form waiting for a retry must not bring back a routine if the person turns it on again.
    c.sql.exec(
      "UPDATE slack_inbox SET input = NULL WHERE input IS NOT NULL AND json_extract(input, '$.person') = ? AND json_extract(input, '$.save') IS NOT NULL",
      person,
    );
    c.sql.exec(
      "UPDATE slack_home SET routines = NULL, routine_page = 0, notes = NULL, note_page = 0, changes = NULL, told_event = (SELECT COALESCE(MAX(id), 0) FROM events), told_at = ? WHERE person = ?",
      c.now(),
      person,
    );
    // Its place in the list stays: the work it had started is still its person's.
    c.sql.exec("UPDATE agents SET wake_url = NULL, available = 0 WHERE name = ? AND owner = ?", name, person);
    return;
  }
  const r = people.declare(c, person, {
    name,
    kind: "standing",
    available: true,
    card: { description: "Hypha itself: it answers its person and has work started for them." },
  });
  if (r.ok) c.sql.exec("UPDATE agents SET wake_url = ?, wake_status = NULL, wake_due = NULL WHERE name = ?", OWN, name);
}

/** Did a person write this to Hypha itself, and not in the thread of a task or a conversation? */
const toHypha = (c: Ctx, ev: Record<string, any> | undefined): boolean =>
  !!c.own &&
  ev?.type === "message" &&
  ev.channel_type === "im" &&
  !ev.bot_id &&
  !ev.subtype &&
  !!ev.user &&
  !!String(ev.text ?? "").trim() &&
  !(
    ev.thread_ts &&
    first(c, "SELECT 1 FROM slack_threads WHERE channel = ? AND thread_ts = ?", ev.channel, ev.thread_ts)
  );
/** Is this for it? */
export const takes = (c: Ctx, ev: Record<string, any> | undefined): boolean => toHypha(c, ev) && on(c, ev!.user);
/** Is this from someone who has never turned it on or off? They are asked which it should be. */
export const asks = (c: Ctx, ev: Record<string, any> | undefined): boolean =>
  toHypha(c, ev) && !first(c, "SELECT 1 FROM agents WHERE name = ?", nameFor(ev!.user));

/** How many finished tasks it is shown. It can look any other up by its number. */
const FINISHED = 15;
/** What its person may see, by the rule of the page (pipeline.ts), in the words of see_work. */
export function work(c: Ctx, person: string, b: Board) {
  let finished = 0;
  return {
    person: b.viewer,
    note: "This is what your person may see. Work of other people that is not shared with them is not in it, so say 'nothing I can see' of others, never 'nothing'.",
    waitingOnYourPerson: b.waiting.map(({ who, project, words, at, permission }) => ({
      who,
      project,
      ...(permission ? { permission } : { since: new Date(at).toISOString() }),
      words,
    })),
    hosts: b.hosts.map((h) => {
      const a = people.agent(c, h.name);
      return a?.owner === person
        ? { ...h, yours: true, answers: typeof a.card.agent === "string", load: a.card.load }
        : {
            ...h,
            yours: false,
            note: "Not your person's: only its owner can have work done on it or write to it from here.",
          };
    }),
    sessions: b.leads.map(({ handoff: _, ...session }) => session),
    tasks: b.cards
      .filter((t) => t.stage !== "finished" || finished++ < FINISHED)
      .map((t) => ({
        id: t.id,
        state: t.stalled ? "stalled: its host is not heard from" : t.state,
        project: t.project,
        ask: t.ask,
        by: t.by,
        on: t.on,
        waitingFor: t.waitingFor,
        needsApproval: t.approval || undefined,
        question: t.question,
        last: t.last,
        result: t.result,
        link: t.link,
        thread: t.thread,
        updated: new Date(t.updated).toISOString(),
        parts: t.parts.map((p) => ({ id: p.id, state: p.state, ask: p.ask.slice(0, 100) })),
      })),
  };
}

/**
 * The machine of this person's for new work on a project. The one they named, if it has the project; else the first by
 * the hub's own rule (routing.ts); else one that has it and is away, which the work is held for.
 */
export function hostFor(
  c: Ctx,
  person: string,
  project: string,
  named?: string | null,
): { host: string; away: boolean } | { no: string } {
  const have = people.agents(c).filter((h) => h.kind === "host" && h.owner === person && routing.carries(h, project));
  const ready = routing.candidates(c, { person, channel: null }, project, []).filter((x) => x.rank === 0);
  const best = named
    ? have.find((h) => h.name === named.toLowerCase())
    : (ready[0]?.host ?? have.sort((a, b) => Number(b.available) - Number(a.available) || b.seenAt - a.seenAt)[0]);
  if (best) return { host: best.name, away: !ready.some((x) => x.host.name === best.name) };
  const others = have.map((h) => `\`${h.name}\``).join(", ");
  return {
    no: `${named ? `\`${named}\` does not have ${project}.` : `No host of theirs has ${project}.`} ${others ? `These have it: ${others}.` : ""} Nothing was started.`,
  };
}

/**
 * What the hub knows now of the projects these words name: who would do work on them. It goes to the agent beside the
 * words, because a model believes its own earlier talk ("no machine has it") before it looks again.
 */
export function where(c: Ctx, person: string, words: string): string {
  const mine = people.agents(c).filter((h) => h.kind === "host" && h.owner === person);
  const listed = mine.flatMap((h) => (Array.isArray(h.card.projects) ? h.card.projects.map(String) : []));
  const projects = [...new Map(listed.map((p) => [p.toLowerCase(), p])).values()];
  const said = (words.toLowerCase().match(/[\w./-]+/g) ?? []).map((w) => w.replace(/\.+$/, ""));
  const short = (p: string) => p.toLowerCase().split("/").at(-1)!;
  return projects
    .filter(
      (p) =>
        // Also in the middle of an address: github.com/acme/app/pull/3.
        said.some((w) => `/${w}/`.includes(`/${p.toLowerCase()}/`)) ||
        (said.includes(short(p)) && projects.filter((x) => short(x) === short(p)).length === 1),
    )
    .slice(0, 3)
    .flatMap((p) => {
      const to = hostFor(c, person, p);
      if ("no" in to) return [];
      const is = to.away
        ? "is away, so the work is held until it is back"
        : mine.find((h) => h.name === to.host)?.here
          ? "is on"
          : "is asleep and is started for it";
      return `start_work can have work done on ${p}: \`${to.host}\` has it and ${is}.`;
    })
    .join("\n");
}

export interface Routine {
  what: string;
  at?: string;
  days?: number[];
  minutes?: number;
  paused?: boolean;
  /** Paused only until the day `back`, as 2027-04-05, and from the day `from` when that is not at once. */
  from?: string;
  back?: string;
  /** A few words to know it by. */
  title?: string;
  /** Its person made it in a form; without this, Hypha did when they asked. */
  yours?: boolean;
  made?: number;
}
/** What it is called where it is listed. */
export const titleOf = (r: Routine): string => {
  const words = r.title || r.what.replace(/\s+/g, " ").trim();
  return words.length > TITLE ? `${words.slice(0, TITLE - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : words;
};
export const TITLE = 80;
/** When it comes round, in words. */
export function repeats(r: Routine): string {
  if (r.minutes) return r.minutes === 1 ? "Every minute" : `Every ${r.minutes} minutes`;
  const days = weekdays.filter((_, i) => r.days?.includes(i));
  const on =
    !days.length || days.length === 7
      ? "Every day"
      : days.join() === "Mon,Tue,Wed,Thu,Fri"
        ? "Weekdays"
        : days.join() === "Sun,Sat"
          ? "Weekends"
          : days.join(", ");
  const [h = 0, m = 0] = (r.at ?? "").split(":").map(Number);
  return `${on} at ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
export const routineId = () => `R-${crypto.randomUUID().slice(0, 8)}`;
export type Run = { at: number; did: string };
export type Entry = Routine & { id: string; due: number | null; runs?: Run[] };
export type SaveRoutine = { action: "add" | "edit"; id: string; routine: Routine };
export type RoutineInput = {
  what?: string | null;
  at?: string | null;
  days?: number[] | null;
  minutes?: number | null;
  title?: string | null;
};
export type RoutineChange =
  | { action: "change" | "add" | "edit"; id: string; routine: RoutineInput }
  | { action: "resume" | "remove"; id: string }
  | { action: "pause"; id: string; from?: string; back?: string }
  | { action: "run"; id: string; operation: string };
/** As it is listed now. Paused: for good, or on a day of its pause. A pause that is over is not named any more. */
export function asOfNow<R extends Routine>({ from, back, ...r }: R, zone: string) {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: zone });
  if (!back || back <= today) return { ...r, paused: !!r.paused };
  return from && from > today ? { ...r, paused: false, from, back } : { ...r, paused: true, back };
}
/** Whether it is on, and when it is next. */
export function status(r: Entry, off: "Off" | "Paused", when: (at: number) => string): string {
  const day = (d: string) =>
    new Date(`${d}T12:00Z`).toLocaleDateString("en-US", {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  const pause = `${off}${r.from ? ` from ${day(r.from)}` : ""}${r.back ? ` until ${day(r.back)}` : ""}`;
  if (r.paused) return pause;
  return `${r.due ? `Next ${when(r.due)}` : "Finding the next time"}${r.back ? ` · ${pause}` : ""}`;
}
export const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Empty optional arguments from a model mean omitted. A new kind of schedule replaces the old one. */
export function routine(input: RoutineInput, old?: Routine): Routine {
  const at = input.at?.trim() || undefined;
  const minutes = input.minutes == null || input.minutes === 0 ? undefined : input.minutes;
  const time = at ?? (minutes === undefined ? old?.at || undefined : undefined);
  const interval = minutes ?? (!at ? old?.minutes || undefined : undefined);
  const days = input.days ?? (minutes === undefined ? old?.days : undefined);
  const title = (input.title ?? old?.title ?? "").replace(/\s+/g, " ").trim();
  return {
    what: input.what ?? old?.what ?? "",
    ...(title && { title }),
    ...(time && { at: time }),
    ...(interval !== undefined && { minutes: interval }),
    ...(days?.length && { days }),
  };
}

/** A form and the model get the same answer, beside the field that needs changing. */
export function problem(r: Routine): [string, string] | undefined {
  if (!r.what?.trim() || r.what.length > 3000) return ["text", "Write what to do in up to 3,000 characters."];
  if (r.title && r.title.length > TITLE) return ["title", `Give it a name of up to ${TITLE} characters.`];
  if ((r.at === undefined) === (r.minutes === undefined))
    return ["at", "Give either a time of day or an interval in minutes."];
  if (r.at !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.at)) return ["at", "Use a 24-hour time like 08:30."];
  if (
    r.minutes !== undefined &&
    (!Number.isSafeInteger(r.minutes) ||
      r.minutes < 1 ||
      !Number.isFinite(new Date(Date.now() + r.minutes * 60_000).getTime()))
  )
    return ["minutes", "Give a whole number of minutes, like 30."];
  if (r.days?.length && !r.at) return ["days", "Clear the days to use an interval."];
  if (r.days?.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return ["days", "Give days as 0 to 6, from Sunday."];
}

/** What it keeps in mind for its person: a line that goes to the model with every message. */
export type Note = {
  id: string;
  words: string;
  at: number;
  /** When it is over: a day, as 2026-11-09, or what has to happen. */
  until?: string;
  /** Its person wrote it so on Home, or brought it back: only they, or something new they say, can change the words. */
  yours?: true;
};
/** What its upkeep did to it (upkeep.ts). Without `now`, it ended. */
export type Change = { id: number; at: number; was: Note[]; now: Note | null; why: string };
export type SaveNote = { action: "note"; id: string; words: string };
export const noteId = () => `N-${crypto.randomUUID().slice(0, 8)}`;
export const NOTE_LENGTH = 300;
/** All of them are sent every time. */
const MOST_NOTES = 40;
export const noteProblem = (words: string, others: number): string | undefined =>
  !words || words.length > NOTE_LENGTH
    ? `Write one line of up to ${NOTE_LENGTH} characters.`
    : others >= MOST_NOTES
      ? `There are ${MOST_NOTES} memories, and no room for another. Remove one, or put two together.`
      : undefined;

/** The last lists sent by this person's agent. Home and its forms never have to call it. */
const shown = (c: Ctx, person: string, list: "routines" | "notes" | "changes") =>
  JSON.parse(String(first(c, `SELECT ${list} FROM slack_home WHERE person = ?`, person)?.[list] ?? "[]"));
export const routines = (c: Ctx, person: string): Entry[] =>
  (shown(c, person, "routines") as Entry[]).map((r) => asOfNow(r, zone(c, person) ?? "UTC"));
export const notes = (c: Ctx, person: string): Note[] => shown(c, person, "notes");
export const changes = (c: Ctx, person: string): Change[] => shown(c, person, "changes");
/** Their time zone as Slack last said it. Undefined until it has. */
export const zone = (c: Ctx, person: string): string | undefined =>
  (first(c, "SELECT zone FROM slack_home WHERE person = ?", person)?.zone as string | null | undefined) ?? undefined;

const ENDED = TERMINAL_STATES.map((s) => `'${s}'`).join(", ");
/** What was handed to it so far: up to which event, and up to when its person's sessions said something. */
export type Told = { event: number; at: number };
const AT_ONCE = 100;
/**
 * What is new for its history: tasks of its person's that ended, whoever opened them, and what their sessions say they
 * are working on. The hub forgets both in time. Nothing when there is nothing.
 */
export function news(c: Ctx, person: string): { said: Said[]; told: Told; more: boolean } | undefined {
  const row = first(c, "SELECT told_event, told_at FROM slack_home WHERE person = ?", person);
  const was = { event: Number(row?.told_event ?? 0), at: Number(row?.told_at ?? 0) };
  const ended = rows(
    c,
    `SELECT id, at, task_id, type FROM events WHERE id > ? AND task_id IS NOT NULL AND type IN (${ENDED}) ORDER BY id LIMIT ?`,
    was.event,
    AT_ONCE,
  );
  const doing = rows(
    c,
    "SELECT name, working_on, said_at FROM agents WHERE owner = ? AND kind = 'session' AND working_on IS NOT NULL AND said_at > ? ORDER BY said_at",
    person,
    was.at,
  );
  if (!ended.length && !doing.length) return;
  const said: Said[] = ended.flatMap((e) => {
    const t = tasks.get(c, String(e.task_id));
    if (!t || routing.asker(c, t).person !== person) return [];
    const by = t.createdBy.startsWith("person:") ? "your person" : t.createdBy.replace("agent:", "");
    return {
      key: `ended:${e.id}`,
      at: Number(e.at),
      who: "the hub",
      words: `${t.id}${t.project ? ` on ${t.project}` : ""} ended: ${e.type}. Asked by ${is(c, by) ? "you" : by}: ${t.ask}${t.result ? `\nWhat its agent reported: ${t.result}` : ""}`,
    };
  });
  said.push(
    ...doing.map((a) => ({
      key: `doing:${a.name}:${a.said_at}`,
      at: Number(a.said_at),
      who: String(a.name),
      words: `Working on: ${a.working_on}`,
    })),
  );
  return {
    said,
    told: { event: Number(ended.at(-1)?.id ?? was.event), at: Number(doing.at(-1)?.said_at ?? was.at) },
    more: ended.length === AT_ONCE,
  };
}
export const told = (c: Ctx, person: string, { event, at }: Told): void =>
  void c.sql.exec(
    `INSERT INTO slack_home (person, told_event, told_at) VALUES (?, ?, ?)
     ON CONFLICT (person) DO UPDATE SET told_event = max(told_event, excluded.told_event), told_at = max(told_at, excluded.told_at)`,
    person,
    event,
    at,
  );
/** What came before now is not told to it any more. */
export const clear = (c: Ctx, person: string): void =>
  told(c, person, {
    event: Number(first(c, "SELECT MAX(id) AS id FROM events")?.id ?? 0),
    at: c.now(),
  });
