// The secrets a host lends to tasks. The values stay in one owner-only file on the host. A task is given a
// placeholder in their place, and the task's proxy puts the value in on the way to the one host it is for.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT } from "@hypha/protocol";

export interface Secret {
  /** The environment variable a task finds the placeholder under. */
  name: string;
  /** The one host the value may be sent to. */
  host: string;
  value: string;
  /** The projects (`owner/name`) whose tasks may use it. Null: every project. */
  projects: string[] | null;
  /** When set, the only requests the value may ride on: lines such as `GET /repos/{project}/pulls/**`. */
  only?: string[];
}

/** What a task's proxy is told about one secret. */
export interface Cred {
  name: string;
  host: string;
  placeholder: string;
  value: string;
  only?: string[];
}

/**
 * Limits with a name. `pr`: read a project, list its pull requests, and open one. Not contents, merges, refs or GraphQL.
 * A line that ends in " once" is good for one request that the service accepts, in one run of a task.
 */
export const PRESETS: Record<string, string[]> = {
  pr: [
    "GET /repos/{project}",
    "GET /repos/{project}/branches/**",
    "GET /repos/{project}/pulls/**",
    "GET /repos/{project}/issues/**",
    "POST /repos/{project}/pulls once",
  ],
};

const file = (dir: string) => join(dir, "secrets.json");
const NAME = /^[A-Z][A-Z0-9_]{0,63}$/,
  HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const LINE = /^(?:[A-Z]+|\*) \/\S*( once)?$/;

/** Why a secret cannot be kept, in words for the host's owner; null when it can. */
export function problem(s: Secret): string | null {
  if (!NAME.test(s.name))
    return "A secret's name is the environment variable a task reads: capitals, digits and underscores, starting with a letter.";
  if (!HOST.test(s.host))
    return "Give the one host the secret is for, such as api.example.com, with no address or path.";
  if (!s.value || /[\r\n]/.test(s.value)) return "The value is empty or has a line break in it.";
  if (s.projects && s.projects.some((p) => !PROJECT.test(p))) return "A project is written owner/name.";
  if (s.only && s.only.some((l) => !LINE.test(l)))
    return 'A limit is a method and a path, such as GET /repos/{project}/pulls/**, with " once" after it when it is good for one request only.';
  return null;
}

export function read(dir: string): Secret[] {
  const f = file(dir);
  if (!existsSync(f)) return [];
  // Made owner-only again if something widened it; the folder too.
  if (statSync(f).mode & 0o077) chmodSync(f, 0o600);
  if (statSync(dir).mode & 0o077) chmodSync(dir, 0o700);
  return JSON.parse(readFileSync(f, "utf8")) as Secret[];
}

function write(dir: string, list: Secret[]): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  // Written beside and moved into place, so a host that dies mid-write leaves the old file whole.
  const tmp = `${file(dir)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 1), { mode: 0o600 });
  renameSync(tmp, file(dir));
}

const projectsKey = (projects: string[] | null) =>
  (projects ?? [])
    .map((p) => p.toLowerCase())
    .sort()
    .join(" ");
const same = (a: Secret, b: Pick<Secret, "name" | "projects">) =>
  a.name === b.name && projectsKey(a.projects) === projectsKey(b.projects);

/** Keep a secret, in place of one with the same name for the same projects. */
export function put(dir: string, s: Secret): void {
  const why = problem(s);
  if (why) throw new Error(why);
  write(dir, [...read(dir).filter((x) => !same(x, s)), s]);
}

/** Returns whether there was one to remove. */
export function remove(dir: string, name: string, projects: string[] | null): boolean {
  const all = read(dir),
    rest = all.filter((x) => !same(x, { name, projects }));
  if (rest.length !== all.length) write(dir, rest);
  return rest.length !== all.length;
}

/** What may be shown to the owner: everything but the values. */
export const shown = (dir: string): Omit<Secret, "value">[] => read(dir).map(({ value: _, ...rest }) => rest);

/** The secrets a task of this project may use. One kept for the project wins over one of the same name kept for all. */
export function forProject(dir: string, project: string): Secret[] {
  const mine = read(dir).filter(
      (s) => !s.projects || s.projects.some((p) => p.toLowerCase() === project.toLowerCase()),
    ),
    byName = new Map<string, Secret>();
  for (const s of mine) if (!byName.has(s.name) || s.projects) byName.set(s.name, s);
  return [...byName.values()];
}

/** A placeholder for each secret. `env` goes to the task; `creds` goes to its proxy and nowhere else. */
export function lend(secrets: Secret[]): { env: Record<string, string>; creds: Cred[] } {
  const env: Record<string, string> = {},
    creds: Cred[] = [];
  for (const s of secrets) {
    const placeholder = `hy_cred_${crypto.randomUUID().replace(/-/g, "")}`;
    env[s.name] = placeholder;
    creds.push({ name: s.name, host: s.host, placeholder, value: s.value, ...(s.only && { only: s.only }) });
  }
  return { env, creds };
}

/** The line, of those a secret is limited to, that lets it ride on this request; null when none does. `{project}` in a line is the task's project. */
export function permitting(only: string[], project: string, method: string, path: string): string | null {
  // An encoded slash or backslash could name one path here and another at the service.
  if (/%2f|%5c|\\/i.test(path) || path.split("/").some((seg) => seg === ".." || seg === ".")) return null;
  const p = path.toLowerCase().replace(/\/+$/, "") || "/";
  return (
    only.find((line) => {
      const [m = "", pattern = ""] = line.split(" ");
      if (m !== "*" && m !== method.toUpperCase()) return false;
      const under = pattern.endsWith("/**"),
        base =
          (under ? pattern.slice(0, -3) : pattern).replace("{project}", project).toLowerCase().replace(/\/+$/, "") ||
          "/";
      const re = new RegExp(
        `^${base
          .split("*")
          .map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join("[^/]+")}${under ? "(/.*)?" : ""}$`,
      );
      return re.test(p);
    }) ?? null
  );
}

export const permits = (only: string[], project: string, method: string, path: string): boolean =>
  permitting(only, project, method, path) !== null;
