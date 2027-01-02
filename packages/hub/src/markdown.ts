// What an agent writes, read once and drawn twice: as HTML for the hub's own pages and as Slack's rich text. In HTML
// everything is escaped, so only what is made here is a tag; in rich text every word is literal, so nothing in it calls
// anyone. Links lead to web addresses only and nothing is loaded from elsewhere: words from outside cannot call out.
import { esc } from "@hypha/ui";

type Span = { text: string; bold?: true; italic?: true; code?: true; link?: string };
type Item = { spans: Span[]; indent: number };
type Piece =
  | { kind: "words"; lines: Span[][] }
  | { kind: "ul" | "ol"; items: Item[]; from: number }
  | { kind: "code"; text: string; language?: string };

const LINK =
  /(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*_]|\blocalhost:\d+(?:\/[^\s<>()]*[^\s<>().,;:!?'"*_])?)/;
const styled = (text: string): Span[] =>
  text.split(/(\*\*(?=\S).+?\*\*)/).flatMap((part, i): Span[] => {
    if (i % 2) return [{ text: part.slice(2, -2), bold: true }];
    const out: Span[] = [];
    let from = 0;
    for (const m of part.matchAll(/(^|[\s(])[*_](?=\S)([^*_\n]+?)[*_](?=$|[\s).,;:!?])/g)) {
      out.push({ text: part.slice(from, m.index) + m[1]! }, { text: m[2]!, italic: true });
      from = m.index + m[0].length;
    }
    return [...out, { text: part.slice(from) }];
  });
const inline = (text: string): Span[] =>
  text
    .split(/(`[^`\n]+`)/)
    .flatMap((part, i): Span[] =>
      i % 2
        ? [{ text: part.slice(1, -1), code: true }]
        : part.split(LINK).flatMap((bit, j): Span[] => {
            if (!(j % 2)) return styled(bit);
            const [, label, to] = bit.match(/^\[(.+)\]\((.+)\)$/) ?? [, bit, bit];
            const link = /^https?:/.test(to!) ? to! : `http://${to}`;
            // One address that is none, and Slack refuses the whole message.
            return URL.canParse(link) ? [{ text: label!, link }] : [{ text: bit }];
          }),
    )
    .filter((s) => s.text);

function read(text: string): Piece[] {
  const out: Piece[] = [];
  let open: Piece | undefined;
  const add = (p: Piece) => (out.push(p), (open = p));
  // A block of code opens at the start of a line and goes to its end, or to the end of the text.
  text.split(/^(```.*)$/m).forEach((part, i, all) => {
    if (i % 2) return;
    if (i % 4 === 2) {
      const language = all[i - 1]!.slice(3).trim().toLowerCase();
      add({ kind: "code", text: part.replace(/^\n|\n$/g, ""), ...(/^[\w+#-]+$/.test(language) && { language }) });
      open = undefined;
      return;
    }
    for (const line of part.split("\n")) {
      const item = line.match(/^(\s*)(?:([-*•])|(\d+)[.)])\s+(.*)$/),
        head = line.match(/^#{1,6}\s+(.*)$/);
      if (item) {
        const kind = item[2] ? "ul" : "ol",
          entry = { spans: inline(item[4]!), indent: Math.min(8, Math.floor(item[1]!.length / 2)) };
        if (open?.kind === kind) open.items.push(entry);
        else add({ kind, items: [entry], from: Number(item[3] ?? 1) });
      } else if (head) {
        add({ kind: "words", lines: [inline(head[1]!).map((s) => ({ ...s, bold: true }))] });
        open = undefined;
      } else if (!line.trim()) {
        if (open?.kind === "words") open = undefined;
      } else if (open?.kind === "words") open.lines.push(inline(line));
      else add({ kind: "words", lines: [inline(line)] });
    }
  });
  return out;
}

const tag = (s: Span) => {
  let words = s.code ? `<code>${esc(s.text)}</code>` : esc(s.text);
  if (s.link) words = `<a href="${esc(s.link)}" rel="noreferrer">${words}</a>`;
  if (s.italic) words = `<em>${words}</em>`;
  return s.bold ? `<strong>${words}</strong>` : words;
};
const tags = (spans: Span[]) => spans.map(tag).join("");
export const html = (text: string): string =>
  read(text)
    .map((p) =>
      p.kind === "code"
        ? `<pre>${esc(p.text)}</pre>`
        : p.kind === "words"
          ? `<p>${p.lines.map(tags).join("<br>")}</p>`
          : `<${p.kind}${p.from > 1 ? ` start="${p.from}"` : ""}>${p.items.map((x) => `<li>${tags(x.spans)}</li>`).join("")}</${p.kind}>`,
    )
    .join("");

export type Element = Record<string, unknown>;
const element = ({ text, link, bold, italic, code }: Span): Element => {
  const style = { ...(bold && { bold }), ...(italic && { italic }), ...(code && { code }) };
  return {
    ...(link ? { type: "link", url: link, ...(link !== text && { text }) } : { type: "text", text }),
    ...(Object.keys(style).length && { style }),
  };
};
/** Slack takes none that is empty, as an item of a list can be. */
export const words = (elements: Element[]): Element => ({
  type: "rich_text_section",
  elements: elements.length ? elements : [{ type: "text", text: " " }],
});
/** Slack does not wrap code it colours: a longer line runs out of sight. */
const LINE = 80;
/** The colours tried in Slack. A name it does not know would have it refuse the whole message. */
const COLOURED: Record<string, string> = { json: "json", bash: "bash", sh: "bash", zsh: "bash", shell: "bash" };
/** The elements of a rich text block. */
export const slack = (text: string): Element[] =>
  read(text).flatMap((p, i, all): Element[] => {
    // Slack sets no room between two paragraphs that follow each other.
    const gap = p.kind === "words" && all[i - 1]?.kind === "words" ? [{ type: "text", text: "\n" }] : [];
    if (p.kind === "words")
      return [
        words([
          ...gap,
          ...p.lines.flatMap((l, n) => [...(n ? [{ type: "text", text: "\n" }] : []), ...l.map(element)]),
        ]),
      ];
    if (p.kind === "code")
      return [
        {
          type: "rich_text_preformatted",
          ...(Object.hasOwn(COLOURED, p.language ?? "") &&
            p.text.split("\n").every((l) => l.length <= LINE) && { language: COLOURED[p.language!] }),
          elements: [{ type: "text", text: p.text || " " }],
        },
      ];
    // One list holds one indent: a deeper one is a list of its own, and the numbers go on after it.
    const runs: Item[][] = [];
    for (const x of p.items) {
      const last = runs.at(-1);
      if (last?.[0]!.indent === x.indent) last.push(x);
      else runs.push([x]);
    }
    const seen = new Map<number, number>();
    return runs.map((run) => {
      const { indent } = run[0]!,
        offset = (indent ? 0 : p.from - 1) + (seen.get(indent) ?? 0);
      seen.set(indent, (seen.get(indent) ?? 0) + run.length);
      for (const deeper of [...seen.keys()]) if (deeper > indent) seen.delete(deeper);
      return {
        type: "rich_text_list",
        style: p.kind === "ul" ? "bullet" : "ordered",
        ...(indent && { indent }),
        ...(p.kind === "ol" && offset && { offset }),
        elements: run.map((x) => words(x.spans.map(element))),
      };
    });
  });
/** What `slack` made, as HTML: a form is made once, for Slack, and the hub's own page shows the same one. */
export const shown = (elements: Element[]): string => {
  type Piece = { type: string; style?: string; elements: Piece[]; text?: string };
  const spans = (e: Piece) =>
    (e.elements as unknown as { text: string; url?: string; style?: object }[])
      .map((x) => tag({ ...x.style, text: x.text, ...(x.url && { link: x.url }) }))
      .join("")
      .trim()
      .replaceAll("\n", "<br>");
  return (elements as unknown as Piece[])
    .map((e) => {
      if (e.type === "rich_text_preformatted") return `<pre>${spans(e)}</pre>`;
      if (e.type !== "rich_text_list") return `<p>${spans(e)}</p>`;
      const list = e.style === "ordered" ? "ol" : "ul";
      return `<${list}>${e.elements.map((x) => `<li>${spans(x)}</li>`).join("")}</${list}>`;
    })
    .join("");
};
/** Its words alone, for a notification or the label of a field. */
export const text = (s: string): string => {
  const words = (spans: Span[]) => spans.map((x) => x.text).join("");
  return read(s)
    .map((p) =>
      p.kind === "code"
        ? p.text
        : p.kind === "words"
          ? p.lines.map(words).join("\n")
          : p.items.map((x, i) => `${p.kind === "ol" ? `${p.from + i}.` : "•"} ${words(x.spans)}`).join("\n"),
    )
    .join("\n");
};
