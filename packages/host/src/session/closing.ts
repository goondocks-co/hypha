import { ASKS_MOST } from "@hypha/protocol";

/** What a person is told of a call that the harness's own check refused, when the turn ended on it. An agent that found
 * another way says nothing of it at the end, and then neither do we. */
export function refusal(blocked: { call: string; why: string }, last: string): string | undefined {
  if (!/\bauto mode\b|\bblock(?:ed|s)?\b|\bden(?:ied|ies|y)\b|\brefus|\bpermission|\bapprov/i.test(last)) return;
  const cut = (text: string, most: number) => (text.length > most ? text.slice(0, most - 1) + "…" : text);
  // Inside the fence nothing may end it early.
  const call = cut(blocked.call.replace(/`{3,}/g, "``"), 500),
    why = cut(blocked.why.replace(/\s+/g, " ").trim(), 300);
  return `Auto mode blocked this, and only you can allow it, at the computer:\n\n\`\`\`\n${call}\n\`\`\`\n\n${why && `Its reason: ${why}\n\n`}Allow it in the session (\`/permissions\`, Recently blocked), or write here what to do instead.`;
}

/** A question in the last paragraph of prose. Keep the paragraphs leading
 * up to it whole, leaving fenced code out of both the test and the message. */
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
  let words = paragraphs.pop()!;
  // The answers to choose from often stand below the question, in a list of their own.
  while (paragraphs.length && words.split("\n").every((line) => /^\s*(?:[-*•]|\d+[.)])\s|^\s{2,}\S/.test(line)))
    words = paragraphs.pop() + "\n\n" + words;
  if (words.length > ASKS_MOST) return;
  const last = words.replace(/(`+)[\s\S]*?\1|(?:\w+:\/\/|www\.)[^\s<>)]*/gi, " ");
  if (!/\?(?=\s|["'’”»)}\]*_~]|$)/.test(last)) return;
  while (paragraphs.length) {
    const more = paragraphs.pop() + "\n\n" + words;
    if (more.length > ASKS_MOST) break;
    words = more;
  }
  return words;
}
