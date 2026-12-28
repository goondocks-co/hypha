// The hub's side of Hypha's own agent (bot.ts): who has turned it on, what of Slack goes to it, and what it is shown.
// It is listed as an agent of its person's and seen by nobody else. It runs only when something arrives, as a cloud agent
// does (wake.ts): its address is this Worker.
import type { Board } from "./pipeline";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";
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
