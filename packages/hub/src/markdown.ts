// What an agent writes, as HTML for the hub's own pages. Everything is escaped first, so only what is made here is a tag.
// Links lead to web addresses only and nothing is loaded from elsewhere: words that came from outside cannot call out.
import { esc } from "@hypha/ui";

const inline = (text: string): string =>
  text
    .split(/(`[^`\n]+`)/)
    .map((part, i) =>
      i % 2
        ? `<code>${esc(part.slice(1, -1))}</code>`
        : part
            .split(/(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*_])/)
            .map((bit, j) => {
              if (j % 2) {
                const [, label, to] = bit.match(/^\[(.+)\]\((.+)\)$/) ?? [, bit, bit];
                return `<a href="${esc(to!)}" rel="noreferrer">${esc(label!)}</a>`;
              }
              return esc(bit)
                .replace(/\*\*(?=\S)(.+?)\*\*/g, "<strong>$1</strong>")
                .replace(/(^|[\s(])[*_](?=\S)([^*_\n]+?)[*_](?=$|[\s).,;:!?])/g, "$1<em>$2</em>");
            })
            .join(""),
    )
    .join("");

export function html(text: string): string {
  const out: string[] = [];
  let list: "ul" | "ol" | "" = "";
  let lines: string[] = [];
  const words = () => {
    if (lines.length) out.push(`<p>${lines.map(inline).join("<br>")}</p>`);
    lines = [];
  };
  const to = (next: typeof list) => {
    words();
    if (list !== next) out.push((list && `</${list}>`) + (next && `<${next}>`));
    list = next;
  };
  text.split(/^```.*$/m).forEach((part, i) => {
    if (i % 2) {
      to("");
      out.push(`<pre>${esc(part.replace(/^\n|\n$/g, ""))}</pre>`);
      return;
    }
    for (const line of part.split("\n")) {
      const item = line.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)$/);
      const head = line.match(/^#{1,6}\s+(.*)$/);
      if (item) {
        to(item[1] ? "ul" : "ol");
        out.push(`<li>${inline(item[2]!)}</li>`);
      } else if (head) {
        to("");
        out.push(`<p><strong>${inline(head[1]!)}</strong></p>`);
      } else if (!line.trim()) words();
      else {
        if (list) to("");
        lines.push(line);
      }
    }
  });
  to("");
  return out.join("");
}
