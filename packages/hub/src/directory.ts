// Read Slack once per channel before deciding what a person can see. After a wait use today's cards and
// attachments again, so a new listing cannot slip through a check on yesterday's.
import * as channels from "./channels";
import { first, rows, type Ctx } from "./db";
import { type Agent, agent, agents, QUIET_MS } from "./people";

export const address = (c: Ctx, name: string) =>
  first(c, "SELECT address FROM directory WHERE name = ?", name)?.address as string | undefined;

export const projectOf = (a?: Agent) => (typeof a?.card.project === "string" ? a.card.project : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
/** All that an agent says it works in. */
export const projectsOf = (a: Agent) => [projectOf(a), ...list(a.card.projects)].filter(Boolean);
const matches = (a: Agent, project: string) => projectsOf(a).some((p) => p.toLowerCase() === project.toLowerCase());

function attached(c: Ctx) {
  return rows(c, "SELECT channel, project FROM channel_projects ORDER BY at, rowid").map((r) => ({
    channel: r.channel as string,
    project: String(r.project).toLowerCase(),
  }));
}

/** Slack is asked about this many channels at once, and waited for no longer than this in all. */
const AT_ONCE = 6;
const LEARN_MS = 5_000;
/** When each channel was last asked about, in this object's life. Those that never answer must not keep the rest waiting. */
const tried = new WeakMap<Ctx, Map<string, number>>();

/** Learn who is in the channels that matter. One that Slack has not answered for by then stays unconfirmed, which
 * hides what is shared through it: a slow Slack must not hold up a person's own list or page. */
export async function learn(c: Ctx, read?: channels.Read, project?: string, ms = LEARN_MS) {
  if (!read) return;
  const needed = attached(c).filter((a) => !project || a.project === project.toLowerCase());
  await learnChannels(c, read, [...new Set(needed.map((a) => a.channel))], ms);
}

export async function learnChannels(
  c: Ctx,
  read: channels.Read,
  wanted: string[],
  ms = LEARN_MS,
  limit = wanted.length,
) {
  const turns = tried.get(c) ?? new Map<string, number>();
  tried.set(c, turns);
  const waiting = wanted.sort((a, b) => (turns.get(a) ?? 0) - (turns.get(b) ?? 0)).slice(0, limit);
  let turn = Math.max(0, ...turns.values());
  const jobs = waiting.map((channel) => () => {
    turns.set(channel, ++turn);
    return channels.learnMembers(c, read, channel);
  });
  await inOrder(jobs, ms);
}

/** Ask Slack these things in this order, a few at once, and begin none once the time is up. */
export async function inOrder(jobs: (() => Promise<unknown>)[], ms: number) {
  const left = [...jobs];
  let late = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  const reading = Array.from({ length: Math.min(AT_ONCE, left.length) }, async () => {
    while (!late && left.length) await left.shift()!();
  });
  const end = new Promise<void>((done) => {
    timer = setTimeout(done, ms);
  });
  await Promise.race([Promise.all(reading), end]);
  late = true;
  clearTimeout(timer);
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
    if (a.kind === "standing") return []; // it answers its owner, about all there is on their machine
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
    const hidden = [projectOf(a), ...list(card.projects), ...list(card.cannotPush), ...list(card.forOthers)].filter(
      (p) => p && !known(p),
    );
    for (const key of ["projects", "cannotPush", "forOthers"])
      if (key in card) card[key] = list(card[key]).filter(known);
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

/**
 * The agent that answers for a machine, under a name of its own that the host says in its card. It is of a kind of its
 * own, so that a hub that does not keep it to its owner refuses to list it, and it never speaks there.
 */
export const answers = (c: Ctx, host: Agent): Agent | undefined => {
  const a = host.kind === "host" && typeof host.card.agent === "string" ? agent(c, host.card.agent) : undefined;
  return a?.kind === "standing" && a.owner === host.owner ? a : undefined;
};

/** Does its person let their agents use their browser there? */
export const browser = (a: Agent) => list(a.card.capabilities).includes("browser");

export const state = (a: Agent, at: number) => (a.here ? "here" : at - a.seenAt >= QUIET_MS ? "quiet" : "away");
