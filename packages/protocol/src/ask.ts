// What an agent asks its person, in one shape for all who ask: a session that waits (call_person), a harness with questions
// of its own (Claude Code, Codex), a task (ask_human). The hub shows every one of them the same way, in Slack and on its pages.
import { z } from "zod";

/** Room for each on a button, which Slack cuts at 75. */
export const CHOICE = z.string().trim().min(1).max(75);
export const QUESTIONS_MOST = 4;
/** The most of a session's last words that is sent when they end in a question. */
export const ASKS_MOST = 1200;

/**
 * One question: its first line, and under that the reasons that belong to it. They are one text, so that a hub and a host
 * of different releases lose none of it. `several`: more than one of the choices can be given.
 */
export const Question = z.object({
  ask: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe(
      "The question alone on its first line, short. Under it, best as a list, what they need to know to decide it: why you ask, what you checked, what each way leads to, what you recommend, a link to what they would look at. Markdown. Its buttons stand right below",
    ),
  choices: z
    .array(CHOICE)
    .min(2)
    .max(5)
    .optional()
    .describe("Two to five short answers, each saying by itself what it means. The person presses one"),
  notes: z
    .array(z.string().trim().max(500))
    .max(5)
    .optional()
    .describe("What each choice means, in their order, where its few words do not say it"),
  several: z.boolean().optional().describe("True when more than one choice can be given"),
});
export type Question = z.infer<typeof Question>;

/** What was answered to one question: the choices by their place (0 is the first), or the person's own words. */
export const Given = z.union([z.array(z.number().int().min(0).max(4)).min(1), z.string().min(1)]);
export type Given = z.infer<typeof Given>;
