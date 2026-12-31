// The question a harness asks before it does something, as its person gets it in Slack (permissions.ts keeps its state).
// What someone is asked to allow stands there to the letter.
import { z } from "zod";
import { Question, QUESTIONS_MOST } from "@hypha/protocol";
import * as card from "./card";
import { first, rows, type Ctx } from "./db";
import * as markdown from "./markdown";
import * as people from "./people";
import { lease, receipt, waitKey } from "./permissions";
import { post, revise, type Send } from "./slack";
import { cut, escape } from "./slack-text";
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
/** Slack does not wrap code it colours: a longer line runs out of sight. What someone is asked to allow is all in sight. */
const LINE = 80;
type Change = { path?: unknown; kind?: unknown; diff?: unknown };
type Part = { name: string; text: string; language?: string };
/** What Codex names by the parts of its protocol, as a person would say it. */
const NAMES: Record<string, string> = {
  commandExecution: "a command",
  fileChange: "a change to files",
  permissions: "wider access",
};
/** The values, each in a box of its own under its name. */
const boxes = (parts: Part[], coloured: (text: string) => boolean) => ({
  type: "rich_text",
  elements: parts.flatMap(({ name, text, language }) => [
    ...(name ? [{ type: "rich_text_section", elements: [{ type: "text", text: name }] }] : []),
    {
      type: "rich_text_preformatted",
      ...(language && coloured(text) && { language }),
      elements: [{ type: "text", text: text || " " }],
    },
  ]),
});

function message(agent: string, id: string, q: z.infer<typeof question>) {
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
  const open = card.frame(title, where, [
    // The line under the title is cut where it is long, and who asks has to be read in full.
    ...(where.length > 140
      ? [card.rich([{ type: "rich_text_section", elements: [{ type: "text", text: where }] }])]
      : []),
    // A plan is there to be read. It is answered in the session, so nothing in it can pass for what a button does.
    ...(plan
      ? [card.rich(markdown.slack(plan))]
      : kept.length
        ? [boxes(kept, (text) => text.split("\n").every((l) => l.length <= LINE))]
        : []),
    buttons
      ? {
          type: "actions",
          elements: [
            card.press("Allow", "permission-allow", id, "primary"),
            card.press("Deny", "permission-deny", id, "danger"),
          ],
        }
      : card.note(how),
  ]);
  // What a screen reader and a notification say: the same words, not only that there are some.
  // Slack takes no more than 4,000 characters of them.
  const words = escape([title, where, ...parts.map((p) => `${p.name}: ${p.text}`)].join("\n"));
  return {
    buttons,
    open,
    title,
    where,
    text: (words.length > 3500 ? cut(words, 3500) + "…" : words) + (how && "\n" + how),
  };
}

// The original words are only in memory, for the edit that leaves them in the message. The hook brings them again with its
// last call. Without them the receipt still lets us replace the buttons with the outcome alone.
export type Messages = Map<string, Pick<ReturnType<typeof message>, "open" | "title" | "where" | "text">>;
const outcomes: Record<string, string> = {
  allow: "Allowed",
  deny: "Denied",
  answers: "Answered",
  computer: "Answered in the session",
  gone: "No longer waiting",
};

// A dead hook leaves its message to the alarm. Retry only edits, never a new copy of a question.
export async function settle(c: Ctx, send: Send, messages: Messages) {
  const now = c.now();
  const due = rows(
    c,
    `UPDATE permissions SET outcome=COALESCE(outcome,'gone'), due=? WHERE due<=?
    RETURNING id,person,agent,outcome`,
    now + 30_000,
    now,
  );
  for (const row of due) {
    const id = String(row.id);
    c.notify?.(waitKey(id));
    const original = messages.get(id),
      how = outcomes[String(row.outcome)]!,
      ending = `${how} · ${original?.title ?? row.agent}`;
    const text = original ? `${original.text}\n${escape(how)}` : escape(ending),
      blocks = original
        ? [card.folded(original.open, ending, original.where)]
        : [card.rich([{ type: "rich_text_section", elements: [{ type: "text", text: ending }] }])];
    // A harness's own questions have the message of what waits, which says what was given.
    waiting.hookEnds(c, String(row.person), id, how);
    if (!(await revise(c, send, receipt(id), String(row.person), { text, blocks }))) continue;
    messages.delete(id);
    c.sql.exec("DELETE FROM permissions WHERE id=?", id);
    people.stale(c, String(row.person));
  }
}

export async function open(
  c: Ctx,
  send: Send,
  person: string,
  agent: string,
  session: string,
  id: string,
  raw: string,
  messages: Messages,
) {
  const q = question.parse(JSON.parse(raw));
  const { buttons, ...words } = message(agent, id, q);
  // The hook brings the words on every call while the hub may sleep between them.
  if (first(c, "SELECT 1 FROM permissions WHERE id=? AND person=? AND session=?", id, person, session)) {
    if (!q.questions) messages.set(id, words);
    return true;
  }
  // Reserve before the first await. Even after the question ends its receipt prevents a replay.
  if (
    first(c, "SELECT 1 FROM slack_posts WHERE id=?", receipt(id)) ||
    !first(
      c,
      "INSERT OR IGNORE INTO permissions(id,person,agent,session,buttons,due) VALUES(?,?,?,?,?,?) RETURNING id",
      id,
      person,
      agent,
      session,
      Number(buttons && !q.questions),
      c.now() + lease,
    )
  )
    return false;
  people.stale(c, person);
  if (q.questions) return waiting.begin(c, person, agent, { text: "", questions: q.questions }, { hook: id });
  messages.set(id, words);
  const body = {
    channel: person,
    text: words.text,
    blocks: [words.open],
    unfurl_links: false,
    unfurl_media: false,
  };
  await post(c, send, receipt(id), body, {});
  return true;
}
