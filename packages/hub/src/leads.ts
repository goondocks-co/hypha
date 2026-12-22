// The Leads page starts with the same directory as peer news. A conversation can be private even
// when the viewer can see both agents, and the channel for a project can change after it was opened.
import { esc } from "@hypha/ui";
import { access } from "./conversations";
import { rows, type Ctx } from "./db";
import * as directory from "./directory";
import * as people from "./people";

export const states = { here: "Here", away: "Away", quiet: "Away 24h+" };
export interface Lead {
  name: string;
  whose: string;
  workers: number;
  project: string;
  state: keyof typeof states;
  heard: number;
  work: string | null;
  said: number | null;
  talking: { names: string[]; thread: string | null }[];
}

export function roster(
  c: Ctx,
  viewer: string,
  agents: people.Agent[],
  thread: (channel: string, ts: string) => string,
): Lead[] {
  const workers = new Map<string, number>();
  for (const a of agents)
    if (a.kind === "worker" && typeof a.card.lead === "string") {
      const lead = a.card.lead.toLowerCase();
      workers.set(lead, (workers.get(lead) ?? 0) + 1);
    }
  const leads = directory.leads(agents).map((a): Lead => ({
    name: a.name,
    whose: people.whose(c, viewer, a.owner),
    project: directory.projectOf(a),
    state: directory.state(a, c.now()),
    heard: a.seenAt,
    work: a.working_on ?? null,
    said: a.said_at ?? null,
    workers: workers.get(a.name) ?? 0,
    talking: [],
  }));
  const listed = new Map(leads.map((a) => [a.name, a]));
  const groups = new Map<string, { owner: string; mine: boolean; channel: string; ts: string; members: Lead[] }>();
  // Join by the session address. A name may already have been given to someone else.
  for (const r of rows(
    c,
    `SELECT p.conversation, p.owner, d.name, t.channel, t.thread_ts
      FROM participants p JOIN conversations c ON c.id=p.conversation AND c.closing=0
      LEFT JOIN directory d ON d.address=p.address LEFT JOIN slack_threads t ON t.context_id=c.id
      ORDER BY c.last_at DESC,p.member`,
  )) {
    const id = String(r.conversation);
    let group = groups.get(id);
    if (!group) {
      group = {
        owner: String(r.owner),
        mine: false,
        channel: String(r.channel ?? ""),
        ts: String(r.thread_ts ?? ""),
        members: [],
      };
      groups.set(id, group);
    }
    if (r.owner === viewer) group.mine = true;
    const lead = listed.get(String(r.name));
    if (lead && r.name) group.members.push(lead);
  }
  for (const g of groups.values()) {
    if (g.members.length < 2) continue;
    const audience = access(c, viewer, g.channel, g.mine, g.owner);
    if (!audience.visible) continue;
    const link = g.ts && audience.link ? thread(g.channel, g.ts) : null;
    for (const lead of g.members)
      lead.talking.push({ names: g.members.filter((a) => a !== lead).map((a) => a.name), thread: link });
  }
  return leads;
}

export function table(
  list: Lead[],
  age: (at: number) => string,
  work: (name: string) => string,
  count: (name: string) => number,
  tag: (label: string, color: string) => string,
) {
  const entries = list.map((a) => {
    const n = count(a.name);
    const agreements = n
      ? `<small><a href="/pipeline?view=agreements&amp;lead=${encodeURIComponent(a.name)}">${n} open agreement${n === 1 ? "" : "s"}</a></small>`
      : "";
    const workers = a.workers ? ` <span class="count">${a.workers} worker${a.workers === 1 ? "" : "s"}</span>` : "";
    const state = tag(a.state === "here" ? "Here" : "Away", a.state === "here" ? "ok" : "warn");
    const activity = a.work
      ? `${esc(a.work)}<small>${age(a.said!)}</small>`
      : '<small class="unsaid">Has not said</small>';
    const talking = a.talking
      .map((t) => {
        const names = esc(t.names.join(", "));
        return t.thread ? `<a href="${esc(t.thread)}" rel="noreferrer">${names}</a>` : names;
      })
      .join("<br>");
    return `<div class="entry"><div><strong>${esc(a.name)}</strong>${workers}<small>${esc(a.whose === "yours" ? "Yours" : a.whose)}</small>${agreements}</div>
<div>${state}${a.state === "here" ? "" : `<small>Last seen ${age(a.heard)}</small>`}</div>
<div data-label="Project">${esc(a.project || "—")}</div><div data-label="Working on">${activity}</div>
<div data-label="Tasks">${work(a.name) || "—"}</div><div data-label="Talking with">${talking || "—"}</div></div>`;
  });
  return `<div class="card log leads"><div class="entry cap"><div>Lead / Owner</div><div>State</div><div>Project</div><div>Working on</div><div>Tasks</div><div>Talking with</div></div>${entries.join("")}</div>`;
}
