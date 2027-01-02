// The pipeline shows what Hypha is doing, and a person's own pages what their Hypha agent does for them (mine.ts).
//
// Hypha keeps no backlog. Its pipeline starts when someone opens a task and ends when the task has a result.
// In between a task waits for a person, waits for a host, or is being worked on. The board shows that,
// and leads to a page for each task, where it can be answered, approved and stopped as in its thread (task-page.ts).
//
// A person sees a task when it is theirs to see: they opened it, it runs on a host of theirs or a pool they
// run, or it was opened in a channel that Slack says they are in. A browser gets to the page by signing in
// with Slack; what that yields does here what that person can do in Slack.
import { harnessProduct, ICON, isTerminal, type Actor, type Task, type TerminalState } from "@hypha/protocol";
import { esc, frame, header, menu, notice, STYLE } from "@hypha/ui";
import * as agreements from "./agreements";
import * as channels from "./channels";
import { first, rows, type Ctx } from "./db";
import * as directory from "./directory";
import * as handoffs from "./handoffs";
import * as leads from "./leads";
import * as markdown from "./markdown";
import * as mine from "./mine";
import * as own from "./own";
import * as parts from "./page-parts";
import * as people from "./people";
import * as pools from "./pools";
import * as questions from "./card";
import { RELEASE, older, said } from "./release";
import * as routing from "./routing";
import { elsewhere, recordInUse } from "./setup";
import * as tasks from "./tasks";
import * as usage from "./usage";
import * as waiting from "./waiting";

// ---------- a browser's sign-in ----------

/** A browser stays signed in this long. */
export const SESSION_MS = 12 * 60 * 60 * 1000;
/** A link from Slack signs a browser in for this long, and once. Hypha writes a new one whenever it shows the button
 * and after each press, so nothing has to wake the hub to renew one. */
export const ENTRY_MS = 60 * 60 * 1000;
/** Finished tasks stay on the page this long. */
export const FINISHED_MS = 7 * 24 * 60 * 60 * 1000;

/** Sign a browser in as a person. Returns the secret its cookie carries; only its hash is kept. */
export async function signIn(c: Ctx, person: string, name?: string): Promise<string> {
  people.sawPerson(c, person, name);
  const secret = people.secret("hyw");
  c.sql.exec(
    "INSERT INTO web_sessions (hash, person, expires) VALUES (?, ?, ?)",
    await people.sha256(secret),
    person,
    c.now() + SESSION_MS,
  );
  return secret;
}

/** Who a browser's secret is, while it lasts. */
export async function whoIs(c: Ctx, secret: string): Promise<string | null> {
  const r = first(
    c,
    "SELECT person FROM web_sessions WHERE hash = ? AND expires > ?",
    await people.sha256(secret),
    c.now(),
  );
  return (r?.person as string | undefined) ?? null;
}

export async function signOut(c: Ctx, secret: string): Promise<void> {
  c.sql.exec("DELETE FROM web_sessions WHERE hash = ?", await people.sha256(secret));
}

/** The hub's address for what one person is shown in Slack, for the page named. */
export type Entry = (view?: string) => string;
/** The same address for anyone: who opens it signs in with Slack. Null while the hub's address is not known. */
export const entry = (c: Ctx): Entry | null => {
  const hub = hubAddress(c);
  return hub ? (view) => `${hub}/pipeline${view ? `?view=${view}` : ""}` : null;
};
/** An address that signs its person in, for a place in Slack that only they see. The secret stands after the `#`,
 * which a browser sends to nobody, so it is in no log. It is kept like a browser's sign-in, and ends with them. */
export async function entryFor(c: Ctx, person: string, workspace: string): Promise<Entry | null> {
  const hub = hubAddress(c);
  if (!hub || !workspace) return entry(c);
  const secret = people.secret("hyl");
  c.sql.exec(
    "INSERT INTO web_sessions (hash, person, expires) VALUES (?, ?, ?)",
    await people.sha256(secret),
    person,
    c.now() + ENTRY_MS,
  );
  return (view) => `${hub}${OPEN}${view ? `?to=${view}` : ""}#${workspace}.${secret}`;
}
/** Use up the secret of such an address: whose it was. Null when it was used before or is too old. */
export async function useEntry(c: Ctx, secret: string): Promise<string | null> {
  const r = first(
    c,
    "DELETE FROM web_sessions WHERE hash = ? AND expires > ? RETURNING person",
    await people.sha256(secret),
    c.now(),
  );
  return (r?.person as string | undefined) ?? null;
}

/** Every browser of a person's is signed out: what `/hypha unlink` with no label does to their other sign-ins too. */
export const signOutAll = (c: Ctx, person: string): void => {
  c.sql.exec("DELETE FROM web_sessions WHERE person = ?", person);
};

// ---------- what a person may see ----------

const inView = (c: Ctx): Task[] =>
  rows(
    c,
    `SELECT id FROM tasks WHERE ${tasks.OPEN_SQL} OR updated_at > ? ORDER BY updated_at DESC LIMIT 500`,
    c.now() - FINISHED_MS,
  ).map((r) => tasks.get(c, r.id as string)!);

/** Kept agreements are still readable in their original channel after a project moves.
 * Among channels waiting equally long for a reading, ask about open agreements first. */
export function channelsInView(c: Ctx): string[] {
  const threads = rows(
    c,
    `SELECT t.channel, min(a.closed) AS closed FROM agreements a JOIN conversations c ON c.id=a.conversation
      JOIN slack_threads t ON t.context_id=c.id WHERE c.closing=0 GROUP BY t.channel`,
  );
  const wanted = new Set<string>();
  const history: string[] = [];
  for (const { channel, closed } of threads) {
    if (typeof channel !== "string" || !channels.isChannel(channel)) continue;
    if (closed) history.push(channel);
    else wanted.add(channel);
  }
  for (const task of inView(c)) if (task.channel) wanted.add(task.channel);
  for (const channel of history) wanted.add(channel);
  return [...wanted];
}

const ownerOf = (c: Ctx, agent: string | null | undefined): string | null =>
  agent ? (people.agent(c, agent)?.owner ?? null) : null;

/** The same people can see the first task and everything opened under it. */
export function sees(c: Ctx, viewer: string, task: Task): boolean {
  const root = task.contextId === task.id ? task : (tasks.get(c, task.contextId) ?? task);
  if (routing.asker(c, root).person === viewer) return true;
  const thread = rows(c, "SELECT assignee, holder, gate, pool FROM tasks WHERE context_id = ?", root.contextId);
  if (
    thread.some(
      (t) =>
        [t.assignee, t.holder, t.gate].some((a) => ownerOf(c, a as string | null) === viewer) ||
        (typeof t.pool === "string" && pools.runs(c, t.pool, viewer)),
    )
  )
    return true;
  return !!root.channel && channels.inChannel(c, root.channel, viewer);
}

/** Read from Slack only when channel membership might give this person access. */
export async function learnVisibility(c: Ctx, read: channels.Read, viewer: string, task: Task): Promise<void> {
  if (channels.isChannel(task.channel) && !sees(c, viewer, task)) await channels.learnMembers(c, read, task.channel);
}

// ---------- the board ----------

type Stage = "needs" | "queued" | "working" | "finished";

export interface Card {
  id: string;
  stage: Stage;
  state: Task["state"];
  stalled: boolean;
  held: boolean;
  ask: string;
  project: string | null;
  /** Who opened it, the host it is on and whose that is, and who it waits for. */
  by: string;
  on: string | null;
  whose: string | null;
  waitingFor: string | null;
  question: string | null;
  /** What is waited for is a yes or no; `gate`: from the host's owner, on whether it may run there at all. */
  approval: boolean;
  gate: boolean;
  /** The tasks it is held back for, while it is: nobody has been offered it yet. */
  waits: string[];
  last: string | null;
  updated: number;
  usd: number;
  unpriced: number;
  thread: string | null;
  link: string | null;
  result: string | null;
  parts: Card[];
}

export interface Board {
  at: number;
  viewer: string;
  /** What waits on who reads this (waiting.ts), tasks and sessions alike. */
  waiting: Omit<waiting.Wait, "task">[];
  cards: Card[];
  leads: leads.Lead[];
  agreements: {
    projects(includeClosed: boolean): { project: string; open: number }[];
    byLead(): Map<string, number>;
    list(
      project: string,
      lead: string,
    ): { counts: Map<string, number>; page(filter: string, start: number, size: number): AgreementRow[] };
  };
  /** Where the reader's own hosts have their settings. */
  settings: ReturnType<typeof people.settingsOf>;
  hosts: {
    name: string;
    whose: string;
    release: string | null;
    state: keyof typeof STATES;
    projects: string[];
    harnesses: string[];
    browser: boolean;
    /** Where its owner writes to the agent that answers for it. */
    write?: string;
  }[];
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && !!v) : [];

const says = (c: Ctx, a: Actor): string =>
  a.startsWith("person:")
    ? people.nameOf(c, a.slice(7))
    : a.startsWith("agent:")
      ? `${own.is(c, a.slice(6)) ? "Hypha" : a.slice(6)}${ownerOf(c, a.slice(6)) ? ` (${people.nameOf(c, ownerOf(c, a.slice(6))!)})` : ""}`
      : "Hypha";
/** Text as the page shows it: people by name, and none of Slack's marks. */
const plain = (c: Ctx, s: string) =>
  s
    .replace(/<@([A-Z0-9]+)>/g, (_m, id: string) => people.nameOf(c, id))
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** A thread by the address Slack's own links have. Slack's phone app opens only those itself. Until the workspace's
 * address is known, the link leads to Slack in a browser. */
export const threadLink = (c: Ctx, workspace: string) => {
  const at = kept(c, "slack");
  return (channel: string, ts: string) =>
    at
      ? `${at}/archives/${channel}/p${ts.replace(".", "")}?thread_ts=${ts}&cid=${channel}`
      : `https://app.slack.com/client/${workspace}/${channel}/thread/${channel}-${ts}`;
};

/** Everything this person may see, as the page shows it. `workspace` makes the links to Slack. */
export function board(c: Ctx, viewer: string, workspace: string): Board {
  const agents = directory.visible(c, viewer);
  const thread = threadLink(c, workspace);
  const answering = (h: people.Agent) => {
    const by = directory.answers(c, h);
    return by?.available ? { write: directory.address(c, by.name)! } : {};
  };
  const all = inView(c),
    byId = new Map(all.map((t) => [t.id, t]));
  const used = usage.sum(usage.used(c), (u) => u.taskId);
  const card = (t: Task): Card => {
    const held = tasks.leaseCurrent(c, t);
    const stage: Stage = isTerminal(t.state)
      ? "finished"
      : t.state === "submitted"
        ? "queued"
        : t.state === "working"
          ? "working"
          : "needs";
    const on = t.lease?.holder ?? t.assignee,
      host = on ? people.agent(c, on) : undefined,
      cost = used.get(t.id);
    const last = [...tasks.events(c, t.id)]
      .reverse()
      .find((e) => e.type === "post" && ["progress", "decision", "note"].includes(String(e.data.kind)));
    const th = first(c, "SELECT channel, thread_ts FROM slack_threads WHERE context_id = ?", t.contextId);
    const link = String(t.result ?? "").match(/https:\/\/[^\s)>\]`"']+/)?.[0] ?? null;
    return {
      id: t.id,
      stage,
      state: t.state,
      // A holder with no heartbeat that waits for a task opened under its own is not late, whatever the clock says.
      held,
      stalled: t.state === "working" && !!t.lease && !held,
      ask: plain(c, handoffs.about(c, t)).slice(0, 400),
      project: t.project,
      by: says(c, t.createdBy),
      on: on ?? null,
      whose: t.pool ? `pool ${t.pool}` : host ? people.nameOf(c, host.owner) : null,
      waitingFor:
        stage !== "needs"
          ? null
          : t.gate
            ? people.nameOf(c, ownerOf(c, t.gate) ?? "the host's owner")
            : people.nameOf(c, routing.asker(c, t).person ?? "whoever opened it"),
      approval: !!t.gate || t.state === "auth-required",
      gate: !!t.gate,
      waits: tasks.waitsFor(c, t),
      question: stage === "needs" && !t.gate && t.question ? plain(c, t.question).slice(0, 300) : null,
      last: last ? plain(c, String(last.data.text)).slice(0, 200) : null,
      updated: t.updatedAt,
      usd: cost?.usd ?? 0,
      unpriced: cost ? [...cost.unpriced.values()].reduce((a, b) => a + b, 0) + cost.unsaid : 0,
      thread: th?.thread_ts ? thread(String(th.channel), String(th.thread_ts)) : null,
      link,
      result: stage === "finished" && t.result ? plain(c, t.result.split("\n")[0]!).slice(0, 240) : null,
      parts: all.filter((x) => x.parentId === t.id).map(card),
    };
  };
  const roster = leads.roster(c, viewer, agents, thread);
  const catalog = agreements.catalog(
    c,
    viewer,
    roster.map((a) => a.name),
  );
  const roots = all.filter((t) => !t.parentId || !byId.has(t.parentId));
  return {
    at: c.now(),
    viewer: people.nameOf(c, viewer),
    waiting: waiting
      .list(c, viewer, sees)
      .map(({ task, ...w }) => ({ ...w, words: task ? plain(c, w.words) : w.words })),
    cards: roots.filter((r) => sees(c, viewer, r)).map(card),
    agreements: {
      ...catalog,
      list(project, lead) {
        const { counts, page } = catalog.list(project, lead);
        return {
          counts,
          page: (filter, start, size) =>
            Array.from(page(filter, start, size), ({ agreement: a, thread: t, project }) => ({
              id: a.id,
              conversation: a.conversation,
              project,
              terms: a.terms,
              by: a.by,
              version: a.version,
              standing: a.status === "waiting" ? a.agreed : undefined,
              status: a.status,
              waiting: a.waiting,
              since: a.since,
              parties: a.parties.map(({ name, state, owner }) => ({ name, ...(state && { state }), owner })),
              thread: t ? thread(t.channel, t.ts) : null,
            })),
        };
      },
    },
    leads: roster,
    settings: people.settingsOf(agents.filter((a) => a.kind === "host" && a.owner === viewer)),
    hosts: agents
      .filter((a) => a.kind === "host")
      .map((h) => ({
        ...(h.owner === viewer && answering(h)),
        name: h.name,
        whose: pools.of(c, h.name) ? `pool ${pools.of(c, h.name)}` : people.nameOf(c, h.owner),
        release: said(h.card),
        state: !h.here ? (h.available && people.callable(h) ? "asleep" : "away") : h.available ? "taking" : "paused",
        projects: strings(h.card.projects),
        harnesses: strings(h.card.harnesses),
        browser: directory.browser(h),
      })),
  };
}

// ---------- the page ----------

export const PAGE = `${STYLE}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:21px}
.needs .count{background:#efc58a;color:#2a2233;border-color:transparent}
article{margin:10px 0;padding:12px 14px;font-size:14px}
.needs article{border-top:3px solid var(--amber);padding-top:10px}
article h3{margin:6px 0 3px;font-size:15px}
article .row{gap:8px}
article p{font-size:13.5px;line-height:1.4}
article summary,.log summary{color:var(--muted);font-size:13px;margin-top:6px}
footer,.extra{border-top:1px solid var(--line);padding-top:9px;margin-top:9px}
.more{display:block;text-align:center;padding:6px;font-size:14px}
.leads .entry{grid-template-columns:2.2fr .75fr 1.15fr .95fr .55fr 1fr}
.agreements .entry{grid-template-columns:95px 1fr 1.2fr 2fr 1.7fr}
.agreements .terms{white-space:pre-wrap}
.agreements .party+.party,.agreements .terms+.terms{margin-top:8px}
.host .entry{grid-template-columns:1.1fr 1fr 1.3fr 1fr 1.5fr}
.history .entry{grid-template-columns:85px 95px 1fr 140px 55px}
.pages{justify-content:space-between;margin-top:14px}
@media(max-width:890px){
.grid{grid-template-columns:1fr;gap:26px}.entry.cap{display:none}
.agreements .entry,.leads .entry,.host .entry,.history .entry{grid-template-columns:1fr auto;gap:8px}
.entry>div:nth-child(n+3){grid-column:1/-1}.entry time{grid-area:1/2}
.history .entry{grid-template-columns:auto 1fr auto}.history time{grid-area:1/3}
.entry [data-label]:before{content:attr(data-label) "  ";color:var(--muted);font-weight:600;margin-right:6px}
.filters{gap:2px}.filters a,.filters span{padding:9px 8px}
}
.pages{margin-bottom:12px}
${mine.STYLE}
@media(max-width:480px){
nav{display:grid;grid-template-columns:1fr 1fr;overflow:visible}
.leads .entry>div:nth-child(2){text-align:right}
.filters{display:grid;grid-template-columns:1fr 1fr}.filters b{margin-left:auto;white-space:nowrap}
}
`;

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // Nothing of an address leaves for another site. Not "no-referrer": under it a browser sends the page's own
  // form with `Origin: null`, and the sign-out below, which asks whose form it is, would refuse its own page.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  // No script runs on these pages, and nothing loads from anywhere else.
  "content-security-policy":
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
/** A page left open is loaded again as often as it asks for LIVE_S. Then only every REST_S: nobody may be looking, and each load wakes the hub. */
const LIVE_S = 600,
  REST_S = 300;
/** When a browser loads this address again, and at which: it carries how long it has been left open. */
function reload(url: URL, left: number, again: number): string {
  if (!again) return "";
  const s = left < LIVE_S ? again : Math.max(again, REST_S),
    to = new URLSearchParams(url.searchParams);
  to.set("left", String(left + s));
  return `${s};url=${url.pathname}?${to}`;
}
/** A whole document around a page's body. */
export const doc = (title: string, body: string, again = "", style = STYLE): string =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${again ? `<meta http-equiv="refresh" content="${esc(again)}">` : ""}<title>${esc(title)}</title>${ICON}<style>${style}</style>${body}`;
const tab = (page: Page) => `${page.title ?? "Board"} · Hypha`;
const html = (title: string, body: string, status = 200, more: [string, string][] = []): Response => {
  const headers = new Headers(HEADERS);
  for (const [k, v] of more) headers.append(k, v);
  const content = notice(header("Hub", "Sign-in"), title, body, status === 401 ? "" : "Sign-in failed");
  return new Response(doc(title, content), { status, headers });
};

const MARK: Record<TerminalState, string> = {
  completed: "Done",
  failed: "Failed",
  canceled: "Stopped",
  rejected: "Not taken",
};
const STAGES = { needs: "Needs a person", queued: "Queued", working: "Working", finished: "Finished" };
const STATES = { taking: "Taking work", asleep: "Starts when needed", away: "Away", paused: "Not taking work" };
const VIEWS = {
  board: "Board",
  leads: "Leads",
  agreements: "Agreements",
  finished: "Finished",
  hosts: "Hosts",
  ...mine.VIEWS,
  settings: "Settings",
};
/** What was learned from Slack: where it reaches this hub, and the workspace's own address. */
type Kept = "address" | "slack" | "app";
const kept = (c: Ctx, k: Kept) => String(first(c, "SELECT v FROM meta WHERE k = ?", k)?.v ?? "");
export function keep(c: Ctx, k: Kept, v: string): void {
  if (kept(c, k) !== v) c.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)", k, v);
}
export const hubAddress = (c: Ctx) => kept(c, "address");
/** Hypha's Home in Slack, for a message. A link where the app is known: some phones show no tab for it. */
export const home = (c: Ctx, workspace: string) =>
  kept(c, "app") ? `<slack://app?team=${workspace}&id=${kept(c, "app")}&tab=home|Home>` : "*Home*";
type View = keyof typeof VIEWS;
/** The form to sign a host in. It has an address of its own, `/link`, which a host shows beside its code. */
export const LINK = "link";

const taskNumber = (t: Card) => `<a class="id" href="/pipeline?view=task&amp;id=${esc(t.id)}">${esc(t.id)}</a>`;
const ask = (t: Card) => esc(t.ask.length > 180 ? `${t.ask.slice(0, 180)}…` : t.ask);
export const tag = (label: string, color = "") => `<span class="tag ${color}">${esc(label)}</span>`;
const result = (state: TerminalState) =>
  tag(MARK[state], state === "completed" ? "ok" : state === "failed" ? "bad" : "");
const blank = (title: string, message = "") =>
  `<div class="blank card"><h2>${title}</h2><p class="dim">${message}</p></div>`;

function details(t: Card, at: number): string {
  const facts = [
    `From ${esc(t.by)}`,
    t.on ? `on ${esc(t.on)}${t.whose ? ` (${esc(t.whose)})` : ""}` : "no host yet",
    t.usd ? `$${t.usd.toFixed(2)}` : "",
    t.unpriced ? `${t.unpriced.toLocaleString("en-US")} tokens not counted` : "",
    t.thread ? `<a href="${esc(t.thread)}" rel="noreferrer">Thread</a>` : "",
    t.link
      ? `<a href="${esc(t.link)}" rel="noreferrer">${/\/pull\/\d+/.test(t.link) ? "Pull request" : "Link"}</a>`
      : "",
  ];
  const summary = t.stage === "finished" ? t.result || "Details" : [t.project, t.by].filter(Boolean).join(" · ");
  return `<details><summary>${esc(summary)}</summary><footer>${facts.filter(Boolean).join(" · ")}${t.parts.map((p) => `<div class="extra">Subtask · ${STAGES[p.stage]}${card(p, at)}</div>`).join("")}</footer></details>`;
}

function ago(at: number, updated: number) {
  const m = Math.round((at - updated) / 60000);
  return m < 1
    ? "now"
    : m < 60
      ? `${m} min ago`
      : m < 1440
        ? `${Math.round(m / 60)} h ago`
        : `${Math.round(m / 1440)} d ago`;
}

function card(t: Card, at: number): string {
  const badge = isTerminal(t.state)
    ? result(t.state)
    : t.stalled
      ? tag("Not reporting", "bad")
      : t.waits.length
        ? tag(`Waits for ${tasks.listed(t.waits)}`, "warn")
        : "";
  const waiting = t.waitingFor
    ? `<p class="warn">Waiting for <b>${esc(t.waitingFor)}</b>${t.gate ? ` to say whether this may run on ${esc(t.on ?? "their host")}` : t.approval ? " to say yes or no" : " to answer"}${t.question ? ` · ${esc(t.question)}` : ""}</p><p><a class="button" href="/pipeline?view=task&amp;id=${esc(t.id)}">Read and decide</a></p>`
    : "";
  const status = [!waiting && (t.on || "No host yet"), t.last].filter(Boolean).join(" · ");
  return `<div class="row">${taskNumber(t)}${badge}<time>${ago(at, t.updated)}</time></div><h3>${ask(t)}</h3>${waiting}${status && t.stage !== "finished" ? `<p class="${t.stage === "working" ? "ok" : "dim"}">${esc(status)}</p>` : ""}${details(t, at)}`;
}

const current = (active: boolean) => (active ? ' aria-current="page"' : "");
function filters(
  labels: Record<string, string>,
  values: string[] | Map<string, number>,
  selected: string,
  link: (value: string) => string,
  all = "All",
  count = Array.isArray(values) ? values.length : [...values.values()].reduce((a, b) => a + b, 0),
) {
  return `<div class="filters">${Object.entries({ "": all, ...labels })
    .map(
      ([value, label]) =>
        `<a href="${link(value)}"${current(value === selected)}>${label} <b>${value ? (Array.isArray(values) ? values.filter((v) => v === value).length : (values.get(value) ?? 0)) : count}</b></a>`,
    )
    .join("")}</div>`;
}

const pageSize = 10;
function paginate<T>(
  matches: { length: number; slice(start: number, end: number): T[] },
  filter: string,
  page: string,
  link: (state: string, page: number) => string,
  [back, on] = ["Newer", "Older"],
) {
  const n = /^[1-9]\d*$/.test(page) ? Math.min(Number(page), Math.ceil(matches.length / pageSize)) : 1;
  const start = (n - 1) * pageSize,
    end = Math.min(matches.length, start + pageSize);
  const pages =
    matches.length <= pageSize
      ? ""
      : `<div class="row pages">${n > 1 ? `<a class="button" href="${link(filter, n - 1)}">← ${back}</a>` : `<small>← ${back}</small>`}<small>${start + 1}–${end} of ${matches.length}</small>${end < matches.length ? `<a class="button" href="${link(filter, n + 1)}">${on} →</a>` : `<small>${on} →</small>`}</div>`;
  return { pages, items: matches.slice(start, end) };
}

export type AgreementRow = Pick<
  agreements.Agreement,
  "id" | "conversation" | "version" | "terms" | "by" | "since" | "waiting" | "status"
> & {
  parties: Pick<agreements.Agreement["parties"][number], "state" | "name" | "owner">[];
  standing: agreements.Agreement["agreed"];
  project: string;
  thread: string | null;
};
const agreementStates = {
  waiting: "Waiting for an answer",
  agreed: "Agreed",
  reported: "Reported done",
  closed: "Settled or ended",
};
const closed = (a: AgreementRow) => a.status === "settled" || a.status === "ended";
function agreementTable(items: AgreementRow[], at: number) {
  const entries = items.map((a) => {
    const link = a.thread ? `<a href="${esc(a.thread)}" rel="noreferrer">${a.conversation} ↗</a>` : a.conversation;
    const parties = a.parties
      .map(
        (p) =>
          `<div class="party"><strong>${esc(p.name)}</strong><small>${esc(p.owner)}${p.state ? " · " + p.state : ""}</small></div>`,
      )
      .join("");
    const terms = (label: string, v: number, by: string, text: string) =>
      `<div class="terms"><small>${label} v${v} · words of ${esc(by)}</small>${esc(text)}</div>`;
    const standing = a.standing ? terms("Still agreed", a.standing.version, a.standing.by, a.standing.terms) : "";
    const label =
      a.status === "reported"
        ? "Reported done"
        : a.status === "waiting"
          ? "Waiting"
          : a.status[0]!.toUpperCase() + a.status.slice(1);
    return `<div class="entry"><div><strong>${a.id}</strong><small>${link}</small></div>
    <div>${tag(label, closed(a) ? "" : a.status === "agreed" ? "ok" : "warn")}<small>${ago(at, a.since)}</small></div>
    <div data-label="Parties">${parties}</div><div>${standing}${terms(a.status === "waiting" ? "Proposed" : "Terms", a.version, a.by, a.terms)}</div>
    <div data-label="Next">${esc(a.waiting)}</div></div>`;
  });
  return `<div class="card log agreements"><div class="entry cap"><div>Number</div><div>State</div><div>Parties</div><div>Terms</div><div>Next</div></div>${entries.join("")}</div>`;
}

function history(
  cards: Card[],
  at: number,
  filter: string,
  page: string,
  link: (result: string, page?: number) => string,
) {
  const matches = cards.filter((t) => !filter || t.state === filter);
  const top = `<p class="dim">Last seven days · Newest first · Open a task number for its thread.</p>${filters(
    MARK,
    cards.map((t) => t.state),
    filter,
    link,
  )}`;
  if (!matches.length) return top + blank("No finished work here");
  const { pages, items } = paginate(matches, filter, page, link);
  const rows = items.map(
    (t) => `<div class="entry"><div>${taskNumber(t)}</div><div>${isTerminal(t.state) ? result(t.state) : ""}</div>
<div><strong>${ask(t)}</strong>${details(t, at)}</div><div>${esc(t.project ?? "")}<small>${esc(t.by)}</small></div><time>${ago(at, t.updated)}</time></div>`,
  );
  return `${top}${pages}<div class="card log history"><div class="entry cap"><div>Task</div><div>Result</div><div>Request / Outcome</div><div>Project / From</div><div>Updated</div></div>${rows.join("")}</div>${pages}`;
}

function machines(
  { hosts, settings: at }: Board,
  held: Map<string, Card[]>,
  filter: string,
  link: (state: string) => string,
) {
  if (!hosts.length) return blank("No hosts yet", "Hosts will appear here when they first report to the hub.");
  const settings = `<p class="dim">Each host keeps its own settings. <a href="${esc(at.url)}" rel="noreferrer">Open those of the computer you are on</a>${at.others.map((o) => ` · <a href="${esc(o.url)}" rel="noreferrer">on ${esc(o.name)}</a>`).join("")}</p>`;
  const behind = hosts.filter((h) => h.release && older(h.release)).length;
  const top = `<p class="dim">Hub ${esc(RELEASE)}${behind ? ` · <strong class="warn">${behind} older than the hub</strong>` : ""} · Only work you can see is shown.</p>${settings}${filters(
    STATES,
    hosts.map((h) => h.state),
    filter,
    link,
  )}`;
  const rows = hosts
    .filter((h) => !filter || filter === h.state)
    .map((h) => {
      const note =
        h.release && (older(h.release) ? "Older than the hub" : older(RELEASE, h.release) ? "Newer than the hub" : "");
      const work = held
        .get(h.name)
        ?.map((t) => `${taskNumber(t)} ${ask(t)}`)
        .join("<br>");
      return `<div class="entry"><div><strong>${esc(h.name)}</strong><small>${esc(h.whose)}</small>${h.write ? `<small><a href="${parts.href("write", h.write)}">Message</a></small>` : ""}</div><div>${tag(STATES[h.state], h.state === "taking" ? "ok" : h.state === "away" ? "bad" : "warn")}</div>
<div data-label="Release">${esc(h.release ?? "Not reported")}${note ? `<small class="warn">${note}</small>` : ""}</div>
<div data-label="Leads with">${esc(h.harnesses.map(harnessProduct).join(", ") || "—")}${h.browser ? "<small>Can use its owner’s browser</small>" : ""}</div><div data-label="Working on">${work || "<small>None visible</small>"}</div></div>`;
    });
  return (
    top +
    (rows.length
      ? `<div class="card log host"><div class="entry cap"><div>Host / Owner</div><div>State</div><div>Release</div><div>Leads with</div><div>Working on</div></div>${rows.join("")}</div>`
      : blank("No hosts in this state"))
  );
}

/** One of these pages, and after how many seconds a browser loads it again. */
export interface Page {
  body: string;
  again: number;
  /** What a browser's tab says. */
  title?: string;
  status?: number;
}
/** What the pages are called. */
export const titleOf = (view: string) => (Object.hasOwn(VIEWS, view) ? VIEWS[view as View] : VIEWS.board);
/** All counts start with this person's board. A host's own totals may include someone else's work. */
export function render(
  b: Board,
  q = new URLSearchParams(),
  own?: {
    counts: Partial<Record<mine.View, number>> | undefined;
    body: string | undefined;
    title?: string | undefined;
    /** This person runs the hub, so how it is set up is theirs to see. */
    runs?: boolean;
  },
): string {
  const choice = (key: string, allowed: string[]) => {
    const value = q.get(key) ?? "";
    return allowed.includes(value) ? value : "";
  };
  const view = (choice("view", Object.keys(VIEWS)) as View | "") || "board",
    personal = mine.is(view) || view === "settings";
  const visible: Card[] = [];
  function visit(t: Card) {
    visible.push(t);
    t.parts.forEach(visit);
  }
  b.cards.forEach(visit);
  const projectsWithAgreements = b.agreements.projects(view === "agreements");
  const names = [
    ...visible.map((t) => t.project),
    ...b.hosts.flatMap((h) => h.projects),
    ...b.leads.map((a) => a.project),
    ...projectsWithAgreements.map((a) => a.project),
  ];
  const projects = [...new Map(names.filter((p): p is string => !!p).map((p) => [p.toLowerCase(), p])).values()].sort();
  const project = projects.find((p) => p.toLowerCase() === q.get("project")?.toLowerCase()) ?? "";
  const picked = (p: string | null) => !project || project.toLowerCase() === p?.toLowerCase();
  const lead =
    view === "agreements"
      ? choice(
          "lead",
          b.leads.map((a) => a.name),
        )
      : "";
  const key =
    view === "agreements" || view === "hosts" || view === "leads" ? "state" : view === "finished" ? "result" : "more";
  const filter = choice(
    key,
    view === "agreements"
      ? Object.keys(agreementStates)
      : view === "leads"
        ? Object.keys(leads.states)
        : view === "hosts"
          ? Object.keys(STATES)
          : view === "finished"
            ? Object.keys(MARK)
            : ["needs", "queued", "working"],
  );
  const address = (to: View, value = "", page = 1, p = project) => {
    const params = new URLSearchParams({ view: to });
    if (p) params.set("project", p);
    if (to === "agreements" && lead) params.set("lead", lead);
    if (value) params.set(key, value);
    if (page > 1) params.set("page", String(page));
    return "/pipeline?" + params;
  };
  const link = (value: string, page = 1) => esc(address(view, value, page));
  // Keep a part under its parent unless the project picker leaves its parent out.
  const matching = (t: Card): Card[] => (picked(t.project) ? [t] : t.parts.flatMap(matching));
  const cards = project ? b.cards.flatMap(matching).sort((a, b) => b.updated - a.updated) : b.cards;
  const open = cards.filter((t) => t.stage !== "finished"),
    finished = cards.filter((t) => t.stage === "finished");
  // A host can still hold a task after its owner removes the checkout. A part can also have
  // a project of its own when the task above it has none.
  const held = new Map<string, Card[]>();
  for (const t of visible) {
    if (t.held && t.on && picked(t.project)) {
      const list = held.get(t.on) ?? [];
      list.push(t);
      held.set(t.on, list);
    }
  }
  const hosts = b.hosts.filter((h) => !project || h.projects.some(picked) || held.has(h.name));
  const openCount = projectsWithAgreements.reduce((n, a) => n + (picked(a.project) ? a.open : 0), 0);
  const roster = b.leads.filter((a) => picked(a.project));
  const recent = roster.filter((a) => a.state !== "quiet");
  const top = header(
    "Hub",
    view === "settings" ? "This hub" : personal ? "Your Hypha" : "What is going on",
    `<form class="end" method="post" action="/pipeline/out"><span class="dim">Signed in as <strong>${esc(b.viewer)}</strong></span><button>Sign out</button></form>`,
  );
  const item = (to: View, count: number | undefined, path: string, head?: string) => ({
    label: VIEWS[to],
    href: address(to),
    current: view === to && !own?.title,
    count,
    path,
    head,
  });
  const nav = menu(
    [
      ...(own
        ? [
            item("talk", undefined, "M4 5h16v11H9l-5 4z", "Your Hypha"),
            item("routines", own.counts?.routines, "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2"),
            item("memory", own.counts?.memory, "M6 3h12v18l-6-4-6 4z"),
            item("bots", own.counts?.bots, "M5 8h14v11H5z M12 8V4 M9 13v1 M15 13v1"),
          ]
        : []),
      item("board", open.length, "M3 4h18v16H3z M9 4v16M15 4v16", own && "What is going on"),
      item(
        "leads",
        recent.length,
        "M16 21v-2a6 6 0 0 0-12 0v2 M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M17 4a4 4 0 0 1 0 7 M18 14q4 1 4 7",
      ),
      item("agreements", openCount, "M5 3h14v18H5z M8 8h8 M8 12h8 M8 16l2 2 5-4"),
      item("finished", finished.length, "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12l3 3 5-6"),
      item("hosts", hosts.length, "M3 4h18v6H3zM3 14h18v6H3zM6 7h3M6 17h3"),
      ...(own?.runs
        ? [
            item(
              "settings",
              undefined,
              "M4 7h9M17 7h3M4 17h3M11 17h9 M17 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
              "This hub",
            ),
          ]
        : []),
    ],
    own ? "" : "What is going on",
  );
  const selected = esc(project || "All projects");
  const picker =
    projects.length && !personal
      ? `<details class="picker"><summary aria-label="Project, ${selected}">${selected}</summary><div class="choices">${["", ...projects].map((p) => `<a href="${esc(address(view, filter, 1, p))}"${current(p === project)}>${esc(p || "All projects")}</a>`).join("")}</div></details>`
      : "";
  // What Slack's Home has a button for, where it belongs.
  const does = !own
    ? ""
    : view === "board"
      ? `<a class="button go" href="${parts.href("start")}">Start work</a>`
      : view === "leads"
        ? `<a class="button" href="${parts.href("away")}">I’m stepping away</a>`
        : view === "bots"
          ? `<a class="button go" href="${parts.href("bot-add")}">Add a bot</a>`
          : view === "hosts"
            ? `<a class="button" href="${parts.href("signins")}">Your sign-ins</a><a class="button go" href="${parts.href(LINK)}">Sign a host in</a>`
            : "";
  const page = (body: string) =>
    frame(
      top,
      nav,
      `<div class="top"><h1>${VIEWS[view]}</h1>${does || picker ? `<div class="row">${does}${picker}</div>` : ""}</div>${body}`,
    );
  if (own?.title) return frame(top, nav, `<div class="top"><h1>${esc(own.title)}</h1></div>${own.body}`);
  if (personal) return page(own?.body ?? "");
  if (view === "agreements") {
    const list = b.agreements.list(project, lead);
    const heading = lead
      ? `<p>Open for <strong>${esc(lead)}</strong> · <a href="/pipeline?view=agreements">Show all</a></p>`
      : "";
    if (!list.counts.size)
      return page(
        heading + blank("No agreements yet", "When leads make a commitment in a conversation, it appears here."),
      );
    const top = heading + filters(agreementStates, list.counts, filter, link);
    const matches = {
      length: filter ? (list.counts.get(filter) ?? 0) : [...list.counts.values()].reduce((a, b) => a + b, 0),
      slice: (start: number, end: number) => list.page(filter, start, end - start),
    };
    if (!matches.length) return page(top + blank("No agreements in this state"));
    const { pages, items } = paginate(matches, filter, q.get("page") ?? "", link, ["Previous", "Next"]);
    return page(top + pages + agreementTable(items, b.at) + pages);
  }
  if (view === "leads") {
    if (!roster.length)
      return page(blank("No leads yet", "Sessions appear here when they join a project you can see."));
    const top = filters(
      leads.states,
      roster.map((a) => a.state),
      filter,
      link,
      "Recent",
      recent.length,
    );
    const matches = filter ? roster.filter((a) => a.state === filter) : recent;
    if (!matches.length) return page(top + blank(filter ? "No leads in this state" : "No leads in the last day"));
    const { pages, items } = paginate(matches, filter, q.get("page") ?? "", link, ["Previous", "Next"]);
    const counts = b.agreements.byLead();
    const table = leads.table(
      items,
      (at) => ago(b.at, at),
      (name) => held.get(name)?.map(taskNumber).join("<br>") ?? "",
      (name) => counts.get(name) ?? 0,
      tag,
    );
    return page(top + pages + table + pages);
  }
  if (view === "finished") return page(history(finished, b.at, filter, q.get("page") ?? "", link));
  if (view === "hosts") return page(machines(b, held, filter, link));
  const column = (stage: Stage, hint: string) => {
    const list = open.filter((t) => t.stage === stage);
    const full = filter === stage;
    const more =
      list.length > 3
        ? `<a class="more" href="${link(full ? "" : stage)}">${full ? "Show fewer" : `Show ${list.length - 3} more →`}</a>`
        : "";
    return `<section class="${stage}"><h2>${STAGES[stage]} <span class="count">${list.length}</span></h2>${open.length ? `<p class="dim">${list.length ? hint : "Nothing."}</p>` : ""}${(full ? list : list.slice(0, 3)).map((t) => `<article class="card">${card(t, b.at)}</article>`).join("")}${more}</section>`;
  };
  const summary = hosts.length
    ? `${hosts.filter((h) => h.state === "taking").length} of ${hosts.length} host${hosts.length === 1 ? "" : "s"} taking work · ${hosts.filter((h) => h.state === "away").length} away`
    : "No hosts yet";
  const yours = b.waiting
    .map((w) => {
      const task = `/pipeline?view=task&id=${encodeURIComponent(w.who)}`,
        to = w.asks?.exact ? "" : w.id ? parts.href("wait", w.id) : w.about ? esc(task) : "",
        a = w.asks;
      const row = (all: string[]) => (all.length ? `<div class="answers">${all.join("")}</div>` : "");
      const choose = (i: number) => (x: string, n: number) => {
        const [act, id] = questions.choice(w.id!, i, n);
        return parts.post({ do: act, id }, `<button>${esc(x)}</button>`);
      };
      const exact = ({ title, where, parts: all, plan, how }: questions.Exact) =>
        `<div class="prose ask"><p>${esc(title)}</p></div><p class="dim">${esc(where)}</p><div class="prose">${
          plan
            ? markdown.html(plan)
            : all.map((x) => `${x.name ? `<p>${esc(x.name)}</p>` : ""}<pre>${esc(x.text)}</pre>`).join("")
        }</div>${
          a!.given[0] != null
            ? `<blockquote>${esc(questions.answers(a!))}</blockquote>`
            : how
              ? `<p class="dim">${esc(how)}</p>`
              : row((a!.questions[0]?.choices ?? []).map(choose(0)))
        }`;
      const words = a?.exact
        ? exact(a.exact)
        : !a
          ? `<p class="exact">${esc(w.words.length > 1500 ? `${w.words.slice(0, 1500)}…` : w.words)}</p>${row((w.choices ?? []).map((x, i) => parts.pressTask(x, `choose-${i}`, `${w.about} ${i}`)))}`
          : `${a.text ? `<div class="prose">${markdown.html(a.text)}</div>` : ""}${a.questions
              .map((q, i) => {
                const given = a.given[i],
                  { question, reasons } = questions.parts(q),
                  asked = `<div class="prose ask">${markdown.html(`${a.questions.length > 1 ? `**${i + 1}.** ` : ""}${question}`)}</div>${reasons ? `<div class="prose">${markdown.html(reasons)}</div>` : ""}`;
                if (given != null) return `${asked}<blockquote>${esc(questions.answer(q, given))}</blockquote>`;
                const buttons = !!w.id && !q.several,
                  { lead, items } = questions.listed(q, buttons);
                const list = items.map((x) =>
                  x.note ? `<li><strong>${esc(x.choice)}</strong>: ${esc(x.note)}</li>` : `<li>${esc(x.choice)}</li>`,
                );
                return `${asked}${lead ? `<p class="dim">${lead}</p>` : ""}${list.length ? `<ul>${list.join("")}</ul>` : ""}${buttons ? row((q.choices ?? []).map(choose(i))) : ""}`;
              })
              .join("")}`;
      return `<article class="card"><div class="row"><strong>${esc(w.who)}</strong>${w.project ? `<span class="dim">${esc(w.project)}</span>` : ""}<time>${ago(b.at, w.at)}</time></div>${words}${to ? `<p><a class="button" href="${to}">${a ? questions.toForm(a) : w.choices?.length ? "Answer in words…" : "Answer…"}</a></p>` : ""}</article>`;
    })
    .join("");
  return page(`${yours ? `<section class="needs"><h2>Waiting on you <span class="count">${b.waiting.length}</span></h2>${yours}</section>` : ""}<p><a href="${esc(address("hosts"))}">${summary} →</a></p>
<p class="dim">Open a task number to read all of it, and to answer, approve or stop. The live board refreshes every 30 seconds.</p>
<div class="grid">${column("needs", "Waiting for approval or an answer.")}${column("queued", "No host has taken these yet.")}${column("working", "A host holds each task.")}</div>
${open.length ? "" : blank("Nothing in flight", `<a href="${esc(address("finished"))}">See finished work</a>`)}`);
}

// ---------- the routes ----------

const SESSION = "__Host-hy_s",
  STARTED = "__Host-hy_in",
  /** The workspace this browser signed in to last. Slack asks less when it is told which one is meant. */
  TEAM = "__Host-hy_t",
  CALLBACK = "/pipeline/callback",
  /** Where a button in Slack leads (entryFor). */
  OPEN = "/pipeline/open";
const cookie = (req: Request, name: string): string | null =>
  (req.headers.get("cookie") ?? "")
    .split(/;\s*/)
    .map((p) => p.split("="))
    .find(([k]) => k === name)
    ?.slice(1)
    .join("=") ?? null;
const set = (name: string, value: string, seconds: number): [string, string] => [
  "set-cookie",
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`,
];
/** What a browser keeps once it is signed in: `<workspace>.<secret>`, and for longer which workspace it was. */
const signedIn = (workspace: string, secret: string): [string, string][] => [
  set(SESSION, `${workspace}.${secret}`, SESSION_MS / 1000),
  set(TEAM, workspace, 365 * 24 * 60 * 60),
];
export function slackAuthorize(
  clientId: string,
  state: string,
  nonce: string,
  redirect: string,
  team?: string | null,
): string {
  const to = new URL("https://slack.com/openid/connect/authorize");
  to.search = new URLSearchParams({
    response_type: "code",
    scope: "openid profile",
    client_id: clientId,
    state,
    nonce,
    redirect_uri: redirect,
    ...(team && { team }),
  }).toString();
  return to.toString();
}

// A browser's sign-in and a link's secret are kept in one table. Each is taken only where it belongs.
const OWN = /^([A-Z0-9]+)\.(hyw_[0-9a-f]{64})$/,
  ENTRY = /^([A-Z0-9]+)\.(hyl_[0-9a-f]{64})$/;

/** The page a button in Slack leads to. It sends on what stands after the `#`, which only a script can read. Sending
 * it uses it up, so a program that merely fetches the address does not. */
function opening(action: string, otherwise: string): Response {
  const nonce = crypto.randomUUID(),
    headers = new Headers(HEADERS);
  headers.set("content-security-policy", `${HEADERS["content-security-policy"]}; script-src 'nonce-${nonce}'`);
  const body = `<form method="post" action="${esc(action)}"><input type="hidden" name="code"></form><noscript>${otherwise}</noscript><script nonce="${nonce}">const f=document.forms[0];f.code.value=location.hash.slice(1);history.replaceState(null,"",location.pathname+location.search);f.submit()</script>`;
  return new Response(doc("Opening Hypha", notice(header("Hub", "Sign-in"), "Opening Hypha’s hub…", body, "")), {
    headers,
  });
}

/** Who Slack says signed in. The hub's sign-in for MCP clients reads Slack's answer the same way (oauth.ts). */
export type Identify = (
  env: Env,
  code: string,
  redirect: string,
) => Promise<{ workspace: string; person: string; name?: string; nonce: unknown } | null>;

/** The hub's pages, under `/pipeline`, and what signs a browser in to them. Null when the address is not one of these. */
export async function web(req: Request, env: Env, url: URL, identify: Identify): Promise<Response | null> {
  const p = url.pathname;
  if (p === "/link" && req.method === "GET")
    return new Response(null, { status: 302, headers: { location: `/pipeline?view=${LINK}` } });
  if (p !== "/pipeline" && !p.startsWith("/pipeline/")) return null;
  // A sign-in comes back to the page it was asked for on.
  const [state, nonce, to] = p === CALLBACK ? (cookie(req, STARTED) ?? "").split(".") : [];
  const asked = to || (url.searchParams.get(p === "/pipeline" ? "view" : "to") ?? ""),
    settings = asked === "settings",
    // Only a page of the hub's own can be come back to.
    back = Object.hasOwn(VIEWS, asked) || asked === LINK ? asked : "";
  const withSlack = `<p class="actions"><a class="button go" href="/pipeline/in${back && `?to=${back}`}">Sign in with Slack</a></p>`;
  const signInPage = (status: number, note = "") =>
    html(
      settings ? "This hub’s settings" : "Hypha’s hub",
      `${note ? `<p class="alert">${esc(note)}</p>` : ""}<p>${settings ? "For those who run this hub." : asked === LINK ? "Say who you are first. Then type the code your host shows." : "Your Hypha, and the work you may see."}</p>${withSlack}`,
      status,
    );

  if (p === "/pipeline" && req.method === "GET") {
    const m = cookie(req, SESSION)?.match(OWN),
      left = Math.max(0, Number(url.searchParams.get("left")) || 0);
    // Only the browser's own loading carries it. Links on the page do not, so a click makes the page live again.
    url.searchParams.delete("left");
    const page = m ? await env.HUB.getByName(m[1]!).pipeline(m[1]!, m[2]!, url.href) : null;
    if (page)
      return new Response(doc(tab(page), page.body, reload(url, left, page.again), PAGE), {
        status: page.status ?? 200,
        headers: HEADERS,
      });
    const location = await elsewhere(env, url);
    return location
      ? new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } })
      : signInPage(401);
  }

  if (p === OPEN && req.method === "GET") {
    // A browser keeps what stands after the `#` when it is sent on.
    const location = await elsewhere(env, url);
    return location
      ? new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } })
      : opening(`${OPEN}${back && `?to=${back}`}`, withSlack);
  }
  if (p === OPEN && req.method === "POST") {
    if (req.headers.get("origin") !== url.origin) return new Response("Not allowed", { status: 403 });
    const own = cookie(req, SESSION)?.match(OWN),
      code = String((await req.formData()).get("code")).match(ENTRY);
    // A browser that is signed in stays who it is: nobody's link can make it someone else. The link is used up all the same.
    const here = own ? await env.HUB.getByName(own[1]!).webSignedIn(own[2]!) : false,
      secret = code ? await env.HUB.getByName(code[1]!).webEnter(code[2]!, here) : null;
    if (!here && !secret) return signInPage(401, "This link was used before or is too old.");
    return new Response(null, {
      status: 303,
      headers: new Headers([
        ["location", back ? `/pipeline?view=${back}` : "/pipeline"],
        ["cache-control", "no-store"],
        ...(secret ? signedIn(code![1]!, secret) : []),
      ]),
    });
  }

  if (p === "/pipeline/do" && req.method === "POST") {
    if (req.headers.get("origin") !== url.origin) return new Response("Not allowed", { status: 403 });
    const m = cookie(req, SESSION)?.match(OWN),
      sent: mine.Sent = {};
    for (const [k, v] of await req.formData())
      if (typeof v === "string") sent[k] = Object.hasOwn(sent, k) ? `${sent[k]},${v}` : v;
    const r = m ? await env.HUB.getByName(m[1]!).fromPage(m[1]!, m[2]!, sent) : null;
    if (!r) return signInPage(401);
    if (r.page)
      return new Response(doc(tab(r.page), r.page.body, "", PAGE), { status: r.ok ? 200 : 400, headers: HEADERS });
    // Loading the page again must not do it again.
    return new Response(null, {
      status: 303,
      headers: { location: `/pipeline?view=${r.view ?? "board"}`, "cache-control": "no-store" },
    });
  }

  if (p === "/pipeline/in" && req.method === "GET") {
    if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET)
      return html("Sign-in is not set up yet", "<p>This Hypha has no Slack sign-in configured.</p>", 503);
    // The state ties Slack's answer to the browser that started here; the nonce ties the identity to this request.
    const state = crypto.randomUUID(),
      nonce = crypto.randomUUID();
    return new Response(null, {
      status: 302,
      headers: new Headers([
        [
          "location",
          slackAuthorize(
            env.SLACK_CLIENT_ID,
            state,
            nonce,
            `${url.origin}${CALLBACK}`,
            cookie(req, TEAM)?.match(/^[A-Z0-9]+$/)?.[0],
          ),
        ],
        ["cache-control", "no-store"],
        set(STARTED, `${state}.${nonce}${back && `.${back}`}`, 600),
      ]),
    });
  }

  if (p === CALLBACK && req.method === "GET") {
    const code = url.searchParams.get("code"),
      done = set(STARTED, "", 0);
    if (!state || !nonce || url.searchParams.get("state") !== state || url.searchParams.get("error") || !code)
      return signInPage(400, "That sign-in did not finish. Start again.");
    if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET)
      return signInPage(503, "This Hypha has no Slack sign-in configured.");
    const who = await identify(env, code, `${url.origin}${CALLBACK}`);
    if (!who || who.nonce !== nonce) return signInPage(400, "Slack did not confirm who you are. Start again.");
    const hub = env.HUB.getByName(who.workspace);
    // Null: the workspace's object has never been set up, which `known` has just said too.
    const secret = (await hub.known()) ? await hub.webSignIn(who.person, who.name) : null;
    if (secret === null)
      return html(
        "Hypha is not in that workspace",
        "<p>You signed in with a Slack workspace where Hypha has not been used.</p>",
        403,
        [done],
      );
    await recordInUse(env);
    return new Response(null, {
      status: 302,
      headers: new Headers([
        ["location", back ? `/pipeline?view=${back}` : "/pipeline"],
        ["cache-control", "no-store"],
        done,
        ...signedIn(who.workspace, secret),
      ]),
    });
  }

  if (p === "/pipeline/out" && req.method === "POST") {
    // Only this page's own form signs a browser out.
    if (req.headers.get("origin") !== url.origin) return new Response("Not allowed", { status: 403 });
    const m = cookie(req, SESSION)?.match(OWN);
    if (m) await env.HUB.getByName(m[1]!).webSignOut(m[2]!);
    return new Response(null, {
      status: 303,
      headers: new Headers([["location", "/pipeline"], set(SESSION, "", 0), set(TEAM, "", 0)]),
    });
  }
  return new Response("Not found", { status: 404 });
}
