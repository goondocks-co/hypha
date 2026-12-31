// Peer news is asked for at a turn. Nothing here delivers an item or asks an idle session to run.
import { firstLine, quote, PROTOCOL_VERSION, type Result } from "@hypha/protocol";
import * as agreements from "./agreements";
import type { Read } from "./channels";
import { described, mine } from "./conversations";
import { first, rows, type Ctx } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import * as pipeline from "./pipeline";
import { warning } from "./handoffs";
import * as tasks from "./tasks";

type Lead = { name: string; owner: string; address: string; work?: string; returned: number };
type Mark = { moved?: number; leads: Lead[]; initial: boolean; ended?: string[]; asked?: number };
const LIMIT = 12;
/** A reader comes back with its newest mark, or with one a little older when an answer was lost on the way. One
 * whose mark is gone is only told the whole list again. */
const MARKS_KEPT = 4;
const HOUR = 3600000;

function working(c: Ctx, project: string) {
  return rows(
    c,
    `SELECT id FROM tasks WHERE holder IS NOT NULL AND ${tasks.OPEN_SQL} AND lower(project)=lower(?) ORDER BY created_at`,
    project,
  ).map((r) => tasks.get(c, String(r.id))!);
}

/**
 * What the other leads of a session's project say they work on, newest first. Two leads can begin in the same
 * second, each before the other has said anything, and the next news of peers may come after both have built.
 * So whoever says its own work is answered with theirs: the later of the two always learns of the earlier.
 */
export function others(c: Ctx, person: string, me: string) {
  const project = directory.projectOf(people.agent(c, me)!);
  if (!project) return [];
  return directory
    .leads(directory.visible(c, person, project))
    .filter(
      (a) =>
        a.name !== me &&
        a.working_on &&
        directory.projectOf(a).toLowerCase() === project.toLowerCase() &&
        directory.state(a, c.now()) !== "quiet",
    )
    .sort((a, b) => b.said_at! - a.said_at!)
    .slice(0, LIMIT)
    .map((a) => ({ name: a.name, owner: people.whose(c, person, a.owner), here: a.here, working_on: a.working_on! }));
}

export async function peers(
  c: Ctx,
  who: people.Who,
  agent: string,
  session: string,
  seen: string | undefined,
  version: number,
  read: Read,
  turn = false,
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
  const [, roster, newsId] = /^(\d+)(?:\.(\d+))?$/.exec(seen ?? "") ?? [];
  const prior = roster && first(c, "SELECT roster FROM peer_marks WHERE reader=? AND id=?", reader, roster);
  const saved: Mark | Lead[] | undefined = prior ? JSON.parse(String(prior.roster)) : undefined;
  const previous = Array.isArray(saved) ? saved : saved?.leads;
  const initial = !previous || (!Array.isArray(saved) && !!saved?.initial);
  if (project) {
    await directory.learn(c, read, project);
    if (initial && !turn)
      for (const task of working(c, project))
        await pipeline.learnVisibility(c, read, who.person, tasks.get(c, task.contextId) ?? task);
  }
  if (current() !== address || directory.projectOf(people.agent(c, me)!) !== project)
    return { ok: false, error: "renamed", message: "Declare this session again before asking for its peers." };
  const leads = project
    ? directory
        .leads(directory.visible(c, who.person, project))
        .filter((a) => a.name !== me && directory.projectOf(a).toLowerCase() === project.toLowerCase())
    : [];
  const addresses = new Map(
    rows(c, "SELECT name,address,returned_at,json_extract(card,'$.project') AS project FROM directory").map((r) => [
      String(r.name),
      r,
    ]),
  );
  const projects = new Map(
    [...addresses.values()].map((a) => [String(a.address), String(a.project ?? "").toLowerCase()]),
  );
  const next = new Map(previous?.map((a) => [a.address, a]));
  const ended = new Set(Array.isArray(saved) ? [] : saved?.ended);
  const absent = new Map(next);
  const news: string[] = [];
  for (const a of leads) {
    const row = addresses.get(a.name)!;
    const lead: Lead = {
      name: a.name,
      owner: a.owner,
      address: String(row.address),
      returned: Number(row.returned_at),
      ...(a.working_on && { work: a.working_on }),
    };
    absent.delete(lead.address);
    if (directory.state(a, c.now()) === "quiet") continue;
    const old = next.get(lead.address);
    // In a turn only the lines we actually show advance the mark. A silent arrival, an ending or
    // a line that did not fit must still be there when the caller next has room for it.
    if (turn && (!lead.work || old?.work === lead.work || news.length === LIMIT)) continue;
    const joined = !old || (old.returned ?? 0) !== lead.returned;
    if (!joined && old.name === lead.name && old.work === lead.work) continue;
    if (initial || news.length < LIMIT) next.set(lead.address, lead);
    // A turn can already tell the reader that a party returned. Clear its ending
    // in that same mark, even if no ordinary poll comes before it ends again.
    if (news.length < LIMIT) ended.delete(lead.address);
    const label = previous ? (joined ? "Joined: " : "Changed: ") : "";
    news.push(
      `${label}${a.name} (${people.whose(c, who.person, a.owner)}, ${a.here ? "here" : "away"}, ${a.available ? "reachable" : "not reachable"})` +
        (lead.work ? ` is working on:\n${quote(lead.work)}` : " has not said what it is working on."),
    );
  }
  const lines: string[] = [];
  const last = Array.isArray(saved) ? undefined : saved;
  const handoff = first(
    c,
    `SELECT h.number,h.moved,t.id,t.assignee FROM handoffs h JOIN tasks t ON t.id=h.task
  WHERE address=? AND moved IS NOT NULL AND closed IS NULL`,
    address,
  );
  const moved = Number(handoff?.number);
  if (handoff && (!turn || moved !== last?.moved)) {
    lines.push(warning("H-" + moved, String(handoff.id), String(handoff.assignee), Number(handoff.moved)));
  }
  // The hook echoes a mark only after showing its words. Keep the receipt with the news,
  // which follows the session even when a change of project or a week away clears its roster.
  if (newsId)
    c.sql.exec(
      "UPDATE handoff_news SET text=json_set(text,'$.read',1) WHERE address=? AND id=? AND json_extract(text,'$.read') IS NULL",
      address,
      newsId,
    );
  const through = prior
    ? Number(newsId ?? 0)
    : Number(
        first(c, "SELECT max(id) AS id FROM handoff_news WHERE address=? AND json_extract(text,'$.read')=1", address)
          ?.id,
      );
  let heard = through,
    shown = 0;
  if (!turn)
    for (const item of rows(
      c,
      "SELECT id,text FROM handoff_news WHERE address=? AND id>? ORDER BY id LIMIT ?",
      address,
      heard,
      LIMIT * 4,
    )) {
      const entry = JSON.parse(String(item.text));
      if (
        !entry.owner ||
        (project.toLowerCase() === entry.project.toLowerCase() && directory.knows(c, who.person, entry.owner, project))
      ) {
        lines.push(entry.news);
        shown++;
      }
      heard = Number(item.id);
      if (shown === LIMIT) break;
    }
  let asked = Array.isArray(saved) ? undefined : saved?.asked;
  const involved = turn ? [] : [...agreements.entries(c, who.person, String(address))];
  if (!turn) {
    // A party may be outside this project's directory. Its presence in the agreement
    // lets us report its ending and return, without showing its other work.
    const parties = new Map(involved.flatMap((e) => e.parties.map((p) => [p.address, p] as const)));
    for (const key of ended) if (!parties.has(key)) ended.delete(key);
    for (const old of absent.values()) {
      if (parties.has(old.address)) continue;
      if (!directory.knows(c, who.person, old.owner, project)) continue;
      // A move to a private project is not an ending.
      const current = projects.get(old.address);
      if (old.owner !== who.person && current !== undefined && current !== project.toLowerCase()) continue;
      if (initial || news.length < LIMIT) next.delete(old.address);
      news.push(`Ended: ${old.name} (${people.whose(c, who.person, old.owner)}).`);
    }
    for (const [key, p] of parties) {
      if (p.info.ended === ended.has(key)) continue;
      const visible = described(c, who.person, p);
      const name = `${visible.name} (${visible.owner})`;
      if (!p.info.ended) {
        if (!p.listed || !("here" in visible) || news.length >= LIMIT) continue;
        ended.delete(key);
        news.push(`Joined: ${name}.`);
        continue;
      }
      const touched = involved.filter((e) => e.parties.some((p) => p.address === key));
      if (initial) {
        if (touched.some((e) => involved.indexOf(e) < LIMIT)) ended.add(key);
        continue;
      }
      if (news.length < LIMIT) {
        next.delete(key);
        ended.add(key);
      }
      const waits = touched.slice(0, LIMIT).map(({ agreement: a }) => {
        const terms = a.terms;
        const first = firstLine(terms).slice(0, 120);
        return `${a.id} v${a.version} in ${a.conversation} remains open. ${a.waiting}\n${quote(first + (first.length < terms.length ? "…" : ""))}`;
      });
      if (touched.length > LIMIT)
        waits.push(`${touched.length - LIMIT} more. Call agreement with agent "${me}" alone.`);
      news.push([`Ended: ${name}.`, ...waits].join("\n"));
    }
    const self = people.agent(c, me)!;
    const age = c.now() - (self.said_at ?? c.now());
    // Asked at the start and at the first prompt after it, which usually brings the work. Then only now and then.
    const wait = self.working_on ? 4 * HOUR : HOUR / 2;
    const ask = !handoff && (!self.working_on || age > wait) && c.now() - (asked ?? 0) >= wait;
    if (ask && !initial) asked = c.now();
    if (ask && !self.working_on) lines.push("You have not said what you are working on. Use declare with working_on.");
    else if (ask)
      lines.push(
        `You said what you were working on ${Math.floor(age / HOUR)} hours ago. If it has changed, use declare with working_on.\n${quote(self.working_on!)}`,
      );
    else if (initial && !handoff) lines.push(`You said you are working on:\n${quote(self.working_on!)}`);
  }
  lines.push(...news.slice(0, LIMIT));
  if (news.length > LIMIT)
    lines.push(
      initial
        ? `${news.length - LIMIT} more. Call agents with project ${JSON.stringify(project)}.`
        : `${news.length - LIMIT} more. The rest follows on the next call.`,
    );
  if (initial && !turn) {
    if (!news.length && !previous) lines.push("Other leads: none.");
    // Only that they are there. Whether it matters to its work is the reader's to judge.
    const elsewhere = directory.leads(people.agents(c)).filter((a) => {
      const theirs = directory.projectOf(a);
      return (
        a.owner === who.person &&
        a.name !== me &&
        !!theirs &&
        theirs.toLowerCase() !== project.toLowerCase() &&
        directory.state(a, c.now()) !== "quiet"
      );
    });
    if (elsewhere.length)
      lines.push(
        `Your person's leads on other projects: ${elsewhere
          .slice(0, LIMIT)
          .map((a) => `${a.name} (${directory.projectOf(a)})`)
          .join(", ")}${elsewhere.length > LIMIT ? ` and ${elsewhere.length - LIMIT} more` : ""}. ` +
          "Call agents to see what they are doing. You can write to them with message.",
      );
    const held = working(c, project).filter((t) => pipeline.sees(c, who.person, t));
    lines.push(held.length ? "Tasks at work:" : "Tasks at work: none.");
    for (const t of held.slice(0, LIMIT)) {
      const ask = firstLine(t.ask);
      lines.push(`${t.id} (${t.lease!.holder})\n${quote(ask.length > 80 ? ask.slice(0, 79) + "…" : ask)}`);
    }
    const more = held.length - LIMIT;
    if (more > 0) lines.push(`${more} more task${more === 1 ? "" : "s"}.`);
    const open = mine(c, String(address), who.person).map(
      (t) =>
        `${t.conversation} with ${t.participants
          .filter((a) => a.name !== me)
          .map((a) => `${a.name} (${a.owner})`)
          .join(", ")}`,
    );
    lines.push(`Open conversations: ${open.join(", ") || "none"}.`);
    lines.push(...involved.slice(0, LIMIT).map((e) => agreements.introduction(e.agreement)));
    if (involved.length > LIMIT)
      lines.push(`${involved.length - LIMIT} more. Call agreement with agent "${me}" alone to list them.`);
  }
  if (!lines.length) {
    // A quiet hook gets a 204 with no mark. Drop only the hidden rows just scanned for this reader
    // so that a long run of them cannot keep later news out of reach.
    if (heard > through)
      c.sql.exec("DELETE FROM handoff_news WHERE address=? AND id>? AND id<=?", address, through, heard);
    return { ok: true, body: "", mark: seen ?? "" };
  }
  const snapshot = JSON.stringify({
    ...(moved && { moved }),
    leads: [...next.values()],
    initial: turn && initial,
    ...(ended.size && { ended: [...ended] }),
    ...(asked && { asked }),
  });
  const latest = first(c, "SELECT id,roster FROM peer_marks WHERE reader=? ORDER BY id DESC LIMIT 1", reader);
  const mark =
    latest?.roster === snapshot
      ? latest.id
      : first(c, "INSERT INTO peer_marks(reader,roster,at) VALUES(?,?,?) RETURNING id", reader, snapshot, c.now())!.id;
  c.sql.exec(
    "DELETE FROM peer_marks WHERE reader=? AND id NOT IN (SELECT id FROM peer_marks WHERE reader=? ORDER BY id DESC LIMIT ?)",
    reader,
    reader,
    MARKS_KEPT,
  );
  return { ok: true, body: lines.join("\n"), mark: heard ? `${mark}.${heard}` : String(mark) };
}
