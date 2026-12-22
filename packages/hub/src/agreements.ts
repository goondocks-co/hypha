// Read the same statements for the tool, the introduction and the page. A proposed revision
// has its own votes. It cannot disturb the last agreement until the final vote comes in.
import { quote, type Result, type ToolArgs } from "@hypha/protocol";
import { isChannel, MEMBERS_FRESH_MS, type Read } from "./channels";
import * as conversations from "./conversations";
import { first, rows, type Ctx, type Row } from "./db";
import * as directory from "./directory";
import { tripped } from "./messages";
import { whose } from "./people";
import { deliver, record } from "./tasks";

type Input = ToolArgs<"agreement">;
type Party = ReturnType<typeof conversations.participants>[number];
// A party is a place in the agreement. The conversation member who spoke and the
// name they used then belong to the statement, even if the place changes hands.
type Statement = {
  party: number;
  member: number;
  speaker: string;
  task?: string;
  say: NonNullable<Input["say"]> | "propose";
  version: number;
  // A change can take v1 straight to v3 if v2 was declined.
  fromVersion?: number;
  report?: number;
  at: number;
  terms?: string;
  note?: string;
};
type Version = {
  version: number;
  terms: string;
  by: string;
  accepted: number[];
  since: number;
};
const words = {
  propose: "proposed",
  change: "proposed a change to",
  accept: "accepted",
  decline: "declined",
  done: "reported done for",
  confirm: "confirmed",
  not_done: "disputed completion of",
  withdraw: "asked to withdraw",
};

function history(c: Ctx, id: string): Statement[] {
  return rows(
    c,
    `SELECT data FROM events WHERE type='agreement' AND json_extract(data,'$.agreement')=? ORDER BY id`,
    id,
  ).map((r) => JSON.parse(String(r.data)).statement);
}

function state(log: Statement[], count: number) {
  let pending: Version | undefined, agreed: Version | undefined;
  let done: Statement | undefined,
    confirmed: number[] = [],
    withdrawing: number[] = [];
  let ended: "settled" | "ended" | undefined;
  let latest = 0,
    reports = 0;
  for (const s of log) {
    switch (s.say) {
      case "propose":
      case "change":
        latest = s.version;
        pending = { version: latest, terms: s.terms!, by: s.speaker, accepted: [s.party], since: s.at };
        break;
      case "accept":
        pending!.accepted.push(s.party);
        if (pending!.accepted.length === count) {
          agreed = { ...pending!, since: s.at };
          pending = done = undefined;
          confirmed = [];
          withdrawing = [];
        }
        break;
      case "decline":
        if (!agreed) ended = "ended";
        else pending = undefined;
        break;
      case "withdraw":
        if (pending) {
          if (!agreed) ended = "ended";
          else pending = undefined;
        } else {
          withdrawing.push(s.party);
          if (withdrawing.length === count) ended = "ended";
        }
        break;
      case "done":
        done = s;
        reports++;
        break;
      case "not_done":
        done = undefined;
        confirmed = [];
        agreed!.since = s.at;
        break;
      case "confirm":
        confirmed.push(s.party);
        if (confirmed.length === count - 1) ended = "settled";
        break;
    }
  }
  const current = (pending ?? agreed)!;
  return { pending, agreed, done, confirmed, withdrawing, ended, current, latest, reports };
}

function describe(c: Ctx, viewer: string, id: string, conversation: string, parties: Party[], log: Statement[]) {
  const { pending, agreed, current, done, confirmed, withdrawing, ended } = state(log, parties.length);
  const roster = parties.map((p) => conversations.described(c, viewer, p));
  const names = (seats: number[]) =>
    roster
      .filter((_, i) => seats.includes(i))
      .map((p) => p.name)
      .join(", ");
  // Terms often say "I". Use the same name for the author as the reader sees in the roster.
  const speaker = (s: Statement) => {
    const seat = parties[s.party]!;
    return seat.member === s.member && !s.task && !seat.address.startsWith("T-") ? roster[s.party]!.name : s.speaker;
  };
  const author = (v: Version) => speaker(log.find((s) => s.version === v.version && s.terms)!);
  const others = (seats: number[]) => names(parties.map((_, i) => i).filter((i) => !seats.includes(i)));
  const last = log.at(-1)!;
  const wait = ended
    ? ended === "settled"
      ? "Settled."
      : "Ended."
    : [
        pending && `Waiting for acceptance from ${others(pending.accepted)}.`,
        withdrawing.length &&
          `${names(withdrawing)} asked to end v${agreed!.version}. Waiting for withdrawal from ${others(withdrawing)}.`,
        // Nothing can be reported done while changed terms wait for an answer.
        agreed &&
          !pending &&
          (done
            ? `${speaker(done)} reported v${agreed.version} done (report ${done.report}). Waiting for confirmation from ${others([done.party, ...confirmed])}.`
            : "Nobody has reported it done yet."),
      ]
        .filter(Boolean)
        .join(" ");
  const standing = agreed && { version: agreed.version, terms: agreed.terms, by: author(agreed) };
  return {
    id,
    conversation,
    version: current.version,
    terms: current.terms,
    by: author(current),
    ...(done && { report: done.report }),
    status: ended ?? (pending ? "waiting" : done ? "reported" : "agreed"),
    ...(standing && !ended && { agreed: standing }),
    waiting: wait,
    since: ended ? last.at : (pending?.since ?? done?.at ?? current.since),
    parties: roster.map((a, party) => ({
      party,
      member: parties[party]!.member,
      name: a.name,
      owner: a.owner,
      ...(parties[party]!.info.ended ? { state: "ended" } : "here" in a ? { state: a.here ? "here" : "away" } : {}),
      accepted: current.accepted.includes(party),
      said: log
        .filter((s) => s.party === party)
        .map(({ say, version, report, at, note }) => ({
          say,
          version,
          at,
          ...(report && { report }),
          ...(note && { note }),
        })),
    })),
    history: log,
  };
}
export type Agreement = ReturnType<typeof describe>;

function seated(all: Party[], value: unknown) {
  const members: number[] = JSON.parse(String(value));
  return members.map((member) => all.find((p) => p.member === member)!);
}

const source = `FROM agreements a JOIN conversations c ON c.id=a.conversation AND c.closing=0
    LEFT JOIN slack_threads t ON t.context_id=c.id`;
const fields = "a.*, c.project, t.channel, t.thread_ts";

export function* entries(c: Ctx, viewer: string, address?: string, project?: string) {
  const held = address ? conversations.seats(address, project) : undefined;
  yield* records(
    c,
    viewer,
    rows(
      c,
      `SELECT ${fields} ${source}
    ${held ? `WHERE a.closed=0 AND a.conversation IN (${held.sql})` : ""}
    ORDER BY a.number DESC`,
      ...(held?.args ?? []),
    ),
    address,
  );
}

// Counts and page boundaries must use the same audience as the records. Only the
// selected page needs the parties' cards and the words of each statement.
export function catalog(c: Ctx, viewer: string, leads: string[]) {
  const shared = rows(
    c,
    `SELECT channel FROM slack_members JOIN slack_channels USING(channel)
    WHERE person=? AND read_at>=?`,
    viewer,
    c.now() - MEMBERS_FRESH_MS,
  )
    .map((r) => String(r.channel))
    .filter(isChannel);
  const visible = `(EXISTS (SELECT 1 FROM participants WHERE conversation=c.id AND owner=?)
    OR t.channel IN (SELECT value FROM json_each(?)))`;
  const audience = [viewer, JSON.stringify(shared)];
  // A lead link belongs to today's holder of an address, never to the next holder of a name.
  const seats = `JOIN json_each(a.members) m JOIN participants p ON p.member=m.value
    LEFT JOIN directory d ON d.address=p.address JOIN json_each(?) lead ON lead.value=COALESCE(d.name,p.address)`;
  return {
    projects(includeClosed: boolean) {
      return rows(
        c,
        `SELECT c.project, sum(1-a.closed) AS n ${source}
        WHERE ${includeClosed ? "" : "a.closed=0 AND "}${visible} GROUP BY c.project`,
        ...audience,
      ).map((r) => ({ project: String(r.project ?? ""), open: Number(r.n) }));
    },
    byLead() {
      return new Map(
        rows(
          c,
          `SELECT lead.value AS name,count(*) AS n ${source} ${seats}
        WHERE a.closed=0 AND ${visible} GROUP BY lead.value`,
          JSON.stringify(leads),
          ...audience,
        ).map((r) => [String(r.name), Number(r.n)]),
      );
    },
    list(project: string, lead: string) {
      const where = `${source} ${lead ? seats : ""} WHERE ${visible}
        ${project ? "AND lower(c.project)=lower(?)" : ""} ${lead ? "AND a.closed=0 AND lead.value=?" : ""}`;
      const args = [
        ...(lead ? [JSON.stringify(leads)] : []),
        ...audience,
        ...(project ? [project] : []),
        ...(lead ? [lead] : []),
      ];
      const counts = new Map(
        rows(c, `SELECT a.status,count(*) AS n ${where} GROUP BY a.status`, ...args).map((r) => [
          String(r.status),
          Number(r.n),
        ]),
      );
      return {
        counts,
        page(filter: string, start: number, size: number) {
          return records(
            c,
            viewer,
            rows(
              c,
              `SELECT ${fields} ${where} ${filter ? "AND a.status=?" : ""}
          ORDER BY a.closed, CASE WHEN a.closed THEN -a.since ELSE a.since END, a.number DESC LIMIT ? OFFSET ?`,
              ...args,
              ...(filter ? [filter] : []),
              size,
              start,
            ),
          );
        },
      };
    },
  };
}

function* records(c: Ctx, viewer: string, selected: Row[], address?: string) {
  const cache = new Map<string, Party[]>();
  for (const row of selected) {
    const conversation = String(row.conversation);
    const all = cache.get(conversation) ?? conversations.participants(c, conversation);
    cache.set(conversation, all);
    const audience = conversations.access(
      c,
      viewer,
      String(row.channel ?? ""),
      all.some((p) => p.info.owner === viewer),
      all[0]!.info.owner,
    );
    if (!audience.visible) continue;
    const id = "A-" + row.number;
    const parties = seated(all, row.members);
    if (address && !parties.some((p) => p.address === address)) continue;
    yield {
      // Ordinary peer news only needs to know whether a party has ended.
      get agreement() {
        return describe(c, viewer, id, conversation, parties, history(c, id));
      },
      parties,
      project: String(row.project ?? ""),
      thread: audience.link && row.thread_ts ? { channel: String(row.channel), ts: String(row.thread_ts) } : null,
    };
  }
}

const invalid = (message: string) => ({ ok: false as const, error: "invalid" as const, message });
const missing = {
  ok: false as const,
  error: "not_found" as const,
  message: "No such agreement here. Call agreement with agent alone to list yours.",
};

function propose(
  c: Ctx,
  viewer: string,
  me: string,
  address: string,
  conversation: string,
  terms: string,
  others?: string[],
): Result<{ agreement: Agreement }> {
  const all = conversations.participants(c, conversation);
  const self = all.find((p) => p.address === address);
  if (!self || self.info.ended)
    return invalid("Propose in a conversation you take part in. Call conversation to list yours.");
  const nameOf = (name: string) => (/^T-[1-9]\d*$/.test(name) ? name : name.toLowerCase());
  const wanted = others?.map(nameOf);
  // A name in this conversation still belongs to its participant even if a host has since taken it.
  const names = wanted ? all.map((p) => nameOf(conversations.described(c, viewer, p).name)) : [];
  const parties = all.filter((p, i) => !wanted || p === self || wanted.includes(names[i]!));
  if (
    parties.some((p) => p.tasksOnly) ||
    wanted?.some(
      (name) =>
        !names.includes(name) && directory.visible(c, viewer, undefined, name).some(conversations.takesTasksOnly),
    )
  )
    return invalid(conversations.useTask);
  if (
    parties.length < 2 ||
    (wanted &&
      (new Set(wanted).size !== wanted.length ||
        wanted.some((name) => name === me || names.filter((n) => n === name).length !== 1)))
  )
    return invalid("Give each other participant once in with. Call conversation to see their names.");
  const members = JSON.stringify(parties.map((p) => p.member));
  // There can be several open commitments between the same parties. A retry names the
  // original proposal even if another has arrived since.
  const existing = first(
    c,
    `SELECT a.number FROM agreements a JOIN events e
      ON e.type='agreement' AND json_extract(e.data,'$.agreement')='A-'||a.number
      WHERE a.conversation=? AND a.members=? AND (a.closed=0 OR e.at>=?)
      AND json_extract(e.data,'$.statement.say')='propose'
      AND json_extract(e.data,'$.statement.member')=? AND json_extract(e.data,'$.statement.terms')=? LIMIT 1`,
    conversation,
    members,
    c.now() - 10 * 60_000,
    self.member,
    terms,
  );
  if (existing) {
    const key = "A-" + existing.number;
    const prior = history(c, key);
    return { ok: true, agreement: describe(c, viewer, key, conversation, parties, prior) };
  }
  const why = tripped(c, conversation);
  if (why) return { ok: false, error: "too_busy", message: why };
  const number = first(
    c,
    "INSERT INTO agreements(conversation,members) VALUES (?,?) RETURNING number",
    conversation,
    members,
  )!.number;
  return write(c, viewer, "A-" + number, conversation, parties, [], {
    party: parties.indexOf(self),
    member: self.member,
    speaker: conversations.speaker(c, conversation, self),
    say: "propose",
    version: 1,
    terms,
    at: c.now(),
  });
}

// Compare the request with what this member said, even if the agreement has since moved on.
// Once a report is disputed the same words can report completion again. Likewise a rejected
// change can be proposed anew when the version it answered is back on the table.
function retry(
  log: Statement[],
  member: number,
  task: string | undefined,
  d: Input,
  current: ReturnType<typeof state>,
) {
  const prior = log.findLast(
    (s) =>
      s.member === member &&
      s.task === task &&
      s.say === d.say &&
      (s.fromVersion ?? s.version) === d.version &&
      s.terms === d.terms &&
      s.note === d.note &&
      (s.say === "done" || s.report === d.report),
  );
  if (!prior) return false;
  if (prior.say === "done" && current.agreed?.version === d.version) return current.done === prior;
  if (prior.say === "change" && current.current.version === d.version) return false;
  return true;
}

// Refresh shared channels before looking up names. After that a party's check, answer,
// event and deliveries run together without yielding to another answer.
export async function call(
  c: Ctx,
  viewer: string,
  me: string,
  d: Input,
  read?: Read,
): Promise<Result<Record<string, unknown>>> {
  const address = conversations.identity(c, me);
  if (!address) return missing;
  if (read) await directory.learn(c, read);
  if (conversations.identity(c, me) !== address) return missing;
  const { id, say, version, terms, note, report } = d;
  if ((say === "confirm" || say === "not_done") !== !!report)
    return invalid("Give the report number with confirm or not_done only. Read the agreement with id alone first.");
  if (!id) {
    if (say || version || note) return invalid("Give id, version and say to answer an agreement.");
    if (!d.conversation && !terms && !d.with)
      return { ok: true, agreements: Array.from(entries(c, viewer, address), (e) => e.agreement) };
    if (!d.conversation || !terms) return invalid("Give conversation and terms to propose an agreement.");
    if (me.startsWith("T-")) return missing;
    const moved = conversations.moved(c, address, d.conversation);
    if (moved) return invalid(moved);
    return propose(c, viewer, me, address, d.conversation, terms, d.with);
  }
  if (d.conversation || d.with || (say === "change") !== !!terms || (!say && (note || version)))
    return invalid("Give id alone to read. Answer with id, version and say. Only change takes new terms.");
  if (say === "not_done" && !note) return invalid("Give a note saying what still needs to happen.");
  const row = first(c, "SELECT * FROM agreements WHERE number=?", id.slice(2));
  if (!row) return missing;
  const conversation = String(row.conversation);
  const moved = say && conversations.moved(c, address, conversation);
  if (moved) return invalid(moved);
  const all = say
    ? conversations.participants(c, conversation)
    : await conversations.readable(c, viewer, me, conversation, address, read);
  if (!all.length || conversations.identity(c, me) !== address) return missing;
  const parties = seated(all, row.members);
  const party = parties.findIndex((p) => p.address === address);
  if (
    me.startsWith("T-") &&
    row.closed &&
    !first(c, "SELECT 1 FROM json_each((SELECT agreements FROM handoffs WHERE task=?)) WHERE value=?", me, id)
  )
    return missing;
  if ((say || me.startsWith("T-")) && party < 0) return missing;
  const log = history(c, id);
  if (!log.length) return missing;
  const result = () => ({ ok: true as const, agreement: describe(c, viewer, id, conversation, parties, log) });
  if (!say) return result();
  if (!version) return invalid("Give the version you are answering. Read the agreement with id alone first.");
  const self = parties[party]!;
  if (self.tasksOnly) return invalid(conversations.useTask);
  if (self.info.ended) return invalid("Resume this session before answering.");
  // A task has a voice of its own even though the party and its earlier votes stand.
  const member = self.member,
    task = me.startsWith("T-") ? me : undefined;
  const s = state(log, parties.length);
  if (retry(log, member, task, d, s)) return result();
  if (report && s.done && report !== s.done.report)
    return invalid(
      `Read ${id} again. Check report ${s.done.report} for v${s.agreed!.version}:\n${quote(s.agreed!.terms)}`,
    );
  if (version !== s.current.version)
    return invalid(`Read ${id} again. The current version is ${s.current.version}:\n${quote(s.current.terms)}`);
  if (s.ended) return invalid(`${id} is ${s.ended}. Give id alone to read its history.`);
  switch (say) {
    case "accept":
      if (s.current.accepted.includes(party)) return invalid("You already accepted this version.");
      break;
    case "decline":
      if (!s.pending || s.pending.accepted.includes(party))
        return invalid("You already accepted. Use withdraw to ask to end it.");
      break;
    case "withdraw":
      if (s.pending && (s.pending.accepted.length !== 1 || s.pending.accepted[0] !== party))
        return invalid("Only the proposer can withdraw before anyone else accepts. Resolve the proposal first.");
      if (!s.pending && s.withdrawing.includes(party)) return invalid("You already asked to end this version.");
      break;
    case "change":
      if (terms === s.current.terms) return invalid("Give different terms for a change.");
      break;
    case "done":
    case "confirm":
    case "not_done":
      if (s.pending) return invalid("Resolve the proposed terms with accept or decline first.");
      if (say === "done") {
        if (s.done)
          return invalid(
            s.done.party === party
              ? `Already reported done (report ${s.done.report}). Only another party can check it.`
              : `Already reported done. Check the terms and give report ${s.done.report} with confirm or not_done with a note.`,
          );
      } else {
        if (!s.done || s.done.party === party)
          return invalid("Only another party can check a done report. Read the agreement again.");
        if (say === "confirm" && s.confirmed.includes(party)) return invalid("You already confirmed this report.");
      }
  }
  const why = tripped(c, conversation);
  if (why) return { ok: false, error: "too_busy", message: why };
  return write(c, viewer, id, conversation, parties, log, {
    party,
    member,
    ...(task && { task }),
    speaker: conversations.speaker(c, conversation, self),
    say,
    version: say === "change" ? s.latest + 1 : version,
    ...(say === "change" && { fromVersion: version }),
    ...(say === "done" ? { report: s.reports + 1 } : report && { report }),
    at: c.now(),
    ...(terms && { terms }),
    ...(note && { note }),
  });
}

function write(
  c: Ctx,
  viewer: string,
  id: string,
  conversation: string,
  parties: Party[],
  log: Statement[],
  s: Statement,
) {
  log.push(s);
  const agreement = describe(c, viewer, id, conversation, parties, log);
  const { status } = agreement;
  const closed = status === "settled" || status === "ended";
  const action = `${words[s.say]} ${id} v${s.version}`;
  const text =
    action +
    (s.terms ? "\n" + quote(s.terms) : "") +
    (s.note ? "\n" + quote(s.note) : "") +
    (closed ? " " + agreement.waiting : "");
  // A private name stays out of the thread. If even the old name belongs to
  // someone else now, identify the speaker by their place in the conversation.
  const sender = parties[s.party]!;
  const reused =
    s.speaker !== sender.info.name &&
    first(c, "SELECT 1 FROM agents WHERE name=? AND (session IS NOT NULL OR kind!='session')", s.speaker);
  const actor = reused ? `member ${s.member} of ${conversation}` : s.speaker;
  record(c, null, "agreement", `agent:${actor}`, { agreement: id, statement: s, text }, conversation);
  c.sql.exec("UPDATE conversations SET last_at=? WHERE id=?", s.at, conversation);
  c.sql.exec(
    "UPDATE agreements SET closed=?,status=?,since=? WHERE number=?",
    closed ? 1 : 0,
    closed ? "closed" : status,
    agreement.since,
    id.slice(2),
  );
  // A task must still be able to read and retry its own answer after it closes a new agreement.
  if (s.say === "propose")
    for (const p of parties)
      if (p.address.startsWith("T-"))
        c.sql.exec(
          "UPDATE handoffs SET agreements=json_insert(agreements,'$[#]',?) WHERE task=? AND closed IS NULL",
          id,
          p.address,
        );
  if (closed || s.say === "propose") {
    for (const r of rows(
      c,
      `SELECT DISTINCT card FROM handoffs WHERE closed IS NULL AND
      COALESCE(CASE WHEN moved IS NOT NULL THEN task END,address) IN (SELECT value FROM json_each(?))`,
      JSON.stringify(parties.map((p) => p.address)),
    ))
      record(c, null, "handoff", "hub", {}, String(r.card));
  }
  const proposal = log.find((x) => x.version === s.version && x.terms)!;
  for (const [seat, p] of parties.entries()) {
    if (seat === s.party || p.tasksOnly) continue;
    // Waiting lines can name a third party. Compose them for the recipient, too.
    const recipient = p.info.owner === viewer ? agreement : describe(c, p.info.owner, id, conversation, parties, log);
    const speaker = recipient.parties[s.party]!.name;
    const from = `${speaker} (${whose(c, p.info.owner, viewer)})`;
    const body =
      `${from} ${action} in ${conversation}. Terms from ${proposal.speaker}:\n${quote(proposal.terms!)}` +
      (s.note ? "\nNote:\n" + quote(s.note) : "");
    const answer = status === "waiting" && !agreement.parties[seat]!.accepted;
    const lines = [body];
    if (status === "waiting" && agreement.agreed)
      lines.push(`Agreed v${agreement.agreed.version} still stands.`, quote(agreement.agreed.terms));
    if (!answer) lines.push(nextStep(recipient, s));
    deliver(
      c,
      p.info.name,
      "message",
      null,
      {
        from: speaker,
        conversation,
        agreement: id,
        version: s.version,
        answer,
        text: lines.join("\n"),
      },
      { address: p.address, conversation },
    );
  }
  return { ok: true as const, agreement };
}

function nextStep(a: Agreement, s: Statement) {
  if (a.agreed && a.version !== s.version) return `Agreed v${a.version} still stands. ${a.waiting}\n${quote(a.terms)}`;
  if (s.say === "done")
    return `Check the terms yourself. Use agreement with id ${a.id}, version ${s.version}, report ${s.report} and say "confirm" or "not_done" with a note.`;
  if (a.status === "agreed" && s.say !== "withdraw") return "Agreed.";
  return a.waiting;
}

export function introduction(a: Agreement) {
  const lines = [
    `${a.id} in ${a.conversation} · ${a.parties.map((p) => p.name + (!p.state || p.state === "here" ? "" : " (" + p.state + ")")).join(", ")}`,
  ];
  if (a.status === "waiting") {
    lines.push(
      `Proposed v${a.version} by ${a.by}. ${a.agreed ? "" : "Nothing agreed yet. "}${a.waiting}`,
      quote(a.terms),
    );
    if (a.agreed)
      lines.push(
        `Agreed v${a.agreed.version} still stands, in the words of ${a.agreed.by}.` +
          (a.report ? ` Report ${a.report} awaits a check.` : ""),
        quote(a.agreed.terms),
      );
  } else lines.push(`Agreed v${a.version}, in the words of ${a.by}. ${a.waiting}`, quote(a.terms));
  return lines.join("\n");
}
