// A person's own pages of the hub: the talk with their Hypha agent, its routines and its memory. The talk is read from that
// agent (bot.ts); the others show what it last sent (own.ts). And what is pressed here is done by the same functions as a press in Slack. Nothing here needs a script: each
// button is a form of its own, and the page that comes back shows what became of it.
import { esc } from "@hypha/ui";
import * as bots from "./bots";
import type { Ctx } from "./db";
import * as markdown from "./markdown";
import type { Line, Talk } from "./memory";
import * as own from "./own";
import * as parts from "./page-parts";

export const VIEWS = { talk: "Talk", routines: "Routines", memory: "Memory", bots: "Bots" };
export type View = keyof typeof VIEWS;
export const is = (view: string): view is View => Object.hasOwn(VIEWS, view);

/** What a form of these pages sent. */
export type Sent = Record<string, string>;
/** What did not fit, beside what was typed. */
export interface Wrong {
  words: string;
  sent: Sent;
}

export const STYLE = `
.lead{margin:-2px 0 16px;color:var(--muted);max-width:46rem}
.items{overflow:hidden;margin-bottom:22px}
.item{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 15px;padding:15px 18px}
.item.plain{grid-template-columns:minmax(0,1fr)}
.item+.item{border-top:1px solid var(--line)}
.item form{margin:0}
.item h3 .tag{margin-left:6px;vertical-align:1px}
.sw{width:46px;height:26px;border-radius:99px;padding:2px;background:var(--well);display:flex;align-items:center}
.sw i{width:20px;height:20px;border-radius:50%;background:var(--muted)}
.sw[aria-checked=true]{background:var(--go);justify-content:flex-end}.sw[aria-checked=true] i{background:var(--primary)}
.does{display:flex;flex-wrap:wrap;gap:4px 16px;margin-top:7px;align-items:start}
.does>form>button,.does summary{background:none;border:0;padding:7px 0;color:var(--mint);list-style:none}
.does summary::-webkit-details-marker{display:none}
.does details[open]{flex:1 1 100%;order:9}
.does details[open]>summary{color:var(--muted)}
.edit{display:grid;gap:14px;padding:12px 0 4px;max-width:46rem}
.edit textarea{font:inherit;width:100%;padding:.5rem .6rem;border:1px solid var(--edge);border-radius:6px;background:var(--well);color:inherit;resize:vertical}
.edit input[type=time]{font:inherit;min-height:2.4rem;padding:.4rem .6rem;border:1px solid var(--edge);border-radius:6px;background:var(--well);color:inherit}
.does>a{padding:7px 0;color:var(--mint);font:600 14px/1.4 system-ui;text-decoration:none}
.asked{gap:16px}.asked p{margin:0;overflow-wrap:anywhere}.enter{position:absolute;left:-99em}.asked .row{margin-top:2px}
.pick{display:flex;gap:8px}.pick select{flex:1;min-width:0}.wrong{color:var(--amber);font-size:14px}
.many{border:0;padding:0;margin:0}.many legend{font-weight:600;padding:0 0 .3rem}.many>div{display:grid;gap:4px;max-height:230px;overflow:auto;border:1px solid var(--edge);border-radius:6px;background:var(--well);padding:8px 10px}
.days{display:flex;flex-wrap:wrap;gap:6px 14px;border:0;padding:0;margin:0}.days legend{font-weight:600;padding:0 0 .3rem}
.edit .at{display:grid;gap:14px}.edit:has([value=minutes]:checked) .at,.edit:has([value=at]:checked) .every{display:none}
.runs{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 16px;margin:8px 0 4px;font-size:14px}
.runs dt{color:var(--muted)}.runs dd{margin:0;white-space:pre-line}
.alert{border-left:3px solid var(--amber);padding:4px 12px;margin:0 0 14px}
.adds{margin-bottom:16px}.adds>summary{display:inline-block;background:var(--card);border:1px solid var(--edge);border-radius:7px;padding:8px 14px;list-style:none}
.adds>summary::-webkit-details-marker{display:none}.adds .card{padding:6px 18px 16px;margin-top:10px}
@media(max-width:600px){.runs{grid-template-columns:minmax(0,1fr);gap:0}.runs dd{margin-bottom:8px}.item h3 .tag{display:table;margin:4px 0}}
main h2{margin:0 0 9px}
.find{display:flex;gap:8px;margin:0 0 14px;max-width:46rem}.find input{flex:1;min-width:0}
.talk{display:flex;flex-direction:column-reverse;overflow:auto;max-height:max(300px,calc(100vh - 400px));padding:4px 18px}
.talk>div{display:grid;gap:14px;padding:14px 0}
.day{text-align:center;font-size:13px;color:var(--muted)}
.said{max-width:min(46rem,92%);display:grid;gap:4px;overflow-wrap:anywhere}
.said small{color:var(--muted)}.said p,.said ul,.said ol{margin:0 0 .5em}.said>div>:last-child{margin-bottom:0}.said ul,.said ol{padding-left:1.3em}
.said pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--well);border-radius:6px;padding:8px 10px;margin:0 0 .5em;font-size:13px}.said code{font-size:.92em}
.said.you{justify-self:end}.said.you>div{background:var(--well);border-radius:12px;padding:9px 13px;white-space:pre-line}.said.you small{justify-self:end}
.write{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:end;margin:12px 0 18px}
.write textarea{font:inherit;width:100%;padding:.6rem .7rem;border:1px solid var(--edge);border-radius:8px;background:var(--well);color:inherit;resize:vertical}
del{color:var(--muted)}
.task{display:grid;gap:16px;max-width:60rem}
.task>.card{padding:16px 18px}.task h2{margin:0 0 8px}
.prose{overflow-wrap:anywhere}.prose>:first-child{margin-top:0}.prose>:last-child{margin-bottom:0}.prose pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--well);border-radius:6px;padding:8px 10px;font-size:13px}.prose ul,.prose ol{padding-left:1.3em}
.needs .prose{margin:8px 0 0}.needs .prose,.needs .prose p,.needs li{font-size:15px;line-height:1.45}.needs .prose p,.needs .prose ol,.needs .prose ul{margin:0 0 .4em}.needs article>ul{margin:4px 0 0;padding-left:1.3em}.needs .ask{margin-top:14px}.needs .ask>:first-child{font-weight:600}.needs blockquote{margin:6px 0 0;padding-left:10px;border-left:3px solid var(--amber);font-weight:600}
.task .asks{border-color:var(--amber)}
.answers{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.answers form{margin:0}.needs .answers{margin-top:8px}
article .button{display:inline-block;margin:7px 0 3px}
.task .write{margin:14px 0 0}
.exact{white-space:pre-wrap}
.told{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px 18px;margin:0;font-size:14px}.told dt{color:var(--muted);white-space:nowrap}.told dd{margin:0}
@media(max-width:600px){.told{grid-template-columns:minmax(0,1fr);gap:2px}.told dd{margin-bottom:10px}}
`;

const press = (label: string, act: string, id: string, more = "") =>
  parts.post({ do: act, id }, `<button${more}>${esc(label)}</button>`);
/** Asked once more, since it cannot be had back. */
export const sure = (label: string, question: string, act: string, id: string) =>
  `<details><summary>${label}</summary><div class="row">${esc(question)} ${press(label, act, id, ' class="danger"')}</div></details>`;
const area = (id: string, name: string, label: string, value: string, hint: string, longest: number, rows: number) =>
  `<div class="field"><label for="${id}">${label}</label><textarea id="${id}" name="${name}" rows="${rows}" maxlength="${longest}" required>${esc(value)}</textarea><span class="hint">${hint}</span></div>`;

function routineForm(r: Partial<own.Entry> & { id: string }, isNew: boolean, wrong?: Wrong): string {
  const v = wrong?.sent,
    id = esc(r.id),
    days = v ? (v.days ?? "").split(",") : (r.days ?? []).map(String),
    every = v ? v.when === "minutes" : r.minutes !== undefined;
  const when = (value: string, label: string, on: boolean) =>
    `<label><input type="radio" name="when" value="${value}"${on ? " checked" : ""}> ${label}</label>`;
  return `${wrong ? `<p class="alert">${esc(wrong.words)}</p>` : ""}${parts.post(
    { do: isNew ? "routine-add" : "routine-edit", id: r.id },
    `<div class="field"><label for="t-${id}">Name</label><input type="text" id="t-${id}" name="title" maxlength="${own.TITLE}" value="${esc(v?.title ?? r.title ?? "")}" required></div>
${area(`w-${id}`, "what", "What should Hypha do?", v?.what ?? r.what ?? "", "Say when to write to you and when to stay quiet.", 3000, 3)}
<fieldset class="days"><legend>When?</legend>${when("at", "At a time of day", !every)}${when("minutes", "Again and again", every)}</fieldset>
<div class="at"><div class="field"><label for="a-${id}">Time of day, on your clock in Slack</label><input type="time" id="a-${id}" name="at" value="${esc(v?.at ?? r.at ?? (isNew ? "09:00" : ""))}"></div>
<fieldset class="days"><legend>Days</legend>${own.weekdays.map((d, i) => `<label><input type="checkbox" name="days" value="${i}"${days.includes(String(i)) ? " checked" : ""}> ${d}</label>`).join("")}</fieldset><span class="hint">No day chosen means every day.</span></div>
<div class="every field"><label for="m-${id}">Minutes from one time to the next</label><input type="number" id="m-${id}" name="minutes" min="1" value="${esc(v?.minutes ?? String(r.minutes ?? ""))}"></div>
<div><button class="go">${isNew ? "Add routine" : "Save"}</button></div>`,
    "edit",
  )}`;
}
const noteForm = (n: { id: string; words: string }, isNew: boolean, wrong?: Wrong) =>
  `${wrong ? `<p class="alert">${esc(wrong.words)}</p>` : ""}${parts.post(
    { do: isNew ? "note-add" : "note-edit", id: n.id },
    `${area(`n-${esc(n.id)}`, "words", "What should Hypha keep in mind?", wrong?.sent.words ?? n.words, "One line that makes sense by itself. It stays word for word until you say something new about it.", own.NOTE_LENGTH, 2)}<div><button class="go">${isNew ? "Add" : "Save"}</button></div>`,
    "edit",
  )}`;

/** The talk as it was read, with what was asked of it. */
export type Said = { talk: Talk | null; words: string; before?: number; entry?: number };
const LONGEST = 8000;
function talkPage(said: Said | undefined, zone: string, wrong?: Wrong): string {
  const { talk = null, words = "", before, entry } = said ?? {};
  const alert = wrong ? `<p class="alert">${esc(wrong.words)}</p>` : "";
  const day = (at: number) =>
      new Date(at).toLocaleDateString("en-US", { timeZone: zone, weekday: "long", month: "long", day: "numeric" }),
    time = (at: number) =>
      new Date(at).toLocaleTimeString("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" });
  const find = `<form class="find" method="get" action="/pipeline"><input type="hidden" name="view" value="talk"><input type="text" name="q" value="${esc(words)}" maxlength="200" aria-label="Search what was said" placeholder="Search what was said, and how tasks ended"><button>Search</button></form>`;
  if (!talk)
    return `${alert || '<p class="alert">Hypha did not answer just now.</p>'}<p><a class="button" href="/pipeline?view=talk">Try again</a></p>`;
  const from = (l: Line) => (l.who === "your person" ? "You" : l.who === "you" ? "Hypha" : l.who);
  const heading = entry
    ? "All of it"
    : talk.lines.length
      ? `Found for “${esc(words)}”`
      : `Nothing with “${esc(words)}”`;
  if (words || entry)
    return `${find}<h2>${heading}</h2>${
      talk.lines.length
        ? `<div class="card items">${talk.lines
            .map(
              (l) =>
                `<div class="item plain"><div class="said"><div>${markdown.html(l.words)}</div></div><p class="dim">${esc(from(l))} · ${day(l.at)}, ${time(l.at)} ${l.said ? ` · <a href="/pipeline?view=talk&amp;before=${l.id + 12}">Show it in the talk</a>` : entry ? "" : ` · <a href="/pipeline?view=talk&amp;entry=${l.id}">Show all of it</a>`}</p></div>`,
            )
            .join("")}</div>`
        : ""
    }<p><a href="/pipeline?view=talk">Back to now</a></p>`;
  let last = "";
  const lines = talk.lines.map((l) => {
    const today = day(l.at),
      mine = l.who === "your person",
      head = today === last ? "" : `<p class="day">${today}</p>`;
    last = today;
    return `${head}<div class="said${mine ? " you" : ""}"><small>${from(l)} · ${time(l.at)}${l.here ? " · written here" : ""}</small><div>${mine ? esc(l.words) : markdown.html(l.words)}</div></div>`;
  });
  const earlier = talk.earlier
    ? `<p class="day"><a href="/pipeline?view=talk&amp;before=${talk.lines[0]!.id}">Earlier</a></p>`
    : "";
  const now = before
    ? '<p><a class="button" href="/pipeline?view=talk">Back to now</a></p>'
    : talk.waits
      ? '<p class="lead" role="status">Hypha is on it. The answer comes here by itself.</p>'
      : parts.post(
          { do: "talk-say", id: wrong?.sent.id ?? crypto.randomUUID() },
          `<textarea name="words" rows="2" maxlength="${LONGEST}" required aria-label="Write to Hypha" placeholder="Write to Hypha">${esc(wrong?.sent.words ?? "")}</textarea><button class="go">Send</button>`,
          "write",
        );
  return `<p class="lead">One talk, here and under Messages in Slack. What you write in Slack shows here too. What you write here is answered here only.</p>${find}
<div class="talk card" tabindex="0" role="log" aria-label="What was said"><div>${earlier}${lines.join("") || '<p class="day">Nothing said yet. Ask what waits on you, or have work started.</p>'}</div></div>
${alert}${now}
<div class="does">${sure("Clear what was said", "Hypha forgets your conversation and what it knows of past work. Its memory and your routines stay, and so do the messages in Slack.", "own-clear", "own")}${sure("Turn Hypha off", "It forgets your conversation, its memory and your routines. Work that is under way goes on.", "own-off", "own")}</div>`;
}

/** One of these pages, and how many there are of each for the menu. */
export function render(c: Ctx, person: string, view: View, page: number, wrong?: Wrong, talk?: Said): string {
  if (view === "bots") return botsPage(c, person, page);
  if (!c.own || !own.on(c, person))
    return `<p class="lead">Hypha can be your own agent: you write to it here or in Slack, it looks things up, has work started and does things at the times you set.</p>
<div class="card items"><div class="item plain"><h3>Talk with Hypha is off</h3>${
      c.own
        ? `<p>A model on Cloudflare (${esc(c.own.split("/").pop()!)}) then reads what you write and what you may see in Hypha. It needs Cloudflare’s Workers Paid plan. What was said is kept until you clear it.</p><div class="does">${press("Turn it on", "own-on", view, ' class="go"')}</div>`
        : "<p>This hub has no model set up for it.</p>"
    }</div></div>`;
  const known = own.zone(c, person),
    zone = known ?? "UTC",
    when = (at: number) =>
      new Date(at).toLocaleString("en-US", {
        timeZone: zone,
        ...(!known && { timeZoneName: "short" }),
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
    day = (at: number) => new Date(at).toLocaleDateString("en-US", { timeZone: zone, month: "long", day: "numeric" });
  if (view === "talk") return talkPage(talk, zone, wrong);
  // A press that is not a form has no place of its own for it.
  const typed = wrong && /-(add|edit)$/.test(wrong.sent.do ?? "") ? wrong : undefined,
    top = wrong && !typed ? `<p class="alert">${esc(wrong.words)}</p>` : "";
  const list = view === "routines" ? own.routines(c, person) : own.notes(c, person).reverse();
  const of = typed && [...list].find((x) => x.id === typed.sent.id);
  const adds = (label: string, body: string) =>
    `<details class="adds"${typed && !of ? " open" : ""}><summary>${label}</summary><div class="card">${body}</div></details>`;
  const fresh = typed && !of ? typed : undefined,
    again = fresh?.sent.do?.endsWith("-add") ? fresh.sent.id : undefined;

  if (view === "routines") {
    const all = list as own.Entry[],
      pages = Math.max(1, Math.ceil(all.length / PER_PAGE)),
      // A form that comes back is on the page it was sent from.
      at = of ? Math.floor(all.indexOf(of as own.Entry) / PER_PAGE) + 1 : Math.min(page, pages);
    const item = (r: own.Entry) => {
      const mine = of?.id === r.id ? typed : undefined,
        runs = r.runs ?? [];
      return `<div class="item">${press("", r.paused ? "routine-resume" : "routine-pause", r.id, ` class="sw" role="switch" aria-checked="${!r.paused}" aria-label="${esc(own.titleOf(r))}"`).replace("></button>", "><i></i></button>")}
<div><h3>${esc(own.titleOf(r))} <span class="tag">${esc(own.repeats(r))}</span></h3>${r.title || r.what.length > own.TITLE ? `<p>${esc(r.what)}</p>` : ""}
<p class="dim">${own.status(r, "Off", when)}${r.made ? ` · ${r.yours ? "Made by you" : "Made by Hypha when you asked"} on ${day(r.made)}` : ""}</p>
<div class="does"><details${mine ? " open" : ""}><summary>Edit</summary>${routineForm(r, false, mine)}</details>
<details><summary>Past runs</summary>${runs.length ? `<dl class="runs">${runs.map((x) => `<dt>${when(x.at)}</dt><dd>${esc(x.did)}</dd>`).join("")}</dl>` : '<p class="dim">It has not run yet.</p>'}</details>
${r.paused ? "" : press("Run now", "routine-run", r.id)}${sure("Remove", "Remove this routine for good?", "routine-remove", r.id)}</div></div></div>`;
    };
    return `${top}<p class="lead">Ask Hypha for something at a time or again and again, and it makes a routine. You see here what each does and what came of it.</p>
${adds("Add a routine", routineForm({ id: again ?? own.routineId() }, true, fresh))}
${
  all.length
    ? `<div class="card items">${all
        .slice((at - 1) * PER_PAGE, at * PER_PAGE)
        .map(item)
        .join("")}</div>`
    : `<div class="blank card"><h2>No routines yet</h2><p class="dim">Write to Hypha: “Every weekday morning, tell me what waits on me.”</p></div>`
}
${turning("routines", at, pages)}`;
  }

  const notes = list as own.Note[];
  const item = (n: own.Note) =>
    `<div class="item plain"><p>${esc(n.words)}</p><p class="dim">${n.yours ? "In your own words, from" : "Since"} ${day(n.at)}${n.until ? ` · <span class="warn">Until ${esc(/^\d{4}-\d\d-\d\d$/.test(n.until) ? new Date(`${n.until}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric" }) : n.until)}</span>` : ""}</p>
<div class="does"><details${of?.id === n.id ? " open" : ""}><summary>Edit</summary>${noteForm(n, false, of?.id === n.id ? typed : undefined)}</details>${sure("Forget", "Take this out of its memory for good?", "note-remove", n.id)}</div></div>`;
  const group = (title: string, of: own.Note[]) =>
    of.length
      ? `<section>${title && `<h2>${title}</h2>`}<div class="card items">${of.map(item).join("")}</div></section>`
      : "";
  const changes = own.changes(c, person),
    forNow = notes.filter((n) => n.until);
  return `${top}<p class="lead">What Hypha always keeps in mind for you: when to tell you something, how you like things done, who does what. It keeps this in order by itself, from what you write to it.</p>
${adds("Add to its memory", noteForm({ id: again ?? own.noteId(), words: "" }, true, fresh))}
${
  changes.length
    ? `<section><h2>Changed by Hypha lately</h2><div class="card items">${changes
        .map(
          (x) =>
            `<div class="item plain"><h3>${x.now ? (x.was.length > 1 ? "Put together" : x.was.length ? "Changed" : "Added") : "Ended"}</h3>${x.was.map((n) => `<p><del>${esc(n.words)}</del></p>`).join("")}${x.now ? `<p>${esc(x.now.words)}</p>` : ""}<p class="dim">${esc(x.why)} · ${day(x.at)}</p><div class="does">${press("Undo", "note-undo", String(x.id))}</div></div>`,
        )
        .join("")}</div></section>`
    : ""
}${
    notes.length
      ? group("For now", forNow) +
        group(
          forNow.length || changes.length ? "Until something changes" : "",
          notes.filter((n) => !n.until),
        )
      : `<div class="blank card"><h2>Nothing yet</h2><p class="dim">Write to Hypha: “Remember that I only want to hear about checks that fail.”</p></div>`
  }`;
}
const PER_PAGE = 20;
export const counts = (c: Ctx, person: string): Partial<Record<View, number>> => ({
  bots: bots.list(c, person).length,
  ...(c.own &&
    own.on(c, person) && {
      routines: own.routines(c, person).filter((r) => !r.paused).length,
      memory: own.notes(c, person).length,
    }),
});

const turning = (view: View, at: number, pages: number) => {
  const turn = (to: number, label: string) =>
    `<a class="button" href="/pipeline?view=${view}&amp;page=${to}">${label}</a>`;
  return pages > 1
    ? `<div class="row pages">${at > 1 ? turn(at - 1, "← Previous") : ""}<small>${at} of ${pages}</small>${at < pages ? turn(at + 1, "Next →") : ""}</div>`
    : "";
};
function botsPage(c: Ctx, person: string, page: number): string {
  const all = bots.list(c, person),
    pages = Math.max(1, Math.ceil(all.length / PER_PAGE)),
    at = Math.min(page, pages);
  const link = (label: string, open: string, name: string) => `<a href="${parts.href(open, name)}">${esc(label)}</a>`;
  const item = (b: bots.Bot) => {
    const { ok, text, next } = bots.standing(c, b),
      busy = bots.work(c, b),
      { name } = b.agent;
    return `<div class="item plain"><h3>${esc(name)}${b.maker ? ` <span class="tag">${bots.MAKERS[b.maker]}</span>` : ""}</h3>
<p class="dim">${b.projects.length ? esc(b.projects.join(", ")) : "Any project"}</p><p>${parts.marks(c, person, text)}</p>
${busy.length ? `<p>Has ${parts.marks(c, person, busy.slice(0, 5).join(", "))}${busy.length > 5 ? ` and ${busy.length - 5} more` : ""}</p>` : ""}
<div class="does">${next ? link(next[0], next[1], name) : ""}${b.agent.available && (ok || next?.[0] !== "Continue") ? press("Test", "bot-test", name) : ""}${link("Change", "bot-edit", name)}${busy.length ? "" : sure("Remove", "Hypha no longer calls it. Delete its Hypha routine in its own app too, or it comes back.", "bot-remove", name)}</div></div>`;
  };
  return `<p class="lead">A bot runs at its maker’s, like Grok Bot or Meta Muse, and takes work from Hypha. Ask one for work by its name, or let a session hand it some.</p>
${
  all.length
    ? `<div class="card items">${all
        .slice((at - 1) * PER_PAGE, at * PER_PAGE)
        .map(item)
        .join("")}</div>`
    : `<div class="blank card"><h2>No bots yet</h2><p class="dim">Add one, and Hypha leads you through what to tell it.</p></div>`
}
${turning("bots", at, pages)}`;
}

const gone = (what: string) =>
  `This ${what} was removed in the meantime. Here is what you wrote, to add it as a new one.`;
/** What was pressed, as Slack would have sent it (hub.ts), or what is wrong with it. */
type Press = { action: { user: { id: string }; actions: { action_id: string; value: string }[] } };
export function pressed(
  c: Ctx,
  person: string,
  sent: Sent,
): {
  view: View | "board" | "form&open=signins";
  does?: Press | { person: string; save: own.SaveRoutine | own.SaveNote };
  turn?: "on" | "off";
  say?: { id: string; words: string };
  /** For what takes a press in Slack (slack.ts). */
  act?: { user: { id: string }; container: { type: string }; actions: { action_id: string; value: string }[] };
  wrong?: Wrong;
} | null {
  const { do: act = "", id = "" } = sent,
    view: View = act.startsWith("note-") ? "memory" : act.startsWith("routine-") ? "routines" : "talk";
  if (/^wait-choose-\d-\d$/.test(act))
    return {
      view: "board",
      act: { user: { id: person }, container: { type: "view" }, actions: [{ action_id: act, value: id }] },
    };
  if (act === "bot-test" || act === "bot-remove" || act === "signin-drop")
    return {
      view: act === "signin-drop" ? "form&open=signins" : "bots",
      act: { user: { id: person }, container: { type: "view" }, actions: [{ action_id: act, value: id }] },
    };
  if (act === "own-on") return { view: is(id) ? id : view, turn: "on" };
  if (!c.own || !own.on(c, person)) return { view };
  if (act === "talk-say") {
    const words = (sent.words ?? "").replace(/\r\n/g, "\n").trim();
    if (!/^[\w-]{8,64}$/.test(id)) return { view };
    return words && words.length <= LONGEST
      ? { view, say: { id, words } }
      : { view, wrong: { words: `Write something, in up to ${LONGEST} characters.`, sent } };
  }
  if (/^(routine-(pause|resume|run|remove)|note-(remove|undo)|own-(clear|off))$/.test(act))
    return {
      view,
      does: { action: { user: { id: person }, actions: [{ action_id: act, value: id }] } },
      ...(act === "own-off" && { turn: "off" as const }),
    };
  if (act === "routine-add" || act === "routine-edit") {
    const known = own.routines(c, person).some((r) => r.id === id);
    if (!/^R-\w+$/.test(id) || (known && act === "routine-add")) return { view };
    if (!known && act === "routine-edit") return { view, wrong: { words: gone("routine"), sent } };
    const every = sent.when === "minutes";
    const routine = own.routine({
      title: sent.title ?? null,
      what: sent.what?.trim() ?? null,
      ...(every ? { minutes: sent.minutes ? Number(sent.minutes) : null } : { at: sent.at ?? null }),
      days: sent.days && !every ? sent.days.split(",").map(Number) : [],
    });
    const error = own.problem(routine);
    return error
      ? { view, wrong: { words: error[1], sent } }
      : { view, does: { person, save: { action: act === "routine-add" ? "add" : "edit", id, routine } } };
  }
  if (act === "note-add" || act === "note-edit") {
    const list = own.notes(c, person),
      known = list.some((n) => n.id === id);
    if (!/^[A-Z]-\w+$/i.test(id) || (known && act === "note-add")) return { view };
    if (!known && act === "note-edit") return { view, wrong: { words: gone("memory"), sent } };
    const words = (sent.words ?? "").replace(/\s+/g, " ").trim(),
      error = own.noteProblem(words, list.filter((n) => n.id !== id).length);
    return error
      ? { view, wrong: { words: error, sent } }
      : { view, does: { person, save: { action: "note", id, words } } };
  }
  return null;
}
