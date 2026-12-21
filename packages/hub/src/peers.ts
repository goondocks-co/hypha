// Peer news is asked for at a turn. Nothing here delivers an item or asks an idle session to run.
import { PROTOCOL_VERSION, type Result } from "@hypha/protocol";
import type { Read } from "./channels";
import { mine } from "./conversations";
import { first, rows, type Ctx } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import * as pipeline from "./pipeline";
import * as tasks from "./tasks";

type Lead = { name: string; owner: string; address: string; work?: string };
const LIMIT = 12;

function working(c: Ctx, project: string) {
  return rows(
    c,
    `SELECT id FROM tasks WHERE holder IS NOT NULL AND ${tasks.OPEN_SQL} AND lower(project)=lower(?) ORDER BY created_at`,
    project,
  ).map((r) => tasks.get(c, String(r.id))!);
}

export async function peers(
  c: Ctx,
  who: people.Who,
  agent: string,
  session: string,
  seen: string | undefined,
  version: number,
  read: Read,
): Promise<Result<{ body: string; mark: string }>> {
  if (version < PROTOCOL_VERSION)
    return {
      ok: false,
      error: "old_protocol",
      message: `This hub speaks protocol ${PROTOCOL_VERSION}; the caller speaks ${version}. Update it.`,
    };
  const me = agent.toLowerCase();
  const current = () =>
    first(
      c,
      "SELECT address FROM directory WHERE name=? AND owner=? AND session=? AND kind='session'",
      me,
      who.person,
      session,
    )?.address;
  if (!who.taskId && session && people.elsewhere(c, who.person, me, session))
    return { ok: false, error: "renamed", message: "Declare this session again before asking for its peers." };
  const address = current();
  if (who.taskId || !address) return { ok: false, error: "not_yours", message: "Ask under your own session's name." };
  const project = directory.projectOf(people.agent(c, me)!);
  const reader = JSON.stringify([address, project.toLowerCase()]);
  const prior = seen && first(c, "SELECT roster FROM peer_marks WHERE reader=? AND id=?", reader, seen);
  const previous: Lead[] | undefined = prior ? JSON.parse(String(prior.roster)) : undefined;
  if (project) {
    await directory.learn(c, read, project);
    if (!previous)
      for (const task of working(c, project))
        await pipeline.learnVisibility(c, read, who.person, tasks.get(c, task.contextId) ?? task);
  }
  if (current() !== address || directory.projectOf(people.agent(c, me)!) !== project)
    return { ok: false, error: "renamed", message: "Declare this session again before asking for its peers." };
  const leads = project
    ? directory
        .visible(c, who.person, project)
        .filter(
          (a) =>
            a.name !== me &&
            a.kind === "session" &&
            directory.projectOf(a).toLowerCase() === project.toLowerCase() &&
            !(a.card.ended === true && !a.available),
        )
    : [];
  // Keep exactly what mattered at the mark, including leads beyond the twelve we named. Two polls can
  // cross, and the caller can ask again with the same mark if the first answer never reached it.
  const addresses = new Map(
    rows(c, "SELECT name,address FROM directory").map((r) => [String(r.name), String(r.address)]),
  );
  const roster: Lead[] = leads.map((a) => ({
    name: a.name,
    owner: a.owner,
    address: addresses.get(a.name)!,
    ...(a.working_on && { work: a.working_on }),
  }));
  const news: string[] = [];
  const before = new Map(previous?.map((p) => [p.address, p]));
  for (const [i, a] of leads.entries()) {
    const old = before.get(roster[i]!.address);
    before.delete(roster[i]!.address);
    if (old && old.name === a.name && old.work === a.working_on) continue;
    const label = previous ? (old ? "Changed: " : "Joined: ") : "";
    news.push(
      `${label}${a.name} (${a.owner}, ${a.here ? "here" : "away"}, ${a.available ? "reachable" : "not reachable"})` +
        (a.working_on ? ` is working on:\n> ${a.working_on}` : " has not said what it is working on."),
    );
  }
  const shared = before.size && directory.shared(c, project, [who.person]);
  for (const old of before.values()) {
    // An outage or a change of membership must not report anything about someone we can no longer see.
    if (old.owner !== who.person && !shared) {
      roster.push(old);
      continue;
    }
    news.push(`Ended: ${old.name} (${old.owner}).`);
  }
  if (previous && !news.length) return { ok: true, body: "", mark: seen! };
  const lines = news.slice(0, LIMIT);
  if (news.length > LIMIT)
    lines.push(`${news.length - LIMIT} more. Call agents with project ${JSON.stringify(project)}.`);
  if (!previous) {
    const work = people.agent(c, me)!.working_on;
    lines.unshift(
      work
        ? `You said you are working on:\n> ${work}`
        : "You have not said what you are working on. Use declare with working_on.",
    );
    if (!news.length) lines.push("Other leads: none.");
    const held = working(c, project)
      .filter((t) => pipeline.sees(c, who.person, t))
      .map((t) => `${t.id} (${t.lease!.holder})`);
    const open = mine(c, String(address)).map(
      (t) =>
        `${t.conversation} with ${t.participants
          .filter((a) => a.name !== me)
          .map((a) => a.name)
          .join(", ")}`,
    );
    lines.push(`Tasks at work: ${held.join(", ") || "none"}.`, `Open conversations: ${open.join(", ") || "none"}.`);
  }
  const snapshot = JSON.stringify(roster);
  const latest = first(c, "SELECT id,roster FROM peer_marks WHERE reader=? ORDER BY id DESC LIMIT 1", reader);
  const mark =
    latest?.roster === snapshot
      ? latest.id
      : first(c, "INSERT INTO peer_marks(reader,roster,at) VALUES(?,?,?) RETURNING id", reader, snapshot, c.now())!.id;
  return { ok: true, body: lines.join("\n"), mark: String(mark) };
}
