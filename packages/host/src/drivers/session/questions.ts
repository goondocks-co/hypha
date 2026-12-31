// Both harnesses offer labels to choose from. Keep the exact labels and the keys
// the harness expects back, even when the words shown include descriptions.
import { Given, Question, QUESTIONS_MOST } from "@hypha/protocol";
import { z } from "zod";

const prompts = z
  .array(
    z.object({
      question: z.string().min(1).max(1000),
      options: z.array(z.object({ label: z.string().max(75), description: z.string().optional() })).nullish(),
      multiSelect: z.boolean().optional(),
      id: z.string().optional(),
      isSecret: z.literal(false).optional(),
    }),
  )
  .min(1)
  .max(QUESTIONS_MOST);

export function questions(raw: unknown, key: "question" | "id") {
  const p = prompts.safeParse(raw);
  if (!p.success) return;
  const keys = p.data.map((q) => q[key]);
  if (keys.some((k) => !k?.trim()) || new Set(keys).size !== keys.length) return;
  const list: Question[] = [];
  for (const { question, options, multiSelect } of p.data) {
    const notes = options?.flatMap((o) => (o.description ? [`- **${o.label}** — ${o.description}`] : [])) ?? [];
    const parsed = Question.safeParse({
      ask: notes.length ? question + "\n\n" + notes.join("\n") : question,
      choices: options?.map((o) => o.label),
      several: multiSelect,
    });
    if (!parsed.success) return;
    list.push({ ...parsed.data, ...(options && { choices: options.map((o) => o.label) }) });
  }
  return { list, keys: keys as string[] };
}

export type Decision = "allow" | "deny" | string[][];

/** Never give a harness part of an answer, or an answer about a different choice. */
export function answers(text: string, list: Question[]): string[][] | undefined {
  const given = Given.array().length(list.length).safeParse(JSON.parse(text));
  if (!given.success) return;
  const result: string[][] = [];
  for (const [i, value] of given.data.entries()) {
    const q = list[i]!;
    if (typeof value === "string") result.push([value]);
    else {
      if (
        (!q.several && value.length > 1) ||
        new Set(value).size !== value.length ||
        value.some((n) => !q.choices?.[n])
      )
        return;
      result.push(value.map((n) => q.choices![n]!));
    }
  }
  return result;
}
