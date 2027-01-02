// An answer to a session that waits (waiting.ts), from a button or the form, in Slack or on the hub's pages. A choice
// pressed is kept until every question has its answer; then all of them go to the session together.
import type { Given } from "@hypha/protocol";
import * as card from "./card";
import * as conversations from "./conversations";
import type { Ctx } from "./db";
import * as markdown from "./markdown";
import * as people from "./people";
import * as permissions from "./permissions";
import * as waiting from "./waiting";

export const OVER = "That is no longer waiting for you. It was answered, or the session has ended.";

/** As it stands in the talk: one answer by itself, several each with its question. */
/** As the session reads it, which has the questions beside it: several have their numbers. */
const numbered = (a: card.Asks) => a.questions.map((q, i) => `${i + 1}. ${card.answer(q, a.given[i]!)}`).join("\n");
const letter = (a: card.Asks) =>
  a.questions.length === 1
    ? card.answer(a.questions[0]!, a.given[0]!)
    : a.questions.map((q, i) => `${i + 1}. ${markdown.text(q.ask)}\n→ ${card.answer(q, a.given[i]!)}`).join("\n");

/** Take what was given, by the question's place. Null: it is not waiting any more. `sent`: it went to the session. */
export function give(
  c: Ctx,
  person: string,
  id: string,
  given: [question: number, given: Given][],
): null | { sent: boolean; agent: people.Agent } {
  const w = waiting.open(c, person, id);
  if (!w) return null;
  const { agent, asks } = w,
    now = { ...asks, given: asks.questions.map((_, i) => given.find(([q]) => q === i)?.[1] ?? asks.given[i] ?? null) };
  const sent = card.complete(now);
  // The first answers count. Until the hook has fetched them the question still stands, and can be pressed again.
  if (sent && w.hook) {
    const [first] = now.given,
      choice = !asks.exact
        ? "answers " + JSON.stringify(now.given)
        : Array.isArray(first) && ["allow", "deny"][first[0]!];
    if (!choice || !permissions.answer(c, person, w.hook, choice)) return null;
  }
  waiting.give(c, id, now);
  if (sent && !w.hook)
    conversations.write(c, person, agent, letter(now), asks.questions.length > 1 ? numbered(now) : undefined);
  people.stale(c, person);
  return { sent, agent };
}

/** A button was pressed. False: it does not count any more. */
export function press(c: Ctx, person: string, value: string): boolean {
  const [, id = "", q = "", n = ""] = value.match(/^([\w-]+) (\d) (\d)$/) ?? [],
    question = waiting.open(c, person, id)?.asks.questions[Number(q)];
  return !!question?.choices?.[Number(n)] && !!give(c, person, id, [[Number(q), [Number(n)]]]);
}
