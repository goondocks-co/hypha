// The forms Hypha opens in Slack, on the hub's own pages. forms.ts makes a form as data: its words, fields and choices.
// Here that is drawn as HTML, and what a browser sends is put as Slack would send it, so the same functions check and take
// it. Without a script a list cannot change by itself: a choice that others depend on has a button to go on with it.
import { esc } from "@hypha/ui";
import * as channels from "./channels";
import type { Ctx } from "./db";
import * as forms from "./forms";
import type { Sent } from "./mine";
import * as own from "./own";
import * as people from "./people";

/** The forms that open here, and the page each belongs to. The others have a place of their own (mine.ts, task-page.ts). */
const OPEN: Record<string, "board" | "leads" | "bots"> = {
  start: "board",
  write: "leads",
  away: "leads",
  "bot-add": "bots",
  "bot-edit": "bots",
  "bot-paste": "bots",
  "bot-address": "bots",
};
/** What makes a form anew from what stands in it. */
const AGAIN: Record<string, string> = { start: "project", bot: "bot-maker" };
/** The choices that change the rest of a form, and what the button beside each one says. */
const PICKS: Record<string, string> = {
  project: "Show who can",
  place: "Show who can",
  "bot-maker": "Use this one",
};

export const opens = (name: string) => Object.hasOwn(OPEN, name);
export const href = (name: string, about = "") =>
  `/pipeline?view=form&amp;open=${name}${about && `&amp;about=${encodeURIComponent(about)}`}`;

type Block = Record<string, any>;
export type View = Record<string, any>;
type Choice = { value: string; text: { text: string } };
const choices = (e: Block): Choice[] =>
  e.options ?? (e.option_groups ?? []).flatMap((g: { options: Choice[] }) => g.options);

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

const values = (at?: forms.Shown) => at?.state?.values ?? {};
function field(b: Block, copy: boolean, at?: forms.Shown, wrong?: string): string {
  const e = b.element as Block,
    was = values(at)[b.block_id]?.[e.action_id],
    name = (kind: string) => esc(`f|${b.block_id}|${e.action_id}|${kind}`),
    id = esc(`f-${b.block_id}`.replace(/[^\w-]/g, "-")),
    list = choices(e),
    must = b.optional ? "" : " required";
  const foot = `${b.hint ? `<span class="hint">${esc(b.hint.text)}</span>` : ""}${wrong ? `<span class="wrong">${esc(wrong)}</span>` : ""}`;
  const label = `<label for="${id}">${esc(b.label.text)}</label>`;
  if (e.type === "multi_static_select") {
    const on = new Set((was?.selected_options ?? e.initial_options ?? []).map((o: { value: string }) => o.value));
    return `<fieldset class="field many"><legend>${esc(b.label.text)}</legend><div>${list.map((o) => `<label><input type="checkbox" name="${name("m")}" value="${esc(o.value)}"${on.has(o.value) ? " checked" : ""}> ${esc(o.text.text)}</label>`).join("")}</div>${foot}</fieldset>`;
  }
  if (e.type === "static_select") {
    const picked = was?.selected_option?.value,
      now = list.some((o) => o.value === picked) ? picked : e.initial_option?.value;
    const empty = now === undefined ? `<option value="">${esc(e.placeholder.text)}</option>` : "";
    return `<div class="field">${label}<div class="pick"><select id="${id}" name="${name("s")}"${must}>${empty}${list.map((o) => `<option value="${esc(o.value)}"${o.value === now ? " selected" : ""}>${esc(o.text.text)}</option>`).join("")}</select>${b.dispatch_action ? `<button name="pick" value="${esc(e.action_id)}" formnovalidate>${PICKS[e.action_id] ?? "Choose"}</button>` : ""}</div>${foot}</div>`;
  }
  // A key is not sent back to the browser.
  const text = (b.block_id === "key" ? undefined : was?.value) ?? e.initial_value ?? "";
  const more = `id="${id}" name="${name("t")}"${must}${e.max_length ? ` maxlength="${e.max_length}"` : ""}${e.placeholder ? ` placeholder="${esc(e.placeholder.text)}"` : ""}`;
  return `<div class="field">${label}${
    e.multiline
      ? `<textarea ${more} rows="${copy ? 12 : 4}"${copy ? " readonly" : ""}>${esc(text)}</textarea>`
      : `<input type="text" ${more} value="${esc(text)}" autocomplete="off">`
  }${foot}</div>`;
}

const NONE = { title: "Hypha", body: '<p class="alert">This form is not here. Open it again from its page.</p>' };
/** `name`: the form that was asked for. `at`: as it was sent, when it comes back. */
export function render(
  c: Ctx,
  person: string,
  name: string,
  view: View | undefined,
  o: { at?: forms.Shown; wrong?: Record<string, string> } = {},
): { title: string; body: string } {
  const page = OPEN[name];
  if (!view || !page) return NONE;
  const blocks = (view.blocks as Block[]).map((b) => {
    if (b.type === "section") return `<p>${marks(c, person, b.text.text)}</p>`;
    if (b.type === "context")
      return b.elements.map((e: Block) => `<p class="hint">${marks(c, person, e.text)}</p>`).join("");
    if (b.type === "actions")
      return `<div class="row">${b.elements
        .filter((e: Block) => opens(e.action_id))
        .map((e: Block) => `<a class="button" href="${href(e.action_id, e.value)}">${esc(e.text.text)}</a>`)
        .join("")}</div>`;
    return b.type === "input" ? field(b, view.callback_id === "bot-paste", o.at, o.wrong?.[b.block_id]) : "";
  });
  const known = new Set((view.blocks as Block[]).map((b) => b.block_id)),
    others = Object.entries(o.wrong ?? {}).flatMap(([k, v]) => (known.has(k) ? [] : [v]));
  const hidden = {
    do: "form",
    open: name,
    form: String(view.callback_id ?? ""),
    about: String(view.private_metadata ?? ""),
    once: o.at?.id ?? `web-${crypto.randomUUID()}`,
  };
  const back = `<a class="button" href="/pipeline?view=${page}">${view.submit ? "Cancel" : "Done"}</a>`;
  const top = others.length ? `<p class="alert">${others.map(esc).join("<br>")}</p>` : "";
  return {
    title: view.title.text,
    body: view.submit
      ? // The first button of a form is the one that Enter presses.
        `${top}<form class="edit asked" method="post" action="/pipeline/do"><button class="enter" tabindex="-1" aria-hidden="true"></button>${Object.entries(
          hidden,
        )
          .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
          .join(
            "",
          )}${blocks.join("")}<div class="row"><button class="go">${esc(view.submit.text)}</button>${back}</div></form>`
      : `${top}<div class="edit asked">${blocks.join("")}<div class="row">${back}</div></div>`,
  };
}

/** What a browser sent, as Slack sends a form. Null when it is not one of these. */
export function read(sent: Sent): { name: string; pick?: string; at: forms.Shown } | null {
  const { do: act, open: name = "", form = "", about = "", once = "", pick } = sent;
  if (act !== "form" || !opens(name) || !/^(start|write|away|bot|bot-paste|bot-address)$/.test(form)) return null;
  const state: NonNullable<NonNullable<forms.Shown["state"]>["values"]> = {};
  for (const [k, v] of Object.entries(sent)) {
    const [, block, action, kind] = k.match(/^f\|(.*)\|([\w-]+)\|([tsm])$/s) ?? [];
    if (block === undefined || !action) continue;
    (state[block] ??= {})[action] =
      kind === "t"
        ? { value: v }
        : kind === "s"
          ? { selected_option: v ? { value: v } : null }
          : { selected_options: v.split(",").map((value) => ({ value })) };
  }
  return {
    name,
    ...(pick && Object.hasOwn(PICKS, pick) && { pick }),
    at: {
      ...(/^web-[\w-]{36}$/.test(once) && { id: once }),
      callback_id: form,
      // Only Slack says from which message work was started.
      private_metadata: form === "start" && !channels.isChannel(about) ? "" : about,
      state: { values: state },
    },
  };
}
/** The same form again, with the choices there are now. */
export const again = (c: Ctx, person: string, at: forms.Shown): View | undefined =>
  forms.opens(c, person, AGAIN[at.callback_id!] ?? at.callback_id!, at.private_metadata ?? "", at);

/** Someone can send what no list offered. Slack does not let them, and what takes a form counts on that. */
export function stray(view: View | undefined, at: forms.Shown): Record<string, string> | undefined {
  const by = new Map(((view?.blocks ?? []) as Block[]).map((b) => [b.block_id, b.element as Block | undefined]));
  for (const [block, fields] of Object.entries(values(at)))
    for (const v of Object.values(fields)) {
      const picked = [v.selected_option?.value, ...(v.selected_options ?? []).map((o) => o.value)].filter(Boolean);
      // Who does it depends on the project beside it, and is checked with it (forms.ts).
      if (!picked.length || block.startsWith("who ")) continue;
      const list = by.get(block);
      if (!list || picked.some((p) => !choices(list).some((o) => o.value === p)))
        return { [block]: "This choice is no longer there. Choose again." };
    }
  return undefined;
}
