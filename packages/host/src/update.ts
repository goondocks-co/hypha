// Moving a host to a newer release. A release binary replaces its own file with the one a release published,
// after checking it against that release's checksums. A host run from a checkout is updated with git instead.
import { chmodSync, existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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

/** The file a release holds for this kind of machine. Null: there is none. */
export function asset(platform: string = process.platform, arch: string = process.arch): string | null {
  const os =
    platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : platform === "win32" ? "windows" : null;
  const cpu = arch === "arm64" ? "arm64" : arch === "x64" ? "x64" : null;
  return os && cpu ? `hypha-host-${os}-${cpu}${os === "windows" ? ".exe" : ""}` : null;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The newest version on the channel, asked of GitHub. Beta reads the newest 100 releases, GitHub's largest page. */
export async function latest(channel: Channel, fetchFn: Fetch = fetch): Promise<string> {
  const r = await fetchFn(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "hypha-host" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`GitHub answered ${r.status} when asked for Hypha's releases`);
  const v = pick(await r.json(), channel);
  if (!v) throw new Error(`There is no release on the ${channel} channel yet`);
  return v;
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

export interface Outcome {
  ok: boolean;
  /** True once this host's file is the new release. */
  updated: boolean;
  /** One or two lines for the person who asked. */
  note: string;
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
}

async function sha256(file: string): Promise<string> {
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(file).stream()) h.update(chunk);
  return h.digest("hex");
}

export async function update(w: Want): Promise<Outcome> {
  const fetchFn = w.fetchFn ?? fetch,
    on = w.channel === "beta" ? " on the beta channel" : "";
  let found: string;
  try {
    found = await latest(w.channel, fetchFn);
  } catch (e) {
    return { ok: false, updated: false, note: `${(e as Error).message}. Nothing was changed.` };
  }
  if (!w.built)
    return {
      ok: true,
      updated: false,
      note: `This host runs from a checkout (${w.current}), which is updated with git: git pull, ./install, hypha-host install.\nThe newest release${on} is ${found}.`,
    };
  // Never back to an older one by itself: a host on a beta that goes back to stable keeps the beta until a
  // release passes it.
  if (!newer(found, w.current) && !w.force)
    return {
      ok: true,
      updated: false,
      note:
        found === w.current
          ? `This host is ${w.current}, the newest release${on}.`
          : `This host is ${w.current}, and the newest release${on} is the older ${found}. It stays as it is until a newer one is out; \`hypha-host update --force\` installs ${found} now.`,
    };
  if (found === w.current) return { ok: true, updated: false, note: `This host is already ${w.current}.` };
  if (w.check)
    return {
      ok: true,
      updated: false,
      note: `${found} is out${on}; this host is ${w.current}. Run: hypha-host update`,
    };

  const platform = w.platform ?? process.platform,
    name = asset(platform);
  if (!name) return { ok: false, updated: false, note: `No release is built for ${platform} on ${process.arch}.` };
  const from = (w.base ?? ((v) => `https://github.com/${REPO}/releases/download/v${v}`))(found);
  // Beside the host's own file, so putting it in place is one rename: the file is the old one or the new one.
  const next = join(dirname(w.self), `.${basename(w.self)}.${process.pid}.new`);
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
    // Windows will not replace a program that is running, and this one is: and so, for hours at a time, are
    // the hooks of open sessions (a waiter, a keeper). It lets a running file be renamed, so the old file is
    // moved aside first, to a name nothing has: what an earlier update moved aside may still be running too,
    // and then it can be neither removed nor renamed over. Whatever is no longer running is removed here and
    // at later starts (clearOld), and a hook that finds its program replaced ends by itself (session/alive.ts).
    if (platform === "win32") {
      clearOld(w.self);
      let aside = `${w.self}.old`;
      for (let n = 2; existsSync(aside); n++) aside = `${w.self}.${n}.old`;
      renameSync(w.self, aside);
    }
    renameSync(next, w.self);
  } catch (e) {
    rmSync(next, { force: true });
    return { ok: false, updated: false, note: `${(e as Error).message}. Nothing was changed.` };
  }
  return {
    ok: true,
    updated: true,
    note: `${w.self} is now ${found} (it was ${w.current}).\nA host kept running on this machine is still the old one until it is restarted: hypha-host install. That interrupts a task running on it at that moment.\nSessions open in a harness go on as they are; what waits in the background for them is the new program from their next turn.`,
  };
}
