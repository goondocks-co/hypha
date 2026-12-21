// The pipeline page: what Hypha is doing, on one read-only page.
//
// Hypha keeps no backlog. Its pipeline starts when someone opens a task and ends when the task has a result.
// In between a task waits for a person, waits for a host, or is being worked on. The page shows that, and
// nothing can be done from it: answering, approving and stopping happen in the task's thread, which each
// card links to.
//
// A person sees a task when it is theirs to see: they opened it, it runs on a host of theirs or a pool they
// run, or it was opened in a channel that Slack says they are in. A browser gets to the page by signing in
// with Slack; what that yields reads this page and does nothing else.
import { ICON, isTerminal, type Actor, type Task, type TerminalState } from "@hypha/protocol";
import * as channels from "./channels";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";
import * as pools from "./pools";
import { shown } from "./release";
import * as routing from "./routing";
import * as tasks from "./tasks";
import * as usage from "./usage";

// ---------- a browser's sign-in ----------

/** A browser stays signed in this long. */
export const SESSION_MS = 12 * 60 * 60 * 1000;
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

/** The channels whose people decide what this page shows: those the tasks in view were opened in. */
export const channelsInView = (c: Ctx): string[] => [
  ...new Set(
    inView(c)
      .map((t) => t.channel)
      .filter((ch): ch is string => !!ch),
  ),
];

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
  cards: Card[];
  /** `release`: what the host says it runs, as it is shown. Empty when it says none. */
  hosts: { name: string; whose: string; release: string; here: boolean; taking: boolean }[];
}

const nameOf = (c: Ctx, person: string): string =>
  (first(c, "SELECT name FROM people WHERE id = ?", person)?.name as string | null) || person;
const says = (c: Ctx, a: Actor): string =>
  a.startsWith("person:")
    ? nameOf(c, a.slice(7))
    : a.startsWith("agent:")
      ? `${a.slice(6)}${ownerOf(c, a.slice(6)) ? ` (${nameOf(c, ownerOf(c, a.slice(6))!)})` : ""}`
      : "Hypha";
/** Text as the page shows it: people by name, and none of Slack's marks. */
const plain = (c: Ctx, s: string) =>
  s
    .replace(/<@([A-Z0-9]+)>/g, (_m, id: string) => nameOf(c, id))
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Everything this person may see, as the page shows it. `workspace` makes the links to Slack. */
export function board(c: Ctx, viewer: string, workspace: string): Board {
  const all = inView(c),
    byId = new Map(all.map((t) => [t.id, t]));
  const used = usage.sum(usage.used(c), (u) => u.taskId);
  const card = (t: Task): Card => {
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
      stalled: t.state === "working" && !!t.lease && !tasks.leaseCurrent(c, t),
      ask: plain(c, t.ask).slice(0, 400),
      project: t.project,
      by: says(c, t.createdBy),
      on: on ?? null,
      whose: t.pool ? `pool ${t.pool}` : host ? nameOf(c, host.owner) : null,
      waitingFor:
        stage !== "needs"
          ? null
          : t.gate
            ? nameOf(c, ownerOf(c, t.gate) ?? "the host's owner")
            : nameOf(c, routing.asker(c, t).person ?? "whoever opened it"),
      approval: !!t.gate || t.state === "auth-required",
      gate: !!t.gate,
      waits: tasks.waitsFor(c, t),
      question: stage === "needs" && !t.gate && t.question ? plain(c, t.question).slice(0, 300) : null,
      last: last ? plain(c, String(last.data.text)).slice(0, 200) : null,
      updated: t.updatedAt,
      usd: cost?.usd ?? 0,
      unpriced: cost ? [...cost.unpriced.values()].reduce((a, b) => a + b, 0) + cost.unsaid : 0,
      thread: th?.thread_ts
        ? `https://app.slack.com/client/${workspace}/${th.channel}/thread/${th.channel}-${th.thread_ts}`
        : null,
      link,
      result: stage === "finished" && t.result ? plain(c, t.result.split("\n")[0]!).slice(0, 240) : null,
      parts: all.filter((x) => x.parentId === t.id).map(card),
    };
  };
  const roots = all.filter((t) => !t.parentId || !byId.has(t.parentId));
  return {
    at: c.now(),
    viewer: nameOf(c, viewer),
    cards: roots.filter((r) => sees(c, viewer, r)).map(card),
    hosts: people
      .agents(c)
      .filter((a) => a.kind === "host")
      .map((h) => ({
        name: h.name,
        whose: pools.of(c, h.name) ? `pool ${pools.of(c, h.name)}` : nameOf(c, h.owner),
        release: shown(h.card),
        here: h.here,
        taking: h.available,
      })),
  };
}

// ---------- the page ----------

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const STYLE = `
:root{--bg:#f6f5f2;--card:#fff;--ink:#1f1d1a;--dim:#6b665e;--line:#dedad2;--wait:#9a5b00;--work:#1d5fb8;--ok:#2c7a4b;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#161513;--card:#211f1c;--ink:#ece9e3;--dim:#a39d92;--line:#35322d;--wait:#e3a44b;--work:#7fb0f0;--ok:#72c492;--bad:#f08a80}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,sans-serif;padding:16px}
h1{font-size:18px;margin:0 0 4px}.top{color:var(--dim);margin:0 0 12px;display:flex;gap:12px;flex-wrap:wrap;align-items:baseline}.top form{margin:0}.top button{font:inherit;color:inherit;background:none;border:0;padding:0;text-decoration:underline;cursor:pointer}footer a{color:inherit}
nav{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 16px}nav a{padding:3px 10px;border:1px solid var(--line);border-radius:999px;color:var(--ink);text-decoration:none;background:var(--card)}nav a.on{border-color:var(--ink);font-weight:600}
main{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;align-items:start}@media (max-width:980px){main{grid-template-columns:1fr}}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;margin:0}h2 small{color:var(--dim);font-weight:400}.hint{color:var(--dim);font-size:12px;margin:2px 0 8px}
article{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--line);border-radius:6px;padding:9px 10px;margin:0 0 8px;overflow-wrap:anywhere}
article.needs{border-left-color:var(--wait)}article.working{border-left-color:var(--work)}article.stalled,article.failed{border-left-color:var(--bad)}article.completed{border-left-color:var(--ok)}
article.part{margin:6px 0 0;background:transparent}
header{display:flex;gap:6px;align-items:baseline}header span{margin-left:auto;color:var(--dim);font-size:12px}
.tag{font-style:normal;font-size:11px;padding:0 6px;border-radius:999px;border:1px solid var(--line);color:var(--dim)}.tag.completed{color:var(--ok)}.tag.failed,.tag.stalled{color:var(--bad)}
p{margin:4px 0}.wait{color:var(--wait)}.last{color:var(--dim);font-size:12px}footer{color:var(--dim);font-size:12px;margin-top:4px}.none{color:var(--dim)}
.hosts{color:var(--dim);font-size:12px;margin-top:18px}.sign{max-width:32rem;margin:4rem auto}.sign a{color:inherit}`;

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // Nothing of an address leaves for another site. Not "no-referrer": under it a browser sends the page's own
  // form with `Origin: null`, and the sign-out below, which asks whose form it is, would refuse its own page.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  // No script runs on these pages, and nothing loads from anywhere else.
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
/** A whole document around a page's body. */
const doc = (title: string, body: string, refresh = false): string =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="30">' : ""}<title>${esc(title)}</title>${ICON}<style>${STYLE}</style>${body}`;
const html = (title: string, body: string, status = 200, more: [string, string][] = [], refresh = false): Response => {
  const headers = new Headers(HEADERS);
  for (const [k, v] of more) headers.append(k, v);
  return new Response(doc(title, body, refresh), { status, headers });
};

const MARK: Record<TerminalState, string> = {
  completed: "done",
  failed: "failed",
  canceled: "stopped",
  rejected: "not taken",
};

/** The board as a page. No script: the page reloads itself. */
export function render(b: Board, project: string | null): string {
  const ago = (t: number) => {
    const m = Math.round((b.at - t) / 60_000);
    return m < 1 ? "now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  };
  const projects = [...new Set(b.cards.map((t) => t.project).filter((p): p is string => !!p))].sort();
  const shown = b.cards.filter((t) => !project || t.project === project);
  const card = (
    t: Card,
    part = false,
  ): string => `<article class="${part ? "part " : ""}${t.stage} ${t.stalled ? "stalled" : esc(t.state)}">
<header><b>${esc(t.id)}</b>${isTerminal(t.state) ? ` <i class="tag ${esc(t.state)}">${esc(MARK[t.state])}</i>` : t.stalled ? ' <i class="tag stalled">not reporting</i>' : t.waits.length ? ` <i class="tag">waits for ${esc(tasks.listed(t.waits))}</i>` : ""}<span>${esc(ago(t.updated))}</span></header>
<p class="ask">${esc(t.ask.length > 180 ? `${t.ask.slice(0, 180)}…` : t.ask)}</p>
${t.waitingFor ? `<p class="wait">Waiting for <b>${esc(t.waitingFor)}</b>${t.gate ? ` to say whether this may run on ${esc(t.on ?? "their host")}` : t.approval ? " to say yes or no" : " to answer"}${t.question ? `: ${esc(t.question)}` : ""}</p>` : ""}
${t.last && t.stage !== "finished" ? `<p class="last">${esc(t.last)}</p>` : ""}${t.result ? `<p class="last">${esc(t.result)}</p>` : ""}
<footer>${[t.project && !project && !part ? esc(t.project) : "", `from ${esc(t.by)}`, t.on ? `on ${esc(t.on)}${t.whose ? ` (${esc(t.whose)})` : ""}` : "no host yet", t.usd ? `$${t.usd.toFixed(2)}` : "", t.unpriced ? `${t.unpriced.toLocaleString("en-US")} tokens not counted` : ""].filter(Boolean).join(" · ")}${t.thread ? ` · <a href="${esc(t.thread)}" rel="noreferrer">thread</a>` : ""}${t.link ? ` · <a href="${esc(t.link)}" rel="noreferrer">${/\/pull\/\d+/.test(t.link) ? "pull request" : "link"}</a>` : ""}</footer>
${t.parts.length ? `<div class="parts">${t.parts.map((p) => card(p, true)).join("")}</div>` : ""}</article>`;
  const col = (title: string, hint: string, stage: Stage) => {
    const ts = shown.filter((t) => t.stage === stage);
    return `<section><h2>${title} <small>${ts.length}</small></h2><p class="hint">${hint}</p>${ts.map((t) => card(t)).join("") || '<p class="none">Nothing.</p>'}</section>`;
  };
  return `<h1>Hypha pipeline</h1>
<div class="top"><span>Signed in as ${esc(b.viewer)}. Read-only: to answer, approve or stop, open the thread. Reloads every 30 seconds.</span><form method="post" action="/pipeline/out"><button>Sign out</button></form></div>
<nav><a href="/pipeline" class="${project ? "" : "on"}">All projects</a>${projects.map((p) => `<a href="/pipeline?project=${encodeURIComponent(p)}" class="${p === project ? "on" : ""}">${esc(p)}</a>`).join("")}</nav>
<main>${col("Needs a person", "Waiting for a yes or an answer.", "needs")}${col("Queued", "Opened, and no host has taken it yet.", "queued")}${col("Working", "A host holds it.", "working")}${col("Finished", "In the last seven days.", "finished")}</main>
<p class="hosts">Hosts: ${b.hosts.map((h) => `${esc(h.name)} (${esc(h.whose)}${h.release ? `, ${esc(h.release)}` : ""}${h.here ? (h.taking ? "" : ", not taking work") : ", away"})`).join(" · ") || "none"}</p>`;
}

// ---------- the routes ----------

const SESSION = "__Host-hy_s",
  STARTED = "__Host-hy_in",
  CALLBACK = "/pipeline/callback";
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
/** `<workspace>.<secret>`, as the cookie carries it. */
export function slackAuthorize(clientId: string, state: string, nonce: string, redirect: string): string {
  const to = new URL("https://slack.com/openid/connect/authorize");
  to.search = new URLSearchParams({
    response_type: "code",
    scope: "openid profile",
    client_id: clientId,
    state,
    nonce,
    redirect_uri: redirect,
  }).toString();
  return to.toString();
}

const OWN = /^([A-Z0-9]+)\.(hyw_[0-9a-f]{64})$/;

/** Who Slack says signed in. The hub's sign-in for MCP clients reads Slack's answer the same way (oauth.ts). */
export type Identify = (
  env: Env,
  code: string,
  redirect: string,
) => Promise<{ workspace: string; person: string; name?: string; nonce: unknown } | null>;

/** `/pipeline` and what signs a browser in to it. Null when the address is not one of these. */
export async function web(req: Request, env: Env, url: URL, identify: Identify): Promise<Response | null> {
  const p = url.pathname;
  if (p !== "/pipeline" && !p.startsWith("/pipeline/")) return null;
  const signInPage = (status: number, note = "") =>
    html(
      "Hypha pipeline",
      `<div class="sign"><h1>Hypha pipeline</h1>${note ? `<p>${esc(note)}</p>` : ""}<p>What Hypha is doing, for the work you may see. <a href="/pipeline/in">Sign in with Slack</a>.</p></div>`,
      status,
    );

  if (p === "/pipeline" && req.method === "GET") {
    const m = cookie(req, SESSION)?.match(OWN);
    const body = m ? await env.HUB.getByName(m[1]!).pipeline(m[1]!, m[2]!, url.searchParams.get("project")) : null;
    return body ? html("Hypha pipeline", body, 200, [], true) : signInPage(401);
  }

  if (p === "/pipeline/in" && req.method === "GET") {
    if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET)
      return html(
        "Sign-in is not set up yet",
        '<div class="sign"><h1>Sign-in is not set up yet</h1><p>This Hypha has no Slack sign-in configured.</p></div>',
        503,
      );
    // The state ties Slack's answer to the browser that started here; the nonce ties the identity to this request.
    const state = crypto.randomUUID(),
      nonce = crypto.randomUUID();
    return new Response(null, {
      status: 302,
      headers: new Headers([
        ["location", slackAuthorize(env.SLACK_CLIENT_ID, state, nonce, `${url.origin}${CALLBACK}`)],
        ["cache-control", "no-store"],
        set(STARTED, `${state}.${nonce}`, 600),
      ]),
    });
  }

  if (p === CALLBACK && req.method === "GET") {
    const [state, nonce] = (cookie(req, STARTED) ?? "").split("."),
      code = url.searchParams.get("code"),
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
        '<div class="sign"><h1>Hypha is not in that workspace</h1><p>You signed in with a Slack workspace where Hypha has not been used.</p></div>',
        403,
        [done],
      );
    return new Response(null, {
      status: 302,
      headers: new Headers([
        ["location", "/pipeline"],
        ["cache-control", "no-store"],
        done,
        set(SESSION, `${who.workspace}.${secret}`, SESSION_MS / 1000),
      ]),
    });
  }

  if (p === "/pipeline/out" && req.method === "POST") {
    // Only this page's own form signs a browser out.
    if (req.headers.get("origin") !== url.origin) return new Response("Not allowed", { status: 403 });
    const m = cookie(req, SESSION)?.match(OWN);
    if (m) await env.HUB.getByName(m[1]!).webSignOut(m[2]!);
    return new Response(null, { status: 303, headers: new Headers([["location", "/pipeline"], set(SESSION, "", 0)]) });
  }
  return new Response("Not found", { status: 404 });
}
