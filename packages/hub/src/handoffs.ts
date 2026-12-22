// A handoff records a change of responsibility. The work itself lives on an ordinary personal task.
import { branchOf, isTerminal, PROJECT, type ToolArgs, type Result } from "@hypha/protocol";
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
  "Your person asks you to prepare a handoff with the handoff tool. Include your workers. Say what can travel and what stays here, or why you cannot go. Nothing moves until your person chooses a host and it takes the work.";
const refresh = (c: Ctx, card: string) => tasks.record(c, null, "handoff", "hub", {}, card);
const date = (at: number) => new Date(at).toISOString();
const quote = (text: string) => "> " + text.replace(/\r\n|[\n\r\u2028\u2029]/g, "\n> ");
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
    work: (r.moved ? undefined : lead?.working_on) ?? (r.work as string | null) ?? "Work unknown",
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
    notice: String(r.notice ?? ""),
  };
}
type Handoff = ReturnType<typeof details>;
function byId(c: Ctx, owner: string, id: string) {
  if (!/^H-[1-9]\d*$/.test(id)) return;
  const row = first(c, "SELECT * FROM handoffs WHERE number=? AND owner=? AND closed IS NULL", id.slice(2), owner);
  return row && details(c, row);
}
function close(c: Ctx, h: Handoff) {
  c.sql.exec("UPDATE handoffs SET closed=? WHERE number=?", c.now(), h.number);
  if (!h.moved && h.task && !isTerminal(h.task.state))
    tasks.stop(c, h.task.id, "hub", "The previous session ended and its checkpoint expired.");
  c.sql.exec("UPDATE inbox SET acked=1 WHERE agent=? AND conversation=?", h.address, h.id);
  refresh(c, h.card);
}

// An absent session can still be working. Only an explicit end or the loss of its address counts here.
// The sweep also retires a result once the workspace would normally forget the task.
export function expire(c: Ctx, owner: string | null, cutoff = 0, limit = -1) {
  const expired = rows(
    c,
    `SELECT h.* FROM handoffs h LEFT JOIN directory d ON d.address=h.address
    LEFT JOIN tasks t ON t.id=h.task WHERE h.closed IS NULL AND (? IS NULL OR h.owner=?) AND (
      (h.moved IS NULL AND (d.name IS NULL OR d.kind!='session' OR (d.available=0 AND json_extract(d.card,'$.ended')=1))
        AND (json_extract(h.answer,'$.can_go') IS NOT 1 OR h.prepared < ?))
      OR (h.moved IS NOT NULL AND t.result IS NOT NULL AND t.updated_at < ?)) LIMIT ?`,
    owner,
    owner,
    c.now() - CHECKPOINT_GRACE,
    cutoff,
    limit,
  );
  for (const row of expired) close(c, details(c, row));
  return expired.length === limit;
}

export function ask(c: Ctx, owner: string, project: string) {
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
    let row = first(c, "SELECT * FROM handoffs WHERE address=? AND closed IS NULL", address);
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
    if (row.moved || (row.prepared != null && Number(row.prepared) > now - TEN_MINUTES)) continue;
    const id = "H-" + row.number;
    if (first(c, "SELECT 1 FROM inbox WHERE agent=? AND acked=0 AND conversation=?", address, id)) continue;
    c.sql.exec("UPDATE handoffs SET card=?,asked=? WHERE number=?", card!, now, row.number!);
    tasks.deliver(c, a.name, "message", null, { handoff: id, text: request }, { address, conversation: id });
    count++;
  }
  if (!card || !first(c, "SELECT 1 FROM handoffs WHERE card=? AND closed IS NULL", card))
    return "None of your leads here can be reached.";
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
    `Asked ${count} ${count === 1 ? "lead" : "leads"}.`,
    ...waiting,
    "See your handoffs in your direct messages. Nothing moves without your say.",
  ].join(" ");
}

export function prepare(c: Ctx, owner: string, me: string, d: Answer): Result<Record<string, unknown>> {
  const invalid = (message: string) => ({ ok: false as const, error: "invalid" as const, message });
  const row = first(
    c,
    "SELECT * FROM handoffs WHERE owner=? AND address=? AND closed IS NULL",
    owner,
    directory.address(c, me) ?? "",
  );
  if (!row) return invalid("Your person must ask with /hypha away first.");
  const h = details(c, row);
  if (h.moved) return invalid(`${h.task!.id} holds this work now.`);
  if (h.ended || directory.projectOf(h.lead) !== h.project)
    return invalid("Answer from the session and project your person asked.");
  if (d.can_go && (!d.brief || !d.branch || !d.commit || !d.stays || !PROJECT.test(h.project)))
    return invalid("To go, name a project in your card and give brief, branch, full commit and stays.");
  if (!d.can_go && !d.why) return invalid("Say why this work cannot go.");
  if (d.commit) d.commit = d.commit.toLowerCase();
  if (row.answer !== JSON.stringify(d)) {
    // A different checkpoint needs a fresh press, even while a host is looking for the previous one.
    if (h.task && !isTerminal(h.task.state))
      tasks.stop(c, h.task.id, "hub", "The lead revised the handoff. Choose again.");
    c.sql.exec(
      "UPDATE handoffs SET answer=?, prepared=?, revision=revision+1, task=NULL, notice=NULL WHERE number=?",
      JSON.stringify(d),
      c.now(),
      h.number,
    );
  } else c.sql.exec("UPDATE handoffs SET prepared=? WHERE number=?", c.now(), h.number);
  c.sql.exec("UPDATE inbox SET acked=1 WHERE agent=? AND conversation=?", h.address, h.id);
  if (h.lead?.working_on) c.sql.exec("UPDATE handoffs SET work=? WHERE number=?", h.lead.working_on, h.number);
  refresh(c, h.card);
  return { ok: true, handoff: h.id, message: "Prepared. Your person decides whether to move it." };
}
function open(c: Ctx, h: Handoff) {
  return Array.from(agreements.entries(c, h.owner, h.moved ? h.task!.id : h.address), (e) => e.agreement);
}
function firstWords(c: Ctx, h: Handoff) {
  const d = h.answer!;
  const read = conversations.mine(c, h.address, h.owner).map(
    (x) =>
      x.conversation +
      " with " +
      x.participants
        .filter((p) => p.name !== h.name)
        .map((p) => p.name)
        .join(", "),
  );
  return [
    `Take over ${h.id} from ${h.name} at ${d.branch} (${d.commit}).`,
    `In ${h.name}'s words:`,
    quote(d.brief!),
    "Stays behind:",
    quote(d.stays!),
    `Read with conversation: ${read.join("; ") || "none"}.`,
    ...open(c, h).map(agreements.introduction),
    "Use message and agreement in those conversations. Check the current terms before answering. This grants no permission to merge, release or use an account.",
  ].join("\n");
}
const choices = (c: Ctx, h: Handoff) =>
  routing
    .candidates(c, { person: h.owner, channel: null }, h.project, [])
    .map((x) => x.host)
    .filter((a) => a.owner === h.owner);
const old = (host: string) => `${host} cannot start from a checkpoint. Run hypha-host update on that machine.`;
function move(c: Ctx, h: Handoff, revision: number, host?: string) {
  const d = h.answer;
  if (!d?.can_go) return;
  const tell = (message: string) => {
    c.sql.exec("UPDATE handoffs SET notice=? WHERE number=?", message, h.number);
    refresh(c, h.card);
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
  refresh(c, h.card);
}

// A task holds one place in each conversation. Statements and votes have their own speakers.
function change(c: Ctx, h: Handoff, back: boolean) {
  const t = h.task!,
    from = back ? t.id : h.address,
    to = back ? h.address : t.id;
  const peers = new Map<string, { name: string; previous: string; ids: Set<string>; shared?: boolean }>();
  for (const { conversation } of conversations.mine(c, from, h.owner)) {
    const members = conversations.participants(c, conversation);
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
  if (!back) {
    c.sql.exec("UPDATE inbox SET acked=1 WHERE agent=? AND conversation=?", h.address, h.id);
    c.sql.exec("UPDATE handoffs SET agreements=? WHERE number=?", JSON.stringify(ids), h.number);
  }
  c.sql.exec(
    "UPDATE participants SET address=? WHERE address=? AND conversation IN (SELECT id FROM conversations WHERE closing=0)",
    to,
    from,
  );
  c.sql.exec(`UPDATE handoffs SET ${back ? "closed" : "moved"}=?,notice=NULL WHERE number=?`, c.now(), h.number);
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
      tasks.deliver(
        c,
        p.name,
        "message",
        null,
        { from: "Hypha", handoff: h.id, text },
        { address, conversation: h.id },
      );
    } else
      c.sql.exec(
        "INSERT INTO handoff_news(address,text,at) VALUES(?,?,?)",
        address,
        JSON.stringify({ news, ...(p.shared && { owner: h.owner, project: h.project }) }),
        c.now(),
      );
  }
  tasks.record(c, t, back ? "handed_back" : "took_over", `person:${h.owner}`, { handoff: h.id });
  refresh(c, h.card);
}

export function claim(c: Ctx, owner: string, me: string, d: ToolArgs<"claim">) {
  const t = tasks.get(c, d.task_id);
  if (!t?.checkpoint) return routing.claim(c, d.task_id, me, d.epoch);
  if (!t.checkpoint.taken) expire(c, owner);
  const h = first(c, "SELECT * FROM handoffs WHERE task=? AND owner=? AND closed IS NULL", t.id, owner);
  if (!h || t.assignee !== me || people.agent(c, me)?.kind !== "host")
    return { ok: false as const, error: "not_yours" as const, message: "Only the chosen host may claim this." };
  if (people.agent(c, me)?.card.checkpoint !== true || (!t.checkpoint.taken && d.checkpoint !== t.checkpoint.commit))
    return {
      ok: false as const,
      error: "invalid" as const,
      message: `Check the remote commit before claiming ${t.id}. Run hypha-host update on ${me} if needed.`,
    };
  const result = routing.claim(c, t.id, me, d.epoch);
  if (!result.ok || t.checkpoint.taken) return result;
  const lead = details(c, h);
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
export function back(c: Ctx, owner: string, id: string, action?: string) {
  const h = byId(c, owner, id),
    t = h?.task;
  if (!h?.moved || !t) return "No such handoff to take back.";
  if (!isTerminal(t.state)) {
    if (action === "back" || action === "close") return "The task is still at work.";
    if (!h.finishing) {
      const text = "Bring your branch up to date and finish. I want to take this work back.";
      tasks.record(c, t, "message", `person:${owner}`, { to: t.assignee, text });
      tasks.deliver(c, t.assignee!, "message", t.id, { from: "Your person", text });
      c.sql.exec("UPDATE handoffs SET finishing=? WHERE number=?", c.now(), h.number);
      refresh(c, h.card);
    }
    return `Asked ${t.id} to finish. Take it back once it ends.`;
  }
  if (action === "close") {
    close(c, h);
    tasks.record(c, t, "handoff_closed", `person:${owner}`, { handoff: id });
    return "Closed without giving the work back.";
  }
  if (action === "finish") return "The task ended. Press Take back.";
  if (h.ended) {
    refresh(c, h.card);
    return "The previous session ended. Resume it before taking this back.";
  }
  change(c, h, true);
  const text = `Your person gave ${h.id} back to you. Take up ${branchOf(t.id)}. Check your local changes before continuing. ${t.id} ${t.state}: ${t.result || "No result given."}`;
  tasks.deliver(
    c,
    h.name,
    "message",
    null,
    { from: "Hypha", handoff: id, text },
    { address: h.address, conversation: id },
  );
  return text;
}

const plain = (text: string) => ({ type: "plain_text", text });
const section = (text: string) => ({ type: "section", text: plain(text) });
const button = (label: string, action_id: string, value: string) => ({
  type: "button",
  text: plain(label),
  action_id,
  value,
});
const actions = (...elements: object[]) => ({ type: "actions", elements });
export function blocks(c: Ctx, card: string) {
  const out: Record<string, unknown>[] = [
    section(
      "Moving work opens a task. It stops no process and gives no permission to merge, release or use an account.",
    ),
  ];
  // Slack accepts fifty blocks in a message. Keep a single DM even for a large team.
  const pageKey = "handoff_page:" + card;
  const page = Number(first(c, "SELECT v FROM meta WHERE k=?", pageKey)?.v ?? 0);
  const empty = (): { body: Record<string, unknown>[]; ready: string[] } => ({ body: [], ready: [] });
  let group = empty();
  const pages = [group];
  const nextPage = () => {
    group = empty();
    pages.push(group);
  };
  for (const row of rows(c, "SELECT * FROM handoffs WHERE card=? AND closed IS NULL ORDER BY number", card)) {
    const h = details(c, row),
      d = h.answer,
      t = h.task;
    const lines = [`${h.id} · ${h.name} · ${h.project || "project unknown"}`, h.work];
    for (const a of open(c, h))
      lines.push(
        `${a.id} with ${a.parties
          .filter((p) => p.name !== (h.moved ? t?.id : h.name))
          .map((p) => p.name)
          .join(", ")}`,
      );
    let controls, choice;
    if (!d) lines.push(`No answer since ${date(h.asked)}. Checkpoint and what stays are unknown.`);
    else {
      lines.push(
        !h.moved && !h.ended && h.asked > h.prepared
          ? `Previous answer from ${date(h.prepared)}. Waiting for a new answer.`
          : `Prepared ${date(h.prepared)}.`,
      );
      lines.push(d.can_go ? "Can go. " + d.branch + " at " + d.commit : "Stays here. " + d.why);
      if (!d.can_go && !d.branch && !d.commit && !d.stays) lines.push("Checkpoint and what stays are unknown.");
      else {
        if (!d.can_go) lines.push(`Checkpoint: ${d.branch ?? "unknown"} at ${d.commit ?? "unknown"}.`);
        lines.push("Stays here: " + (d.stays ?? "unknown"));
      }
      if (t && h.moved) {
        lines.push(`${t.id} on ${t.assignee} holds this work since ${date(h.moved)}.`);
        if (isTerminal(t.state)) {
          lines.push(`${t.id} ${t.state}. ${t.result || "No result given."} Branch: ${branchOf(t.id)}.`);
          const buttons = [];
          if (h.ended) lines.push("The previous session ended. Resume it before taking this back.");
          else {
            lines.push(`Give the work and its open commitments back to ${h.name}.`);
            buttons.push(button("Take back", "back", h.id));
          }
          lines.push(`Close without giving anything back. Open agreements stay with the ended task ${t.id}.`);
          controls = actions(...buttons, button("Close", "close", h.id));
        } else if (h.finishing) lines.push("Asked to update its branch and finish. Nothing returns automatically.");
        else {
          lines.push("Ask it to update its branch and finish.");
          controls = actions(button("Ask to finish", "finish", h.id));
        }
      } else if (t && !isTerminal(t.state))
        lines.push(
          `Offered ${t.id} to ${t.assignee}. ${h.name} remains responsible until ${t.assignee} has the commit and claims it.`,
        );
      else if (d.can_go) {
        if (t) lines.push(`${t.id}: ${t.result || t.state} ${h.name} remains responsible.`);
        if (h.ended) lines.push("The session ended. You can move this checkpoint for one day after preparation.");
        else if (!h.lead?.here) lines.push("The session may still be working.");
        const hosts = choices(c, h);
        for (const a of hosts) if (a.card.checkpoint !== true) lines.push(old(a.name));
        const options = hosts
          .filter((a) => a.card.checkpoint === true)
          .map((a) => ({ text: plain(a.name), value: a.name }));
        if (!options.length) lines.push("None of your hosts here can take this project.");
        else {
          const version = h.id + "." + h.revision;
          lines.push("Choose a host and press Move to offer it this work.");
          choice = version;
          controls = actions(
            { type: "static_select", action_id: "host-" + version, placeholder: plain("Choose a host"), options },
            button("Move", "move", version),
          );
        }
      }
    }
    if (h.notice) lines.push(h.notice);
    const text = Array.from(lines.join("\n"));
    if (group.body.length && group.body.length + Math.ceil(text.length / 2900) + Number(!!controls) > 47) nextPage();
    for (let i = 0; i < text.length; i += 2900) {
      if (group.body.length === 47) nextPage();
      group.body.push(section(text.slice(i, i + 2900).join("")));
    }
    if (controls) group.body.push(controls);
    if (choice) group.ready.push(choice);
  }
  const index = Math.min(page, pages.length - 1);
  const current = pages[index]!;
  if (!current.body.length) return [section("No open handoffs.")];
  out.push(...current.body);
  if (current.ready.length)
    out.push(actions(button("Move all with a chosen host", "move-all", current.ready.join(" "))));
  if (pages.length > 1)
    out.push(
      actions(
        button("Previous", "previous", card + " " + Math.max(0, index - 1)),
        button("Next", "next", card + " " + Math.min(pages.length - 1, index + 1)),
      ),
    );
  return out;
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
      refresh(c, card);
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
