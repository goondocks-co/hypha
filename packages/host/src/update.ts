// Moving a host to a newer release. A release binary replaces its own file with the one a release published,
// after checking it against that release's checksums and running it once. A host run from a checkout is
// updated with git instead. This is the move itself, asked for by a person or by the program (auto.ts).
// The releases are GitHub's for this repository and no others: nothing a production program reads says
// otherwise, and a test gives its own in `fetchFn` and `base`.
import { chmodSync, existsSync, lstatSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { exists } from "./session/alive";

export const REPO = "goondocks-co/hypha";

/** Which releases a host follows. Stable: releases. Beta: betas and release candidates as well. */
export type Channel = "stable" | "beta";
export const isChannel = (v: unknown): v is Channel => v === "stable" || v === "beta";

// The only shapes a release has: X.Y.Z, and X.Y.Z-alpha.N, -beta.N or -rc.N before it. No leading zeros, so
// a mistyped tag such as v1.01.0 is not a release.
const N = String.raw`(0|[1-9]\d*)`;
const SHAPE = new RegExp(`^v?${N}\\.${N}\\.${N}(?:-(alpha|beta|rc)\\.${N})?$`);
const STAGE: Record<string, number> = { alpha: 0, beta: 1, rc: 2 };

/** A version as numbers that sort in release order: a release comes after its own pre-releases. */
function parts(version: string): number[] | null {
  const m = SHAPE.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? STAGE[m[4]]! : 3, Number(m[5] ?? 0)] : null;
}

/** Is `a` a later release than `b`? Something that is no release at all is never the later one. */
export function newer(a: string, b: string): boolean {
  const x = parts(a),
    y = parts(b);
  if (!x) return false;
  if (!y) return true;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** Is this version on the channel? An alpha is on neither: it is installed only by naming it. */
export function follows(channel: Channel, version: string): boolean {
  const stage = parts(version)?.[3];
  return stage === 3 || (channel === "beta" && (stage === 1 || stage === 2));
}

/** The newest release on a channel from GitHub's list of releases. Drafts never count. */
export function pick(releases: unknown, channel: Channel): string | null {
  let best: string | null = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const v = String(r?.tag_name ?? "").replace(/^v/, "");
    if (r?.draft || !follows(channel, v) || (channel === "stable" && r?.prerelease)) continue;
    if (!best || newer(v, best)) best = v;
  }
  return best;
}

/** Is this written as a release is? */
export const isRelease = (version: string): boolean => parts(version) !== null;

/** The file a release holds for this kind of machine. Null: there is none. */
export function asset(platform: string = process.platform, arch: string = process.arch): string | null {
  const os =
    platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : platform === "win32" ? "windows" : null;
  const cpu = arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : null;
  return os && cpu ? `hypha-host-${os}-${cpu}${os === "windows" ? ".exe" : ""}` : null;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** GitHub's list of releases: the newest 100, its largest page. */
async function releases(fetchFn: Fetch): Promise<unknown> {
  const r = await fetchFn(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "hypha-host" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`GitHub answered ${r.status} when asked for Hypha's releases`);
  return r.json();
}

/**
 * Remove what updates on Windows moved aside (`<program>.old`, `<program>.2.old`, ...), where nothing runs
 * from it any more. One that something still runs from cannot be removed: it stays, and is tried the next
 * time. Called by every update, by a host as it starts and by a session's first hook.
 */
export function clearOld(self: string): void {
  const name = basename(self);
  try {
    for (const f of readdirSync(dirname(self)))
      if (f.startsWith(`${name}.`) && /^(\.\d+)?\.old$/.test(f.slice(name.length)))
        try {
          rmSync(join(dirname(self), f), { force: true });
        } catch {
          // still running
        }
  } catch {
    // no such folder
  }
}

/**
 * The file a run downloads to, beside the program so that putting it in place is one rename, and ending as
 * the program does so that Windows will run it when it is asked its version.
 */
const staging = (self: string): string => {
  const ext = extname(self);
  return join(dirname(self), `.${basename(self, ext)}.${process.pid}.new${ext}`);
};

/**
 * Remove the downloads that runs which were ended left beside the program: exactly the names `staging`
 * gives, and only plain files (a link is neither followed nor removed). One whose run is still there is
 * left: two hosts with folders of their own share one program, and each has an updater and a lock of its own.
 */
export function clearStaged(self: string, running: (pid: number) => boolean = exists): void {
  const ext = extname(self),
    stem = `.${basename(self, ext)}.`;
  try {
    for (const f of readdirSync(dirname(self))) {
      const pid = /^(\d+)\.new$/.exec(f.slice(stem.length, f.length - ext.length))?.[1];
      if (!f.startsWith(stem) || !pid || !f.endsWith(ext)) continue;
      if (Number(pid) !== process.pid && running(Number(pid))) continue;
      const path = join(dirname(self), f);
      try {
        if (lstatSync(path).isFile()) rmSync(path, { force: true });
      } catch {
        // gone already, or not ours to remove
      }
    }
  } catch {
    // no such folder
  }
}

/** What a program file says its version is when asked, or null when it does not run here or says nothing. */
export function says(file: string): string | null {
  try {
    // Ended, not asked to end, at the limit: a file that hangs must not hold the update lock.
    const r = Bun.spawnSync([file, "--version"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 30_000,
      killSignal: "SIGKILL",
      windowsHide: true,
    });
    return r.exitCode === 0 ? r.stdout.toString().trim() || null : null;
  } catch {
    return null;
  }
}

export interface Outcome {
  ok: boolean;
  /** True once this host's file is the new release. */
  updated: boolean;
  /** One or two lines for the person who asked. */
  note: string;
  /** The newest release seen on the channel, when GitHub could be asked. */
  latest?: string;
  /** The newest stable release seen with it, when there is one: the one a plugin marketplace gives. */
  release?: string;
}

export interface Want {
  channel: Channel;
  /** Only say what there is. */
  check?: boolean;
  /** Install the channel's newest even when it is older than this host. */
  force?: boolean;
  /** This host's version and its file. */
  current: string;
  self: string;
  /** False for a host run from a checkout. */
  built: boolean;
  fetchFn?: Fetch;
  /** Where a release's files are, by version. Tests give another. */
  base?: (version: string) => string;
  /** The kind of machine this is. Tests name another. */
  platform?: string;
  /** Is the update lock still this run's? Asked just before the file is put in place (see auto.ts). */
  owned?: () => boolean;
  /** What a downloaded file says its version is. Tests answer for a file that is no program. */
  runs?: (file: string) => string | null;
  /** Moves a file. Tests have one fail. */
  move?: (from: string, to: string) => void;
}

/** Which file is at a path: another once it is replaced, and null while there is none. */
const which = (path: string): string | null => {
  try {
    const s = statSync(path);
    return `${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch {
    return null;
  }
};

/**
 * Move a file on Windows, where a file that was just written or run is held for a moment by whatever scans
 * new programs, and cannot be moved until it is let go: tried again for three seconds, as install.ps1 does.
 */
async function moved(move: (from: string, to: string) => void, from: string, to: string): Promise<void> {
  for (let n = 0; ; n++)
    try {
      return move(from, to);
    } catch (e) {
      if (n >= 12 || !["EPERM", "EACCES", "EBUSY"].includes((e as { code?: string }).code ?? "")) throw e;
      await Bun.sleep(250);
    }
}

async function sha256(file: string): Promise<string> {
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(file).stream()) h.update(chunk);
  return h.digest("hex");
}

export async function update(w: Want): Promise<Outcome> {
  let release: string | null = null;
  const r = await move(w, (all) => void (release = pick(all, "stable")));
  return release ? { ...r, release } : r;
}

/** `update`, telling `seen` the list of releases it read. */
async function move(w: Want, seen: (releases: unknown) => void): Promise<Outcome> {
  const fetchFn = w.fetchFn ?? fetch,
    on = w.channel === "beta" ? " on the beta channel" : "";
  let found: string;
  try {
    const all = await releases(fetchFn),
      newest = pick(all, w.channel);
    if (!newest) throw new Error(`There is no release on the ${w.channel} channel yet`);
    seen(all);
    found = newest;
  } catch (e) {
    return { ok: false, updated: false, note: `${(e as Error).message}. Nothing was changed.` };
  }
  if (!w.built)
    return {
      ok: true,
      updated: false,
      latest: found,
      note: `This host runs from a checkout (${w.current}), which is updated with git: git pull, ./install, hypha-host install.\nThe newest release${on} is ${found}.`,
    };
  // Never back to an older one by itself: a host on a beta that goes back to stable keeps the beta until a
  // release passes it.
  // A program whose version is no release's (someone's own build) cannot be put in order with releases, and
  // would be older than every one of them: it is replaced only when told to.
  if (!parts(w.current) && !w.force)
    return {
      ok: true,
      updated: false,
      latest: found,
      note: `This program says it is ${w.current}, which is no release's version, so it is left as it is. The newest release${on} is ${found}; \`hypha-host update --force\` installs it.`,
    };
  if (!newer(found, w.current) && !w.force)
    return {
      ok: true,
      updated: false,
      latest: found,
      note:
        found === w.current
          ? `This host is ${w.current}, the newest release${on}.`
          : `This host is ${w.current}, and the newest release${on} is the older ${found}. It stays as it is until a newer one is out; \`hypha-host update --force\` installs ${found} now.`,
    };
  if (found === w.current)
    return { ok: true, updated: false, latest: found, note: `This host is already ${w.current}.` };
  if (w.check)
    return {
      ok: true,
      updated: false,
      latest: found,
      note: `${found} is out${on}; this host is ${w.current}. Run: hypha-host update`,
    };

  const platform = w.platform ?? process.platform,
    name = asset(platform);
  if (!name)
    return {
      ok: false,
      updated: false,
      latest: found,
      note: `No release is built for ${platform} on ${process.arch}. Nothing was changed.`,
    };
  const from = (w.base ?? ((v) => `https://github.com/${REPO}/releases/download/v${v}`))(found);
  // Beside the host's own file, so putting it in place is one rename: the file is the old one or the new one.
  const next = staging(w.self),
    move = w.move ?? renameSync,
    // The file that is there now. If it is another by the time the download is checked, someone installed
    // one meanwhile (by hand, or another updater), and theirs is not replaced by this one. If it is gone,
    // someone removed it, and none is put back.
    before = which(w.self),
    // What was downloaded goes, whatever came of it. Should it still be held open, the next update clears it.
    drop = () => {
      try {
        rmSync(next, { force: true });
      } catch {
        // see clearStaged
      }
    };
  try {
    const sums = await fetchFn(`${from}/SHA256SUMS`, { signal: AbortSignal.timeout(30_000) });
    if (!sums.ok) throw new Error(`${from}/SHA256SUMS: HTTP ${sums.status}`);
    const want = (await sums.text())
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find((p) => p[1] === name)?.[0];
    const file = await fetchFn(`${from}/${name}`, { signal: AbortSignal.timeout(600_000) });
    if (!file.ok) throw new Error(`${from}/${name}: HTTP ${file.status}`);
    await Bun.write(next, file);
    if (!want || (await sha256(next)) !== want)
      throw new Error(`${name} is not the file release ${found} lists in its checksums`);
    chmodSync(next, 0o755);
    // The release's own file, and still not put in place until it has run here and said it is that release:
    // a file that cannot start on this machine would leave it with no program at all.
    const said = (w.runs ?? says)(next);
    if (said !== found)
      throw new Error(
        `${name} of release ${found} did not run on this machine when asked its version (it said ${said ? JSON.stringify(said.slice(0, 60)) : "nothing"})`,
      );
    // A download can take longer than its lock is held for: only the run that still holds it goes on.
    if (w.owned && !w.owned()) throw new Error("Another update took over while this one was downloading");
    if (which(w.self) !== before) {
      drop();
      return {
        ok: true,
        updated: false,
        latest: found,
        note: `The program at ${w.self} was replaced or removed while ${found} was downloading, so nothing was put there.`,
      };
    }
    // Windows will not replace a program that is running, and this one is: and so, for hours at a time, are
    // the hooks of open sessions (a waiter, a keeper). It lets a running file be renamed, so the old file is
    // moved aside first, to a name nothing has: what an earlier update moved aside may still be running too,
    // and then it can be neither removed nor renamed over. Whatever is no longer running is removed here and
    // at later starts (clearOld), and a hook that finds its program replaced ends by itself (session/alive.ts).
    if (platform === "win32") {
      clearOld(w.self);
      let aside = `${w.self}.old`;
      for (let n = 2; existsSync(aside); n++) aside = `${w.self}.${n}.old`;
      await moved(move, w.self, aside);
      // Never left without a program: if the new file cannot be moved in, the old one goes back.
      try {
        await moved(move, next, w.self);
      } catch (e) {
        try {
          renameSync(aside, w.self);
        } catch {
          // Then the old program is at the name it was moved aside to, and the install line puts one back.
        }
        throw e;
      }
    } else move(next, w.self);
  } catch (e) {
    drop();
    // Another updater may be between its own two moves at this moment (a second host with folders of its
    // own shares this program): the program is there again a moment later.
    for (let n = 0; platform === "win32" && n < 8 && !existsSync(w.self); n++) await Bun.sleep(250);
    return {
      ok: false,
      updated: false,
      latest: found,
      note: existsSync(w.self)
        ? `${(e as Error).message}. Nothing was changed.`
        : `${(e as Error).message}. The program is no longer at ${w.self}: the one that was there is beside it, with .old after its name. Run the install line from the setup guide again.`,
    };
  }
  return {
    ok: true,
    updated: true,
    latest: found,
    note: `${w.self} is now ${found} (it was ${w.current}).\nA host kept running on this machine moves to it by itself once no task is running or waiting on it${platform === "win32" ? " (on Windows, at the next fifth minute of the clock after that)" : ""}. hypha-host install moves it now, and interrupts a task running at that moment.\nSessions open in a harness go on as they are; what waits in the background for them is the new program from their next turn.`,
  };
}
