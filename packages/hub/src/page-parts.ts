// What the hub's own pages share: which of Slack's forms open there (form-page.ts draws them), and Slack's marks as HTML.
import { esc } from "@hypha/ui";
import * as channels from "./channels";
import type { Ctx } from "./db";
import * as own from "./own";
import * as people from "./people";

/** The forms that open here, and the page each belongs to. The others have a place of their own (mine.ts, task-page.ts). */
export const OPEN: Record<string, "board" | "leads" | "bots" | "hosts"> = {
  start: "board",
  wait: "board",
  write: "leads",
  away: "leads",
  "bot-add": "bots",
  "bot-edit": "bots",
  "bot-paste": "bots",
  "bot-address": "bots",
  link: "hosts",
  signins: "hosts",
};
export const opens = (name: string) => Object.hasOwn(OPEN, name);
export const href = (name: string, about = "") =>
  `/pipeline?view=form&amp;open=${name}${about && `&amp;about=${encodeURIComponent(about)}`}`;

/** What a press or a form on these pages sends. */
export const post = (fields: Record<string, string>, inside: string, cls = "") =>
  `<form method="post" action="/pipeline/do"${cls && ` class="${cls}"`}>${Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join("")}${inside}</form>`;
/** A press that a question of a task takes (task-page.ts). */
export const pressTask = (label: string, action: string, value: string, cls = "") =>
  post({ do: "task-press", press: action, about: value }, `<button${cls && ` class="${cls}"`}>${esc(label)}</button>`);

/** Slack's marks as HTML. Its words are escaped already; everything else in them is escaped here. */
export function marks(c: Ctx, person: string, text: string): string {
  const plain = (s: string) => esc(s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
  return text
    .split(/(`[^`\n]+`|<[^<>\n]+>)/)
    .map((part, i) => {
      if (!(i % 2))
        return plain(part)
          .replace(/\*(?=\S)([^*\n]+?)\*/g, "<strong>$1</strong>")
          .replace(/(^|[\s(])_(?=\S)([^_\n]+?)_(?=$|[\s).,;:!?])/g, "$1<em>$2</em>")
          .replace(/\bT-\d+\b/g, '<a href="/pipeline?view=task&amp;id=$&">$&</a>')
          .replaceAll(":warning:", "⚠")
          .replaceAll("\n", "<br>");
      if (part[0] === "`") return `<code>${plain(part.slice(1, -1))}</code>`;
      const [to = "", label] = part.slice(1, -1).split("|");
      const date = to.match(/^!date\^(\d+)\^/);
      if (date)
        return new Date(Number(date[1]) * 1000).toLocaleString("en-US", {
          timeZone: own.zone(c, person) ?? "UTC",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
      if (to[0] === "@") return esc(people.nameOf(c, to.slice(1)));
      if (to[0] === "#") return esc(`#${label || (channels.named(c, to.slice(1))?.name ?? to.slice(1))}`);
      return /^https?:\/\//.test(to) ? `<a href="${esc(to)}" rel="noreferrer">${plain(label ?? to)}</a>` : plain(to);
    })
    .join("");
}
