// What someone is asked, as Slack shows it: one frame with who asks, their words, each question with its buttons, and once
// it is over the same frame folded to a line that says how. Every question that reaches a person in Slack is drawn here:
// a session that waits, a permission, a harness's own questions, a task's question, on Home and in messages.
import type { Given, Question } from "@hypha/protocol";
import * as markdown from "./markdown";

export type Block = Record<string, any>;
export type Asks = { text: string; questions: Question[]; given: (Given | null)[] };

/** Slack's own limits: a frame's title and the line under it, and what a frame holds. */
const TITLE = 150,
  INSIDE = 10;
const line = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return { type: "plain_text", text: one.length > TITLE ? `${one.slice(0, TITLE - 1)}…` : one, emoji: false };
};
export const rich = (elements: markdown.Element[]): Block => ({ type: "rich_text", elements });

export const press = (label: string, action_id: string, value: string, style?: "primary" | "danger") => ({
  type: "button",
  text: { type: "plain_text", text: label },
  action_id,
  value,
  ...(style && { style }),
});
export const note = (text: string): Block => ({ type: "context", elements: [{ type: "mrkdwn", text }] });

export const frame = (title: string, where: string, inside: Block[]): Block => ({
  type: "container",
  title: line(title),
  ...(where && { subtitle: line(where) }),
  width: "full",
  has_header_divider: true,
  child_blocks: inside.slice(0, INSIDE),
});
/** Nothing is asked any more: what was asked stays behind one line, without its buttons. */
export function folded(open: Block, title: string, where?: string): Block {
  const { has_header_divider, child_blocks, ...rest } = open;
  const kept = child_blocks.filter((b: Block) => !["actions", "context", "divider"].includes(b.type));
  return {
    ...rest,
    title: line(title),
    ...(where && { subtitle: line(where) }),
    is_collapsible: true,
    default_collapsed: true,
    child_blocks: kept.length ? kept : [rich([markdown.words([{ type: "text", text: title }])])],
  };
}

const ANY = "Choose any that apply:";
/** The choices as lines, for where no button says them or a button cannot say all: each with what it means. */
export function listed(q: Question, buttons: boolean): { lead: string; items: { choice: string; note: string }[] } {
  const items = (q.choices ?? []).map((choice, i) => ({ choice, note: q.notes?.[i] ?? "" }));
  return { lead: q.several ? ANY : "", items: buttons && !items.some((x) => x.note) ? [] : items };
}
/** What was answered to a question, in words. */
export const answer = (q: Question, g: Given): string =>
  typeof g === "string" ? g : g.map((i) => q.choices?.[i] ?? "").join(", ");
export const complete = (a: Asks) => a.questions.length > 0 && a.questions.every((_, i) => a.given[i] != null);
/** All of what was answered, as short as it goes. */
export const answers = (a: Asks) =>
  a.questions.flatMap((q, i) => (a.given[i] == null ? [] : [answer(q, a.given[i])])).join(" · ");
/** What is asked, and its reasons: the first line and what stands under it. */
export function parts(q: Question): { question: string; reasons: string } {
  const end = q.ask.startsWith("```") ? -1 : q.ask.indexOf("\n");
  return end < 0
    ? { question: q.ask, reasons: "" }
    : { question: q.ask.slice(0, end), reasons: q.ask.slice(end).trim() };
}
const strong = (e: markdown.Element): markdown.Element =>
  e.type === "rich_text_section"
    ? { ...e, elements: (e.elements as Block[]).map((x) => ({ ...x, style: { ...x.style, bold: true } })) }
    : e;
/** The question by its number, where there are several, and then its reasons. */
export function stated(q: Question, number?: number): Block[] {
  const { question, reasons } = parts(q),
    said = markdown.slack(question).map(strong) as Block[];
  if (number) {
    const first = { type: "text", text: `${number}. `, style: { bold: true } };
    if (said[0]?.type === "rich_text_section") said[0] = { ...said[0], elements: [first, ...said[0].elements] };
    else said.unshift(markdown.words([first]) as Block);
  }
  return [...said, ...(reasons ? (markdown.slack(reasons) as Block[]) : [])];
}
/** All of it in words alone: for a notification, a screen reader and Hypha's own agent. */
export const plain = (a: Asks) =>
  [
    markdown.text(a.text),
    ...a.questions.map((q, i) =>
      `${a.questions.length > 1 ? `${i + 1}. ` : ""}${markdown.text(q.ask)}${parts(q).reasons ? "\n" : " "}${
        q.choices
          ? `(${listed(q, false)
              .items.map((x) => x.choice + (x.note && `: ${x.note}`))
              .join(" / ")})`
          : ""
      }`.trim(),
    ),
  ]
    .filter(Boolean)
    .join("\n");

/**
 * The words and the questions under them. `press`: the button for a choice, by its question and its place; none where it
 * cannot be answered here. A question that takes several choices has them in the form alone.
 */
export function inside(a: Asks, press?: (label: string, question: number, choice: number) => Block): Block[] {
  const many = a.questions.length > 1,
    row = (q: Question, given: unknown) => given == null && !!q.choices && !!press && !q.several;
  const text = a.text ? [rich(markdown.slack(a.text))] : [];
  const questions = a.questions.map((q, i) => {
    const given = a.given[i],
      said = stated(q, many ? i + 1 : undefined);
    const buttons = row(q, given);
    if (given != null)
      said.push({
        type: "rich_text_quote",
        elements: [{ type: "text", text: answer(q, given), style: { bold: true } }],
      });
    else {
      const { lead, items } = listed(q, buttons);
      if (lead) said.push(markdown.words([{ type: "text", text: lead, style: { italic: true } }]) as Block);
      if (items.length)
        said.push({
          type: "rich_text_list",
          style: "bullet",
          elements: items.map(({ choice: text, note }) =>
            markdown.words(
              note
                ? [
                    { type: "text", text, style: { bold: true } },
                    { type: "text", text: `: ${note}` },
                  ]
                : [{ type: "text", text }],
            ),
          ),
        });
    }
    return [
      rich(said),
      ...(buttons ? [{ type: "actions", elements: q.choices!.map((label, n) => press!(label, i, n)) }] : []),
    ];
  });
  // A line before each question, where the frame has room for all of them and the button under them.
  const lines = questions.length - (text.length ? 0 : 1),
    room = [...text, ...questions.flat()].length + lines < INSIDE;
  return [...text, ...questions.flatMap((q, i) => (room && (i || text.length) ? [{ type: "divider" }, ...q] : q))];
}

/** The action and the value of the button for one choice. */
export const choice = (id: string, question: number, n: number) =>
  [`wait-choose-${question}-${n}`, `${id} ${question} ${n}`] as const;

const count = (n: number) => ["none", "one", "two", "three", "four"][n] ?? String(n);
/** Every question has its buttons, and the form is only for other words. Else it is the way to answer. */
const buttonsDo = (a: Asks) => a.questions.length > 0 && a.questions.every((q) => q.choices && !q.several);
export const toForm = (a: Asks) => (buttonsDo(a) ? "Answer in words…" : "Answer…");
/** What it asks, with the buttons to answer it, here or on Home. */
export function asked(id: string | undefined, title: string, where: string, a: Asks): Block[] {
  const many = a.questions.length > 1,
    done = a.given.filter((g) => g != null).length;
  const shown = inside(a, id ? (label, q, n) => press(label, ...choice(id, q, n)) : undefined);
  const pressed = buttonsDo(a);
  return [
    frame(title, where, [
      ...shown,
      ...(id
        ? [
            {
              type: "actions",
              elements: [press(toForm(a), "wait", id, pressed ? undefined : "primary")],
            },
          ]
        : [note("Answer in the session.")]),
    ]),
    ...(many && id
      ? [
          note(
            done
              ? `${done} of ${a.questions.length} answered. They go to the session together.`
              : `Your answers go to the session together, once all ${count(a.questions.length)} are given.`,
          ),
        ]
      : []),
  ];
}
