import type { InboxItem } from "./index";

// Everything a model or a terminal may show as the end of a line.
const BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

/** What someone else wrote, marked on every line however it is broken, so that none of it reads as Hypha's own words. */
export const quote = (text: string) =>
  text
    .split(BREAK)
    .map((line) => "> " + line)
    .join("\n");
export const firstLine = (text: string) => text.split(BREAK, 1)[0]!;

const ATTRIBUTE: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
/** One part of a message between tags, for a tool that keeps the talk and shows who wrote what (integrations/myco.json).
 * Each tag has a line of its own and each line inside is quoted, so nobody can write a tag that passes for one. */
const tagged = (tag: string, about: Record<string, unknown>, text: string) => {
  const said = Object.entries(about).flatMap(([k, v]) =>
    v === undefined || v === null
      ? []
      : [
          ` ${k}="${String(v)
            .split(BREAK)
            .join(" ")
            .replace(/[&<>"]/g, (c) => ATTRIBUTE[c]!)}"`,
        ],
  );
  return `<${tag}${said.join("")}>\n${quote(text)}\n</${tag}>`;
};

/** What the one it is for had asked, as an answer typed from afar says little without it. */
export const askedWords = (i: InboxItem, text = i.body.question) =>
  text ? `You had asked:\n${tagged("hypha-question", { id: i.id }, String(text))}\n` : "";
/** What someone wrote. It is from the person only where the hub says that it is the own, verified one of whom it is for. */
export const saidWords = (i: InboxItem, text = String(i.body.text)) => {
  const { own, finishHandoff, from, name, by, conversation } = i.body;
  const who = own === true || finishHandoff ? { from: "person" } : { from: "other", name: name ?? from ?? by };
  return tagged("hypha-message", { id: i.id, conversation, task: i.taskId, ...who }, text);
};

// A task lead reads the same sender labels as a session with hooks. Agreement and handoff
// notices already separate the hub's instructions from the words of the people involved.
export function messageWords(i: InboxItem, text = String(i.body.text)): string {
  const b = i.body;
  if (b.agreement || b.handoff) return String(b.text);
  if (i.kind === "answer") {
    const from =
      b.own === true
        ? "Your own person (verified by Slack)"
        : (b.name ?? String(b.by).replace(/^person:/, "a person, "));
    return `${askedWords(i)}${from} answered your question in ${i.taskId}:\n${saidWords(i, text)}`;
  }
  if (b.conversation) {
    const from =
      b.own === undefined
        ? `${b.from}${b.whose ? ` (${b.whose})` : ""}`
        : b.own
          ? "Your own person (verified by Slack)"
          : `${b.from} (someone else, verified by Slack)`;
    return `${askedWords(i)}${from} wrote to you in ${b.conversation}. Answer with the message tool (conversation: "${b.conversation}"):\n${saidWords(i, text)}`;
  }
  return `${b.from} wrote to you in ${i.taskId}. Answer with the message tool (to: "${b.from}", task_id: "${i.taskId}"):\n${saidWords(i, text)}`;
}
