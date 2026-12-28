// What a host's owner has decided about this machine, kept on it and nowhere else.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

export interface Config {
  /** Which shape of settings file this is. A file without it was written by something else and is left alone. */
  format: 1;
  /** The hub's address. */
  hub: string;
  /** The name this machine goes by. */
  name: string;
  /** May it be given work? */
  available: boolean;
  /** Folders to look in for checkouts of projects. */
  folders: string[];
  /** The projects (`owner/name`) it takes work on. Null: every one found. */
  projects: string[] | null;
  /** The harnesses it may lead with. Null: every one installed. */
  harnesses: string[] | null;
  /** The harness that leads when a task names none. */
  lead: string;
  /** A model for a harness, when its own default is not wanted. */
  models: Record<string, string>;
  efforts: Record<string, string>;
  /**
   * The accounts of each harness that the owner's own tasks may run on (accounts.ts): "default" for the
   * harness's own folder, or another account's folder. A harness left out runs on its default account alone.
   */
  accounts: Record<string, string[]>;
  limits: {
    /** Tasks at once. More wait their turn. */
    tasks: number;
    /** How long a failed or cancelled task's branch stays on the remote. */
    keepDays: number;
  };
  confine: {
    /** Off only ever applies to work the owner opened themselves. */
    on: boolean;
    /** Places a task may reach, beside what its harness and its secrets need. */
    reach: string[];
    read: string[];
    write: string[];
    sockets: string[];
  };
  /**
   * This machine is a pool's host: it runs on keys kept here for the pool, never on its owner's sign-in.
   * Every task, the owner's own included, then runs in the sandbox and only on a key lent to its project.
   */
  pool: boolean;
  /**
   * Its person lets the agents here use their browser, through the extension a harness has for it. Hypha says so on
   * the machine's card and its sessions', for a lead elsewhere that cannot do the step itself. Not checked.
   */
  browser: boolean;
  /** The agent that answers for this machine while it takes work (standing.ts). `model`: empty for the one its harness leads with here. */
  agent: { on: boolean; model: string };
  /** The port, on this machine only, of the host's own page. */
  port: number;
  /** The releases this program follows, by itself and when asked: stable ones, or betas and release candidates as well. */
  channel: "stable" | "beta";
  /** Move to a newer release by itself, looking at most once a day (auto.ts). */
  autoUpdate: boolean;
  askInSlack: boolean;
}

/** Where the host keeps its settings and sign-in, and where it keeps what it makes. Both can be moved, to run a second host on one machine. */
export const home = () => process.env.HYPHA_HOME ?? join(homedir(), ".config", "hypha");
export const state = () => process.env.HYPHA_STATE ?? join(homedir(), ".local", "state", "hypha");

/** A machine's name as an agent's name: its first part, in lower case, letters, digits and hyphens, starting with a letter. */
export function asName(machine: string): string {
  const n = machine
    .split(".")[0]!
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return n.length >= 2 ? n : "host";
}

let machine: string | undefined;
/**
 * What this machine is called, which is what its host is called until its person says otherwise. The machine's
 * own name everywhere; on a Mac the name it goes by on the local network, which is the one its person gave it
 * and does not change with the network it is on (the other can).
 */
export function machineName(): string {
  if (machine) return machine;
  let n = hostname();
  if (process.platform === "darwin") {
    try {
      const r = Bun.spawnSync(["/usr/sbin/scutil", "--get", "LocalHostName"], { stderr: "ignore" });
      if (r.success && r.stdout.toString().trim()) n = r.stdout.toString().trim();
    } catch {
      /* the machine's own name will do */
    }
  }
  return (machine = asName(n));
}

export const defaults = (): Config => ({
  format: 1,
  hub: "",
  name: machineName(),
  available: false,
  folders: [],
  projects: null,
  harnesses: null,
  lead: "claude",
  models: {},
  efforts: {},
  accounts: {},
  limits: { tasks: 2, keepDays: 7 },
  // The owner's own work runs as the owner does, with the owner's whole set-up: it is their machine. Running
  // it in the sandbox is theirs to choose. Other people's work always runs in the sandbox.
  confine: { on: false, reach: [], read: [], write: [], sockets: [] },
  pool: false,
  browser: false,
  agent: { on: true, model: "" },
  port: 7878,
  channel: "stable",
  autoUpdate: true,
  askInSlack: true,
});

const file = () => join(home(), "host.json");

/** A folder as the person meant it: `~/code` is under their home. Read this way from the file and from the page. */
export const underHome = (p: string): string =>
  p === "~" ? homedir() : /^~[/\\]/.test(p) ? join(homedir(), p.slice(2)) : p;

export function load(): Config {
  const d = defaults();
  if (!existsSync(file())) return d;
  const c = JSON.parse(readFileSync(file(), "utf8")) as Partial<Config>;
  // The prototype kept its settings under the same name. Reading them as these would be wrong, and saving over
  // them would break it, so the two never share a folder.
  if (c.format !== 1)
    throw new Error(
      `${file()} was written by an earlier Hypha, which may still be using it.\nTo run this one beside it, keep its files elsewhere: set HYPHA_HOME and HYPHA_STATE to other folders.\nTo replace the earlier one, move ${home()} aside first.`,
    );
  const merged = {
    ...d,
    ...c,
    limits: { ...d.limits, ...c.limits },
    confine: { ...d.confine, ...c.confine },
    agent: { ...d.agent, ...c.agent },
  };
  // Once a setting: whether a task's branch went to the project's remote. It always does now, and what an
  // older file says of it is not kept.
  delete (merged as { share?: unknown }).share;
  // A question once waited a set number of minutes for a person. It waits as long as it takes now, so what a
  // file written then says of it means nothing, and is not written again.
  delete (merged.limits as { answerMinutes?: unknown }).answerMinutes;
  // Three more that were settings once and are not kept from an older file. A lead is no longer stopped at a
  // sum of dollars (budgets are a pool's, kept by the hub). A lead opens a pull request whenever it can: a key
  // kept here for the project's API is the permission. And work goes on without the hub for as long as the
  // hub is away, with nothing leaving the machine meanwhile.
  delete (merged.limits as { budgetUsd?: unknown }).budgetUsd;
  delete (merged.limits as { unreachableMinutes?: unknown }).unreachableMinutes;
  delete (merged as { pullRequests?: unknown }).pullRequests;
  if (merged.channel !== "beta") merged.channel = "stable";
  merged.browser = merged.browser === true;
  merged.agent = { on: merged.agent.on !== false, model: String(merged.agent.model ?? "") };
  merged.autoUpdate = merged.autoUpdate !== false; // only a plain false turns it off
  const meant = (l: string[]) => l.map(underHome);
  // Only what is a list of folders by a harness's name is kept: anything else is as if nothing were said.
  const accounts = Object.fromEntries(
    Object.entries(merged.accounts && typeof merged.accounts === "object" ? merged.accounts : {}).flatMap(([h, l]) =>
      Array.isArray(l) ? [[h, meant(l.filter((x): x is string => typeof x === "string" && !!x))]] : [],
    ),
  );
  return {
    ...merged,
    accounts,
    folders: meant(merged.folders),
    confine: {
      ...merged.confine,
      read: meant(merged.confine.read),
      write: meant(merged.confine.write),
      sockets: meant(merged.confine.sockets),
    },
  };
}

export function save(c: Config): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const tmp = `${file()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(c, null, 2), { mode: 0o600 });
  renameSync(tmp, file());
}

export const isToken = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9]+\.\S+$/.test(value);

/** This machine's sign-in: `<workspace>.<secret>`. Null when it has none. */
export function token(): { workspace: string; token: string } | null {
  const f = join(home(), "token");
  if (!existsSync(f)) return null;
  chmodSync(f, 0o600);
  const t = readFileSync(f, "utf8").trim();
  return isToken(t) ? { workspace: t.split(".")[0]!, token: t } : null;
}

/** The hub this folder's sign-in is for, as last written by the host or the plugin. Null when there is none. */
export function signedInAt(): string | null {
  const f = join(home(), "url");
  return existsSync(f) && existsSync(join(home(), "token"))
    ? readFileSync(f, "utf8").trim().replace(/\/+$/, "") || null
    : null;
}

/** Keep a sign-in, and which hub it is for. The plugin on this machine reads the same two files. */
export function saveToken(t: string, hub: string): void {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  writeFileSync(join(home(), "token"), t + "\n", { mode: 0o600 });
  chmodSync(join(home(), "token"), 0o600);
  writeFileSync(join(home(), "url"), hub + "\n", { mode: 0o600 });
}
