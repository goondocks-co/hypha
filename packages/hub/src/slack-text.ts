// Slack parses control characters in message fallbacks and plain_text. In a rich text
// element it displays them literally, so an ampersand there must stay an ampersand.
export const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** What a person typed. Slack sends `<`, `>` and `&` encoded, and an agent has to get the characters themselves. */
export const typed = (s: string) => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const LINK = /<(?:(?:https?|mailto|tel):[^<>\s|]+|[@#][A-Z][A-Z0-9]+)(?:\|[^<>]*)?>/g;
/** Someone's words in a Slack message: links, people and channels stay what they are, and nothing else is a command. */
export function shown(s: string) {
  // Work from before this was kept as typed has its characters encoded already.
  const safe = (part: string) => escape(typed(part));
  let out = "",
    at = 0;
  for (const m of s.matchAll(LINK)) {
    out += safe(s.slice(at, m.index)) + `<${safe(m[0].slice(1, -1))}>`;
    at = m.index + m[0].length;
  }
  return out + safe(s.slice(at));
}
/** Cut to what a block takes, and not through an encoded character. */
export const cut = (s: string, most: number) => (s.length > most ? s.slice(0, most).replace(/&[a-z]{0,3}$/, "") : s);

/** A time as Slack shows it to each reader, in their own time zone. */
export const when = (ms: number) =>
  `<!date^${Math.floor(ms / 1000)}^{date_short_pretty} at {time}|${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC>`;

export type Line = string | [label: string, value: string];
type Word = { type: "text"; text: string; style?: { bold: true } };

export function richText(lines: Line[]) {
  const blocks: Record<string, unknown>[] = [];
  let elements: Word[] = [],
    length = 0;
  function flush() {
    if (elements.length) blocks.push({ type: "rich_text", elements: [{ type: "rich_text_section", elements }] });
    elements = [];
    length = 0;
  }
  // Keep the old card's conservative text budget for the whole block, including labels.
  // Only Hypha can supply a label. A line in someone else's words may itself start with "Why:".
  function append(text: string, bold = false) {
    while (text) {
      let n = Math.min(2900 - length, text.length);
      // Prefer a nearby line break so that the next block starts with a whole line.
      if (n && n < text.length) {
        const end = text.lastIndexOf("\n", n - 1) + 1;
        if (end && n - end < 300) n = end;
        else if (/[\uD800-\uDBFF]/.test(text.charAt(n - 1))) n--;
      }
      if (n) elements.push({ type: "text", text: text.slice(0, n), ...(bold && { style: { bold: true } }) });
      length += n;
      text = text.slice(n);
      if (text) flush();
    }
  }
  for (const [i, line] of lines.entries()) {
    if (i) append("\n");
    if (typeof line === "string") append(line);
    else {
      if (length + line[0].length + 1 > 2900) flush();
      append(line[0], true);
      append(" " + line[1]);
    }
  }
  flush();
  return blocks;
}
