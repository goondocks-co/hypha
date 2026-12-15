// A separate opt-in from Claude Code. Worktrees of the same repository share the choice.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import manifest from "./.codex-plugin/plugin.json";

export const home = process.env.HYPHA_HOME || join(homedir(), ".config", "hypha");
// What this plugin says of itself on every call, so that a hub it has grown too old for can say how to update
// it. The number is PROTOCOL_VERSION in packages/protocol: the plugin is installed as this folder alone and
// cannot import it, so it is written here too, and a test fails when the two differ.
export const PROTOCOL = 1;
export const version: string = manifest.version;
export const said = { "hypha-protocol": String(PROTOCOL), "user-agent": `hypha-plugin-codex/${version}` };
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
/**
 * Why a session here is or is not in Hypha: one line for each thing that has to be right. It asks the hub two
 * things (is it there, and is this machine's sign-in good) and tells it nothing about the project, so it may
 * be run where sessions do not take part. The sign-in itself is never printed.
 */
async function status(thread?: string) {
  const repo = project(process.cwd());
  const tools = ["git", "hypha-host"], // hypha-host signs the machine in; Bun is what runs this
    missing = tools.filter((t) => !Bun.which(t)),
    found = [`bun ${Bun.version}`, ...tools.filter((t) => !missing.includes(t))].join(", ");
  console.log(
    missing.length
      ? `Tools: missing ${missing.join(", ")}, which the plugin needs; found ${found}`
      : `Tools: ${found} (all found)`,
  );
  const hub = read(join(home, "url")).replace(/\/+$/, ""),
    token = read(join(home, "token"));
  const ask = (path: string, headers: Record<string, string> = {}) =>
    fetch(hub + path, { headers: { ...headers, ...said }, redirect: "error", signal: AbortSignal.timeout(6000) }).catch(
      () => null,
    );
  const health = hub ? await ask("/health") : null;
  if (!hub) console.log("Hub: no address on this machine. Run hypha-host link with your hub URL.");
  else if (!health) console.log(`Hub: ${hub} (does not answer: check the address and the network)`);
  else if (!health.ok)
    console.log(`Hub: ${hub} (answers ${health.status} where a hub says 200: is this a Hypha hub's address?)`);
  else console.log(`Hub: ${hub} (answers)`);
  if (!token) console.log("Sign-in: none on this machine. Run hypha-host link with your hub URL.");
  else if (!health?.ok) console.log("Sign-in: not checked, because the hub did not answer.");
  else {
    const r = await ask("/hook/whoami", { authorization: "Bearer " + token }),
      words = ((await r?.text().catch(() => "")) ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (r?.ok) console.log(`Sign-in: accepted (it is the one labelled ${words})`);
    else if (r?.status === 404)
      console.log("Sign-in: not checked: this hub is older than the plugin and does not answer the question.");
    else if (r && r.status < 500)
      console.log(
        `Sign-in: refused. The hub said: ${words}${r.status === 401 ? " Run hypha-host link with your hub URL." : ""}`,
      );
    else console.log(`Sign-in: not checked: the hub ${r ? `answered ${r.status}` : "did not answer"}.`);
  }
  console.log(`Project: ${repo ?? "none here: open a git checkout with an origin remote"}`);
  const chosen = repo ? read(path(repo)) || "off" : "off";
  console.log(
    process.env.HYPHA_MODE
      ? `Mode: ${process.env.HYPHA_MODE} (from HYPHA_MODE, for this session; the project's choice is: ${chosen})`
      : `Mode: ${chosen}${chosen === "off" ? ", so nothing is shared. The Hypha skill joins this project." : " (a choice takes effect in sessions started after it)"}`,
  );
  if (!repo) console.log("Name: none, with no project");
  else if (process.env.HYPHA_AGENT) console.log(`Name: ${process.env.HYPHA_AGENT} (from HYPHA_AGENT)`);
  else console.log(`Name: ${name(repo, thread ?? "")}${thread ? "" : "<the last ten characters of the thread's id>"}`);
  // Not a fault when it is absent: what arrives is then shown with the next prompt.
  const { socket } = await import("./wake");
  console.log(
    `Idle wake: Codex's local server is ${existsSync(socket()) ? "there, so an idle session can be woken" : "not there, so what arrives is shown with the next prompt"}`,
  );
  console.log(`Plugin: ${version}, protocol ${PROTOCOL}`);
}
if (import.meta.main && Bun.argv[2] === "status") await status(Bun.argv[3]);
else if (import.meta.main) {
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
