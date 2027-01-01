import { ASKS_MOST } from "@hypha/protocol";

/** Said of a harness's own check that refused something, which only a person can allow. It goes by what agents call it,
 * and by nothing a harness would have to report: where the words change, the session is only as silent as before. */
const CHECK = "(?:auto[- ]mode|auto(?:matic)?[- ]review(?:er)?)",
  NO = "(?:block|den(?:y|ied)|refus|reject|stopped)",
  REFUSED = new RegExp(`\\b${CHECK}\\b[^.!?]{0,80}\\b${NO}|\\b${NO}\\w*\\b[^.!?]{0,40}\\b${CHECK}\\b`, "i");

/** What the turn ended on that waits for a person: a question in the last paragraph of prose, or a refusal the message
 * begins or ends with. One told in the middle was got past. Keep the paragraphs leading up to a question whole, and those
 * following a refusal, leaving fenced code out of both the test and the message. */
export function closing(message: string): string | undefined {
  const prose: string[] = [];
  let fence = "";
  for (const line of message.split(/\r?\n/)) {
    if (fence) {
      const mark = line.trim();
      if (mark.startsWith(fence) && [...mark].every((c) => c === fence[0])) fence = "";
      continue;
    }
    fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
    prose.push(fence || /^(?:    |\t)/.test(line) ? "" : line);
  }
  const paragraphs = prose
    .join("\n")
    .trim()
    .split(/\n(?:[ \t]*\n)+/);
  const told = [...paragraphs];
  let words = paragraphs.pop()!;
  // The answers to choose from often stand below the question, in a list of their own.
  while (paragraphs.length && words.split("\n").every((line) => /^\s*(?:[-*•]|\d+[.)])\s|^\s{2,}\S/.test(line)))
    words = paragraphs.pop() + "\n\n" + words;
  if (words.length > ASKS_MOST) return refusal(told);
  const last = words.replace(/(`+)[\s\S]*?\1|(?:\w+:\/\/|www\.)[^\s<>)]*/gi, " ");
  if (!/\?(?=\s|["'’”»)}\]*_~]|$)/.test(last)) return refusal(told);
  while (paragraphs.length) {
    const more = paragraphs.pop() + "\n\n" + words;
    if (more.length > ASKS_MOST) break;
    words = more;
  }
  return words;
}

function refusal(told: string[]): string | undefined {
  if (!REFUSED.test(told[0]!) && !REFUSED.test(told.at(-1)!)) return;
  while (told.length > 1 && told.join("\n\n").length > ASKS_MOST) told.pop();
  const all = told.join("\n\n");
  return all.length > ASKS_MOST ? all.slice(0, ASKS_MOST - 1) + "…" : all;
}
