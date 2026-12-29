// The hub's side of Hypha's own agent (bot.ts): who has turned it on, what of Slack goes to it, and what it is shown.
// It is listed as an agent of its person's and seen by nobody else. It runs only when something arrives, as a cloud agent
// does (wake.ts): its address is this Worker.
import type { Board } from "./pipeline";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";
import { candidates, carries } from "./routing";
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
    c.sql.exec("UPDATE slack_home SET routines = NULL, routine_page = 0 WHERE person = ?", person);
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

/** Is this for it? What a person writes to Hypha itself is, unless it answers in the thread of a task or a conversation. */
export const takes = (c: Ctx, ev: Record<string, any> | undefined): boolean =>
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
  ) &&
  on(c, ev.user);

/** How many finished tasks it is shown. It can look any other up by its number. */
const FINISHED = 15;
/** What its person may see, by the rule of the page (pipeline.ts), in the words of see_work. */
export function work(c: Ctx, person: string, b: Board) {
  let finished = 0;
  return {
    person: b.viewer,
    note: "This is what your person may see. Work of other people that is not shared with them is not in it, so say 'nothing I can see' of others, never 'nothing'.",
    machines: b.hosts.map((h) => {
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
        state: t.stalled ? "stalled: its machine is not heard from" : t.state,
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
export function machineFor(
  c: Ctx,
  person: string,
  project: string,
  named?: string | null,
): { machine: string; away: boolean } | { no: string } {
  const have = people.agents(c).filter((h) => h.kind === "host" && h.owner === person && carries(h, project));
  const ready = candidates(c, { person, channel: null }, project, []).filter((x) => x.rank === 0);
  const best = named
    ? have.find((h) => h.name === named.toLowerCase())
    : (ready[0]?.host ?? have.sort((a, b) => Number(b.available) - Number(a.available) || b.seenAt - a.seenAt)[0]);
  if (best) return { machine: best.name, away: !ready.some((x) => x.host.name === best.name) };
  const others = have.map((h) => `\`${h.name}\``).join(", ");
  return {
    no: `${named ? `\`${named}\` does not have ${project}.` : `No machine of theirs has ${project}.`} ${others ? `These have it: ${others}.` : ""} Nothing was started.`,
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
      const to = machineFor(c, person, p);
      if ("no" in to) return [];
      const is = to.away
        ? "is away, so the work is held until it is back"
        : mine.find((h) => h.name === to.machine)?.here
          ? "is on"
          : "is asleep and is started for it";
      return `start_work can have work done on ${p}: \`${to.machine}\` has it and ${is}.`;
    })
    .join("\n");
}

export interface Routine {
  what: string;
  at?: string;
  days?: number[];
  minutes?: number;
  paused?: boolean;
}
export const routineId = () => `R-${crypto.randomUUID().slice(0, 8)}`;
export type Entry = Routine & { id: string; due: number | null };
export type SaveRoutine = { action: "add" | "edit"; id: string; routine: Routine };
export type RoutineInput = {
  what?: string | null;
  at?: string | null;
  days?: number[] | null;
  minutes?: number | null;
};
export type RoutineChange =
  | { action: "change" | "add" | "edit"; id: string; routine: RoutineInput }
  | { action: "pause" | "resume" | "remove"; id: string }
  | { action: "run"; id: string; operation: string };
export const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Empty optional arguments from a model mean omitted. A new kind of schedule replaces the old one. */
export function routine(input: RoutineInput, old?: Routine): Routine {
  const at = input.at?.trim() || undefined;
  const minutes = input.minutes == null || input.minutes === 0 ? undefined : input.minutes;
  const time = at ?? (minutes === undefined ? old?.at || undefined : undefined);
  const interval = minutes ?? (!at ? old?.minutes || undefined : undefined);
  const days = input.days ?? (minutes === undefined ? old?.days : undefined);
  return {
    what: input.what ?? old?.what ?? "",
    ...(time && { at: time }),
    ...(interval !== undefined && { minutes: interval }),
    ...(days?.length && { days }),
  };
}

/** A form and the model get the same answer, beside the field that needs changing. */
export function problem(r: Routine): [string, string] | undefined {
  if (!r.what?.trim() || r.what.length > 3000) return ["text", "Write what to do in up to 3,000 characters."];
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

/** The last list sent by this person's agent. Home and its forms never have to call it. */
export function routines(c: Ctx, person: string): Entry[] {
  const saved = first(c, "SELECT routines FROM slack_home WHERE person = ?", person);
  return JSON.parse(String(saved?.routines ?? "[]"));
}
