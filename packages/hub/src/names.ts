// What a person is called, for everything that says a name in words.
import { first, type Ctx } from "./db";

/**
 * What a person is called. They choose it in Slack, and it stands in Hypha's own sentences to agents: so it is
 * one line, and one that passes for the words by which an agent knows its own person is not used.
 */
export function nameOf(c: Ctx, person: string): string {
  const name = String(first(c, "SELECT name FROM people WHERE id = ?", person)?.name ?? "")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim();
  return !name || /\b(your|own)\s+person\b|verified by slack/i.test(name) ? person : name;
}
