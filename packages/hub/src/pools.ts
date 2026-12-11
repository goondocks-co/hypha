// Pools: hosts that run on shared keys, for the people on the pool's list.
//
// A pool has a name, people who run it, hosts, a budget for 30 days and a share of it for each person. Its
// keys live on its hosts. Who may use it is its own list, kept by the people who run it: being in a channel a
// pool is attached to lets a person see its work, not use it, so a public channel is safe. Work on a pool
// waits for nobody's approval.
import { first, rows, type Ctx } from "./db";
import * as channels from "./channels";
import * as people from "./people";
import * as usage from "./usage";

const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;
const RESERVED = ["create", "list", "attach", "detach", "help"];

const exists = (c: Ctx, pool: string): boolean => !!first(c, "SELECT 1 FROM pools WHERE name = ?", pool);
/** The pool a host is in. A host is in one at most. */
export const of = (c: Ctx, host: string): string | undefined =>
  first(c, "SELECT pool FROM pool_hosts WHERE host = ?", host)?.pool as string | undefined;
export const attached = (c: Ctx, channel: string): string[] =>
  rows(c, "SELECT pool FROM channel_pools WHERE channel = ? ORDER BY pool", channel).map((r) => r.pool as string);
export const isAttached = (c: Ctx, channel: string, pool: string): boolean =>
  !!first(c, "SELECT 1 FROM channel_pools WHERE channel = ? AND pool = ?", channel, pool);
/** Is this person one of those who run the pool? */
export const runs = (c: Ctx, pool: string, person: string): boolean =>
  !!first(c, "SELECT 1 FROM pool_people WHERE pool = ? AND person = ? AND runs = 1", pool, person);
/** May this person use the pool? The people who run it may, and whoever they put on its list. */
export const onList = (c: Ctx, pool: string, person: string): boolean =>
  !!first(c, "SELECT 1 FROM pool_people WHERE pool = ? AND person = ?", pool, person);

/**
 * May this person change the price list? Every pool's budget is counted with it, so once there is a pool
 * only the people who run one may. Before there is any, a price changes only what `/hypha usage` shows.
 */
export const mayPrice = (c: Ctx, person: string): boolean =>
  !first(c, "SELECT 1 FROM pools LIMIT 1") ||
  !!first(c, "SELECT 1 FROM pool_people WHERE person = ? AND runs = 1", person);

export interface Block {
  error: "not_yours" | "over_budget";
  message: string;
}

/** Why a pool will not take work from this person now, if it will not. */
export function block(c: Ctx, pool: string, person: string | null): Block | null {
  const p = first(c, "SELECT budget, share FROM pools WHERE name = ?", pool);
  if (!p) return { error: "not_yours", message: `There is no pool named \`${pool}\`.` };
  if (!person || !onList(c, pool, person))
    return {
      error: "not_yours",
      message: `${person ? `<@${person}>` : "This person"} is not on pool \`${pool}\`'s list. The people who run it can add them: \`/hypha pool ${pool} member add @person\`.`,
    };
  const spent = usage.used(c, { pool }),
    all = usage.total(spent).usd;
  if (p.budget != null && all >= Number(p.budget))
    return {
      error: "over_budget",
      message: `Pool \`${pool}\` has used its budget (${usage.usd(all)} of ${usage.usd(Number(p.budget))} in the last 30 days).`,
    };
  const mine = usage.total(spent.filter((u) => u.person === person)).usd;
  if (p.share != null && mine >= Number(p.share))
    return {
      error: "over_budget",
      message: `<@${person}> has used their share of pool \`${pool}\` (${usage.usd(mine)} of ${usage.usd(Number(p.share))} in the last 30 days).`,
    };
  return null;
}

/** A pool, in words. */
function text(c: Ctx, name: string): string {
  const p = first(c, "SELECT budget, share FROM pools WHERE name = ?", name);
  if (!p) return `There is no pool named \`${name}\`.`;
  const who = (running: number) =>
    rows(c, "SELECT person FROM pool_people WHERE pool = ? AND runs = ? ORDER BY person", name, running).map(
      (r) => `<@${r.person}>`,
    );
  const members = who(0);
  const hosts = rows(c, "SELECT host FROM pool_hosts WHERE pool = ? ORDER BY host", name).map(
    (r) => `\`${r.host}\`${people.agent(c, r.host as string)?.here ? "" : " (not here now)"}`,
  );
  const chans = rows(c, "SELECT channel FROM channel_pools WHERE pool = ? ORDER BY channel", name).map(
    (r) => `<#${r.channel}>`,
  );
  const spent = usage.used(c, { pool: name }),
    all = usage.total(spent),
    left = usage.notCounted(all);
  const each = [...usage.sum(spent, (u) => u.person ?? "")]
    .sort((a, b) => b[1].usd - a[1].usd)
    .map(
      ([person, t]) =>
        `• ${person ? `<@${person}>` : "someone"}: ${t.tasks.size} task${t.tasks.size === 1 ? "" : "s"}, ${usage.usd(t.usd)}${p.share != null ? ` of ${usage.usd(Number(p.share))}` : ""}`,
    );
  return [
    `*Pool \`${name}\`*`,
    `Run by: ${who(1).join(", ") || "nobody"}`,
    `May use it: the people who run it${members.length ? `, ${members.join(", ")}` : ` and nobody else (\`/hypha pool ${name} member add @person\`)`}`,
    `Hosts: ${hosts.join(", ") || `none (\`/hypha pool ${name} host add <host>\`)`}`,
    `Attached to: ${chans.join(", ") || `no channel (\`/hypha pool attach ${name}\` in one)`}`,
    `Budget, 30 days: ${p.budget != null ? `${usage.usd(all.usd)} of ${usage.usd(Number(p.budget))} used` : `none set, ${usage.usd(all.usd)} used`}`,
    `Each person's share: ${p.share != null ? usage.usd(Number(p.share)) : "no limit"}`,
    ...(left ? [left] : []),
    ...each,
  ].join("\n");
}

/** Who a command means: a mention as Slack sends it, a member ID, or a name as Hypha knows it. */
function person(c: Ctx, raw: string): string | undefined {
  return (
    raw.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>$/)?.[1] ??
    (/^[UW][A-Z0-9]+$/.test(raw) ? raw : undefined) ??
    (first(c, "SELECT id FROM people WHERE lower(name) = ?", raw.replace(/^@/, "").toLowerCase())?.id as
      string | undefined)
  );
}

const HELP =
  "`/hypha pool create <name>` · `/hypha pool <name>` · `/hypha pool <name> host add|remove <host>` · `/hypha pool <name> budget <dollars|none>` · `/hypha pool <name> share <dollars|none>` · `/hypha pool <name> admin add|remove @person` · `/hypha pool <name> member add|remove @person` · `/hypha pool attach|detach <name>` · `/hypha pool list`";

/** `/hypha pool …`: make a pool, give it hosts, a budget and people, and attach it to a channel. */
export function command(c: Ctx, user: string, channel: string, rest: string): string {
  const [a = "", b = "", ...more] = rest.split(/\s+/).filter(Boolean),
    op = a.toLowerCase();
  if (!op || op === "help") return HELP;
  if (op === "list") {
    const all = rows(c, "SELECT name FROM pools ORDER BY name").map((r) => `\`${r.name}\``);
    return all.length ? `Pools: ${all.join(", ")}` : "There are no pools yet. `/hypha pool create <name>` makes one.";
  }
  if (op === "create") {
    const name = b.toLowerCase();
    if (!NAME.test(name) || more.length)
      return "A pool's name is up to 31 lower-case letters, digits and hyphens: `/hypha pool create <name>`";
    if (RESERVED.includes(name)) return `\`${name}\` cannot be a pool's name.`;
    if (exists(c, name)) return `There is already a pool named \`${name}\`.`;
    c.sql.exec("INSERT INTO pools (name, added_by, at) VALUES (?, ?, ?)", name, user, c.now());
    c.sql.exec("INSERT INTO pool_people (pool, person, runs) VALUES (?, ?, 1)", name, user);
    return `Made pool \`${name}\`. You run it.\n${text(c, name)}`;
  }
  if (op === "attach" || op === "detach") {
    const name = b.toLowerCase();
    if (!channels.isChannel(channel)) return "Type this in the channel the pool is for.";
    if (!exists(c, name)) return `There is no pool named \`${name}\`.`;
    if (!runs(c, name, user)) return `Only the people who run \`${name}\` can attach it to a channel or take it away.`;
    if (op === "attach")
      c.sql.exec(
        "INSERT OR IGNORE INTO channel_pools (channel, pool, added_by, at) VALUES (?, ?, ?, ?)",
        channel,
        name,
        user,
        c.now(),
      );
    else c.sql.exec("DELETE FROM channel_pools WHERE channel = ? AND pool = ?", channel, name);
    return op === "attach"
      ? `Pool \`${name}\` is attached here. People on its list who open work in this channel can use it, on the pool's keys and with no approval step. Everyone here can see that work.`
      : `Pool \`${name}\` is no longer attached here.`;
  }

  const name = op,
    [what = "", arg = ""] = [b.toLowerCase(), more[0] ?? ""],
    target = more.slice(1).join(" ");
  if (!exists(c, name)) return `There is no pool named \`${name}\`.\n${HELP}`;
  if (!what) return text(c, name);
  if (!runs(c, name, user)) return `Only the people who run \`${name}\` can change it.`;

  if (what === "host" && (arg === "add" || arg === "remove") && target) {
    const h = people.agent(c, target.toLowerCase());
    if (!h || h.kind !== "host") return `There is no host named \`${target}\`.`;
    if (arg === "remove") {
      c.sql.exec("DELETE FROM pool_hosts WHERE host = ? AND pool = ?", h.name, name);
      return text(c, name);
    }
    if (h.owner !== user)
      return `\`${h.name}\` was set up by <@${h.owner}>. Only they can put it in a pool, and they must run the pool too.`;
    if (h.card.pool !== true)
      return `\`${h.name}\` is set up as yours: it runs on your own sign-ins and keys. Set it up as a pool's host first, so it says it runs on shared keys: on its settings page, tick *This is a pool's host* and save.`;
    const inPool = of(c, h.name);
    if (inPool && inPool !== name) return `\`${h.name}\` is already in pool \`${inPool}\`. A host is in one pool.`;
    c.sql.exec(
      "INSERT OR IGNORE INTO pool_hosts (host, pool, added_by, at) VALUES (?, ?, ?, ?)",
      h.name,
      name,
      user,
      c.now(),
    );
    channels.withdrawEverywhere(c, h.name); // it is the pool's now: reached through the pool, by the pool's list
    return text(c, name);
  }
  if ((what === "budget" || what === "share") && /^(?:\$?\d+(?:\.\d+)?|none)$/i.test(arg) && !target) {
    c.sql.exec(
      `UPDATE pools SET ${what === "budget" ? "budget" : "share"} = ? WHERE name = ?`,
      arg.toLowerCase() === "none" ? null : Number(arg.replace("$", "")),
      name,
    );
    return text(c, name);
  }
  if ((what === "member" || what === "admin") && (arg === "add" || arg === "remove") && target) {
    const id = person(c, target);
    if (!id) return `I do not know who \`${target}\` is. Use their @name, or their Slack member ID.`;
    if (arg === "add") {
      c.sql.exec(
        "INSERT INTO pool_people (pool, person, runs) VALUES (?, ?, ?) ON CONFLICT (pool, person) DO UPDATE SET runs = MAX(runs, excluded.runs)",
        name,
        id,
        what === "admin" ? 1 : 0,
      );
    } else if (what === "member") {
      if (runs(c, name, id))
        return `<@${id}> runs \`${name}\`. \`/hypha pool ${name} admin remove <@${id}>\` takes them off.`;
      c.sql.exec("DELETE FROM pool_people WHERE pool = ? AND person = ?", name, id);
    } else {
      if (!runs(c, name, id)) return `<@${id}> does not run \`${name}\`.`;
      if (rows(c, "SELECT 1 FROM pool_people WHERE pool = ? AND runs = 1", name).length < 2)
        return `\`${name}\` needs someone to run it. Add another person first.`;
      // Off the list altogether: whoever still runs it can put them back as someone who may use it.
      c.sql.exec("DELETE FROM pool_people WHERE pool = ? AND person = ?", name, id);
    }
    return text(c, name);
  }
  return HELP;
}
