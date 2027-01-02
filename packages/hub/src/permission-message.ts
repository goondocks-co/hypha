// The question a harness asks before it does something, in the words its person gets. It waits on them like any other
// (waiting.ts), and card.ts draws it. What someone is asked to allow stands there to the letter.
import { z } from "zod";
import { Question, QUESTIONS_MOST } from "@hypha/protocol";
import type { Asks, Part } from "./card";
import type { Ctx } from "./db";
import * as permissions from "./permissions";
import * as waiting from "./waiting";

const shape = z.object({
  tool: z.string().min(1).optional(),
  input: z.custom<Record<string, unknown>>((v) => !!v && typeof v === "object" && !Array.isArray(v)),
  reason: z.string().optional(),
  /** In place of `tool`: it can be answered only in the session, and is announced here. */
  here: z.string().min(1).optional(),
  worker: z.string().optional(),
  lead: z.string().optional(),
  machine: z.string().min(1),
  project: z.string().min(1),
  questions: z.array(Question).min(1).max(QUESTIONS_MOST).optional(),
});
const question = shape.transform((q, ctx) => {
  const tool = q.tool ?? q.here;
  if (tool) return { ...q, tool };
  ctx.addIssue({ code: "custom", message: "what is asked for" });
  return z.NEVER;
});

// Shown as it is, apart from what would not be seen: that is written out as `\u{…}`, and so is a backslash that would
// read as such a mark. Line breaks and tabs stay what they are within a value, which stands in a box of its own.
function visible(s: string, breaks = false) {
  return s.replace(/\\(?=u\{)|[\p{C}\p{Default_Ignorable_Code_Point}\p{Z}\u2800]/gu, (ch) =>
    ch === " " || (breaks && (ch === "\n" || ch === "\t"))
      ? ch
      : "\\u{" + ch.codePointAt(0)!.toString(16).toUpperCase() + "}",
  );
}
/** What the harness itself asks its person, as they would read it there. */
function asked(questions: unknown) {
  if (!Array.isArray(questions)) return;
  return questions
    .map((q) =>
      [q?.question, ...(Array.isArray(q?.options) ? q.options : []).map((o: any) => `- ${o?.label}`)].join("\n"),
    )
    .join("\n\n");
}

/** The most of a question that is shown, and so the longest that can be answered in Slack. */
const SHOWN = 10_000;
type Change = { path?: unknown; kind?: unknown; diff?: unknown };
/** What Codex names by the parts of its protocol, as a person would say it. */
const NAMES: Record<string, string> = {
  commandExecution: "a command",
  fileChange: "a change to files",
  permissions: "wider access",
};
function exact(agent: string, q: z.infer<typeof question>): Asks {
  const owner = q.lead === undefined ? agent : q.lead ? `${agent} (worker of ${q.lead})` : `${agent} (worker)`;
  const who = q.worker ? `${q.worker} (worker of ${owner})` : owner;
  const where = visible(`${who} · ${q.project} · ${q.machine}`);
  const notice =
    q.tool === "AskUserQuestion" || q.tool === "requestUserInput"
      ? "A question for you."
      : q.tool === "ExitPlanMode"
        ? "A plan is ready."
        : "";
  const title = visible(notice || `Permission for ${Object.hasOwn(NAMES, q.tool) ? NAMES[q.tool] : q.tool}`),
    shell = q.tool === "Bash" || q.tool === "commandExecution";
  // Each value under its own name, and the name outside the box: nothing in a value can pass for another one.
  const { command, description, ...rest } = q.input;
  // Codex brings the files it would change with their diffs: each stands for itself, its path on the first line.
  const files = q.tool === "fileChange" && Array.isArray(rest.changes) ? (rest.changes as Change[]) : [];
  if (files.length) delete rest.changes;
  // The input's own names stay the input's: what the harness says of it stands apart, last.
  const said: [string, unknown][] = [
    ["command", command],
    ...Object.entries(rest),
    ["description", description],
    ["Why it is asked", notice ? undefined : q.reason],
  ];
  const changed = files.map(({ path, kind, diff }) => ({
    name: visible(String(kind ?? "change")),
    text: `${visible(String(path))}\n${visible(String(diff ?? ""), true)}`,
  }));
  const parts: Part[] = said
    .filter(([, v]) => v !== undefined)
    .map(([name, v]): Part => {
      const words = typeof v === "string" ? v : notice && name === "questions" && asked(v);
      return {
        name: q.tool === "commandExecution" && name === "cwd" ? "folder" : visible(name),
        text: visible(words || JSON.stringify(v, null, 1), true),
        ...(!words ? { language: "json" } : name === "command" && shell && { language: "bash" }),
      };
    });
  parts.unshift(...changed);
  const length = parts.reduce((n, p) => n + p.name.length + p.text.length, where.length + title.length);
  const full = length <= SHOWN && parts.length <= 12;
  const buttons = !notice && !q.here && full && (!shell || (typeof command === "string" && !!command.trim()));
  const kept: Part[] = [];
  let left = SHOWN;
  for (const { name, text, language } of parts.slice(0, 12)) {
    if (left <= 0) break;
    kept.push({
      name: notice && name === (q.tool === "ExitPlanMode" ? "plan" : "questions") ? "" : name.slice(0, 100),
      text: full || text.length <= left ? text : text.slice(0, left) + "…",
      ...(language && { language }),
    });
    left -= text.length;
  }
  const plan = q.tool === "ExitPlanMode" && typeof q.input.plan === "string" && q.input.plan.slice(0, SHOWN);
  const how = buttons ? "" : full ? "Answer in the session." : "Too long to show in full. Answer in the session.";
  return {
    text: "",
    questions: buttons ? [{ ask: title, choices: ["Allow", "Deny"] }] : [],
    given: [],
    exact: { title, where, parts: kept, ...(plan && { plan }), how },
  };
}

/** It waits on its person from now on. False: nobody is asked. The hook brings the words again with its later calls. */
export function open(c: Ctx, person: string, agent: string, session: string, id: string, raw: string): boolean {
  const q = question.parse(JSON.parse(raw));
  if (!permissions.stands(c, person, session, id) && !permissions.reserve(c, person, agent, session, id)) return false;
  // One that a hub before 0.40.2 took has no entry on the list yet: it gets one with the next call of its hook.
  return (
    waiting.hooked(c, id) ||
    waiting.begin(c, person, agent, q.questions ? { text: "", questions: q.questions } : exact(agent, q), { hook: id })
  );
}
