// Read Slack once per channel before deciding what a person can see. After a wait use today's cards and
// attachments again, so a new listing cannot slip through a check on yesterday's.
import * as channels from "./channels";
import { first, rows, type Ctx } from "./db";
import { type Agent, agent, agents, QUIET_MS } from "./people";

export const address = (c: Ctx, name: string) =>
  first(c, "SELECT address FROM directory WHERE name = ?", name)?.address as string | undefined;

export const projectOf = (a?: Agent) => (typeof a?.card.project === "string" ? a.card.project : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
const matches = (a: Agent, project: string) =>
  [projectOf(a), ...list(a.card.projects)].some((p) => p.toLowerCase() === project.toLowerCase());

function attached(c: Ctx) {
  return rows(c, "SELECT channel, project FROM channel_projects ORDER BY at, rowid").map((r) => ({
    channel: r.channel as string,
    project: String(r.project).toLowerCase(),
  }));
}

export async function learn(c: Ctx, read?: channels.Read, project?: string) {
  if (!read) return;
  const needed = attached(c).filter((a) => !project || a.project === project.toLowerCase());
  for (const channel of new Set(needed.map((a) => a.channel))) await channels.learnMembers(c, read, channel);
}

export async function learnFor(c: Ctx, read: channels.Read | undefined, person: string, name: string) {
  const a = agent(c, name);
  if (a && a.owner !== person && projectOf(a)) await learn(c, read, projectOf(a));
}

export function shared(c: Ctx, project: string, owners: string[]) {
  return attached(c).find(
    (a) => a.project === project.toLowerCase() && owners.every((o) => channels.inChannel(c, a.channel, o)),
  )?.channel;
}

/** The viewer and the owner must be together in one channel. Two separate attachments do not count. */
export function knows(c: Ctx, person: string, owner: string, project: string) {
  return person === owner || !!shared(c, project, [person, owner]);
}

/** The same view for a directory, peer news and the choice of whom to write to. Filter by project last,
 * so even asking about one particular project cannot give away a hidden one on a host. */
export function visible(c: Ctx, person: string, project?: string, name?: string) {
  const seen = new Map<string, boolean>();
  function show(a: Agent): Agent[] {
    if (a.owner === person) return [a];
    const known = (p: string) => {
      const key = JSON.stringify([a.owner, p.toLowerCase()]);
      if (!seen.has(key)) seen.set(key, knows(c, person, a.owner, p));
      return seen.get(key)!;
    };
    const live = known(projectOf(a));
    const card = { ...a.card };
    if (a.kind === "session" || a.kind === "worker") {
      if (!live) return [];
      // Hooks include the machine's name in this line. The harness has a field of its own.
      delete card.description;
      if (a.kind === "worker" && typeof card.lead === "string") {
        const parent = agent(c, card.lead.toLowerCase());
        if (!parent || parent.owner !== a.owner || !known(projectOf(parent))) delete card.lead;
      }
    }
    const hidden = [projectOf(a), ...list(card.projects), ...list(card.cannotPush)].filter((p) => p && !known(p));
    for (const key of ["projects", "cannotPush"]) if (key in card) card[key] = list(card[key]).filter(known);
    const result = { ...a, card };
    if (!live) {
      delete card.project;
      delete result.working_on;
      delete result.said_at;
    }
    if (typeof card.description === "string") {
      let description = card.description;
      for (const p of hidden.sort((a, b) => b.length - a.length))
        description = description.replace(new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[private]");
      card.description = description;
    }
    return [result];
  }
  const one = name === undefined ? undefined : agent(c, name);
  return (name === undefined ? agents(c) : one ? [one] : [])
    .flatMap(show)
    .filter((a) => !project || matches(a, project));
}
/** The page and the hooks agree on who is leading, and who to show first. */
export function leads(list: Agent[]) {
  return list
    .filter((a) => a.kind === "session" && !(a.card.ended === true && !a.available))
    .sort((a, b) => Number(b.here) - Number(a.here) || b.seenAt - a.seenAt || a.name.localeCompare(b.name));
}

export const state = (a: Agent, at: number) => (a.here ? "here" : at - a.seenAt >= QUIET_MS ? "quiet" : "away");
