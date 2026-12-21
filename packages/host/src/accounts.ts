// The accounts a harness has on this machine. A person can hold more than one subscription to a harness, and
// a harness keeps each sign-in in a folder of its own: an account is a harness and the folder it is signed in
// from. The owner's own tasks run on the accounts the owner ticks on the host's page, across them in turn.
//
// How each harness names another folder is its own documented variable (see `home` on a driver), and whether a
// folder is signed in is asked of the harness's own status command. This is what routr does for its workers,
// built in here so a host does not need routr installed; where routr is set up, the accounts its owner listed
// there are found too. Nothing is written to any account's folder, and the host signs nobody in.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Config } from "./config";
import type { Driver } from "./drivers";
import { endTree, program } from "./tree";

export interface Account {
  harness: string;
  /** What the owner reads and the hub is told: "default", or what follows the harness's folder name (`~/.claude-work` is "work"). */
  name: string;
  /** The folder it is signed in from. Null: the harness's default folder, where it is started with its variable unset. */
  dir: string | null;
  /** What the harness's own status command said of the folder. Null: not asked yet, or it could not be asked. */
  signedIn: boolean | null;
}

/** How an account is kept in the settings: "default", or its folder. */
export const DEFAULT = "default";
export const keyOf = (a: Pick<Account, "dir">): string => a.dir ?? DEFAULT;

/** Has the owner said this account may run their own tasks? With nothing said of a harness: its default account alone. */
export const ticked = (cfg: Pick<Config, "accounts">, a: Pick<Account, "harness" | "dir">): boolean => {
  const said = cfg.accounts[a.harness];
  return said ? said.includes(keyOf(a)) : a.dir === null;
};

/** One folder however it is written: links followed where it exists. */
const same = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
const isFolder = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
/** A short name for the hub and the page: lower-case letters, digits, `-` and `_`. */
const short = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);

/**
 * The accounts routr's owner listed in its settings, by harness: `subscriptions.<harness>.accounts`, each a
 * name and a folder (written as the folder alone, or with settings of its own beside it). Read, never written;
 * a file that is not there, or is not what routr writes, holds none.
 */
export function routrAccounts(file: string, home: string): Record<string, { name: string; dir: string }[]> {
  const found: Record<string, { name: string; dir: string }[]> = {};
  let subs: unknown;
  try {
    subs = (JSON.parse(readFileSync(file, "utf8")) as { subscriptions?: unknown }).subscriptions;
  } catch {
    return found;
  }
  if (!subs || typeof subs !== "object") return found;
  for (const [harness, s] of Object.entries(subs as Record<string, unknown>)) {
    const accounts = (s as { accounts?: unknown } | null)?.accounts;
    if (!accounts || typeof accounts !== "object" || Array.isArray(accounts)) continue;
    for (const [name, a] of Object.entries(accounts as Record<string, unknown>)) {
      const folder = typeof a === "string" ? a : (a as { folder?: unknown } | null)?.folder;
      if (typeof folder !== "string" || !folder) continue;
      const dir = folder === "~" ? home : /^~[/\\]/.test(folder) ? join(home, folder.slice(2)) : folder;
      (found[harness] ??= []).push({ name, dir });
    }
  }
  return found;
}

export interface Where {
  /** The owner's home folder. */
  home: string;
  /** The host's own environment: a harness's variable set there names an account's folder. */
  env: Record<string, string | undefined>;
  /** routr's settings file, where there may be one. */
  routr: string;
  /** Folders the owner has ticked before, by harness (the settings): still listed when nothing else finds them. */
  kept?: Record<string, string[]>;
}

/**
 * Every folder that may hold an account of this harness, the default first: the folder the host's own
 * environment names, those routr's owner listed, those ticked here before, and the folders beside the default
 * one that are named as it is with `-something` after (`~/.claude-work`). One folder is listed once, under the
 * first name found for it. Whether each is signed in is not known yet.
 */
export function candidates(d: Driver, w: Where): { name: string; dir: string | null }[] {
  const all: { name: string; dir: string | null }[] = [{ name: DEFAULT, dir: null }];
  if (!d.home) return all;
  const first = join(w.home, d.home.folder),
    seen = new Set([same(first)]),
    names = new Set([DEFAULT]),
    stem = `${d.home.folder}-`;
  const named = (dir: string) => {
    const base = dir.split(/[/\\]/).filter(Boolean).pop() ?? "";
    return base.startsWith(stem) ? base.slice(stem.length) : base.replace(/^\.+/, "");
  };
  const add = (name: string, dir: string) => {
    if (!isFolder(dir) || seen.has(same(dir))) return;
    seen.add(same(dir));
    let n = short(name) || "account";
    for (let i = 2; names.has(n); i++) n = `${short(name) || "account"}-${i}`.slice(0, 32);
    names.add(n);
    all.push({ name: n, dir: resolve(dir) });
  };
  const set = w.env[d.home.variable];
  if (set) add(named(set), set);
  for (const a of routrAccounts(w.routr, w.home)[d.name] ?? []) add(a.name, a.dir);
  for (const dir of w.kept?.[d.name] ?? []) if (dir !== DEFAULT) add(named(dir), dir);
  let beside: string[] = [];
  try {
    beside = readdirSync(w.home)
      .filter((f) => f.startsWith(stem) && f.length > stem.length)
      .sort();
  } catch {
    // A home folder that cannot be listed has no more accounts to find.
  }
  for (const f of beside) add(f.slice(stem.length), join(w.home, f));
  return all;
}

export interface Want {
  cfg: Pick<Config, "accounts">;
  /** The harnesses installed here. */
  installed(): Driver[];
  home: string;
  /** The host's own environment, and what a lead is started with (PATH and HOME decide where a harness is found). */
  env: Record<string, string | undefined>;
  leadEnv: Record<string, string>;
  /** routr's settings file. Left out: where routr keeps it under the home folder. */
  routr?: string;
  /** How long a harness has to say whether a folder is signed in. */
  ms?: number;
  /** How long an answer is gone by before the harness is asked again. Left out: an hour. */
  freshMs?: number;
  /** Ask a harness about one folder. Left out: its own status command (see `asks`). */
  ask?: (d: Driver, dir: string | null) => Promise<boolean | null>;
  changed?(): void;
  log?(text: string): void;
}

export interface Accounts {
  /**
   * Find the accounts there are and ask each harness which are signed in. Never throws. An answer is gone by
   * for an hour; `again` asks all of them now, for when the owner says they have changed something.
   */
  look(again?: boolean): Promise<void>;
  /** What the page lists: each harness's default account, those found signed in, and those ticked before. */
  listed(): Account[];
  /** The accounts the owner's own tasks with this harness may run on now, in the order found. */
  usable(harness: string): Account[];
}

/** How a harness is asked about one folder, or about its only sign-in. */
export const statusCommand = (d: Driver) => d.home?.status ?? d.signedIn;

type Answer = { code: number; printed: string } | "unavailable" | "late";

/** Ask about an account with the same PATH and account folder for either status or models. */
export async function accountCommand(
  d: Driver,
  command: string[],
  dir: string | null,
  env: Record<string, string>,
  print: boolean,
  ms = 15_000,
): Promise<Answer> {
  const first = program(command[0]!, env.PATH);
  if (!first) return "unavailable";
  const { [d.home?.variable ?? ""]: _unset, ...rest } = env;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const p = Bun.spawn([...first, ...command.slice(1)], {
      env: { ...rest, ...(dir && d.home && { [d.home.variable]: dir }) },
      stdin: "ignore",
      stdout: print ? "pipe" : "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    const late = new Promise<"late">((r) => {
      timer = setTimeout(() => {
        endTree(p, "SIGKILL");
        r("late");
      }, ms);
    });
    // Read as it comes, so that a command with much to say is not held up by a full pipe.
    const printed = print ? new Response(p.stdout as ReadableStream<Uint8Array>).text() : "";
    const read = Promise.all([p.exited, printed]).then(([code, printed]) => ({ code, printed }));
    return await Promise.race([read, late]);
  } catch {
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}

/** The sign-in status only. Some harnesses say it in their reply, which is never kept. */
export async function asks(
  d: Driver,
  dir: string | null,
  env: Record<string, string>,
  ms = 15_000,
): Promise<boolean | null> {
  const command = statusCommand(d);
  if (!command) return null;
  const r = await accountCommand(d, command, dir, env, !!d.ready, ms);
  if (typeof r === "string") return null;
  try {
    return r.code === 0 && (d.ready?.(r.printed.slice(0, 100_000)) ?? true);
  } catch {
    return null;
  }
}

export function accounts(w: Want): Accounts {
  const fresh = w.freshMs ?? 3_600_000,
    ask = w.ask ?? ((d: Driver, dir: string | null) => asks(d, dir, w.leadEnv, w.ms));
  /** By harness and folder: what was said, and when. */
  const said = new Map<string, { signedIn: boolean | null; at: number }>();
  let found: Account[] = [],
    turn: Promise<void> = Promise.resolve();
  const id = (harness: string, dir: string | null) => `${harness}\n${dir ?? ""}`;
  const where = (): Where => ({
    home: w.home,
    env: w.env,
    routr: w.routr ?? join(w.home, ".config", "routr", "config.json"),
    kept: w.cfg.accounts,
  });

  async function all(again: boolean): Promise<void> {
    const before = JSON.stringify(found),
      next: Account[] = [];
    for (const d of w.installed()) {
      const each = candidates(d, where());
      // One harness's folders are asked about together: each answer takes a second or so.
      await Promise.all(
        each.map(async (c) => {
          const k = id(d.name, c.dir),
            old = said.get(k);
          if (!again && old && Date.now() - old.at < fresh) return;
          // A harness with one account and no way to ask is taken as it always was: not asked.
          const signedIn = d.home || d.signedIn ? await ask(d, c.dir).catch(() => null) : null;
          said.set(k, { signedIn, at: Date.now() });
          if (old && old.signedIn !== signedIn && signedIn === false)
            w.log?.(
              // The default account is still run on when no other account or harness can lead (host.ts).
              `${d.name}'s ${c.name} account is not signed in any more, so ${c.dir === null ? "another leads while one can" : "no task runs on it"}`,
            );
        }),
      );
      for (const c of each)
        next.push({ harness: d.name, ...c, signedIn: said.get(id(d.name, c.dir))?.signedIn ?? null });
    }
    found = next;
    if (JSON.stringify(found) !== before) w.changed?.();
  }

  const listed = () => found.filter((a) => a.dir === null || a.signedIn === true || ticked(w.cfg, a));

  return {
    look: (again = false) => (turn = turn.then(() => all(again)).catch(() => {})),
    listed,
    usable(harness) {
      // Before the first look, and for a harness found since: its default account, as a host always ran.
      const mine = found.some((a) => a.harness === harness)
        ? found.filter((a) => a.harness === harness)
        : [{ harness, name: DEFAULT, dir: null, signedIn: null }];
      const on = mine.filter((a) => ticked(w.cfg, a));
      // Another account runs a task only once its harness has said it is signed in. The default one runs as it
      // always has, asked or not, and is passed over only while it is known to be signed out and another is not.
      const ready = on.filter((a) => (a.dir === null ? a.signedIn !== false : a.signedIn === true));
      if (ready.length) return ready;
      // A harness with one sign-in and no other account to fall back on has nothing to run on while it says
      // that sign-in is gone: it is not offered as a lead, where one with a key or other accounts still is.
      const one = w.installed().some((d) => d.name === harness && !d.home && d.signedIn);
      return on.filter((a) => a.dir === null && !(one && a.signedIn === false));
    },
  };
}

/** A folder as the page shows it: under the home folder, with `~`. */
export const shown = (dir: string, home: string): string =>
  home && (dir === home || dir.startsWith(`${home}/`)) ? `~${dir.slice(home.length)}` : dir;
