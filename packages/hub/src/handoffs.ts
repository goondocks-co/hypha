// A handoff records a change of responsibility. The work itself lives on an ordinary personal task.
import { richText, escape, type Line } from "./slack-text";
import { branchOf, quote, isTerminal, PROJECT, type ToolArgs, type Result, type Task } from "@hypha/protocol";
import * as agreements from "./agreements";
import * as conversations from "./conversations";
import { first, rows, type Ctx, type Row } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import * as routing from "./routing";
import * as tasks from "./tasks";

const TEN_MINUTES = 10 * 60_000;
const CHECKPOINT_GRACE = 24 * 60 * 60_000;
type Answer = ToolArgs<"handoff">;
const request =
  "Your own person (verified by Slack) typed /hypha away and asks for a checkpoint. Commit unfinished work on a branch of your own and push that branch, even if you were told earlier to leave the work uncommitted. Never push to main for this. If the project forbids pushing, follow that rule and say why you cannot go. Use the handoff tool to say what can go and what stays here, or why you cannot go. Include your workers. Nothing moves until your person chooses a host and it takes the work.";

function details(c: Ctx, r: Row) {
  const address = String(r.address),
    owner = String(r.owner),
    number = Number(r.number);
  const current = first(c, "SELECT name FROM directory WHERE address=?", address);
  const lead = current ? people.agent(c, String(current.name)) : undefined;
  return {
    id: "H-" + number,
    number,
    card: String(r.card),
    address,
    owner,
    project: String(r.project),
    // What was handed over keeps its own line. The lead's present one ends with it, or turns to other work.
    work: (r.moved ? undefined : lead?.working_on) ?? (r.work as string | null),
    name: lead?.name ?? String(r.name),
    lead,
    ended: !lead || lead.kind !== "session" || (!lead.available && lead.card.ended === true),
    asked: Number(r.asked),
    prepared: Number(r.prepared),
    revision: Number(r.revision),
    answer: r.answer ? (JSON.parse(String(r.answer)) as Answer) : undefined,
    task: r.task ? tasks.get(c, String(r.task)) : undefined,
    moved: Number(r.moved),
    finishing: !!r.finishing,
    host: r.host as string | null,
    notice: String(r.notice ?? ""),
  };
}
type Handoff = ReturnType<typeof details>;
const active = (c: Ctx, address: string) =>
  first(c, "SELECT * FROM handoffs WHERE address=? AND closed IS NULL", address);
function byId(c: Ctx, owner: string, id: string) {
  if (!/^H-[1-9]\d*$/.test(id)) return;
  const row = first(c, "SELECT * FROM handoffs WHERE number=? AND owner=? AND closed IS NULL", id.slice(2), owner);
  return row && details(c, row);
}
function notify(c: Ctx, h: Handoff, name: string, address: string, text: string, takeover = false) {
  const body = { from: "Hypha", handoff: h.id, text, ...(takeover && { takeover }) };
  tasks.deliver(c, name, "message", null, body, { address, conversation: h.id });
}
function close(
  c: Ctx,
  h: Handoff,
  notice: string | null = null,
  reason = "The previous session ended and its checkpoint expired.",
  by: `person:${string}` | "hub" = "hub",
) {
  c.sql.exec("UPDATE handoffs SET closed=?,notice=? WHERE number=?", c.now(), notice, h.number);
  if (h.moved) settle(c, h, "handoff_closed", by);
  else if (h.task && !isTerminal(h.task.state)) tasks.stop(c, h.task.id, "hub", reason);
  c.sql.exec("UPDATE inbox SET acked=1 WHERE agent=? AND conversation=?", h.address, h.id);
  // Whatever it was told before is gone from its inbox, and it may not have read it.
  if (h.moved)
    notify(
      c,
      h,
      h.name,
      h.address,
      `${h.id} is closed. Your work moved to ${h.task!.id}, which has ended (${h.task!.state}), and was not given back to you. Do not continue it, and do not answer for its agreements. Ask your person if you think it should go on.`,
    );
  tasks.refreshHandoff(c, h.card);
}

// The host keeps the branches of the moved work, and of all opened under it, until it hears that the handoff is
// over. So these tasks stay here as long from now as any other does from its end, however long ago they ended.
function settle(c: Ctx, h: Handoff, how: "handed_back" | "handoff_closed", by: `person:${string}` | "hub") {
  c.sql.exec("UPDATE tasks SET updated_at=?, handoff='over' WHERE context_id=?", c.now(), h.task!.contextId);
  tasks.record(c, h.task!, how, by, { handoff: h.id });
}

// An absent session can still be working. Only an explicit end or the loss of its address counts here. A request
// that brought nothing to move is over after a day.
// The sweep also retires a result once the workspace would normally forget the task.
export function expire(c: Ctx, owner: string | null, cutoff = 0, limit = -1) {
  const expired = rows(
    c,
    `SELECT h.* FROM handoffs h LEFT JOIN directory d ON d.address=h.address
    LEFT JOIN tasks t ON t.id=h.task WHERE h.closed IS NULL AND (? IS NULL OR h.owner=?) AND (
      (h.moved IS NULL AND (d.name IS NULL OR d.kind!='session' OR (d.available=0 AND json_extract(d.card,'$.ended')=1))
        AND (json_extract(h.answer,'$.can_go') IS NOT 1 OR h.prepared < ?))
      OR (h.moved IS NULL AND json_extract(h.answer,'$.can_go') IS NOT 1 AND MAX(h.asked, COALESCE(h.prepared, 0)) < ?)
      OR (h.moved IS NOT NULL AND t.result IS NOT NULL AND t.updated_at < ?)) LIMIT ?`,
    owner,
    owner,
    c.now() - CHECKPOINT_GRACE,
    c.now() - CHECKPOINT_GRACE,
    cutoff,
    limit,
  );
  for (const row of expired) close(c, details(c, row));
  return expired.length === limit;
}

// Hooks and tools both list agents. Only a change that can show on the card needs a new post.
export function presence(c: Ctx, before: people.Agent | undefined, after: people.Agent) {
  const source = (a?: people.Agent) =>
    a?.kind === "session"
      ? JSON.stringify([a.here, a.available, a.card.ended, a.working_on, directory.projectOf(a)])
      : "";
  if (source(before) !== source(after)) {
    if (after.card.ended && !after.available) expire(c, after.owner);
    const row = active(c, directory.address(c, after.name)!);
    // A session can change projects and change back before anyone presses Move.
    if (row && !changedProject(c, details(c, row))) tasks.refreshHandoff(c, String(row.card));
  }
  const offers = (a?: people.Agent) => {
    if (a?.kind !== "host" || !a.here || !a.available || !Array.isArray(a.card.projects)) return "";
    const projects = [...new Set(a.card.projects.map((p) => String(p).toLowerCase()))].sort();
    return projects.length ? JSON.stringify([a.card.checkpoint === true, projects]) : "";
  };
  if (offers(before) === offers(after)) return;
  for (const r of rows(
    c,
    `SELECT DISTINCT card FROM handoffs WHERE owner=? AND closed IS NULL
    AND moved IS NULL AND json_extract(answer,'$.can_go')=1`,
    after.owner,
  ))
    tasks.refreshHandoff(c, String(r.card));
}

export function warning(id: string, task: string, host: string, at: number) {
  return `This work moved to ${task} on ${host} at ${new Date(at).toISOString()}. Your files here are as you left them. Do not go on with it. Send anything you did after the checkpoint with message (task_id "${task}", to "${host}"). If ${task} has ended by then, keep it and tell your person. Your person can take it back with /hypha back ${id}.`;
}

/** The sessions a person can ask to prepare, and for each where it could go: a machine other than its own first. */
export function movable(c: Ctx, owner: string) {
  return directory.leads(people.agents(c)).flatMap((lead) => {
    const address = directory.address(c, lead.name),
      project = directory.projectOf(lead);
    if (lead.owner !== owner || !lead.here || !lead.available || !address) return [];
    if (active(c, address)?.moved) return [];
    const here = String(lead.card.description ?? "").toLowerCase();
    const hosts = able(c, owner, project)
      .filter((a) => a.card.checkpoint === true)
      .map((a) => ({ name: a.name, same: here.endsWith(` on ${a.name}`) }))
      .sort((a, b) => Number(a.same) - Number(b.same));
    return [{ lead, address, project, hosts }];
  });
}

/** Ask sessions for a checkpoint: every one here, those in one project, or only those picked (by address), each with a host. */
export function ask(c: Ctx, owner: string, project: string, picked?: Map<string, string>) {
  if (project && !PROJECT.test(project)) return "Use /hypha away or /hypha away owner/name.";
  expire(c, owner);
  const now = c.now();
  const recent = first(c, "SELECT card FROM handoffs WHERE owner=? ORDER BY number DESC LIMIT 1", owner);
  let card = recent?.card as string | undefined;
  let count = 0;
  for (const a of directory.leads(people.agents(c))) {
    if (
      a.owner !== owner ||
      !a.here ||
      !a.available ||
      (project && directory.projectOf(a).toLowerCase() !== project.toLowerCase())
    )
      continue;
    const address = directory.address(c, a.name)!;
    if (picked && !picked.has(address)) continue;
    let row = active(c, address);
    if (row && changedProject(c, details(c, row))) row = undefined;
    if (!row) {
      row = first(
        c,
        "INSERT INTO handoffs(owner,address,name,project,work,asked) VALUES(?,?,?,?,?,?) RETURNING *",
        owner,
        address,
        a.name,
        directory.projectOf(a),
        a.working_on ?? null,
        now,
      )!;
      if (!card) {
        card = "H-" + row.number;
        c.sql.exec(
          "INSERT INTO slack_threads(context_id,channel,opened_by) VALUES(?,?,?)",
          card,
          owner,
          "person:" + owner,
        );
      }
    }
    if (picked) c.sql.exec("UPDATE handoffs SET host=? WHERE number=?", picked.get(address)!, row.number!);
    if (row.moved || (row.prepared != null && Number(row.prepared) > now - TEN_MINUTES)) continue;
    const id = "H-" + row.number;
    if (first(c, "SELECT 1 FROM inbox WHERE agent=? AND acked=0 AND conversation=?", address, id)) continue;
    c.sql.exec("UPDATE handoffs SET card=?,asked=? WHERE number=?", card!, now, row.number!);
    tasks.deliver(c, a.name, "message", null, { handoff: id, text: request }, { address, conversation: id });
    count++;
  }
  if (!card) return "None of your sessions here can be reached.";
  c.sql.exec("DELETE FROM meta WHERE k=?", "handoff_page:" + card);
  // A button's receipt lasts until the next request, even when both arrived in the same millisecond.
  const cleared = c.sql.exec(
    "UPDATE handoffs SET notice=NULL WHERE card=? AND closed IS NOT NULL AND notice IS NOT NULL",
    card,
  );
  if (!first(c, "SELECT 1 FROM handoffs WHERE card=? AND closed IS NULL", card)) {
    if (cleared.rowsWritten) tasks.refreshHandoff(c, card);
    return "None of your sessions here can be reached.";
  }
  const finished = rows(
    c,
    `SELECT COALESCE(d.name,h.name) AS lead, t.assignee, h.number FROM handoffs h
    JOIN tasks t ON t.id=h.task LEFT JOIN directory d ON d.address=h.address
    WHERE h.card=? AND h.closed IS NULL AND h.moved IS NOT NULL AND t.result IS NOT NULL
    AND (?='' OR h.project=? COLLATE NOCASE)`,
    card,
    project,
    project,
  );
  // The card follows one thread. A new message never changes the handoff ids a press may already carry.
  const last = first(
    c,
    "SELECT at FROM events WHERE conversation=? AND type='handoffs_asked' ORDER BY id DESC LIMIT 1",
    card,
  );
  const previous =
    !last || Number(last.at) <= now - TEN_MINUTES
      ? first(c, "SELECT thread_ts FROM slack_threads WHERE context_id=?", card)?.thread_ts
      : null;
  tasks.record(c, null, "handoffs_asked", "hub", previous ? { previous } : {}, card);
  const waiting = finished.map((r) => `${r.lead} finished on ${r.assignee} (H-${r.number}).`);
  return [
    `Asked ${count} ${count === 1 ? "session" : "sessions"}.`,
    ...waiting,
    "See your handoffs in your direct messages. Nothing moves without your say.",
  ].join(" ");
}

export function prepare(c: Ctx, owner: string, me: string, d: Answer): Result<Record<string, unknown>> {
  const invalid = (message: string) => ({ ok: false as const, error: "invalid" as const, message });
  const row = active(c, directory.address(c, me) ?? "");
  if (!row || row.owner !== owner) return invalid("Your person must ask with /hypha away first.");
  const h = details(c, row);
  if (h.moved) return invalid(`${h.task!.id} holds this work now.`);
  if (h.ended || directory.projectOf(h.lead).toLowerCase() !== h.project.toLowerCase())
    return invalid("Answer from the session and project your person asked.");
  if (d.can_go && (!d.next || !d.brief || !d.branch || !d.commit || !d.stays || !PROJECT.test(h.project)))
    return invalid("To go, name a project in your card and give next, brief, branch, full commit and stays.");
  if (!d.can_go && !d.why) return invalid("Say why this work cannot go.");
  if (d.commit) d.commit = d.commit.toLowerCase();
  const answer = JSON.stringify(d);
  if (row.answer !== answer) {
    // A different checkpoint needs a fresh press, even while a host is looking for the previous one.
    if (h.task && !isTerminal(h.task.state))
      tasks.stop(c, h.task.id, "hub", "The lead revised the handoff. Choose again.");
    c.sql.exec(
      "UPDATE handoffs SET answer=?, prepared=?, revision=revision+1, task=NULL, notice=NULL WHERE number=?",
      answer,
      c.now(),
      h.number,
    );
  } else c.sql.exec("UPDATE handoffs SET prepared=? WHERE number=?", c.now(), h.number);
  c.sql.exec("UPDATE inbox SET acked=1 WHERE agent=? AND conversation=?", h.address, h.id);
  if (h.lead?.working_on) c.sql.exec("UPDATE handoffs SET work=? WHERE number=?", h.lead.working_on, h.number);
  tasks.refreshHandoff(c, h.card);
  return { ok: true, handoff: h.id, message: "Prepared. Your person decides whether to move it." };
}
function open(c: Ctx, h: Handoff, address = h.moved ? h.task!.id : h.address) {
  return Array.from(agreements.entries(c, h.owner, address), (e) => e.agreement);
}
function reportAdvice(current: agreements.Agreement[]) {
  const checks = current.filter((a) => a.report).map((a) => `${a.id} v${a.agreed!.version} report ${a.report}`);
  return checks.length
    ? ` Read ${checks.join(", ")} with agreement. Only another party may check a report. Give the report number you checked with confirm or not_done. For not_done, include a note.`
    : "";
}
// A branch or project name must not start a second line in the instructions.
const identifier = (s: string) =>
  s.replace(/[\n\r\v\f\u0085\u2028\u2029]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
function elsewhere(h: Handoff, r: Row) {
  const project = String(r.project ?? "");
  return project && project.toLowerCase() !== h.project.toLowerCase() ? `${r.id} (${identifier(project)})` : undefined;
}
function firstWords(c: Ctx, h: Handoff) {
  const d = h.answer!;
  const current = open(c, h);
  const read = conversations.threads(c, h.address).map((r) => {
    const others = conversations
      .participants(c, String(r.id))
      .filter((p) => p.address !== h.address)
      .map((p) => conversations.described(c, h.owner, p).name);
    return `${elsewhere(h, r) ?? r.id} with ${others.join(", ")}`;
  });
  return [
    "Your person saw and approved the next steps quoted below. Do them now without asking again whether to begin. This settles any earlier instruction to wait for permission to start. All conditions of your agreements still apply. You have no new permission to merge, release or use an account.",
    `Take over ${h.id} from ${h.name} at ${identifier(d.branch!)} (${d.commit}).`,
    "Your own branch starts at that commit, and your host pushes it. Commit there, also where the steps name another branch to commit or push to: that part of them is then done, and the work goes back from your branch.",
    `Next steps in ${h.name}'s words:`,
    quote(d.next!),
    `Move approves only those steps. Here is the brief from ${h.name} for background:`,
    quote(d.brief!),
    "Stays behind:",
    quote(d.stays!),
    `Read with conversation: ${read.join("; ") || "none"}.`,
    ...current.map(agreements.introduction),
    "Use message and agreement in those conversations. Check the current terms before answering." +
      reportAdvice(current),
  ].join("\n");
}
function movedAs(c: Ctx, t: Task): Handoff | undefined {
  const r = t.checkpoint && first(c, "SELECT * FROM handoffs WHERE task=? ORDER BY number DESC LIMIT 1", t.id);
  return r && details(c, r);
}
/** What a task is about, in the words a person knows it by. What an agent is asked for moved work begins with the
 * same instructions each time. */
export function about(c: Ctx, t: Task): string {
  const h = movedAs(c, t);
  return h ? `The work of ${h.name}, moved here (${h.id})${h.work ? `: ${h.work}` : ""}` : t.ask;
}
/** What the card of moved work says: whose work it is and what comes next. The whole instruction is for the agent. */
export function movedWork(c: Ctx, t: Task): Line[] {
  const h = movedAs(c, t);
  if (!h?.answer) return [t.ask];
  return [
    about(c, t),
    ["Next steps:", h.answer.next ?? ""],
    ["Starts from:", `${identifier(h.answer.branch!)} at ${h.answer.commit!.slice(0, 7)}`],
  ];
}
const able = (c: Ctx, owner: string, project: string) =>
  routing
    .candidates(c, { person: owner, channel: null }, project, [])
    .map((x) => x.host)
    .filter((a) => a.owner === owner);
const choices = (c: Ctx, h: Handoff) => able(c, h.owner, h.project);
const old = (host: string) => `${host} cannot start from a checkpoint. Run hypha-host update on that machine.`;
function changedProject(c: Ctx, h: Handoff) {
  if (h.moved || h.ended || directory.projectOf(h.lead).toLowerCase() === h.project.toLowerCase()) return false;
  const message = `${h.id} · ${h.name} now works on something else. Ask again with /hypha away.`;
  close(c, h, message, message);
  return true;
}
function move(c: Ctx, h: Handoff, revision: number, host?: string) {
  const d = h.answer;
  if (!d?.can_go || changedProject(c, h)) return;
  const tell = (message: string) => {
    c.sql.exec("UPDATE handoffs SET notice=? WHERE number=?", message, h.number);
    tasks.refreshHandoff(c, h.card);
  };
  if (h.task && (h.moved || !isTerminal(h.task.state) || revision !== h.revision))
    return tell(`Already opened ${h.task.id} on ${h.task.assignee}.`);
  if (h.revision !== revision) return tell("The lead revised this handoff. Choose again.");
  if (!host) return tell("Choose a host first.");
  const chosen = choices(c, h).find((a) => a.name === host);
  if (!chosen) return tell("That host is away or cannot take this project. Choose again.");
  if (chosen.card.checkpoint !== true) return tell(old(host));
  const made = routing.open(c, {
    createdBy: `person:${h.owner}`,
    assignee: host,
    project: h.project,
    ask: firstWords(c, h),
    checkpoint: { branch: d.branch!, commit: d.commit!, taken: false },
  });
  if (!made.ok) return tell(made.message);
  c.sql.exec("UPDATE handoffs SET task=?,revision=revision+1,notice=NULL WHERE number=?", made.task.id, h.number);
  tasks.refreshHandoff(c, h.card);
}

// A task holds one place in each conversation. Statements and votes have their own speakers.
function change(c: Ctx, h: Handoff, back: boolean) {
  const t = h.task!,
    from = back ? t.id : h.address,
    to = back ? h.address : t.id;
  const peers = new Map<string, { name: string; previous: string; ids: Set<string>; shared?: boolean }>();
  for (const { id } of conversations.threads(c, from)) {
    const members = conversations.participants(c, String(id));
    const self = members.find((p) => p.address === from)!;
    for (const p of members)
      if (p.address !== from)
        peers.set(p.address, {
          name: p.info.name,
          previous: p.info.owner === h.owner ? h.name : self.original,
          ids: new Set(),
        });
  }
  const ids: string[] = [];
  for (const e of agreements.entries(c, h.owner, from)) {
    const { id } = e.agreement;
    ids.push(id);
    for (const p of e.parties) peers.get(p.address)?.ids.add(id);
  }
  c.sql.exec("UPDATE inbox SET acked=1 WHERE agent=? AND conversation=?", h.address, h.id);
  const at = c.now();
  if (!back) {
    notify(c, h, h.name, h.address, warning(h.id, t.id, t.assignee!, at), true);
    c.sql.exec("UPDATE handoffs SET agreements=? WHERE number=?", JSON.stringify(ids), h.number);
  }
  // Unread mail goes along in order, as new items: a session passes over any older than the last it was shown.
  // Handoff notices stay where they were sent.
  const unread = `agent=? AND acked=0 AND kind='message' AND conversation IN
    (SELECT p.conversation FROM participants p JOIN conversations c ON c.id=p.conversation
     WHERE p.address=? AND c.closing=0)`;
  c.sql.exec(
    `INSERT INTO inbox (agent,kind,task_id,body,at,conversation)
     SELECT ?,kind,?,body,at,conversation FROM inbox WHERE ${unread} ORDER BY id`,
    back ? h.address : t.assignee!,
    back ? null : t.id,
    from,
    from,
  );
  c.sql.exec(`UPDATE inbox SET acked=1 WHERE ${unread}`, from, from);
  if (!back) c.notify?.(`agent:${t.assignee}`);
  // Only a session that loses its listing needs a remembered project and presence.
  c.sql.exec(
    `UPDATE participants SET address=?,last_seen=NULL,last_project=NULL,ended=0
    WHERE address=? AND EXISTS (SELECT 1 FROM conversations WHERE id=participants.conversation AND closing=0)`,
    to,
    from,
  );
  c.sql.exec(
    `UPDATE handoffs SET ${back ? "closed" : "moved"}=?,notice=? WHERE number=?`,
    at,
    back ? `${h.id} · Back with ${h.name}. Branch: ${where(h)}.` : null,
    h.number,
  );
  // Other leads in the project get news between turns. A conversation can reach outside it.
  for (const a of directory.leads(people.agents(c))) {
    const address = directory.address(c, a.name)!;
    if (address === h.address || peers.has(address) || directory.projectOf(a).toLowerCase() !== h.project.toLowerCase())
      continue;
    if (directory.knows(c, a.owner, h.owner, h.project))
      peers.set(address, { name: a.name, previous: h.name, ids: new Set(), shared: a.owner !== h.owner });
  }
  for (const [address, p] of peers) {
    const news = back ? `${p.previous} holds the work again after ${t.id}.` : `${t.id} now holds ${p.previous}'s work.`;
    if (p.ids.size || address.startsWith("T-")) {
      const text =
        news + (p.ids.size ? ` ${tasks.listed([...p.ids])} ${p.ids.size === 1 ? "remains" : "remain"} open.` : "");
      notify(c, h, p.name, address, text);
    } else
      c.sql.exec(
        "INSERT INTO handoff_news(address,text,at) VALUES(?,?,?)",
        address,
        JSON.stringify({ news, ...(p.shared && { owner: h.owner, project: h.project }) }),
        c.now(),
      );
  }
  if (back) settle(c, h, "handed_back", `person:${h.owner}`);
  else tasks.record(c, t, "took_over", `person:${h.owner}`, { handoff: h.id });
  if (back) tasks.refreshHandoff(c, h.card);
  return new Set(ids);
}

export function claim(c: Ctx, owner: string, me: string, d: ToolArgs<"claim">) {
  const t = tasks.get(c, d.task_id);
  if (!t?.checkpoint) return routing.claim(c, d.task_id, me, d.epoch);
  if (!t.checkpoint.taken) expire(c, owner);
  const h = first(c, "SELECT * FROM handoffs WHERE task=? AND owner=? AND closed IS NULL", t.id, owner);
  const host = people.agent(c, me);
  if (!h || t.assignee !== me || host?.kind !== "host")
    return { ok: false as const, error: "not_yours" as const, message: "Only the chosen host may claim this." };
  if (host.card.checkpoint !== true || (!t.checkpoint.taken && d.checkpoint !== t.checkpoint.commit))
    return {
      ok: false as const,
      error: "invalid" as const,
      message: `Check the remote commit before claiming ${t.id}. Run hypha-host update on ${me} if needed.`,
    };
  const lead = details(c, h);
  if (changedProject(c, lead))
    return {
      ok: false as const,
      error: "wrong_state" as const,
      message: "The original lead changed projects. Ask again with /hypha away.",
    };
  const result = routing.claim(c, t.id, me, d.epoch);
  if (!result.ok) return result;
  if (t.checkpoint.taken) {
    // The old run may have acknowledged the request before its lead could read it.
    if (
      lead.finishing &&
      !first(c, "SELECT 1 FROM inbox WHERE task_id=? AND acked=0 AND json_extract(body,'$.finishHandoff')=1", t.id)
    )
      finish(c, t);
    return result;
  }
  // Include anything agreed while the host was making its copy.
  c.sql.exec(
    "UPDATE tasks SET ask=?,checkpoint=? WHERE id=?",
    firstWords(c, lead),
    JSON.stringify({ ...t.checkpoint, taken: true }),
    t.id,
  );
  change(c, lead, false);
  return { ...result, task: tasks.get(c, t.id)! };
}
function where(h: Handoff) {
  const t = h.task!,
    branch = branchOf(t.id);
  const checkpoint = `${identifier(h.answer!.branch!)} at ${h.answer!.commit}`;
  const describe = (name: string, location: "host" | "remote") =>
    location === "remote" ? `${name} on the remote` : `${name} only on ${t.assignee}`;
  const helpers = t.checkpoint?.helpers?.map((h) => describe(identifier(h.branch), h.location)) ?? [];
  const location = t.checkpoint?.location;
  const main = location
    ? describe(branch, location)
    : `${branch}, location not known. Check ${t.assignee} before continuing from ${checkpoint}`;
  return [main, ...helpers].join(". ");
}
/** The tasks opened under the one that took the work, and those among them that have not ended yet. */
function under(c: Ctx, t: Task) {
  const all = tasks.thread(c, t.contextId).filter((x) => x.id !== t.id);
  return { all, open: all.filter((x) => !isTerminal(x.state)).map((x) => x.id) };
}
const stopping = (ids: string[]) =>
  `${tasks.listed(ids)} ${ids.length === 1 ? "was opened under it and has" : "were opened under it and have"} not ended yet. Take the work back after that.`;
const finishRequest = "Bring your branch up to date and finish. I want to take this work back.";
function finish(c: Ctx, t: Task) {
  tasks.deliver(c, t.assignee!, "message", t.id, { from: "Your person", text: finishRequest, finishHandoff: true });
}
export function back(c: Ctx, owner: string, id: string, action?: string) {
  const h = byId(c, owner, id),
    t = h?.task;
  if (!h?.moved || !t) return "No such handoff to take back.";
  if (!isTerminal(t.state)) {
    if (action === "back" || action === "close") return "The task is still at work.";
    if (!h.finishing) {
      tasks.record(c, t, "message", `person:${owner}`, { to: t.assignee, text: finishRequest });
      finish(c, t);
      c.sql.exec("UPDATE handoffs SET finishing=? WHERE number=?", c.now(), h.number);
      tasks.refreshHandoff(c, h.card);
    }
    return `Asked ${t.id} to finish. Take it back once it ends.`;
  }
  if (action === "close") {
    close(c, h, `${h.id} · Closed. Open agreements stay with ${t.id}.`, undefined, `person:${owner}`);
    return "Closed without giving the work back.";
  }
  if (action === "finish") return "The task ended. Press Take back.";
  if (h.ended) {
    tasks.refreshHandoff(c, h.card);
    return "The previous session ended. Resume it before taking this back.";
  }
  const { all, open: running } = under(c, t);
  if (running.length) {
    tasks.refreshHandoff(c, h.card);
    return stopping(running);
  }
  const returned = change(c, h, true);
  const current = open(c, h, h.address).filter((a) => returned.has(a.id));
  const text = `Your own person (verified by Slack) gave ${h.id} back to you. Moving it approved the next steps you named, and nothing beyond them. Branch: ${where(h)}. Check your local changes before continuing.${reportAdvice(current)} ${t.id} ended as ${t.state}:\n${quote(t.result || "No result given.")}`;
  const parts = all.map(
    (x) =>
      `${x.id} was opened under it and ended as ${x.state}. What it committed is on ${branchOf(x.id)}, from ${x.assignee ?? "no host"}. get_task gives its whole result:\n${quote((x.result || "No result given.").slice(0, 500))}`,
  );
  notify(c, h, h.name, h.address, [text, ...parts, ...current.map(agreements.introduction)].join("\n"));
  return escape(
    `${h.id} is back with ${h.name}. Branch: ${where(h)}. ${t.id} ${t.state}: ${t.result || "No result given."}`,
  );
}

const plain = (s: string) => ({ type: "plain_text", text: escape(s), emoji: false });
const formatted = (text: string) => ({ type: "mrkdwn", text, verbatim: true });
const section = (s: string) => ({ type: "section", text: plain(s) });
const divider = { type: "divider" };
const button = (label: string, action_id: string, value: string) => ({
  type: "button",
  text: plain(label),
  action_id,
  value,
});
const actions = (...elements: object[]) => ({ type: "actions", elements });
type Block = Record<string, unknown>;
type When = (ms: number) => string;
type Thread = (channel: string, ts: string) => string;

function entry(c: Ctx, h: Handoff, when: When, thread: Thread) {
  const d = h.answer,
    t = h.task;
  const lines: Line[] = [h.project, h.work].filter((line): line is string => !!line);
  const context = [plain([h.id, d?.branch, d?.commit?.slice(0, 7)].filter(Boolean).join(" · "))];
  const times = [];
  let state = "not answered yet",
    priority = 3,
    controls,
    choice,
    link;
  if (!d) {
    times.push("Asked " + when(h.asked));
    lines.push("If the session is asleep, type anything there so the lead reads the request and answers.");
  } else {
    const earlier = !h.moved && !h.ended && h.asked > h.prepared;
    times.push((earlier ? "Previous answer from " : "Prepared ") + when(h.prepared));
    if (earlier) lines.push("Waiting for a new answer.");
    if (!d.can_go) {
      state = "stays on this machine";
      lines.push(["Why:", d.why!]);
    } else if (t && h.moved) {
      times.push(`Moved to ${t.id} on ${t.assignee} ${when(h.moved)}`);
      if (isTerminal(t.state)) {
        priority = 2;
        state = `finished on ${t.assignee}`;
        if (t.result) lines.push([`Result (${t.state}):`, t.result]);
        else lines.push(["Result:", t.state]);
        lines.push(["Branch:", where(h)]);
        const buttons = [];
        const { open: running } = under(c, t);
        if (running.length) lines.push(stopping(running));
        else if (h.ended) lines.push("The previous session ended. Resume it before taking this back.");
        else {
          lines.push(`Take back returns the work and open agreements to ${h.name}.`);
          buttons.push(button("Take back", "back", h.id));
        }
        lines.push(`Close leaves the agreements open with ${t.id} and gives nothing back.`);
        controls = actions(...buttons, button("Close", "close", h.id));
      } else {
        state = t.state === "submitted" ? `waiting for ${t.assignee} to resume` : `at work on ${t.assignee}`;
        if (t.question) {
          priority = 0;
          state = "waiting for your answer";
          lines.push(["Question:", t.question]);
          const th = first(c, "SELECT channel,thread_ts FROM slack_threads WHERE context_id=?", t.contextId);
          if (th?.thread_ts) link = `<${thread(String(th.channel), String(th.thread_ts))}|Answer in ${t.id}’s thread>`;
          else lines.push(`Answer in ${t.id}’s thread.`);
        }
        if (h.finishing) lines.push("Asked to update its branch and finish. Nothing returns automatically.");
        else controls = actions(button("Ask to finish", "finish", h.id));
      }
    } else if (t && !isTerminal(t.state)) {
      state = `offered to ${t.assignee}`;
      lines.push(`${h.name} remains responsible until ${t.assignee} has the commit and claims ${t.id}.`);
    } else {
      if (t) lines.push(`${t.id}: ${t.result || t.state} ${h.name} remains responsible.`);
      if (h.ended) lines.push("The session ended. You can move this checkpoint for one day after preparation.");
      else if (!h.lead?.here) lines.push("The session may still be working.");
      const hosts = choices(c, h);
      for (const a of hosts) if (a.card.checkpoint !== true) lines.push(old(a.name));
      const options = hosts
        .filter((a) => a.card.checkpoint === true)
        .map((a) => ({ text: plain(a.name), value: a.name }));
      if (!options.length) {
        state = "no host available";
        lines.push("None of your hosts here can take this project.");
      } else {
        priority = 1;
        state = "ready to move";
        choice = h.id + "." + h.revision;
        const picked = options.find((o) => o.value === h.host);
        controls = actions(
          {
            type: "static_select",
            action_id: "host-" + choice,
            placeholder: plain("Choose a host"),
            options,
            ...(picked && { initial_option: picked }),
          },
          button("Move", "move", choice),
        );
      }
    }
    // Once the work has ended, its result says what became of the steps it was given.
    const over = h.moved && t && isTerminal(t.state);
    if (d.next && !over) lines.push(["Next:", d.next]);
    if (d.stays && !over) lines.push(["Left behind:", d.stays]);
  }
  const agreements = open(c, h).map((a) => {
    const others = a.parties.filter((p) => p.name !== (h.moved ? t?.id : h.name)).map((p) => p.name);
    return `${a.id} with ${others.join(", ")}`;
  });
  if (agreements.length) lines.push(["Open agreements:", agreements.join("; ")]);
  const other = conversations.threads(c, h.moved ? t!.id : h.address).flatMap((r) => elsewhere(h, r) ?? []);
  if (other.length) lines.push(["Other projects:", other.join(", ")]);
  if (h.notice) lines.push(h.notice);

  const body: Block[] = [divider, { type: "section", text: formatted(`*${h.name} · ${state}*`) }];
  body.push(...richText(lines));
  if (link) body.push({ type: "section", text: formatted(link) });
  body.push({ type: "context", elements: [...context, ...times.map(formatted)] });
  if (controls) body.push(controls);
  return { priority, body, choice };
}

const words = (card: Block[]): string[] =>
  card.flatMap((b: any) =>
    b.type === "section"
      ? [b.text.text]
      : b.type === "context"
        ? [b.elements.map((e: { text: string }) => e.text).join(" · ")]
        : b.type === "rich_text"
          ? [escape(b.elements[0].elements.map((e: { text: string }) => e.text).join(""))]
          : [],
  );

/** The card in words, for a screen reader and a notification: Slack reads a message's text there, not its blocks. */
export function spoken(card: Block[]) {
  let text = "Your handoffs";
  for (const s of words(card)) {
    // Slack asks for at most 4,000 characters. A part that does not fit is left to the card, never cut in two.
    if (text.length + s.length > 3900) return text + "\nOpen the card for the rest.";
    text += "\n" + s;
  }
  return text;
}

export function blocks(c: Ctx, card: string, when: When, thread: Thread) {
  // The receipt names every branch. A long list may need more than one block.
  const receipt = (s: string) => (escape(s).length <= 3000 ? [section(s)] : richText([s]));
  const entries = rows(
    c,
    `SELECT * FROM handoffs WHERE card=? AND (closed IS NULL OR notice IS NOT NULL) ORDER BY number`,
    card,
  )
    .map((r) =>
      r.closed
        ? { priority: 4, body: [divider, ...receipt(String(r.notice))], choice: undefined }
        : entry(c, details(c, r), when, thread),
    )
    .sort((a, b) => a.priority - b.priority);
  if (!entries.length) return [section("No open handoffs.")];
  // Reserve room for the explanation, Move all and navigation within Slack's fifty blocks, and in the text that
  // is read aloud: a lead that is only on the card could be moved by someone who never heard what it proposes.
  const aloud = (body: Block[]) => words(body).join("\n").length;
  const pages: { body: Block[]; ready: string[] }[] = [];
  function next() {
    const page = { body: [] as Block[], ready: [] as string[] };
    pages.push(page);
    return page;
  }
  let page = next();
  for (const e of entries) {
    if (page.body.length && (page.body.length + e.body.length > 47 || aloud([...page.body, ...e.body]) > 3600))
      page = next();
    for (const block of e.body) {
      if (page.body.length === 47) page = next();
      page.body.push(block);
    }
    if (e.choice) page.ready.push(e.choice);
  }
  const at = Number(first(c, "SELECT v FROM meta WHERE k=?", "handoff_page:" + card)?.v ?? 0);
  const index = Math.min(at, pages.length - 1);
  const { body, ready } = pages[index]!;
  if (ready.length) {
    body.unshift(
      section(
        "Move tells the host you choose to go on with the next steps, even if you had asked the session to wait. It stops nothing here and gives no permission to merge, release or use an account.",
      ),
    );
    body.push(actions(button("Move all with a chosen host", "move-all", ready.join(" "))));
  }
  if (pages.length > 1)
    body.push(
      actions(
        button("Previous", "previous", card + " " + Math.max(0, index - 1)),
        button("Next", "next", card + " " + Math.min(pages.length - 1, index + 1)),
      ),
    );
  return body;
}

export type Selections = { values?: Record<string, Record<string, { selected_option?: { value?: string } | null }>> };
export function press(c: Ctx, owner: string, action: string, value: string, state?: Selections) {
  if (action === "next" || action === "previous") {
    const [card, page] = value.split(" ");
    if (
      card &&
      page &&
      /^\d+$/.test(page) &&
      first(c, "SELECT 1 FROM handoffs WHERE card=? AND owner=?", card, owner)
    ) {
      c.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)", "handoff_page:" + card, page);
      tasks.refreshHandoff(c, card);
    }
    return;
  }
  if (action === "finish" || action === "back" || action === "close") {
    back(c, owner, value, action);
    return;
  }
  if (action !== "move" && action !== "move-all") return;
  expire(c, owner);
  const selected = new Map(Object.values(state?.values ?? {}).flatMap((block) => Object.entries(block)));
  for (const version of value.split(" ")) {
    const [id, revision] = version.split(".");
    const h = byId(c, owner, id!);
    const host = selected.get("host-" + version)?.selected_option?.value;
    if (h && (host || action === "move")) move(c, h, Number(revision), host);
  }
}
