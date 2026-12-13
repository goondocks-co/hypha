// A separate opt-in from Claude Code. Worktrees of the same repository share the choice.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const home = process.env.HYPHA_HOME || join(homedir(), ".config", "hypha");
export function project(cwd: string) {
  const git = Bun.spawnSync(["git", "remote", "get-url", "origin"], { cwd, stderr: "ignore" });
  const remote = git.stdout
    .toString()
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  const parts = remote.split(/[/:\\]/).slice(-2);
  return git.success && parts.length === 2 && parts.every((p) => /^[\w.-]+$/.test(p)) ? parts.join("/") : null;
}
export function read(path: string) {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}
function path(repo: string) {
  return join(home, "codex", encodeURIComponent(repo));
}
export function mode(repo: string) {
  return process.env.HYPHA_MODE || read(path(repo)) || "off";
}
export function name(repo: string, id: string) {
  const prefix = basename(repo)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 22);
  return process.env.HYPHA_AGENT || `codex-${prefix}-${id.replaceAll("-", "").slice(-10)}`;
}
if (import.meta.main) {
  const choice = Bun.argv[2],
    repo = project(process.cwd());
  if (!repo) throw Error("Open a git checkout with an origin remote first.");
  if (choice) {
    if (!["reachable", "listed", "off"].includes(choice)) throw Error("Choose reachable, listed or off.");
    mkdirSync(join(home, "codex"), { recursive: true, mode: 0o700 });
    writeFileSync(path(repo), choice + "\n", { mode: 0o600 });
  }
  console.log(`Codex in ${repo}: ${mode(repo)}. Start a new session for changes to take effect.`);
}
