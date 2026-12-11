// What work used, and what that cost.
//
// A host says what each run of a task used, as totals (protocol: UsageReport). Two figures arrive: what the
// host's own proxy counted from model replies that rode on a key it holds, by model, and what the harness
// said of itself. The first is priced here, from the workspace's price list. The harness's own dollar figure
// is used for a task only when nothing of that task went through a key: then the lead ran on a sign-in and
// its figure is all there is.
//
// A model with no price is never counted silently: its tokens are carried apart and shown as not counted.
import { BUDGET_WINDOW_MS, type Result, type Task, type UsageReport } from "@hypha/protocol";
import { z } from "zod";
import { first, rows, type Ctx } from "./db";
import * as people from "./people";
import * as tasks from "./tasks";

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const REPORT = z.object({
  run: z.number().int().min(1),
  counted: z
    .array(
      z.object({
        secret: z.string().max(200),
        host: z.string().max(200),
        model: z.string().min(1).max(200),
        input: count,
        cached: count,
        written: count,
        output: count,
        calls: count,
      }),
    )
    .max(500),
  reported: z
    .object({
      harness: z.string().max(100),
      input: count,
      cached: count,
      written: count,
      output: count,
      costUsd: z.number().min(0).nullable().optional(),
    })
    .nullable(),
});

/** The report a `usage` post carries, or null when its text is not one. */
export function parse(text: string): UsageReport | null {
  try {
    const r = REPORT.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/**
 * Keep what a run used. Totals, so the report replaces whatever the run said before: said twice, it counts once.
 * A run is its holder's to report: nobody lowers what another host's run used.
 */
export function keep(
  c: Ctx,
  task: Task,
  agent: string,
  r: UsageReport,
  whose: { person: string | null; pool: string | null },
): Result {
  const claimed = tasks.events(c, task.id).find((e) => e.type === "claimed" && e.data.epoch === r.run);
  if (claimed?.actor !== `agent:${agent}`)
    return {
      ok: false,
      error: "not_yours",
      message: `Run ${r.run} of ${task.id} was not ${agent}'s, so ${agent} cannot say what it used.`,
    };
  c.sql.exec("DELETE FROM usage_counted WHERE task_id = ? AND run = ?", task.id, r.run);
  const lines = new Map<string, UsageReport["counted"][number]>();
  for (const x of r.counted) {
    const model = x.model.toLowerCase(),
      k = `${x.secret}\n${x.host}\n${model}`,
      was = lines.get(k);
    lines.set(
      k,
      was
        ? {
            ...was,
            input: was.input + x.input,
            cached: was.cached + x.cached,
            written: was.written + x.written,
            output: was.output + x.output,
            calls: was.calls + x.calls,
          }
        : { ...x, model },
    );
  }
  for (const x of lines.values())
    c.sql.exec(
      "INSERT INTO usage_counted (task_id, run, secret, host, model, input, cached, written, output, calls) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      task.id,
      r.run,
      x.secret,
      x.host,
      x.model,
      x.input,
      x.cached,
      x.written,
      x.output,
      x.calls,
    );
  const h = r.reported;
  if (lines.size) c.sql.exec("INSERT OR IGNORE INTO usage_keyed_runs (task_id, run) VALUES (?, ?)", task.id, r.run);
  else c.sql.exec("DELETE FROM usage_keyed_runs WHERE task_id = ? AND run = ?", task.id, r.run);
  c.sql.exec(
    "INSERT INTO usage_runs (task_id, run, agent, person, pool, channel, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (task_id, run) DO UPDATE SET person = excluded.person, pool = excluded.pool, channel = excluded.channel, at = excluded.at",
    task.id,
    r.run,
    agent,
    whose.person,
    whose.pool,
    task.channel,
    c.now(),
  );
  // A report with no figure from the harness (what a host found left over from a run that died) keeps the one it gave before.
  if (h)
    c.sql.exec(
      "UPDATE usage_runs SET harness = ?, input = ?, cached = ?, written = ?, output = ?, cost_usd = ? WHERE task_id = ? AND run = ?",
      h.harness,
      h.input,
      h.cached,
      h.written,
      h.output,
      h.costUsd ?? null,
      task.id,
      r.run,
    );
  return { ok: true };
}

// ---------- prices ----------

/** Dollars per million tokens. */
export interface Price {
  model: string;
  input: number;
  cached: number;
  output: number;
}
/** Writing to a cache is charged at this many times the input price: the five-minute cache, which is what is assumed. */
export const CACHE_WRITE = 1.25;

export const prices = (c: Ctx): Price[] =>
  rows(c, "SELECT model, input, cached, output FROM prices ORDER BY model").map((r) => ({
    model: r.model as string,
    input: r.input as number,
    cached: r.cached as number,
    output: r.output as number,
  }));

/** A model's price. A service may answer with a dated name: the longest priced name it begins with applies. */
export function priceOf(list: Price[], model: string): Price | undefined {
  const m = model.toLowerCase();
  return (
    list.find((p) => p.model === m) ??
    list.filter((p) => m.startsWith(`${p.model}-`)).sort((a, b) => b.model.length - a.model.length)[0]
  );
}

// ---------- what was used ----------

export interface Used {
  taskId: string;
  run: number;
  /** The host that ran it, whose work it was, and the pool it counts against. */
  agent: string;
  person: string | null;
  pool: string | null;
  usd: number;
  /** Tokens on models with no price, by model. Not in `usd`. */
  unpriced: Record<string, number>;
  /** Tokens a harness reported with no dollar figure, where nothing went through a key. Not in `usd`. */
  unsaid: number;
}

/** What each run reported in the window used, priced: every run, or those of one pool, channel or person. */
export function used(
  c: Ctx,
  of: { pool?: string; channel?: string; person?: string } = {},
  since = c.now() - BUDGET_WINDOW_MS,
): Used[] {
  const list = prices(c),
    where = ["u.at > ?"],
    args: (string | number)[] = [since];
  if (of.pool !== undefined) {
    where.push("u.pool = ?");
    args.push(of.pool);
  }
  if (of.person !== undefined) {
    where.push("u.person = ?");
    args.push(of.person);
  }
  if (of.channel !== undefined) {
    where.push("u.channel = ?");
    args.push(of.channel);
  }
  return rows(c, `SELECT u.* FROM usage_runs u WHERE ${where.join(" AND ")} ORDER BY u.task_id, u.run`, ...args).map(
    (u) => {
      const out: Used = {
        taskId: u.task_id as string,
        run: u.run as number,
        agent: u.agent as string,
        person: u.person as string | null,
        pool: u.pool as string | null,
        usd: 0,
        unpriced: {},
        unsaid: 0,
      };
      for (const x of rows(c, "SELECT * FROM usage_counted WHERE task_id = ? AND run = ?", out.taskId, out.run)) {
        const p = priceOf(list, x.model as string),
          n = (k: string) => Number(x[k]);
        if (p)
          out.usd +=
            ((n("input") + CACHE_WRITE * n("written")) * p.input + n("cached") * p.cached + n("output") * p.output) /
            1e6;
        else
          out.unpriced[x.model as string] =
            (out.unpriced[x.model as string] ?? 0) + n("input") + n("cached") + n("written") + n("output");
      }
      if (!first(c, "SELECT 1 FROM usage_keyed_runs WHERE task_id = ? LIMIT 1", out.taskId)) {
        if (u.cost_usd != null) out.usd += Number(u.cost_usd);
        else out.unsaid = Number(u.input) + Number(u.cached) + Number(u.written) + Number(u.output);
      }
      return out;
    },
  );
}

export interface Total {
  usd: number;
  tasks: Set<string>;
  unpriced: Map<string, number>;
  unsaid: number;
}

/** Runs added up, under whatever `key` says of each. */
export function sum(runs: Used[], key: (u: Used) => string = () => ""): Map<string, Total> {
  const out = new Map<string, Total>();
  for (const u of runs) {
    const k = key(u),
      t = out.get(k) ?? { usd: 0, tasks: new Set<string>(), unpriced: new Map<string, number>(), unsaid: 0 };
    t.usd += u.usd;
    t.tasks.add(u.taskId);
    t.unsaid += u.unsaid;
    for (const [m, n] of Object.entries(u.unpriced)) t.unpriced.set(m, (t.unpriced.get(m) ?? 0) + n);
    out.set(k, t);
  }
  return out;
}
export const total = (runs: Used[]): Total =>
  sum(runs).get("") ?? { usd: 0, tasks: new Set(), unpriced: new Map(), unsaid: 0 };

export const usd = (x: number) => `$${x.toFixed(2)}`;
const tokens = (n: number) => `${n.toLocaleString("en-US")} token${n === 1 ? "" : "s"}`;
const many = (n: number) => `${n} task${n === 1 ? "" : "s"}`;

/** What a figure leaves out, said loudly, or nothing when it leaves nothing out. */
export function notCounted(t: Total): string {
  const out: string[] = [];
  for (const [m, n] of [...t.unpriced].sort())
    out.push(
      `:warning: *Not counted:* ${tokens(n)} on \`${m}\`, which has no price. \`/hypha price ${m} <input> <cached> <output>\` sets one.`,
    );
  if (t.unsaid)
    out.push(
      `:warning: *Not counted:* ${tokens(t.unsaid)} a harness reported with no dollar figure (it ran on a sign-in, not on a key).`,
    );
  return out.join("\n");
}

// ---------- commands ----------

/** `/hypha usage`: who used what in the last 30 days, of the work opened in this channel, or of the person's own. */
export function report(c: Ctx, user: string, channel: string | null): string {
  const runs = channel ? used(c, { channel }) : used(c, { person: user });
  if (!runs.length)
    return channel
      ? "No work opened in this channel has reported any use in the last 30 days."
      : "None of your work has reported any use in the last 30 days.";
  const on = (u: Used) => {
    const owner = people.agent(c, u.agent)?.owner;
    return u.pool
      ? `pool \`${u.pool}\``
      : owner && owner === u.person
        ? "their own host"
        : `${owner ? `<@${owner}>'s ` : ""}\`${u.agent}\``;
  };
  const lines = [...sum(runs, (u) => `${u.person ? `<@${u.person}>` : "someone"} on ${on(u)}`)]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, t]) => `• ${k}: ${many(t.tasks.size)}, ${usd(t.usd)}`);
  const left = notCounted(total(runs));
  return `*${channel ? "Work opened here" : "Your work"}, last 30 days*\n${lines.join("\n")}${left ? `\n${left}` : ""}`;
}

/** `/hypha price …`. `may`: whether this person may change the list. */
export function priceCommand(c: Ctx, user: string, text: string, may: boolean): string {
  const NAME = "([\\w.:@/-]+)",
    NUM = "\\$?(\\d+(?:\\.\\d+)?)";
  const set = text.match(new RegExp(`^${NAME}\\s+${NUM}\\s+${NUM}\\s+${NUM}$`)),
    none = text.match(new RegExp(`^${NAME}\\s+none$`, "i"));
  if (text && !set && !none)
    return "`/hypha price <model> <input> <cached input> <output>`, in dollars per million tokens · `/hypha price <model> none` takes one off · `/hypha price` lists them.";
  if ((set || none) && !may)
    return "Only the people who run a pool can change the price list: every pool's budget is counted with it.";
  if (set)
    c.sql.exec(
      "INSERT INTO prices (model, input, cached, output, added_by, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (model) DO UPDATE SET input = excluded.input, cached = excluded.cached, output = excluded.output, added_by = excluded.added_by, at = excluded.at",
      set[1]!.toLowerCase(),
      Number(set[2]),
      Number(set[3]),
      Number(set[4]),
      user,
      c.now(),
    );
  if (none) c.sql.exec("DELETE FROM prices WHERE model = ?", none[1]!.toLowerCase());
  const list = prices(c).map(
    (p) => `• \`${p.model}\`: $${p.input} in, $${p.cached} cached, $${p.output} out, per million tokens`,
  );
  const bare = [...total(used(c)).unpriced.keys()].sort().map((m) => `\`${m}\``);
  return `${list.length ? `*Prices*\n${list.join("\n")}` : "No prices are set."}${bare.length ? `\n:warning: Used in the last 30 days and not priced, so *not counted* in any budget: ${bare.join(", ")}` : ""}`;
}
