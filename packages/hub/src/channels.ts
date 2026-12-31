// What is attached to a Slack channel: the projects that work opened there is for, and the hosts their owners
// let the people of that channel ask. And who those people are, as Slack says, kept briefly.
//
// A host is its owner's. Offering it in a channel lets the people there ask, and each request still waits for
// the owner's yes (routing.ts). A pool is attached to a channel too, but who may use it is the pool's own list
// (pools.ts), so nothing about a pool depends on what Slack says of a channel.
import { PROJECT } from "@hypha/protocol";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";

/** A channel people share, public or private. A direct message is not one: work opened there is personal. */
export const isChannel = (id: string | null | undefined): id is string => !!id && /^[CG][A-Z0-9]+$/.test(id);

// ---------- projects ----------

export const projects = (c: Ctx, channel: string): string[] =>
  rows(c, "SELECT project FROM channel_projects WHERE channel = ? ORDER BY project", channel).map(
    (r) => r.project as string,
  );

/** The project of this name attached to a channel, as it was attached, whatever the case it is asked in. */
export const project = (c: Ctx, channel: string, name: string): string | undefined =>
  projects(c, channel).find((p) => p.toLowerCase() === name.toLowerCase());

// ---------- hosts offered ----------

export interface Offered {
  host: string;
  guests: boolean;
  outside: boolean;
}

export const offered = (c: Ctx, channel: string): Offered[] =>
  rows(c, "SELECT * FROM channel_hosts WHERE channel = ? ORDER BY host", channel).map((r) => ({
    host: r.host as string,
    guests: !!r.guests,
    outside: !!r.outside,
  }));

export const offeredIn = (c: Ctx, channel: string, host: string): Offered | undefined =>
  offered(c, channel).find((o) => o.host === host);

/** A host that stops being its owner's to offer (it joined a pool) is offered nowhere. */
export const withdrawEverywhere = (c: Ctx, host: string): void => {
  c.sql.exec("DELETE FROM channel_hosts WHERE host = ?", host);
};

// ---------- who is in a channel, read from Slack ----------

/** Ask Slack something. Resolves to its reply: `ok: false` when it did not work. */
export type Read = (method: string, params: Record<string, string>) => Promise<Record<string, any>>;

/** How long a reading is believed. Short for a channel, whose people change; longer for what kind of person someone is. */
export const MEMBERS_FRESH_MS = 5 * 60_000;
export const PERSON_FRESH_MS = 60 * 60_000;
/** Slack gives a channel's people a page at a time. Past this many pages the reading is kept as partial. */
export const MAX_PAGES = 30;
const PAGE = 1000;

/** A full member of the workspace, a guest in it, or someone from outside it (another workspace, a removed account, a bot). */
export type Kind = "member" | "guest" | "outside";

/**
 * Read from Slack who is in a channel and what kind of person this is, unless what is kept is still fresh.
 * A reading that failed keeps nothing, so what was not learned stays unknown, and unknown counts as no.
 */
export async function learnMembers(c: Ctx, read: Read, channel: string): Promise<void> {
  const readAt = () => first(c, "SELECT read_at FROM slack_channels WHERE channel = ?", channel)?.read_at as number;
  // A reading is as old as its question. Two can be under way at once, and the earlier may be answered last.
  const asked = c.now(),
    before = readAt();
  if (before === undefined || asked - before > MEMBERS_FRESH_MS) {
    const members: string[] = [];
    let cursor = "",
      whole = false,
      failed = false;
    for (let page = 0; page < MAX_PAGES && !whole; page++) {
      const r = await read("conversations.members", { channel, limit: String(PAGE), ...(cursor && { cursor }) }).catch(
        () => ({ ok: false }) as Record<string, any>,
      );
      if (!r.ok || !Array.isArray(r.members)) {
        failed = true;
        break;
      }
      members.push(...r.members.map(String));
      cursor = String(r.response_metadata?.next_cursor ?? "");
      whole = !cursor;
    }
    if (!failed && !(readAt() >= asked)) {
      c.sql.exec("DELETE FROM slack_members WHERE channel = ?", channel);
      for (const m of new Set(members))
        c.sql.exec("INSERT INTO slack_members (channel, person) VALUES (?, ?)", channel, m);
      c.sql.exec(
        "INSERT INTO slack_channels (channel, read_at, whole) VALUES (?, ?, ?) ON CONFLICT (channel) DO UPDATE SET read_at = excluded.read_at, whole = excluded.whole",
        channel,
        asked,
        whole ? 1 : 0,
      );
    }
  }
}

export async function learn(c: Ctx, read: Read, workspace: string, channel: string, person: string): Promise<void> {
  await learnMembers(c, read, channel);
  await learnPerson(c, read, workspace, person);
}
/** In an organisation of several workspaces a person's home may be another one: they are of this one when Slack lists it. */
const ofWorkspace = (user: Record<string, any>, workspace: string): boolean =>
  user.team_id === workspace ||
  (Array.isArray(user.enterprise_user?.teams) && user.enterprise_user.teams.includes(workspace));
/** Slack says this person is an admin or an owner of the workspace. Asked each time: it opens the hub's own page. */
export async function isAdmin(read: Read, workspace: string, person: string): Promise<boolean> {
  const r = await read("users.info", { user: person }).catch(() => ({ ok: false }) as Record<string, any>);
  const u = r.ok ? (r.user as Record<string, any> | undefined) : undefined;
  return !!u && !u.deleted && ofWorkspace(u, workspace) && (u.is_admin === true || u.is_owner === true);
}

/** What kind of person this is, and what they are called. */
export async function learnPerson(c: Ctx, read: Read, workspace: string, person: string): Promise<void> {
  const u = first(c, "SELECT read_at FROM slack_users WHERE person = ?", person);
  if (!u || c.now() - (u.read_at as number) > PERSON_FRESH_MS) {
    const r = await read("users.info", { user: person }).catch(() => ({ ok: false }) as Record<string, any>);
    const user = r.ok ? (r.user as Record<string, any> | undefined) : undefined;
    if (user) {
      // Anything that is not plainly a person of this workspace is outside it: someone from another organisation in
      // a shared channel, a removed account, a bot.
      const outside = !!user.deleted || !!user.is_bot || !!user.is_stranger || !ofWorkspace(user, workspace);
      const kind: Kind = outside ? "outside" : user.is_restricted || user.is_ultra_restricted ? "guest" : "member";
      c.sql.exec(
        "INSERT INTO slack_users (person, kind, read_at) VALUES (?, ?, ?) ON CONFLICT (person) DO UPDATE SET kind = excluded.kind, read_at = excluded.read_at",
        person,
        kind,
        c.now(),
      );
      const name = String(user.profile?.display_name || user.real_name || "").trim();
      if (name) people.sawPerson(c, person, name);
    }
  }
}

/** What a channel is called and whether Hypha is in it, kept in memory: only a form's list of channels needs it. */
const looked = new WeakMap<Ctx, Map<string, { at: number; name: string; member: boolean }>>();
export async function learnName(c: Ctx, read: Read, channel: string): Promise<void> {
  const kept = looked.get(c) ?? new Map();
  looked.set(c, kept);
  if (named(c, channel)) return;
  // As with the members: as old as its question, and an earlier one may be answered last.
  const at = c.now();
  const r = await read("conversations.info", { channel }).catch(() => ({ ok: false }) as Record<string, any>);
  if ((kept.get(channel)?.at ?? -1) >= at) return;
  if (r.ok && r.channel)
    kept.set(channel, {
      at,
      name: String(r.channel.name ?? channel),
      member: r.channel.is_member === true && !r.channel.is_archived,
    });
  // Slack says this of a private channel that Hypha is not in.
  else if (r.error === "channel_not_found") kept.set(channel, { at, name: channel, member: false });
}
export function named(c: Ctx, channel: string) {
  const kept = looked.get(c)?.get(channel);
  return kept && c.now() - kept.at <= MEMBERS_FRESH_MS ? kept : undefined;
}

/** Is this person in the channel, by a reading that is still fresh? Not known counts as no. */
export function inChannel(c: Ctx, channel: string, person: string): boolean {
  const ch = first(c, "SELECT read_at FROM slack_channels WHERE channel = ?", channel);
  if (!ch || c.now() - (ch.read_at as number) > MEMBERS_FRESH_MS) return false;
  return !!first(c, "SELECT 1 FROM slack_members WHERE channel = ? AND person = ?", channel, person);
}

/** What kind of person this is, by a reading that is still fresh. Null: not known. */
export function kind(c: Ctx, person: string): Kind | null {
  const u = first(c, "SELECT kind, read_at FROM slack_users WHERE person = ?", person);
  return u && c.now() - (u.read_at as number) <= PERSON_FRESH_MS ? (u.kind as Kind) : null;
}

/** Why this person may not ask a host offered in this channel, if they may not. */
export function refusal(c: Ctx, channel: string, person: string, o: Offered): string | null {
  const k = kind(c, person);
  if (!inChannel(c, channel, person)) {
    const reading = first(c, "SELECT whole, read_at FROM slack_channels WHERE channel = ?", channel);
    if (reading?.whole === 0 && c.now() - Number(reading.read_at) <= MEMBERS_FRESH_MS)
      return `Slack did not confirm that <@${person}> is in <#${channel}>. Hypha could read only the first ${MAX_PAGES} pages of channel members, and \`${o.host}\` is offered only to confirmed members.`;
  }
  if (!inChannel(c, channel, person) || !k)
    return `Slack did not confirm that <@${person}> is in <#${channel}>, and \`${o.host}\` is offered only to the people in it.`;
  if (k === "guest" && !o.guests)
    return `<@${person}> is a guest in this workspace, and \`${o.host}\` is not offered to guests.`;
  if (k === "outside" && !o.outside)
    return `<@${person}> is from outside this workspace, and \`${o.host}\` is not offered to people outside it.`;
  return null;
}

// ---------- commands ----------

/** What is attached to a channel, in words. `pools` is the line pools.ts gives for it. */
export function here(c: Ctx, channel: string, pools: string): string {
  const ps = projects(c, channel).map((p) => `\`${p}\``);
  const hosts = offered(c, channel).map(
    (o) =>
      `\`${o.host}\` (<@${people.agent(c, o.host)?.owner ?? "?"}>'s${o.guests ? ", guests too" : ""}${o.outside ? ", people outside the workspace too" : ""})`,
  );
  return [
    "*In this channel*",
    `Projects: ${ps.join(", ") || "none attached (`/hypha project add owner/name`)"}`,
    `Pools: ${pools || "none attached (`/hypha pool attach <name>`)"}`,
    `Hosts offered to the people here: ${hosts.join(", ") || "none (`/hypha offer <host>`, by its owner)"}`,
    "Work opened here runs on the opener's own host first, then on a pool they are on the list of, then on a host offered here once its owner says yes.",
  ].join("\n");
}

/** `/hypha project …`, `/hypha offer …`, `/hypha withdraw …`. */
export function command(c: Ctx, user: string, channel: string, verb: string, rest: string): string {
  if (!isChannel(channel))
    return "Type this in the channel it is about. In a direct message there is nothing to attach to.";
  const words = rest.split(/\s+/).filter(Boolean);

  if (verb === "project") {
    const [op = "", name = ""] = words;
    if ((op !== "add" && op !== "remove") || !PROJECT.test(name))
      return "`/hypha project add owner/name` attaches a project to this channel · `/hypha project remove owner/name` takes it off.";
    if (op === "add") {
      if (!project(c, channel, name))
        c.sql.exec(
          "INSERT INTO channel_projects (channel, project, added_by, at) VALUES (?, ?, ?, ?)",
          channel,
          name,
          user,
          c.now(),
        );
    } else c.sql.exec("DELETE FROM channel_projects WHERE channel = ? AND lower(project) = lower(?)", channel, name);
    const now = projects(c, channel);
    // Slack takes the command in any channel, also where nothing said to Hypha would reach it.
    const out =
      op === "add" && named(c, channel)?.member === false
        ? "\n:warning: Hypha is not in this channel yet, so work asked for here does not reach it. Type `/invite` and choose its app."
        : "";
    return `${op === "add" ? `\`${name}\` is attached here.` : `\`${name}\` is no longer attached here.`} ${now.length === 1 ? `Work opened in this channel is for \`${now[0]}\` unless it says otherwise.` : now.length ? `Projects here: ${now.map((p) => `\`${p}\``).join(", ")}. With more than one, work must say which it is for.` : "No project is attached here now."}${out}`;
  }

  const name = (words[0] ?? "").toLowerCase(),
    host = name ? people.agent(c, name) : undefined;
  if (!name)
    return "`/hypha offer <host> [guests] [outside]` lets the people in this channel ask your host; each request waits for your yes · `/hypha withdraw <host>` takes it back.";
  if (!host || host.kind !== "host") return `There is no host named \`${name}\`.`;
  if (host.owner !== user) return `\`${name}\` is <@${host.owner}>'s. Only they can ${verb} it.`;
  if (verb === "withdraw") {
    c.sql.exec("DELETE FROM channel_hosts WHERE channel = ? AND host = ?", channel, name);
    return `\`${name}\` is no longer offered here. Only you can give it work from this channel now.`;
  }
  const pool = first(c, "SELECT pool FROM pool_hosts WHERE host = ?", name)?.pool as string | undefined;
  if (pool)
    return `\`${name}\` is in pool \`${pool}\`. A pool's host is reached through the pool: \`/hypha pool attach ${pool}\`.`;
  const flags = words.slice(1).map((w) => w.toLowerCase());
  if (flags.some((f) => f !== "guests" && f !== "outside"))
    return "After the host's name say only `guests`, `outside`, both or neither.";
  const guests = flags.includes("guests"),
    outside = flags.includes("outside");
  c.sql.exec(
    "INSERT INTO channel_hosts (channel, host, added_by, at, guests, outside) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (channel, host) DO UPDATE SET guests = excluded.guests, outside = excluded.outside, at = excluded.at",
    channel,
    name,
    user,
    c.now(),
    guests ? 1 : 0,
    outside ? 1 : 0,
  );
  const without = projects(c, channel).filter((p) => people.lacksKey(host, p));
  return `The people in this channel can now ask \`${name}\`${guests || outside ? ` (${[guests && "guests of the workspace too", outside && "people from outside it too"].filter(Boolean).join(", ")})` : ", guests and people from outside the workspace excepted"}. Nothing runs until you say yes to each request. \`/hypha withdraw ${name}\` takes it back.${without.length ? `\n:warning: It cannot run their work on ${without.map((p) => `\`${p}\``).join(", ")} yet: other people's work runs only on a key you lend it, never on your own sign-in. Add one under *Sandbox → Secrets* on that host's page.` : ""}`;
}
