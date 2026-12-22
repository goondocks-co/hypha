// Keeping the program current by itself. At most once a day something that runs anyway (a session's first
// hook, a host kept running) starts an updater of its own and carries on: it does not wait for it and asks
// the network nothing itself. The updater is this program, started apart from what started it; it takes a
// lock, moves to the newest release on the person's channel the way `hypha-host update` does (update.ts),
// and writes down what it did, which is what the host's page, `hypha-host update --check` and a session's
// status then say. Once the program is the newest, the same run brings Hypha's plugin in Claude Code up to
// it (claude-plugin.ts). A host that is running moves onto a new file once nothing is running on it (see `mover`).
//
// Never from a checkout, never back to an older release, never inside a task, and not at all once the person
// has turned it off. Everything it writes is in the state folder, beside the host's log.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudePlugin, clearFolders, settingsFolder, type Look, type Plugin } from "./claude-plugin";
import { home, state } from "./config";
import { exists as alive } from "./session/alive";
import { endFamily } from "./tree";
import { clearStaged, isChannel, isRelease, newer, update, type Channel, type Outcome, type Want } from "./update";

const DAY = 24 * 60 * 60 * 1000;
/** How long after an update that could not be made the next one is started. */
const AGAIN_MS = 60 * 60 * 1000;
/** Longer than any update takes (a download is given ten minutes): a lock older than this is nobody's. */
const LOCK_MS = 60 * 60 * 1000;

/** The three files: when an updater was last started, the lock one holds while it runs, and what the last one did. */
export const files = (dir: string = state()) => ({
  stamp: join(dir, "update.stamp"),
  lock: join(dir, "update.lock"),
  last: join(dir, "update.json"),
});

/**
 * What the person set, read so that it cannot fail: a session's hook reads this on a machine that may have
 * no host at all, or a settings file this program cannot use. Then it is as if nothing was set: on, stable.
 */
export function wish(homeDir: string = home()): { on: boolean; channel: Channel } {
  try {
    const c = JSON.parse(readFileSync(join(homeDir, "host.json"), "utf8")) as Record<string, unknown>;
    return { on: c.autoUpdate !== false, channel: isChannel(c.channel) ? c.channel : "stable" };
  } catch {
    return { on: true, channel: "stable" };
  }
}

/** Is it time to look? When nothing was started within a day, or the clock has since been set back past that. */
export const due = (started: number | null, now: number = Date.now()): boolean =>
  started === null || now - started > DAY || started - now > DAY;

const changedAt = (path: string): number | null => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
};

export interface Begin {
  /** False for a program run from a checkout. */
  built: boolean;
  /** The program's own file. */
  self?: string;
  dir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
  /** Starts a command apart from this process. A test gives its own. */
  start?: (command: string[], cwd: string) => void;
}

/** A process of its own: no window, no ties to the one that started it, and not held in the folder it was started in. */
export function apart(command: string[], cwd: string): void {
  Bun.spawn(command, {
    cwd,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
    windowsHide: true,
  }).unref();
}

/**
 * What a command does on its way: if no updater was started within a day, start one and carry on. One look
 * at one file's age when there is nothing to do, which is every time but one a day. It never waits, never
 * asks the network, and never fails the command it is part of. Returns whether it started one.
 */
export function begin(o: Begin): boolean {
  try {
    const env = o.env ?? process.env;
    // A lead inside a task runs this program's hooks too: an update is never a task's to start.
    if (!o.built || env.HYPHA_TASK_ID) return false;
    const dir = o.dir ?? state(),
      at = files(dir),
      now = o.now ?? Date.now();
    if (!due(changedAt(at.stamp), now)) return false;
    if (!wish(o.homeDir).on) return false;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Written before the start, so that whatever else runs in the next moment sees one was started.
    writeFileSync(at.stamp, `${new Date(now).toISOString()}\n`, { mode: 0o600 });
    (o.start ?? apart)([o.self ?? process.execPath, "update", "--background"], dir);
    return true;
  } catch {
    return false;
  }
}

/** Who holds the lock, when a process that is still there does and has not held it for longer than any update takes. */
export function holder(lock: string, now: number = Date.now(), there: (pid: number) => boolean = alive): number | null {
  try {
    const pid = Number(readFileSync(lock, "utf8").split(" ")[0]),
      since = statSync(lock).mtimeMs;
    return Number.isInteger(pid) && pid > 0 && now - since < LOCK_MS && there(pid) ? pid : null;
  } catch {
    return null;
  }
}

export interface Held {
  /** Still this run's? Another run takes a lock over only when its holder has gone or has held it too long. */
  owned(): boolean;
  release(): void;
}

/** Take the update lock. Null: another update holds it. */
export function take(lock: string, now: number = Date.now(), there: (pid: number) => boolean = alive): Held | null {
  const mine = `${process.pid} ${crypto.randomUUID()}\n`;
  const owned = () => {
    try {
      return readFileSync(lock, "utf8") === mine;
    } catch {
      return false;
    }
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lock, mine, { flag: "wx", mode: 0o600 });
      return { owned, release: () => void (owned() && rmSync(lock, { force: true })) };
    } catch {
      if (holder(lock, now, there)) return null;
      // Left by a run that was ended, or held past any update's length: it is taken over. Two that do so
      // at once may each write one; `owned` is asked again before a file is put in place, and only the
      // last writer's answer is yes.
      rmSync(lock, { force: true });
    }
  }
  return null;
}

/** What the last update did, as it is kept. */
export interface Last {
  at: string;
  ok: boolean;
  updated: boolean;
  note: string;
  /** The newest release it saw on the channel, when it could ask. */
  latest: string | null;
  channel: Channel;
  /** The version of the program that looked. */
  was: string;
  /** How Hypha's plugin in Claude Code stood when it was last looked at. */
  plugin?: Plugin;
}

export function last(dir: string = state()): Last | null {
  try {
    const l = JSON.parse(readFileSync(files(dir).last, "utf8")) as Last;
    return typeof l?.at === "string" && typeof l.note === "string" ? l : null;
  } catch {
    return null;
  }
}

export interface Run extends Pick<Want, "current" | "self" | "built" | "force"> {
  channel: Channel;
  dir?: string;
  /** The update itself. A test gives one that asks no network. */
  run?: (w: Want) => Promise<Outcome>;
  /** Where Claude Code is looked for, to bring its Hypha plugin up to the program. Left out: it is not looked at. */
  claude?: Pick<Look, "env" | "limits">;
}

/**
 * One update at a time on a machine, and what it did written down: `hypha-host update` and the updater a
 * command started both go through here. Returns null when another update holds the lock, and nothing was done.
 * The plugin is looked at while the lock is still held, and only once the program is the newest; whatever
 * becomes of that, the program's own update stands as it was.
 */
export async function locked(o: Run): Promise<(Outcome & { plugin?: Plugin }) | null> {
  const dir = o.dir ?? state(),
    at = files(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const held = take(at.lock);
  if (!held) return null;
  try {
    // First, so that a look that fails is not made again by every command until it works (see below for when).
    writeFileSync(at.stamp, `${new Date().toISOString()}\n`, { mode: 0o600 });
    if (o.built) clearStaged(o.self);
    const r = await (o.run ?? update)({
      channel: o.channel,
      current: o.current,
      self: o.self,
      built: o.built,
      ...(o.force && { force: true }),
      owned: held.owned,
    }).catch((e): Outcome => ({
      ok: false,
      updated: false,
      note: `${String((e as Error)?.message ?? e).slice(0, 300)}. Nothing was changed.`,
    }));
    // One that could not be made (the network was not there yet, a download was cut off) is not the day's
    // look: the stamp is set back so that the next command an hour from now starts another. Still one
    // file's age to look at, and still not every command.
    if (!r.ok && held.owned()) {
      const at0 = (Date.now() - DAY + AGAIN_MS) / 1000;
      try {
        utimesSync(at.stamp, at0, at0);
      } catch {
        // Then it is tried again in a day.
      }
    }
    // What the last look at the plugin found still holds when this run does not look.
    const before = last(dir)?.plugin;
    const keep = (plugin: Plugin | undefined) => {
      if (!held.owned()) return;
      const kept: Last = {
        at: new Date().toISOString(),
        ok: r.ok,
        updated: r.updated,
        note: r.note,
        latest: r.latest ?? null,
        channel: o.channel,
        was: o.current,
        ...(plugin && { plugin }),
      };
      // Whole or not at all: the page and a session's status read it while it is written. What was done
      // is done whether or not it could be written down.
      const tmp = `${at.last}.${process.pid}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify(kept, null, 2) + "\n", { mode: 0o600 });
        renameSync(tmp, at.last);
      } catch {
        rmSync(tmp, { force: true });
      }
    };
    // The program's own update is written down first: a run that is ended while at the plugin leaves it.
    keep(before);
    const version = r.updated ? r.latest : o.current;
    const newest = r.ok && !!version && isRelease(version) && !(r.latest && newer(r.latest, version));
    if (!o.claude || !o.built || !newest || !held.owned()) return r;
    const plugin =
      (await claudePlugin({ ...o.claude, program: version!, ...(r.release && { release: r.release }) })) ?? undefined;
    keep(plugin);
    return { ...r, ...(plugin && { plugin }) };
  } finally {
    held.release();
  }
}

/** The updater a command started (`hypha-host update --background`). It says nothing: what it did is in its file. */
export async function background(o: Omit<Run, "channel" | "force"> & { homeDir?: string }): ReturnType<typeof locked> {
  const w = wish(o.homeDir);
  // Turned off, or a checkout, since it was started: then there is nothing to do, and nothing to write down.
  if (!o.built || !w.on) return null;
  return locked({ ...o, channel: w.channel });
}

/**
 * End an updater that is running, with what it started (Claude Code, and the git that runs), and clear what it
 * had downloaded: `hypha-host uninstall` leaves nothing of Hypha running. Returns whether one was ended. `is`
 * says whether a process is this program.
 */
export function end(o: { dir?: string; self?: string; is: (pid: number) => boolean }): boolean {
  const at = files(o.dir ?? state()),
    pid = holder(at.lock);
  let ended = false;
  if (pid && pid !== process.pid && o.is(pid)) {
    try {
      endFamily(pid);
      ended = true;
      // Until it has gone, Windows will not remove the download it holds open.
      for (let n = 0; n < 30 && alive(pid); n++) Bun.sleepSync(100);
    } catch {
      // gone by itself
    }
  }
  if (ended) clearFolders(pid!);
  if (!holder(at.lock) || ended) rmSync(at.lock, { force: true });
  // Whatever its number, a download whose run was this updater is nobody's now.
  if (o.self) clearStaged(o.self, (p) => p !== pid && alive(p));
  return ended;
}

const ago = (ms: number): string => {
  const min = Math.round(ms / 60_000);
  if (min < 2) return "a moment ago";
  if (min < 90) return `${min} minutes ago`;
  const h = Math.round(min / 60);
  return h < 36 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`;
};

export interface Standing {
  /** Does the program keep itself current here? */
  on: boolean;
  channel: Channel;
  last: Last | null;
  /** The last update could not be made: what it said. */
  failed: string | null;
  /** One line for a person, starting "Updates:". */
  line: string;
  /** Hypha's plugin in Claude Code, as the updater last found it. Null: nothing to say, or updates are off. */
  plugin: Plugin | null;
}

/** What was found of the plugin, for whoever asks with `env`: nothing when it was another Claude Code's. */
const about = (plugin: Plugin | undefined, env: Look["env"] | undefined): Plugin | null =>
  plugin && (!env || plugin.folder === settingsFolder(env)) ? plugin : null;

/**
 * Whether the program keeps itself current here and what its updater last did, from its own files alone:
 * saying so never asks the network. With it off nothing is written any more, so the person is told how to look.
 */
export function standing(o: {
  built: boolean;
  dir?: string;
  homeDir?: string;
  now?: number;
  /** Whose Claude Code the plugin line has to be about. Left out: whichever was looked at, which it names. */
  env?: Look["env"];
}): Standing {
  const dir = o.dir ?? state(),
    homeDir = o.homeDir ?? home(),
    now = o.now ?? Date.now(),
    w = wish(homeDir),
    l = last(dir),
    on = o.built && w.on,
    base = { on, channel: w.channel, last: l, plugin: on ? about(l?.plugin, o.env) : null };
  if (!o.built)
    return {
      ...base,
      failed: null,
      line: "Updates: not automatic here: this program runs from a checkout, which is updated with git.",
    };
  if (!w.on)
    return {
      ...base,
      failed: null,
      line: `Updates: turned off ("autoUpdate" is false in ${join(homeDir, "host.json")}). To look for one: hypha-host update --check`,
    };
  const what = `Updates: automatic, on the ${w.channel} channel, looked for at most once a day.`,
    first = l?.note.split("\n")[0] ?? "",
    when = l ? ago(now - Date.parse(l.at)) : "";
  if (holder(files(dir).lock, now)) return { ...base, failed: null, line: `${what} One is being looked for now.` };
  if (!l) return { ...base, failed: null, line: `${what} Not looked for yet.` };
  if (!l.ok)
    return {
      ...base,
      failed: first,
      line: `${what} The last, ${when}, could not be made, and is tried again an hour after: ${first}`,
    };
  return { ...base, failed: null, line: `${what} Last looked ${when}: ${first}` };
}

export interface Mover {
  /** Look once. Called every few seconds by a host. */
  look(): void;
  /** What to tell the person while a newer program is there and this host is still the old one. Null otherwise. */
  waiting(): string | null;
}

/**
 * A running host's part. Putting a new file in place changes nothing for a host that is already running, so
 * a host watches its own file. Once the file is another and nothing is running, waiting or being decided
 * here, it stops as it does when asked to, and whatever keeps it running (launchd, systemd, the task in Task
 * Scheduler) starts it again from the new file: the host starts nothing itself, so nothing it started can
 * be ended with it. launchd and systemd start it again at once; Task Scheduler only on every fifth minute,
 * so there it waits for the seconds before one (`when`). A host that nothing keeps running (`hypha-host run`
 * at a terminal) would not come back, so it stays and says so.
 */
export function mover(o: {
  /** Is the file at the program's path still the one this host was started from? */
  same: () => boolean;
  /** Nothing running, waiting or being decided. */
  idle: () => boolean;
  /** Is an update still at work here? Where the system ends what a host started, stopping now would end it. */
  updating?: () => boolean;
  /** Is this host started again when it stops? */
  kept: boolean;
  /** Is this a moment to stop at? Where what starts it again does so only at set times (Windows). */
  when?: () => boolean;
  /** Stop, to be started again. */
  go: () => void;
  log: (text: string) => void;
}): Mover {
  let said = "",
    gone = false;
  const say = (text: string) => {
    if (text !== said) o.log(text);
    said = text;
  };
  return {
    look() {
      if (gone || o.same()) return;
      if (!o.kept)
        return say(
          "a newer hypha-host is in place of the one this host was started from. Stop this host and start it again to use it.",
        );
      if (!o.idle())
        return say("a newer hypha-host is in place; this host moves to it once no task is running or waiting here");
      if (o.updating?.())
        return say("a newer hypha-host is in place; this host moves to it once the update at work here is done");
      if (o.when && !o.when())
        return say("a newer hypha-host is in place; this host moves to it just before it is next started");
      gone = true;
      o.log("moving to the newer hypha-host that is now in place: stopping, to be started again from it");
      o.go();
    },
    waiting: () =>
      gone || o.same()
        ? null
        : o.kept
          ? "A newer hypha-host is on this machine. This host moves to it by itself once no task is running or waiting here."
          : "A newer hypha-host is on this machine. This host was started by hand, so it stays as it is until it is stopped and started again.",
  };
}
