// `hypha-host cloud`: a machine for its person in their own Cloudflare account, which Hypha turns on when work waits
// and none of their other machines is on. What runs there is packages/cloud; its source travels in this program and
// Wrangler builds it as it is deployed.
//
// Sign-ins are typed here, go to Cloudflare as the Worker's secrets through Wrangler's stdin, and are kept nowhere on
// this machine. What is kept is where the Worker is, the key this command proves itself to it with, and when a sign-in ends.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  accounts,
  all,
  ask,
  cloudflare,
  deployed,
  empty,
  NO_WORKER,
  type Ask,
  type Say,
  type Wrangler,
} from "./cloudflare";
import { home, load, signedInAt, state } from "./config";
import { projects as found } from "./git";
import { VERSION } from "./version";

export interface CloudRecord {
  account: string;
  /** The Worker's name, its address, and the name its machine goes by in Hypha. */
  name: string;
  url: string;
  machine: string;
  hub: string;
  size: Size;
  key: string;
  release: string;
  /** When Claude Code's long-lived token ends. Left out for an API key. */
  claudeEnds?: string;
}

/** Cloudflare's own names for the sizes, and what an hour of each costs at most (Cloudflare's prices of December 2026). */
const SIZES = {
  small: { type: "standard-1", is: "half a processor, 4 GB of memory, 8 GB of disk", hour: "7 cents" },
  medium: { type: "standard-3", is: "2 processors, 8 GB of memory, 16 GB of disk", hour: "22 cents" },
  large: { type: "standard-4", is: "4 processors, 12 GB of memory, 20 GB of disk", hour: "40 cents" },
} as const;
type Size = keyof typeof SIZES;

/** What the command needs of the world, so that a test can stand in for it. */
export interface World {
  wrangler: Wrangler;
  ask: Ask;
  say: Say;
  /** One call to the Worker, proved with its key. */
  call(r: Pick<CloudRecord, "url" | "key">, path: string, body?: unknown): Promise<Record<string, any>>;
  /** The Worker's source. */
  source(): Promise<string>;
  /** GitHub's sign-in on this machine, when `gh` has one. */
  gh(): string | null;
  /** The projects this machine has, as owner/name. */
  here(): Promise<string[]>;
  sleep(ms: number): Promise<void>;
  hub: string | null;
  recordFile: string;
  stage: string;
}

export const readRecord = (file: string): CloudRecord | null => {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as CloudRecord;
    return typeof r?.account === "string" && typeof r.name === "string" && typeof r.key === "string" ? r : null;
  } catch {
    return null;
  }
};
function writeRecord(file: string, r: CloudRecord): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const next = `${file}.${process.pid}.next`;
  writeFileSync(next, JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
  renameSync(next, file);
}

/** What Wrangler deploys the Worker from. */
export const config = (r: Pick<CloudRecord, "account" | "name" | "machine" | "hub" | "size">) => ({
  name: r.name,
  account_id: r.account,
  main: "worker.ts",
  compatibility_date: "2026-12-17",
  // The second lets it reach a hub that is in the same account.
  compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"],
  workers_dev: true,
  observability: { enabled: true },
  vars: { HUB: r.hub, NAME: r.machine, SIZE: SIZES[r.size].type },
  containers: [{ class_name: "Machine", scheduling_policy: "durable_object" }],
  durable_objects: { bindings: [{ name: "MACHINE", class_name: "Machine" }] },
  migrations: [{ tag: "v1", new_sqlite_classes: ["Machine"] }],
});

const PROJECT = /^[\w.-]+\/[\w.-]+$/;
const NAME = /^[a-z][a-z0-9-]{0,28}[a-z0-9]$/;
const YES = /^y(es)?$/i;

const USAGE = `hypha-host cloud <what>

  install [--name <name>] [--size small|medium|large] [--account <id>]
                 set up a machine in your Cloudflare account that Hypha turns on when none of yours is
  status         whether it is on, its projects and its sign-ins
  projects [add|remove <owner/name>…]
                 the projects it has; what else they need, its agents install there, and it stays
  prepare        bring its programs and projects up to date now; it does so by itself once a day it is used
  signin [claude|github]
                 give it another sign-in
  size <small|medium|large>
                 change its size, from its next start
  log            the end of its log, while it is on
  off            turn it off now, work and all; the next task turns it on again
  remove         take it away, with all that is on it`;

export async function cloud(rest: string[], w: World): Promise<number> {
  const [what, ...args] = rest;
  const had = readRecord(w.recordFile);
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  if (what === "install") return install();
  if (!what || !["status", "projects", "prepare", "signin", "size", "log", "off", "remove"].includes(what))
    return (w.say(USAGE), !what || what === "--help" || what === "-h" ? 0 : 2);
  if (!had)
    return (w.say("No cloud machine was set up from this computer. To set one up: hypha-host cloud install"), 1);

  switch (what) {
    case "status":
      return status(had);
    case "projects": {
      const now = ((await w.call(had, "/state")).projects ?? []) as string[];
      const [how, ...names] = args;
      if (!how) return (w.say(now.length ? now.join("\n") : "It has no projects yet."), 0);
      const wrong = names.find((n) => !PROJECT.test(n));
      if (!["add", "remove"].includes(how) || !names.length || wrong)
        return (w.say(wrong ? `"${wrong}" is not a project's name: owner/name.` : USAGE), 2);
      const next = how === "add" ? [...new Set([...now, ...names])] : now.filter((n) => !names.includes(n));
      await w.call(had, "/projects", next);
      return how === "add" ? prepare(had) : (w.say("Taken off. It is offered no more work for them."), 0);
    }
    case "prepare":
      return prepare(had);
    case "signin": {
      const [which] = args;
      if (which && which !== "claude" && which !== "github") return (w.say(USAGE), 2);
      const got = await signIns(which ? [which] : ["claude", "github"], had);
      if (!got) return 1;
      if (!(await give(had, got.secrets, got.drop))) return 1;
      keep({ ...had, ...got.record });
      w.say("Saved. It is used from the machine's next request on.");
      return 0;
    }
    case "size": {
      const size = args[0] as Size;
      if (!Object.hasOwn(SIZES, size)) return (w.say(USAGE), 2);
      return (await deploy({ ...had, size })) ? (w.say(`It is ${size} from its next start.`), 0) : 1;
    }
    case "log":
      return (w.say(((await w.call(had, "/log")).log as string) || "It is off."), 0);
    case "off":
      await w.call(had, "/stop");
      return (w.say("It is off."), 0);
    default:
      return remove(had);
  }

  function keep(r: CloudRecord): CloudRecord {
    writeRecord(w.recordFile, r);
    return r;
  }

  async function install(): Promise<number> {
    if (had)
      return (
        w.say(`${had.machine} is already set up, in Cloudflare as ${had.name}. To see it: hypha-host cloud status`),
        1
      );
    if (!w.hub) return (w.say("Sign this computer in to your hub first: hypha-host link <hub address>"), 1);
    const machine = flag("--name") ?? "cloud",
      size = (flag("--size") ?? "small") as Size;
    if (!NAME.test(machine))
      return (w.say(`"${machine}" is not a name for it: lower-case letters, digits, hyphens.`), 2);
    if (!Object.hasOwn(SIZES, size)) return (w.say(USAGE), 2);
    const reach = await accounts(w);
    if (!reach) return (w.say("Wrangler is not signed in to Cloudflare. Sign in first: hypha-host hub login"), 1);
    let account = flag("--account") ?? (reach.length === 1 ? reach[0]!.id : undefined);
    if (!account) {
      w.say("This sign-in reaches more than one Cloudflare account:");
      reach.forEach((a, i) => w.say(`  ${i + 1}. ${a.name}  ${a.id}`));
      account = reach[Number(await w.ask("Which one is the machine for? (number) ")) - 1]?.id;
    }
    if (!reach.some((a) => a.id === account)) return (w.say("That account is not one this sign-in reaches."), 2);

    w.say(`This sets up a machine named ${machine} in ${reach.find((a) => a.id === account)!.name}.`);
    w.say(
      `It needs Cloudflare's Workers Paid plan (from $5 a month). It is ${size}: ${SIZES[size].is}, at most about ${SIZES[size].hour} for each hour it is on.`,
    );
    w.say("It is on only while it works: Hypha turns it on when a task waits and none of your own machines is on.");
    if (!args.includes("--yes") && !YES.test((await w.ask("Go on? (y/n) ")) ?? ""))
      return (w.say("Nothing was done."), 1);

    const got = await signIns(["claude", "github"]);
    if (!got) return 1;
    const mine = await w.here();
    w.say("");
    if (mine.length) w.say(`The projects on this computer:\n  ${mine.join("\n  ")}`);
    const names = ((await w.ask("Which projects should it have? (owner/name, with spaces between) ")) ?? "")
      .split(/[\s,]+/)
      .filter(Boolean);
    const wrong = names.find((n) => !PROJECT.test(n));
    if (wrong) return (w.say(`"${wrong}" is not a project's name: owner/name. Nothing was done.`), 2);

    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    const name = `hypha-${machine}`;
    const there = await w.wrangler(["deployments", "status", "--name", name, "--json"], { account: account! });
    if (there.code === 0 || !NO_WORKER.test(all(there)))
      return (
        w.say(
          there.code === 0
            ? `A Worker named ${name} is already in that account. Give this machine another name with --name.`
            : all(there),
        ),
        1
      );
    const made = await deploy({
      account: account!,
      name,
      url: "",
      machine,
      hub: w.hub,
      size,
      key,
      release: VERSION,
      ...got.record,
    });
    if (!made || !(await give(made, { KEY: key, ...got.secrets }))) return 1;

    // A new address takes a moment to answer, and a Worker a moment to have its secrets.
    if (!(await wait(async () => !!(await w.call(made, "/state")).signIns, 60)))
      return (w.say(`${made.url} does not answer yet. Go on with: hypha-host cloud status`), 1);
    const link = await w.call(made, "/link");
    w.say(`\nSign the machine in as you. In Slack, type:\n\n  ${link.say}\n`);
    if (!(await wait(async () => (await w.call(made, "/linked")).linked === true, 600)))
      return (w.say("Nobody typed it in time. To start over: hypha-host cloud remove, then install."), 1);
    w.say("Signed in.");
    await w.call(made, "/projects", names);
    if ((await prepare(made)) !== 0) return 1;
    // The hub takes its address once it has heard from the machine.
    if (!(await wait(async () => (await w.call(made, "/called")).ok === true, 60)))
      return (w.say("The hub has not taken its address yet. Run: hypha-host cloud prepare"), 1);
    w.say(`${machine} is ready. It turns itself off in a few minutes, and on again when it is needed.`);
    return 0;
  }

  /** Ask for sign-ins. Null when none was given that it cannot do without. */
  async function signIns(
    which: string[],
    now?: CloudRecord,
  ): Promise<{ secrets: Record<string, string>; drop: string[]; record: Partial<CloudRecord> } | null> {
    const secrets: Record<string, string> = {},
      drop: string[] = [],
      record: Partial<CloudRecord> = {};
    if (which.includes("claude")) {
      w.say("\nClaude Code there runs on your own subscription or on an API key. For your subscription, run");
      w.say("  claude setup-token\nin another terminal; the token it gives is good for a year.");
      const given = (await w.ask("Paste the token, or an API key (it is not shown): ", true))?.trim() ?? "";
      const token = given.startsWith("sk-ant-oat");
      if (!/^sk-ant-[\w-]{20,}$/.test(given)) return (w.say("That is neither. Nothing was done."), null);
      secrets[token ? "CLAUDE_TOKEN" : "ANTHROPIC_API_KEY"] = given;
      // One of the two: the machine is told which it has.
      if (now) drop.push(token ? "ANTHROPIC_API_KEY" : "CLAUDE_TOKEN");
      if (token) record.claudeEnds = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
    }
    if (which.includes("github")) {
      const mine = w.gh();
      let given = "";
      w.say("\nGitHub: it reads your projects and pushes branches as you.");
      if (mine && YES.test((await w.ask("Give it the sign-in gh has on this computer? (y/n) ")) ?? "")) given = mine;
      else given = (await w.ask("Paste a GitHub token, or Enter for none (it is not shown): ", true))?.trim() ?? "";
      if (given) secrets.GITHUB_TOKEN = given;
      else w.say("None: it can work on public projects, and its branches cannot be pushed.");
    }
    return { secrets, drop, record };
  }

  /** Hand the Worker its secrets, through Wrangler's stdin and nowhere else. */
  async function give(r: CloudRecord, secrets: Record<string, string>, drop: string[] = []): Promise<boolean> {
    empty(w.stage);
    const all_ = { ...secrets, ...Object.fromEntries(drop.map((name) => [name, null])) };
    if (!Object.keys(all_).length) return true;
    const out = await w.wrangler(["secret", "bulk", "--name", r.name], {
      account: r.account,
      input: JSON.stringify(all_),
    });
    if (out.code === 0) return true;
    // What Cloudflare says of a value is not repeated with the value in it.
    w.say(Object.values(secrets).reduce((text, value) => text.split(value).join("***"), all(out)));
    w.say("Cloudflare did not take the sign-ins. Try again: hypha-host cloud signin");
    return false;
  }

  async function deploy(r: CloudRecord): Promise<CloudRecord | null> {
    rmSync(w.stage, { recursive: true, force: true });
    mkdirSync(w.stage, { recursive: true, mode: 0o700 });
    writeFileSync(join(w.stage, "worker.ts"), await w.source());
    writeFileSync(join(w.stage, "wrangler.json"), JSON.stringify(config(r), null, 2) + "\n");
    const out = await w.wrangler(["deploy", "--config", "wrangler.json"], { account: r.account });
    const at = deployed(all(out));
    if (out.code !== 0 || !at.version) return (w.say(all(out)), w.say("It was not deployed."), null);
    return keep({ ...r, url: at.url ?? r.url, release: VERSION });
  }

  /** Bring it up to date and say how it goes, one line for each part. */
  async function prepare(r: CloudRecord): Promise<number> {
    const before = (await w.call(r, "/state")).prepared?.at ?? 0;
    w.say("Preparing it. The first time takes a few minutes; you can leave this and look again with cloud status.");
    await w.call(r, "/prepare");
    let seen = 0;
    const done = await wait(async () => {
      const s = await w.call(r, "/state");
      const parts = String((await w.call(r, "/log")).log ?? "").match(/^== (?!ready).+$/gm) ?? [];
      for (; seen < parts.length; seen++) w.say(`  ${parts[seen]!.slice(3)}`);
      return !s.preparing && (!!s.trouble || (s.prepared?.at ?? 0) > before);
    }, 2700);
    if (!done) return (w.say("It is still at it. Look again with: hypha-host cloud status"), 1);
    return outcome(await w.call(r, "/state"));
  }

  function outcome(s: Record<string, any>): number {
    if (s.trouble) return (w.say(`It could not be prepared:\n${String(s.trouble).slice(-1500)}`), 1);
    if (s.prepared?.code) {
      w.say(`It could not be brought up to date, and goes on as it was:\n${String(s.prepared.log).slice(-1500)}`);
      return 1;
    }
    for (const project of (s.prepared?.failed ?? []) as string[])
      w.say(`${project} could not be fetched. Can its GitHub sign-in read it? hypha-host cloud signin github`);
    if (s.prepared && !s.prepared.failed?.length) w.say("It is prepared.");
    return s.prepared?.failed?.length ? 1 : 0;
  }

  async function status(r: CloudRecord): Promise<number> {
    const s = await w.call(r, "/state");
    w.say(`${r.machine}: ${s.preparing ? "being prepared" : s.on ? "on" : "off, and turned on when it is needed"}`);
    w.say(`Size: ${r.size} (${SIZES[r.size].is})`);
    w.say(`Projects: ${(s.projects as string[]).join(", ") || "none"}`);
    const until = r.claudeEnds ? `, until ${r.claudeEnds}` : "";
    const claude = { subscription: `your subscription${until}`, key: "an API key" }[s.signIns.claude as string];
    w.say(`Claude Code: ${claude ?? "not signed in"}`);
    w.say(`GitHub: ${s.signIns.github ? "signed in" : "not signed in"}`);
    if (!s.linked) w.say("It is not signed in to Hypha.");
    return s.preparing ? 0 : outcome(s);
  }

  async function remove(r: CloudRecord): Promise<number> {
    w.say(`This deletes ${r.machine} from Cloudflare with all that is on it: work not pushed yet is lost.`);
    if (((await w.ask(`Type its name to go on (${r.machine}): `)) ?? "").trim() !== r.machine)
      return (w.say("Nothing was done."), 1);
    await w.call(r, "/stop").catch(() => {});
    empty(w.stage);
    const out = await w.wrangler(["delete", r.name, "--force"], { account: r.account });
    if (out.code !== 0 && !NO_WORKER.test(all(out))) return (w.say(all(out)), w.say("It was not deleted."), 1);
    rmSync(w.recordFile, { force: true });
    w.say(`${r.machine} is deleted. End its sign-in in Slack too: open Hypha's Home, then your machines.`);
    return 0;
  }

  /** Ask again until it is so, for as many seconds. */
  async function wait(so: () => Promise<boolean>, seconds: number): Promise<boolean> {
    for (let left = seconds; left > 0; left -= 3) {
      if (await so().catch(() => false)) return true;
      await w.sleep(3000);
    }
    return false;
  }
}

/** `hypha-host cloud …` as a person runs it. */
export async function main(rest: string[]): Promise<number> {
  const say = (line: string) => void process.stderr.write(line + "\n");
  const recordFile = join(home(), "cloud.json");
  mkdirSync(state(), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(state(), "cloud-deploy-"));
  empty(stage);
  // Only these reach Cloudflare itself; the others ask the machine's own Worker.
  const needs = ["install", "signin", "size", "remove"].includes(rest[0] ?? "") && !rest.includes("--help");
  try {
    let wrangler: Wrangler = async () => ({ code: 1, out: "" });
    if (needs && (rest[0] === "install" || existsSync(recordFile))) {
      const { built } = await import("@hypha/hub/artifact");
      const { BUILT } = await import("./version");
      const cf = await cloudflare(await built(BUILT), stage, say, rest.includes("--yes"));
      if (!cf) return 1;
      wrangler = cf.wrangler;
    }
    return await cloud(rest, {
      wrangler,
      ask,
      say,
      async call(r, path, body) {
        const answer = await fetch(r.url + path, {
          method: "POST",
          headers: { authorization: `Bearer ${r.key}`, "content-type": "application/json" },
          body: JSON.stringify(body ?? {}),
          signal: AbortSignal.timeout(110_000),
        });
        const said = (await answer.json().catch(() => ({}))) as Record<string, any>;
        if (!answer.ok) throw new Error(said.error ?? `${r.url} answered ${answer.status}`);
        return said;
      },
      source: async () => (await import("@hypha/cloud/source", { with: { type: "text" } })).default,
      gh() {
        const at = Bun.which("gh");
        const r = at && Bun.spawnSync([at, "auth", "token", "--hostname", "github.com"], { stderr: "ignore" });
        return (r && r.success && r.stdout.toString().trim()) || null;
      },
      here: async () => (await found(load().folders)).map((p) => p.name).sort(),
      sleep: (ms) => Bun.sleep(ms),
      hub: signedInAt(),
      recordFile,
      stage,
    });
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
    return 1;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
