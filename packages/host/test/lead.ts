// A machine for a task to run on in the tests: a project with a remote, and a stand-in harness whose turns
// are shell scripts. Used by the tests of the runner, and of a whole task on a hub's kept answers.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Driver } from "../src/drivers";
import type { Hub } from "../src/hub";
import type { Settings } from "../src/runner";
import { SH } from "./shell";

export const sh = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args]);
  if (r.exitCode) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};

/** A stand-in harness: each turn runs the shell script the test gave for it, and prints what a harness would. */
export function harness(
  turns: string[],
  onLine?: (line: string) => void,
): Driver & { prompts: string[]; sessions: (string | undefined)[] } {
  const prompts: string[] = [],
    sessions: (string | undefined)[] = [];
  return {
    name: "stand-in",
    product: "Stand-in",
    bin: "sh",
    reports: { cost: false, running: false },
    prompts,
    /** The session each turn was to continue: none for one that begins a session. */
    sessions,
    folders: () => ({ read: [], write: [] }),
    tmpEnv: [],
    reach: [],
    key: { secret: "EXAMPLE_API_KEY", host: "api.example.test", env: "EXAMPLE_KEY" },
    prepare: () => ({}),
    turn(_s, prompt, session) {
      prompts.push(prompt);
      sessions.push(session);
      return [SH, "-c", turns[prompts.length - 1] ?? "exit 9"];
    },
    read(line, turn) {
      onLine?.(line);
      // A harness says which session a turn is in as the turn begins, long before it ends.
      if (line.startsWith("SESSION ")) turn.session = line.slice(8);
      if (line.startsWith("SAY ")) {
        turn.text = line.slice(4).replace(/\\n/g, "\n");
        turn.status = "ok";
        turn.session ??= "s-1";
        turn.usage = { input: 10, cached: 0, written: 0, output: 5 };
      }
      return [];
    },
  };
}

export function world(driver: Driver, h: Hub, more: Partial<Settings> = {}) {
  const top = mkdtempSync(join(tmpdir(), "hypha-run-")),
    remote = join(top, "remotes", "acme", "app.git"),
    checkout = join(top, "code", "app"),
    logs: string[] = [];
  sh(top, "init", "-q", "--bare", "-b", "main", remote);
  sh(top, "clone", "-q", remote, checkout);
  sh(checkout, "config", "user.name", "Pat Example");
  sh(checkout, "config", "user.email", "pat@example.test");
  writeFileSync(join(checkout, "README.md"), "hello\n");
  sh(checkout, "add", "-A");
  sh(checkout, "commit", "-q", "-m", "start");
  sh(checkout, "push", "-q", "origin", "main");
  const settings: Settings = {
    hub: h,
    hubUrl: "http://hub.example.test/mcp",
    workspace: "TTEST",
    host: "test-host",
    lead: "test-host-lead",
    driver,
    sandbox: null,
    guest: false,
    project: { name: "acme/app", path: checkout, remote },
    tasksDir: join(top, "tasks"),
    secretsDir: join(top, "secrets"),
    reach: [],
    read: [],
    write: [],
    sockets: [],
    // A place of its own, as a host with room gives: left and taken again without waiting.
    place: { leave() {}, take: async () => {} },
    env: { PATH: process.env.PATH!, HOME: top },
    log: (t) => logs.push(t),
    ...more,
  };
  return { top, remote, checkout, settings, logs };
}
export const commitAndSay = (text: string) =>
  `echo made > made.txt && git add -A && git commit -q -m 'add made.txt' && printf '%s\\n' 'SAY ${text}'`;
