// What both drivers do the same way.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Spec } from "./index";

/** The path as the system resolves it, links followed as far as the path exists. Limits are written against these. */
export function real(p: string): string {
  // A path goes into a sandbox profile and a command line as text.
  if (!isAbsolute(p) || /["\\\n\r\0]/.test(p)) throw new Error(`Not a path a task can be given: ${JSON.stringify(p)}`);
  try {
    return realpathSync(p);
  } catch {
    const d = dirname(p);
    return d === p ? p : join(real(d), basename(p));
  }
}

/** Every folder above a path, nearest first. */
export function above(p: string): string[] {
  const out: string[] = [];
  for (let d = dirname(p); d !== "/" && d !== "."; d = dirname(d)) out.push(d);
  return out;
}

export interface Paths {
  work: string;
  read: string[];
  write: string[];
  hide: string[];
  files: string[];
  sockets: string[];
  tmp: string;
}

/** A temp folder for one task, and the spec's paths resolved. `under` is "/private/tmp" or "/tmp": short, so socket paths inside fit. */
export function paths(spec: Spec, under: string): Paths {
  // A given path may itself be a link (a program's name in a bin folder often is). The limits name both the
  // link and where it leads, or the path as given would lead nowhere. A link part-way along a given path is
  // not followed this way: give the resolved path as well.
  const both = (list: string[]) => [...new Set(list.flatMap((p) => [real(p), resolve(p)]))];
  const given = {
    work: real(spec.work),
    read: both(spec.read),
    write: both([...spec.write, spec.work]),
    hide: both(spec.hide ?? []),
    files: both(spec.files ?? []),
    sockets: both(spec.sockets),
  };
  const tmp = mkdtempSync(join(under, "hypha-"));
  chmodSync(tmp, 0o700);
  return { ...given, tmp };
}

/** The command's environment: what the caller gave, the proxy as the only way out, and temp files in the task's own folder. */
export function environment(spec: Spec, tmp: string): Record<string, string> {
  const proxy = `http://127.0.0.1:${spec.proxyPort}`;
  const home = spec.env.HOME ?? join(tmp, "home");
  if (!spec.env.HOME) mkdirSync(home, { recursive: true });
  return {
    ...spec.env,
    HOME: home,
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: "",
    no_proxy: "",
    TMPDIR: tmp,
    TMPPREFIX: join(tmp, "zsh"), // zsh keeps its own temp files by this, not by TMPDIR
    HYPHA_CONFINED: "1",
    ...Object.fromEntries((spec.tmpAs ?? []).map((name) => [name, tmp])),
  };
}

/**
 * Where a task's package managers keep what they download: one folder of the task's own. Left alone they keep
 * it under the home folder, which a confined task on its owner's sign-in may not write (on macOS each fails
 * there; on Linux it lands in the sandbox's own memory and is gone at the end of the turn). The folder is the
 * caller's to make, to give the task to write, and to remove with the task.
 */
export const caches = (dir: string): Record<string, string> => ({
  XDG_CACHE_HOME: dir, // whatever goes by the common rule: uv, pnpm's metadata, many more
  npm_config_cache: join(dir, "npm"),
  BUN_INSTALL_CACHE_DIR: join(dir, "bun"),
  PIP_CACHE_DIR: join(dir, "pip"),
  GOCACHE: join(dir, "go-build"),
  GOMODCACHE: join(dir, "go-mod"),
});

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
