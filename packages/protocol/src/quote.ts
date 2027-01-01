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

// A task lead reads the same sender labels as a session with hooks. Agreement and handoff
// notices already separate the hub's instructions from the words of the people involved.
export function messageWords(i: InboxItem, text = String(i.body.text)): string {
  const b = i.body;
  if (b.agreement || b.handoff) return String(b.text);
  if (b.conversation) {
    const from =
      b.own === undefined
        ? `${b.from}${b.whose ? ` (${b.whose})` : ""}`
        : b.own
          ? "Your own person (verified by Slack)"
          : `${b.from} (someone else, verified by Slack)`;
    // An answer typed from afar says little without its question.
    const asked = b.question ? `You had asked:\n${quote(String(b.question))}\n` : "";
    return `${asked}${from} wrote to you in ${b.conversation}. Answer with the message tool (conversation: "${b.conversation}"):\n${quote(text)}`;
  }
  return `${b.from} wrote to you in ${i.taskId}. Answer with the message tool (to: "${b.from}", task_id: "${i.taskId}"):\n${quote(text)}`;
}
