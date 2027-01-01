// Who is talking belongs to the conversation. A thread in Slack, when there is somewhere to show it,
// is another way to read it and write in it. Neither gives anyone a part in a task.
import { isTerminal, type Result, type ToolArgs } from "@hypha/protocol";
import * as channels from "./channels";
import { first, rows, type Ctx } from "./db";
import * as directory from "./directory";
import { tripped } from "./messages";
import * as own from "./own";
import * as people from "./people";
import * as waiting from "./waiting";
import { deliver, get, leaseCurrent, record, refreshFor } from "./tasks";

// Agent names are lower case. Only the hub can supply an upper-case task id here.
export const identity = (c: Ctx, me: string) => (me.startsWith("T-") ? me : directory.address(c, me));
export function moved(c: Ctx, address: string, conversation: string) {
  const h = first(
    c,
    `SELECT h.task FROM handoffs h JOIN participants p ON p.address=h.task
    WHERE h.address=? AND h.moved IS NOT NULL AND h.closed IS NULL AND p.conversation=?`,
    address,
    conversation,
  );
  return h ? `${h.task} holds this work now. Send any later changes to it with message.` : undefined;
}

const audience = (c: Ctx, id: string) =>
  first(c, "SELECT channel FROM slack_threads WHERE context_id=?", id)?.channel as string | undefined;

export const useTask = "Write to a session or use create_task to send work to a host.";

export function participants(c: Ctx, id: string) {
  return rows(
    c,
    `SELECT p.member, p.address, p.name, p.owner, p.last_project, p.last_seen, p.ended, a.name AS current
    FROM participants p LEFT JOIN directory a ON a.address = p.address
    JOIN conversations c ON c.id=p.conversation AND c.closing=0 WHERE p.conversation = ? ORDER BY p.member`,
    id,
  ).map((r) => {
    const a = (r.current && people.agent(c, String(r.current))) || undefined;
    const address = String(r.address);
    // Tasks never have a directory entry. Even after the result ages out, the
    // place belongs to an ended task until the person gives it back.
    const isTask = address.startsWith("T-");
    const task = isTask ? get(c, address) : undefined;
    const tasksOnly = !!a && people.takesTasksOnly(a);
    const seen = a?.seenAt ?? r.last_seen;
    return {
      member: Number(r.member),
      address,
      original: String(r.name),
      tasksOnly,
      listed: !!a,
      ...(!a && !isTask && { lastProject: String(r.last_project ?? "") }),
      info: {
        name: isTask ? address : (a?.name ?? String(r.name)),
        owner: String(r.owner),
        working_on: a?.working_on ?? null,
        here: task ? leaseCurrent(c, task) : (a?.here ?? false),
        ...(!isTask && !a?.here && typeof seen === "number" && { away_since: seen }),
        ended: isTask
          ? !task || isTerminal(task.state)
          : a
            ? a.kind === "session" && !a.available && a.card.ended === true
            : !!r.ended,
        available: task ? !isTerminal(task.state) : !!a?.available && !tasksOnly,
      },
    };
  });
}
const missing = (id: string) => ({
  ok: false as const,
  error: "not_found" as const,
  message: `There is no conversation ${id}.`,
});

export function described(c: Ctx, viewer: string, p: ReturnType<typeof participants>[number]) {
  const owner = people.whose(c, viewer, p.info.owner);
  // A participant keeps the name used in the exchange. Its later name and presence belong to the
  // live directory, just like its work. Never look up a replacement by the old name.
  if (
    p.address.startsWith("T-") ||
    p.info.owner === viewer ||
    (p.lastProject && directory.knows(c, viewer, p.info.owner, p.lastProject))
  )
    return { ...p.info, owner };
  const a = directory.visible(c, viewer, undefined, p.info.name)[0];
  if (!a || directory.address(c, a.name) !== p.address) return { name: p.original, owner };
  return { ...p.info, working_on: a.working_on ?? null, owner };
}

// A statement stays readable by the conversation's whole audience. Use a later name
// in its history only if it can be shared with that audience when the agent speaks.
export function speaker(c: Ctx, id: string, p: ReturnType<typeof participants>[number]) {
  if (p.address.startsWith("T-")) return p.address;
  if (p.info.name === p.original) return p.original;
  const channel = audience(c, id);
  if (
    channels.isChannel(channel) &&
    !(
      channels.inChannel(c, channel, p.info.owner) &&
      channels.project(c, channel, directory.projectOf(people.agent(c, p.info.name)))
    )
  )
    return p.original;
  return participants(c, id).every((other) => described(c, other.info.owner, p).name === p.info.name)
    ? p.info.name
    : p.original;
}

export function threads(c: Ctx, address: string) {
  return rows(
    c,
    `SELECT c.id, c.last_at, c.project FROM conversations c JOIN participants p ON p.conversation=c.id
    WHERE c.closing=0 AND p.address=? ORDER BY c.last_at DESC, (SELECT max(id) FROM events WHERE conversation=c.id) DESC`,
    address,
  );
}

export function mine(c: Ctx, address: string, viewer: string) {
  return threads(c, address).map((r) => ({
    conversation: String(r.id),
    last_at: r.last_at,
    participants: participants(c, String(r.id)).map((p) => described(c, viewer, p)),
  }));
}

export function access(c: Ctx, viewer: string, channel: string | undefined, mine: boolean, firstOwner: string) {
  const shared = channels.isChannel(channel) && channels.inChannel(c, channel, viewer);
  return { visible: mine || shared, link: shared || (!channels.isChannel(channel) && firstOwner === viewer) };
}

export async function readable(c: Ctx, person: string, me: string, id: string, address: string, slack?: channels.Read) {
  const channel = audience(c, id);
  if (slack && channels.isChannel(channel) && !participants(c, id).some((p) => p.info.owner === person))
    await directory.learnChannels(c, slack, [channel]);
  const all = participants(c, id);
  if (!all.length || identity(c, me) !== address) return [];
  // A new session under a participant's former name cannot use that name to recover the old exchange.
  if (!all.some((p) => p.address === address)) {
    if (me.startsWith("T-") || all.some((p) => p.original === me)) return [];
    // The person's sign-in can read on their behalf. A named session belonging to that same person
    // only speaks for itself, even if it has since traded the freed name for another.
    const mine = all.some((p) => p.info.owner === person);
    if (mine && first(c, "SELECT session FROM agents WHERE name=?", me)?.session) return [];
    if (!access(c, person, channel, mine, all[0]!.info.owner).visible) return [];
  }
  return all;
}

export async function read(
  c: Ctx,
  person: string,
  me: string,
  d: ToolArgs<"conversation">,
  slack?: channels.Read,
): Promise<Result<Record<string, unknown>>> {
  const id = d.conversation,
    address = identity(c, me);
  if (!address) return { ok: false, error: "not_yours", message: "Use one of your own agents." };
  if (slack) await directory.learn(c, slack);
  if (identity(c, me) !== address) return { ok: false, error: "not_yours", message: "Use one of your own agents." };
  if (!id)
    return d.before
      ? { ok: false, error: "invalid", message: "Give the conversation to read before that message." }
      : { ok: true, conversations: mine(c, address, person) };
  const all = await readable(c, person, me, id, address, slack);
  if (!all.length) return missing(id);
  const roster = all.map((p) => described(c, person, p));
  // A handoff changes the roster. Earlier mail still came from and went to the session.
  const names = new Map(all.map((p, i) => [p.member, p.address.startsWith("T-") ? p.original : roster[i]!.name]));
  const page = rows(
    c,
    `SELECT id,at,actor,data FROM events WHERE conversation=? AND type='message'
     AND id < ? ORDER BY id DESC LIMIT 51`,
    id,
    d.before ?? Number.MAX_SAFE_INTEGER,
  );
  const messages = page
    .slice(0, 50)
    .reverse()
    .map((r) => {
      const data = JSON.parse(String(r.data));
      return {
        id: r.id,
        at: r.at,
        from: data.speaker ?? names.get(data.sender) ?? people.whose(c, person, String(r.actor).slice(7)),
        to: data.recipientTask ?? names.get(data.recipient),
        text: data.text,
      };
    });
  return {
    ok: true,
    conversation: id,
    participants: roster,
    messages,
    ...(page.length > 50 && { before: messages[0]!.id }),
  };
}

function join(c: Ctx, id: string, a: people.Agent) {
  const address = directory.address(c, a.name)!;
  const added = c.sql.exec(
    "INSERT OR IGNORE INTO participants (conversation,address,owner,name) VALUES (?,?,?,?)",
    id,
    address,
    a.owner,
    a.name,
  );
  if (added.rowsWritten) refreshFor(c, [address]);
}

function create(c: Ctx, project: string) {
  const n = Number(first(c, "SELECT v FROM meta WHERE k='next_conversation'")?.v ?? 1),
    id = `C-${n}`;
  c.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('next_conversation',?)", String(n + 1));
  c.sql.exec("INSERT INTO conversations(id,project,last_at) VALUES(?,?,?)", id, project || null, c.now());
  return id;
}

/** Hypha's own agent tells its person itself what it asked and what it heard: that exchange has no thread in Slack. */
const quiet = (c: Ctx, ...all: people.Agent[]) => all.some((a) => own.is(c, a.name));

function open(c: Ctx, from: people.Agent, to: people.Agent, project: string) {
  const id = create(c, project);
  join(c, id, from);

  // What a machine's own agent says can be of any project there: it is for its person alone.
  if (quiet(c, from, to)) return id;
  const channel =
    (from.kind === "standing" || to.kind === "standing"
      ? null
      : directory.shared(c, project, [from.owner, to.owner])) ?? (from.owner === to.owner ? from.owner : null);
  if (channel) c.sql.exec("INSERT INTO slack_threads(context_id,channel) VALUES(?,?)", id, channel);
  return id;
}

// Losing a listing does not pause delivery. Replies wait at the participant's
// address, even if the name belongs to someone else by the time they return.
function keepsMail(p: ReturnType<typeof participants>[number]) {
  if (p.address.startsWith("T-")) return p.info.available;
  return !p.listed || p.info.available || p.info.ended;
}

// Task ids are exact. An agent named t-1 can sit beside T-1 in the same conversation.
export const recipient = (name: string) => (/^T-[1-9]\d*$/.test(name) ? name : name.toLowerCase());

export async function send(
  c: Ctx,
  person: string,
  me: string,
  d: ToolArgs<"message">,
  slack?: channels.Read,
): Promise<Result<Record<string, unknown>>> {
  let to = d.to && recipient(d.to);
  // What is written to a machine is for the agent that answers for it.
  const machine = to ? people.agent(c, to) : undefined;
  if (machine?.owner === person) to = directory.answers(c, machine)?.name ?? to;
  const self = identity(c, me);
  let id = d.conversation;

  let intended = to && directory.address(c, to);
  const project = directory.projectOf(to ? people.agent(c, to) : undefined) || directory.projectOf(people.agent(c, me));
  const channel = id && audience(c, id);
  if (slack && to && project) await directory.learn(c, slack, project);
  else if (slack && id) await directory.learn(c, slack);
  // Only someone new to the thread has to be found in its channel.
  if (
    slack &&
    id &&
    intended &&
    channels.isChannel(channel) &&
    !participants(c, id).some((p) => p.address === intended)
  )
    await directory.learnChannels(c, slack, [channel]);
  const from = me.startsWith("T-") ? undefined : people.agent(c, me);
  if (!me.startsWith("T-") && (!from || from.owner !== person || self !== identity(c, me)))
    return { ok: false, error: "not_yours", message: "Your agent changed. Check whoami." };
  // The answers to a host or a task's lead would have nowhere to go.
  if (from && people.takesTasksOnly(from))
    return { ok: false, error: "invalid", message: "A host or a task's lead writes in its task. Give task_id and to." };
  const members = id ? participants(c, id) : [];
  const left = self && id && moved(c, self, id);
  if (left) return { ok: false, error: "wrong_state", message: left };
  if (!from && !id) return { ok: false, error: "not_yours", message: "Reply in a conversation this task holds." };
  if (id && !members.some((p) => p.address === self)) return missing(id);
  const direct = to && members.find((p) => described(c, person, p).name === to);
  if (to && !direct && (!from || to.startsWith("T-")))
    return id ? missing(id) : { ok: false, error: "not_found", message: "Address a task in a conversation it holds." };
  if (direct && direct.address === self) return { ok: false, error: "invalid", message: "Write to another agent." };
  if (direct && (!from || direct.address.startsWith("T-"))) {
    intended = direct.address;
    to = undefined;
  }
  let target: people.Agent | undefined;
  let opening: string | undefined;
  if (to !== undefined) {
    const a = directory.visible(c, person, undefined, to)[0];
    // A name can change hands during the membership read. Never give the new holder the invitation.
    if (!a || !intended || directory.address(c, to) !== intended)
      return { ok: false, error: "not_found", message: `There is no agent named ${to}.` };
    // The old session cannot be added a second time beside the task that occupies its place.
    const successor = id && moved(c, intended, id);
    if (successor) return { ok: false, error: "wrong_state", message: successor };
    if (members.some((p) => p.original === to && p.address.startsWith("T-"))) return missing(id!);
    if (people.takesTasksOnly(a)) return { ok: false, error: "invalid", message: useTask };
    const previous = members.find((p) => p.address === intended);
    if (id && a.kind === "standing" && !previous)
      return {
        ok: false,
        error: "invalid",
        message: `${to} answers only its own person and their agents, one at a time. Write to it without a conversation.`,
      };
    if (previous ? !keepsMail(previous) : !a.available)
      return { ok: false, error: "invalid", message: `${to} is not reachable.` };
    if (to === me) return { ok: false, error: "invalid", message: "Write to another agent." };
    // Slack changes a DM's destination from a user id to a channel id after posting.
    // The first participant still identifies its owner.
    if (
      !previous &&
      channel &&
      !(channels.isChannel(channel) ? channels.inChannel(c, channel, a.owner) : members[0]?.info.owner === a.owner)
    )
      return {
        ok: false,
        error: "invalid",
        message: `This thread is not shared with ${to}'s owner. Start another conversation with ${to}.`,
      };
    target = a;
    if (!id) {
      const about = directory.projectOf(a) || directory.projectOf(from);
      const pair = rows(
        c,
        `SELECT p.conversation FROM participants p JOIN conversations c ON c.id=p.conversation AND c.closing=0
        WHERE p.address IN (?,?) GROUP BY p.conversation
        HAVING COUNT(*)=2 AND (SELECT COUNT(*) FROM participants x WHERE x.conversation=p.conversation)=2
        ORDER BY c.last_at DESC`,
        self!,
        intended,
      ).find((r) => {
        // The two may have moved to other work since. What they say of it is not for the people of the old thread.
        const channel = audience(c, String(r.conversation));
        if (quiet(c, from!, a)) return !channel;
        return (
          !channels.isChannel(channel) ||
          (channels.project(c, channel, about) && [from!, a].every((x) => channels.inChannel(c, channel, x.owner)))
        );
      });
      id = pair ? String(pair.conversation) : open(c, from!, a, about);
      if (!pair) opening = introduction(c, id, [from!, a]);
    }
  }
  if (!id) return { ok: false, error: "invalid", message: "Give an agent in to or a conversation." };
  const why = tripped(c, id);
  if (why) return { ok: false, error: "too_busy", message: why };
  if (target) join(c, id, target);
  const all = participants(c, id);
  const sender = all.find((p) => p.address === self)!;
  record(
    c,
    null,
    "message",
    `agent:${from ? sender.original : me}`,
    {
      text: d.text,
      sender: sender.member,
      ...(!from && { speaker: me }),
      ...(opening && { introduction: opening }),
      recipient: all.find((p) => p.address === intended)?.member,
      ...(intended?.startsWith("T-") && { recipientTask: intended }),
    },
    id,
  );
  c.sql.exec("UPDATE conversations SET last_at=? WHERE id=?", c.now(), id);
  const recipients = all.filter((p) => p.address !== self && (!intended || p.address === intended));
  const sent = recipients.filter(keepsMail);
  const skipped = recipients
    .filter((p) => !keepsMail(p))
    .map((p) => ({ name: described(c, person, p).name, reason: p.tasksOnly ? useTask : "not reachable" }));
  for (const p of sent)
    deliver(
      c,
      p.info.name,
      "message",
      null,
      {
        from: described(c, p.info.owner, sender).name,
        whose: people.whose(c, p.info.owner, person),
        text: d.text,
        conversation: id,
      },
      { address: p.address, conversation: id },
    );
  return {
    ok: true,
    conversation: id,
    ...(skipped.length && { skipped }),
    recipients: sent.map((p) => {
      const a = described(c, person, p);
      if (!("here" in a)) return a;
      return {
        name: a.name,
        owner: a.owner,
        state: a.ended ? "ended" : a.here ? "here" : "away",
        ...(!a.ended && a.away_since !== undefined && { since: new Date(a.away_since).toISOString() }),
      };
    }),
  };
}

// Save the opening on its event. The queue may run after a move or a change of name, and sharing
// the recipient's project does not by itself share the sender's work in a different project.
function introduction(c: Ctx, id: string, agents: people.Agent[]) {
  const channel = audience(c, id);
  return (
    id +
    " · " +
    agents
      .map((a) => {
        const shared = channel && (channel === a.owner || channels.project(c, channel, directory.projectOf(a)));
        return `${a.name} (${people.nameOf(c, a.owner)})${shared && a.working_on ? " — " + a.working_on : ""}`;
      })
      .join("\n")
  );
}

/** A person writes to one session of theirs from a form. The two keep one thread, in the person's own messages.
 * `read`: what the session gets in place of the text, where it has what it asked beside it. */
export function write(c: Ctx, person: string, to: people.Agent, text: string, read?: string): string {
  const address = directory.address(c, to.name)!;
  const kept = rows(
    c,
    `SELECT c.id, t.channel FROM conversations c JOIN participants p ON p.conversation=c.id
    JOIN slack_threads t ON t.context_id=c.id
    WHERE c.closing=0 AND p.address=? AND (SELECT COUNT(*) FROM participants x WHERE x.conversation=c.id)=1
    ORDER BY c.last_at DESC`,
    address,
  ).find((r) => !channels.isChannel(String(r.channel)));
  let id = kept && String(kept.id);
  if (!id) {
    id = create(c, directory.projectOf(to));
    join(c, id, to);
    c.sql.exec("INSERT INTO slack_threads(context_id,channel) VALUES(?,?)", id, person);
  }
  reply(c, id, person, text, {
    form: true,
    ...(read && { read }),
    ...(!kept && { introduction: `${id} · You and ${to.name}. Write here and it reads it. Only you see this.` }),
  });
  return id;
}

/** Slack already shows a reply typed in the thread: keep it for readers, but never post it back. What came from a
 * form (`form`) is not there yet. Neither has its words interpreted. */
export function reply(
  c: Ctx,
  id: string,
  person: string,
  text: string,
  { read, ...from }: { form?: true; introduction?: string; read?: string } = {},
) {
  record(c, null, "breaker_reset", `person:${person}`, {}, id);
  record(c, null, "message", `person:${person}`, { text, ...from }, id);
  c.sql.exec("UPDATE conversations SET last_at=? WHERE id=?", c.now(), id);
  for (const p of participants(c, id)) {
    const mine = p.info.owner === person,
      question = mine && waiting.askedOf(c, person, p.address);
    if (mine) waiting.answered(c, person, p.address, text);
    if (!p.info.ended && keepsMail(p))
      deliver(
        c,
        p.info.name,
        "message",
        null,
        {
          from: people.whose(c, p.info.owner, person),
          own: mine,
          text: (question && read) || text,
          ...(question && { question }),
          conversation: id,
        },
        { address: p.address, conversation: id },
      );
  }
}
