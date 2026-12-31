// A machine for a person in their own Cloudflare account, which Hypha turns on when work waits and none of their
// other machines is on: what is done to set one up and to look after it. Nothing here asks anybody anything. The
// command (cloudtool.ts) asks in a terminal and the host's page (cloudpage.ts) in its form, and both do it from here.
//
// What runs there is packages/cloud; its source travels in this program and Wrangler builds it as it is deployed.
//
// Sign-ins go to Cloudflare as the Worker's secrets through Wrangler's stdin, a ChatGPT one to the Worker itself, and are
// kept nowhere on this machine.
// What is kept is where the Worker is, the key this program proves itself to it with, when a sign-in ends, and, until
// the machine is ready, how far setting it up has come.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { harnessProduct } from "@hypha/protocol";
import { holder, take } from "./auto";
import { all, deployed, empty, needs, nodeFor, NO_WORKER, runner, wranglerAt, type Wrangler } from "./cloudflare";
import { home, load, signedInAt, state } from "./config";
import { projects as found } from "./git";
import { program } from "./tree";
import { newer } from "./update";
import { VERSION } from "./version";

/** What setting one up goes through, in order. */
export const STEPS = ["deploy", "signins", "link", "prepare", "connect"] as const;
export type Step = (typeof STEPS)[number];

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
  /** Why its Worker could not be brought to this program's release, when that was last tried. */
  behind?: string;
  /** While it is not ready yet: the step it is at, and the projects it is to have. */
  pending?: { at: Step; projects: string[] };
}

/** Cloudflare's own names for the sizes, and what an hour of each costs at most (Cloudflare's prices of December 2026). */
export const SIZES = {
  small: { type: "standard-1", is: "half a processor, 4 GB of memory, 8 GB of disk", hour: "7 cents" },
  medium: { type: "standard-3", is: "2 processors, 8 GB of memory, 16 GB of disk", hour: "22 cents" },
  large: { type: "standard-4", is: "4 processors, 12 GB of memory, 20 GB of disk", hour: "40 cents" },
} as const;
export type Size = keyof typeof SIZES;
export const isSize = (v: unknown): v is Size => typeof v === "string" && Object.hasOwn(SIZES, v);

/** What is said as the work goes on: a step begun, a part of the preparing begun, or what the person is to type in Slack. */
export type Tell = (
  now:
    | { step: Step }
    | { part: string }
    | { type: string; until?: number }
    /** Where the person signs in, with a code to give there when it asks for one. Null once they have. */
    | { open: string | null; code?: string },
) => void;

/** What the work needs of the world, so that a test can stand in for it. */
export interface World {
  wrangler: Wrangler;
  tell: Tell;
  /** One call to the Worker, proved with its key. */
  call(r: Pick<CloudRecord, "url" | "key">, path: string, body?: unknown): Promise<Record<string, any>>;
  /** The Worker's source. */
  source(): Promise<string>;
  /** GitHub's sign-in on this machine, when `gh` has one. */
  gh(): Promise<string | null>;
  /**
   * Have the person sign in to ChatGPT in their browser, by Codex's own program and apart from the sign-in they have
   * here. What it wrote down, which is kept nowhere on this computer.
   */
  chatgpt(): Promise<ChatGPT>;
  /** The projects this machine has, as owner/name. */
  here(): Promise<string[]>;
  sleep(ms: number): Promise<void>;
  hub: string | null;
  recordFile: string;
  stage: string;
  /** Aborted when the person stops it. */
  signal?: AbortSignal;
}

/** Why the work did not go on, in words for the person, and what Cloudflare or the machine said of it. */
export class Stopped extends Error {
  constructor(
    message: string,
    readonly said = "",
  ) {
    super(message);
  }
}

export const readRecord = (file: string): CloudRecord | null => {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as CloudRecord;
    return typeof r?.account === "string" && typeof r.name === "string" && typeof r.key === "string" ? r : null;
  } catch {
    return null;
  }
};
function keep(w: World, r: CloudRecord): CloudRecord {
  mkdirSync(dirname(w.recordFile), { recursive: true, mode: 0o700 });
  const next = `${w.recordFile}.${process.pid}.next`;
  writeFileSync(next, JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
  renameSync(next, w.recordFile);
  return r;
}

const lockOf = (recordFile: string) => join(dirname(recordFile), "cloud.lock");
/** The process on this computer that is changing the cloud machine now. */
export const working = (recordFile: string): number | null => holder(lockOf(recordFile));

/**
 * One change at a time, of the page and of the command in a terminal alike. The record is read once the lock is held.
 * The lock lasts an hour (auto.ts), which is longer than all the waits of a set-up together.
 */
export async function alone<T>(w: World, work: (r: CloudRecord | null) => Promise<T>): Promise<T> {
  mkdirSync(dirname(w.recordFile), { recursive: true, mode: 0o700 });
  const held = take(lockOf(w.recordFile));
  if (!held)
    throw new Stopped(
      "Something else on this computer is changing the cloud host now: its page, or hypha-host cloud in a terminal. Nothing was done.",
    );
  try {
    return await work(readRecord(w.recordFile));
  } finally {
    held.release();
  }
}
const ready = (r: CloudRecord | null): CloudRecord => {
  if (!r) throw new Stopped("No cloud host is set up from this computer.");
  return r;
};

/** What Wrangler deploys the Worker from. */
const config = (r: CloudRecord) => ({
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

/** Why these cannot be its projects or its name. Null when they can. */
export function wrongProject(names: string[]): string | null {
  const wrong = names.find((n) => !PROJECT.test(n));
  return wrong === undefined ? null : `"${wrong}" is not a project's name: owner/name.`;
}
export const wrongName = (machine: string): string | null =>
  NAME.test(machine) ? null : `"${machine}" is not a name for it: 2 to 30 lower-case letters, digits and hyphens.`;

/** A ChatGPT sign-in as Codex writes it down. */
export interface ChatGPT {
  id_token: string;
  access_token: string;
  refresh_token: string;
  account_id: string;
}
/** For `codex`: the person signs in to ChatGPT while it is being given. Not a key, which begins with sk-. */
export const CHATGPT = "chatgpt";

/**
 * What a person gave it to sign in with: a token or an API key for Claude Code, an API key or `CHATGPT` for Codex, a
 * token for GitHub.
 */
export interface SignIns {
  claude?: string;
  codex?: string;
  github?: string;
}
/** Why these cannot be sign-ins, without repeating them. Null when they can. */
export function wrongSignIn({ claude, codex, github }: SignIns): string | null {
  if (claude !== undefined && !/^sk-ant-[\w-]{20,}$/.test(claude))
    return "That is neither a Claude Code token (sk-ant-oat…) nor an API key (sk-ant-api…).";
  if (codex !== undefined && codex !== CHATGPT && !/^sk-(?!ant-)[\w-]{20,}$/.test(codex))
    return "That is not an OpenAI API key (sk-…).";
  if (github && !/^[\w.-]+$/.test(github)) return "That is not a GitHub token.";
  return null;
}

/** Wait until it is so, for as many seconds. */
async function wait(w: World, so: () => Promise<boolean>, seconds: number): Promise<boolean> {
  for (let left = seconds; left > 0; left -= 3) {
    going(w);
    if (await so().catch(() => false)) return true;
    await w.sleep(3000);
  }
  return false;
}
function going(w: World): void {
  if (w.signal?.aborted) throw new Stopped("You stopped it. What is done so far stays.");
}

/** Set a machine up from nothing. Everything it takes is known, and nothing is made before all of it makes sense. */
export async function begin(
  w: World,
  want: { account: string; machine: string; size: Size; projects: string[]; signIns: SignIns },
): Promise<CloudRecord> {
  const wrong =
    wrongName(want.machine) ??
    (want.projects.length ? null : "Choose at least one project: without one it is given no work.") ??
    wrongProject(want.projects) ??
    wrongSignIn(want.signIns);
  if (wrong) throw new Stopped(`${wrong} Nothing was done.`);
  if (!want.signIns.claude && !want.signIns.codex)
    throw new Stopped("It needs a sign-in for Claude Code or Codex. Nothing was done.");
  // Left empty, Wrangler would choose an account by itself.
  if (!/^[0-9a-f]{32}$/.test(want.account))
    throw new Stopped("Choose the Cloudflare account it is for. Nothing was done.");
  const { hub } = w;
  if (!hub) throw new Stopped("This computer is not signed in to a hub yet. Nothing was done.");
  return alone(w, async (had) => {
    if (had) throw new Stopped(`${had.machine} is already set up from this computer. Nothing was done.`);
    const name = `hypha-${want.machine}`;
    empty(w.stage);
    const there = await w.wrangler(["deployments", "status", "--name", name, "--json"], { account: want.account });
    going(w);
    if (there.code === 0)
      throw new Stopped(
        `A Worker named ${name} is already in that Cloudflare account. Give this host another name. Nothing was done.`,
      );
    if (!NO_WORKER.test(all(there)))
      throw new Stopped("Cloudflare did not say whether that name is free. Nothing was done.", all(there));
    const r = keep(w, {
      account: want.account,
      name,
      url: "",
      machine: want.machine,
      hub,
      size: want.size,
      key: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
      release: VERSION,
      pending: { at: "deploy", projects: [...new Set(want.projects)] },
    });
    return steps(w, r, want.signIns);
  });
}

/** Has it been given its sign-ins? Until then going on takes them again: they are kept nowhere. */
export const needsSignIns = (r: CloudRecord): boolean =>
  !!r.pending && STEPS.indexOf(r.pending.at) <= STEPS.indexOf("signins");

/** Go on with a set-up that stopped, from the step it stopped at. */
export const goOn = (w: World, signIns: SignIns = {}): Promise<CloudRecord> =>
  alone(w, async (had) => {
    const r = ready(had);
    if (!r.pending) return r;
    const wrong = wrongSignIn(signIns);
    if (wrong) throw new Stopped(wrong);
    if (needsSignIns(r) && !signIns.claude && !signIns.codex)
      throw new Stopped("It needs a sign-in for Claude Code or Codex to go on.");
    return steps(w, r, signIns);
  });

async function steps(w: World, r: CloudRecord, signIns: SignIns): Promise<CloudRecord> {
  const { at, projects } = r.pending!;
  const work: Record<Step, () => Promise<CloudRecord | void>> = {
    deploy: () => deploy(w, r),
    signins: () => give(w, r, signIns),
    async link() {
      // A new address takes a moment to answer, and a Worker a moment to have its secrets.
      let linked = false;
      if (!(await wait(w, async () => ((linked = (await stateOf(w, r)).linked), true), 60)))
        throw new Stopped(`${r.url} does not answer yet. A new address can take a few minutes: go on a little later.`);
      if (linked) return;
      const link = await w.call(r, "/link");
      w.tell({ type: link.say, until: link.expires });
      const typed = await wait(
        w,
        async () => {
          const l = await w.call(r, "/linked");
          return (linked = l.linked === true) || l.gone === true;
        },
        600,
      );
      if (!typed || !linked)
        throw new Stopped("Nobody typed the command in Slack in time. Go on, and there is a new one.");
    },
    async prepare() {
      await w.call(r, "/projects", projects);
      const { prepared } = await stateOf(w, r);
      if (!prepared || prepared.code) await prepare(w, r);
    },
    async connect() {
      const called = () => wait(w, async () => (await w.call(r, "/called")).ok === true, 60);
      if (await called()) return;
      // The hub takes its address once it has heard from the machine, which may have gone off since.
      await w.call(r, "/start");
      if (!(await called())) throw new Stopped("The hub has not taken the host's address yet. Go on in a minute.");
    },
  };
  for (const step of STEPS.slice(STEPS.indexOf(at))) {
    going(w);
    r = keep(w, { ...r, pending: { at: step, projects } });
    w.tell({ step });
    r = (await work[step]()) ?? r;
  }
  const { pending: _, ...done } = r;
  return keep(w, done);
}

async function deploy(w: World, r: CloudRecord): Promise<CloudRecord> {
  rmSync(w.stage, { recursive: true, force: true });
  mkdirSync(w.stage, { recursive: true, mode: 0o700 });
  writeFileSync(join(w.stage, "worker.ts"), await w.source());
  writeFileSync(join(w.stage, "wrangler.json"), JSON.stringify(config(r), null, 2) + "\n");
  const out = await w.wrangler(["deploy", "--config", "wrangler.json"], { account: r.account });
  going(w);
  const at = deployed(all(out), r.name),
    url = at.url ?? r.url;
  if (out.code !== 0 || !at.version)
    throw new Stopped(
      "Cloudflare did not take the host. Is this account on the Workers Paid plan? Without it no host can run there.",
      all(out),
    );
  if (!url) throw new Stopped("Cloudflare gave the host no workers.dev address.", all(out));
  const { behind: _, ...rest } = r;
  return keep(w, { ...rest, url, release: VERSION });
}

/**
 * Bring its Worker to this program's release: the daily updater has this done (main.ts), so it says what became of it in
 * words and leaves what went wrong in the record, for the page. Not while it is on, which would cut into its work.
 */
export const refresh = (w: World): Promise<string> =>
  alone(w, async (had) => {
    const r = ready(had);
    if (r.pending) return "It is not set up to the end yet.";
    // From a checkout the version says so, which makes it no release to compare.
    const [mine, its] = [VERSION, r.release].map((v) => v.replace("+checkout", "")) as [string, string];
    if (!newer(mine, its)) return "It is up to date.";
    if ((await stateOf(w, r)).on) return "It is on. It is updated another time, while it is off.";
    try {
      await deploy(w, r);
      return `It is on ${VERSION} now.`;
    } catch (e) {
      keep(w, { ...r, behind: (e as Error).message });
      throw e;
    }
  });

/** Hand the Worker its sign-ins, through Wrangler's stdin and nowhere else. */
async function give(w: World, r: CloudRecord, { claude, codex, github }: SignIns): Promise<CloudRecord> {
  // First, since it waits for the person: nothing is changed when they do not sign in.
  const chatgpt = codex === CHATGPT ? await w.chatgpt() : null;
  const token = claude?.startsWith("sk-ant-oat"),
    // The machine has its person told in Slack before that day.
    year = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  const secrets: Record<string, string | null> = {
    KEY: r.key,
    ...(claude && { [token ? "CLAUDE_TOKEN" : "ANTHROPIC_API_KEY"]: claude }),
    ...(token && { CLAUDE_ENDS: year }),
    // One of the two: the machine is told which it has. A new Worker has none to take away.
    ...(claude && !needsSignIns(r) && { [token ? "ANTHROPIC_API_KEY" : "CLAUDE_TOKEN"]: null }),
    ...(claude && !token && !needsSignIns(r) && { CLAUDE_ENDS: null }),
    ...(codex && !chatgpt && { OPENAI_API_KEY: codex }),
    ...(chatgpt && !needsSignIns(r) && { OPENAI_API_KEY: null }),
    ...((github || (github === "" && !needsSignIns(r))) && { GITHUB_TOKEN: github || null }),
  };
  empty(w.stage);
  const out = await w.wrangler(["secret", "bulk", "--name", r.name], {
    account: r.account,
    input: JSON.stringify(secrets),
  });
  going(w);
  if (out.code !== 0)
    throw new Stopped(
      "Cloudflare did not take the sign-ins. They are not kept here, so they are asked for again.",
      // What Cloudflare says of a value is not repeated with the value in it.
      Object.values(secrets).reduce<string>((text, value) => (value ? text.split(value).join("***") : text), all(out)),
    );
  if (codex) {
    // Not a secret of the Worker's like the others: it changes as it is used, and the Worker keeps it as it does.
    // A new address takes a moment to answer, and a Worker a moment to have its key.
    const taken = await wait(w, async () => (await w.call(r, "/chatgpt", { signIn: chatgpt }), true), 60);
    if (!taken) throw new Stopped(`${r.url} did not take Codex's sign-in. Give it once more in a few minutes.`);
  }
  if (!claude) return r;
  const { claudeEnds: _, ...rest } = r;
  // Asked how it is, it looks at the new day.
  if (r.url && !needsSignIns(r)) await stateOf(w, r).catch(() => {});
  return keep(w, { ...rest, ...(token && { claudeEnds: year }) });
}

/** Give a machine that is set up another sign-in. An empty one for GitHub takes away the one it has. */
export async function changeSignIns(w: World, signIns: SignIns): Promise<void> {
  const wrong = wrongSignIn(signIns);
  if (wrong) throw new Stopped(`${wrong} Nothing was done.`);
  await alone(w, async (had) => {
    let r = ready(had);
    const { claude, codex } = signIns;
    if (claude || codex) {
      const { on, signIns: its } = await stateOf(w, r);
      // It is told as it starts what it has of each. Where that becomes another, what runs on the one before would be left
      // with neither, and what could not run at all has to be told now.
      const given = [
        claude && { was: its.claude, is: claude.startsWith("sk-ant-oat") ? "subscription" : "key" },
        codex && { was: its.codex, is: codex === CHATGPT ? "subscription" : "key" },
      ].filter((s) => !!s);
      const other = given.filter((s) => s.was !== s.is);
      if (on && other.some((s) => s.was && s.was !== "ended"))
        throw new Stopped(
          "It is on, and its work runs on the sign-in it has. Change between a subscription and an API key while it is off. Nothing was done.",
        );
      // Its Worker is of a release that knows no Codex.
      if (codex && its.codex === undefined) {
        if (on) throw new Stopped("It has to be updated first, which waits until it is off. Nothing was done.");
        r = await deploy(w, r);
      }
      r = await give(w, r, signIns);
      // Once its tasks have ended. That also brings a program that is not there yet.
      if (on ? other.length : codex && !its.codex) await startPreparing(w, r);
      return;
    }
    await give(w, r, signIns);
  });
}

/** Change its size, from its next start. */
export const resize = (w: World, size: Size): Promise<void> =>
  alone(w, async (r) => void (await deploy(w, { ...ready(r), size })));

interface MachineState {
  on: boolean;
  linked: boolean;
  /** Something is being prepared there now. */
  preparing: boolean;
  /** It is to be prepared once the tasks at work there have ended. */
  due?: boolean;
  prepared: { at: number; code: number; failed: string[]; log: string } | null;
  trouble: string | null;
  projects: string[];
  /** Codex: `ended` when OpenAI takes its ChatGPT sign-in no more, and left out by a Worker from before 0.37. */
  signIns: {
    claude: "key" | "subscription" | null;
    codex?: "key" | "subscription" | "ended" | null;
    github: boolean;
  };
  /** The one that leads a task when both are signed in. */
  lead?: "claude" | "codex";
}
/** What the machine's own Worker says of it. Asking does not turn it on. */
export async function stateOf(w: World, r: CloudRecord): Promise<MachineState> {
  const s = await w.call(r, "/state");
  // One that was turned off in the middle is not at it any more, whatever it wrote down.
  return { ...(s as MachineState), preparing: !!s.preparing && !!s.on };
}

/** What is wrong with a machine as it was last prepared: in words, and what was said there. */
export function wrongs(s: MachineState): { message: string; said: string }[] {
  if (s.preparing) return [];
  if (s.trouble)
    return [
      {
        message:
          "The host could not be prepared. Try again; if it stops at the same point, the details say what to look at.",
        said: s.trouble.slice(-1500),
      },
    ];
  if (s.prepared?.code)
    return [
      { message: "It could not be brought up to date, and goes on as it was.", said: s.prepared.log.slice(-1500) },
    ];
  return (s.prepared?.failed ?? []).map((project) => ({
    message: `${project} could not be fetched. Is that its name, and can the host's GitHub sign-in read it?`,
    said: "",
  }));
}

/** The parts of the preparing it has come to, the last one being what it is at. */
export async function parts(w: World, r: CloudRecord): Promise<string[]> {
  const log = String((await w.call(r, "/log")).log ?? "");
  return (log.match(/^== (?!ready).+$/gm) ?? []).map((line) => line.slice(3).trim());
}

/** Have it bring itself up to date. It goes on there by itself, and begins when no task is at work. */
export async function startPreparing(w: World, r: CloudRecord): Promise<void> {
  await w.call(r, "/prepare");
}
/** Have it bring itself up to date, and wait until it has, unless a task there comes first (`due`). Throws when it could not; `wrongs` says what else is not right. */
export async function prepare(w: World, r: CloudRecord): Promise<MachineState> {
  const before = (await stateOf(w, r)).prepared?.at ?? 0;
  await startPreparing(w, r);
  let seen = 0,
    off = 0,
    s!: MachineState;
  const done = await wait(
    w,
    async () => {
      s = await stateOf(w, r);
      if (s.due) return true;
      // Off for more than a look is one that was turned off, or fell over.
      if ((off = s.on ? 0 : off + 1) > 2) return true;
      const now = await parts(w, r);
      for (; seen < now.length; seen++) w.tell({ part: now[seen]! });
      return !s.preparing && (!!s.trouble || (s.prepared?.at ?? 0) > before);
    },
    2700,
  );
  if (!done) throw new Stopped("It is still being prepared, after 45 minutes. Look again a little later.");
  if (s.due) return s;
  if (off && !((s.prepared?.at ?? 0) > before) && !s.trouble)
    throw new Stopped("The host went off before it was prepared. Go on, and it starts again.");
  if (s.trouble) throw new Stopped(wrongs(s)[0]!.message, wrongs(s)[0]!.said);
  return s;
}

/** Give it these projects in place of those it has. True when some are new to it: they are there once it is prepared. */
export const setProjects = (w: World, change: (now: string[]) => string[]): Promise<boolean> =>
  alone(w, async (had) => {
    const r = ready(had),
      { projects: now, preparing } = await stateOf(w, r),
      next = [...new Set(change(now))],
      wrong = wrongProject(next);
    if (wrong) throw new Stopped(`${wrong} Nothing was done.`);
    const more = next.some((n) => !now.includes(n));
    // What is being prepared was told its projects as it began.
    if (more && preparing) throw new Stopped("It is being prepared. Add projects once that is done.");
    await w.call(r, "/projects", next);
    return more;
  });

/** Have one of the two lead its tasks. The other does when that one cannot. */
export const setLead = (w: World, lead: string): Promise<void> =>
  alone(w, async (had) => {
    const r = ready(had);
    if (lead !== "claude" && lead !== "codex")
      throw new Stopped("Claude Code or Codex can lead there. Nothing was done.");
    const now = (await stateOf(w, r)).signIns[lead];
    if (!now || now === "ended") throw new Stopped(`${harnessProduct(lead)} is not signed in there. Nothing was done.`);
    await w.call(r, "/lead", { lead });
  });

export const logOf = async (w: World, r: CloudRecord): Promise<string> =>
  String((await w.call(r, "/log")).log ?? "").trim();
export async function turnOff(w: World, r: CloudRecord): Promise<void> {
  await w.call(r, "/stop");
}

/** Take it away with all that is on it. `typed` is its name, as the person gave it to say they mean it. */
export const remove = (w: World, typed: string): Promise<CloudRecord> =>
  alone(w, async (had) => {
    const r = ready(had);
    if (typed.trim() !== r.machine) throw new Stopped(`That is not its name, ${r.machine}. Nothing was done.`);
    if (r.url) await turnOff(w, r).catch(() => {});
    empty(w.stage);
    const out = await w.wrangler(["delete", r.name, "--force"], { account: r.account });
    if (out.code !== 0 && !NO_WORKER.test(all(out))) throw new Stopped("Cloudflare did not delete it.", all(out));
    // Wrangler leaves the Worker's container application behind. The record stays until that is gone too.
    const list = await w.wrangler(["containers", "list", "--json"], { account: r.account });
    let gone = list;
    if (list.code === 0) {
      const app = (JSON.parse(list.out) as { id: string; name: string }[]).find((a) => a.name === `${r.name}-machine`);
      if (app) gone = await w.wrangler(["containers", "delete", app.id], { account: r.account });
    }
    if (gone.code !== 0)
      throw new Stopped("Its Worker is deleted, but Cloudflare did not delete its container. Try again.", all(gone));
    rmSync(w.recordFile, { force: true });
    return r;
  });

const CODEX_FOLDER = "codex-signin-";

/** Codex's own sign-in, into a folder that is there for no longer than it takes. */
async function chatgpt(tell: Tell, signal?: AbortSignal): Promise<ChatGPT> {
  const codex = program("codex");
  if (!codex)
    throw new Stopped("Signing in to ChatGPT needs Codex on this computer. Install it, or give an OpenAI API key.");
  // One that a computer switched off in the middle left behind.
  for (const name of readdirSync(state()))
    if (name.startsWith(CODEX_FOLDER)) rmSync(join(state(), name), { recursive: true, force: true });
  const dir = mkdtempSync(join(state(), CODEX_FOLDER));
  // Where no browser can come back to this computer, it is a code to type at OpenAI's page, on any device.
  const { SSH_CONNECTION, DISPLAY, WAYLAND_DISPLAY } = process.env,
    far = !!SSH_CONNECTION || (process.platform === "linux" && !DISPLAY && !WAYLAND_DISPLAY);
  try {
    const p = Bun.spawn(
      [...codex, "login", ...(far ? ["--device-auth"] : []), "-c", 'cli_auth_credentials_store="file"'],
      {
        env: { ...process.env, CODEX_HOME: dir },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
        signal: AbortSignal.any([AbortSignal.timeout(15 * 60_000), ...(signal ? [signal] : [])]),
      },
    );
    let said = "";
    const hear = async (from: ReadableStream<Uint8Array>) => {
      const text = new TextDecoder();
      for await (const chunk of from) {
        said += text.decode(chunk, { stream: true }).replace(/\x1b\[[\d;]*m/g, "");
        const open = /https:\/\/auth\.openai\.com\/\S+(?=\s)/.exec(said)?.[0],
          code = /^\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\s/m.exec(said)?.[1];
        if (open && (code || !far)) tell({ open, ...(code && { code }) });
      }
    };
    await Promise.all([hear(p.stdout), hear(p.stderr)]);
    const code = await p.exited;
    if (signal?.aborted) throw new Stopped("You stopped it. Nothing was changed.");
    if (code !== 0)
      throw new Stopped(
        "ChatGPT is not signed in. Try again.",
        said
          .replace(/https:\/\/\S+/g, "…")
          .slice(-1500)
          .trim(),
      );
    const { tokens } = JSON.parse(readFileSync(join(dir, "auth.json"), "utf8")) as { tokens?: Partial<ChatGPT> };
    const { id_token, access_token, refresh_token, account_id } = tokens ?? {};
    if (!id_token || !access_token || !refresh_token || !account_id)
      throw new Stopped("Codex did not write down a ChatGPT sign-in as this release knows it. Give an OpenAI API key.");
    return { id_token, access_token, refresh_token, account_id };
  } finally {
    tell({ open: null });
    rmSync(dir, { recursive: true, force: true });
  }
}

export const cloudFile = (): string => join(home(), "cloud.json");

/**
 * The world as it is, with a folder of its own for Wrangler, which `close` takes away. Wrangler is looked for only when
 * the work comes to need it, and is never installed here.
 */
export function world(tell: Tell, signal?: AbortSignal): World & { close(): void } {
  mkdirSync(state(), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(state(), "cloud-deploy-"));
  empty(stage);
  let run: Wrangler | undefined,
    changed = -Infinity;
  return {
    async wrangler(args, o) {
      if (!run) {
        const info = await needs(),
          node = await nodeFor(info),
          entry = wranglerAt(info.wrangler);
        if ("why" in node) throw new Stopped(node.why);
        if (!entry) throw new Stopped("Cloudflare's tool, Wrangler, is not installed.");
        run = runner(node.at, entry, stage);
      }
      const out = await run(args, { ...(signal && { signal }), ...o });
      if (args[0] === "deploy" || args[0] === "secret") changed = performance.now();
      return out;
    },
    tell,
    async call(r, path, body) {
      let answer: Response;
      try {
        answer = await fetch(r.url + path, {
          method: "POST",
          headers: { authorization: `Bearer ${r.key}`, "content-type": "application/json" },
          body: JSON.stringify(body ?? {}),
          signal: AbortSignal.timeout(110_000),
        });
      } catch (e) {
        throw new Stopped("The cloud host's Worker did not answer. Is this computer online?", (e as Error).message);
      }
      // Nothing at all is what it answers to one it does not know.
      const said = ((await answer.json().catch(() => null)) ?? {}) as Record<string, any>;
      if (answer.ok) return said;
      // For some seconds after a change Cloudflare still has the version before it answer, which may not know the key or
      // what is asked for, and then did nothing.
      const before = answer.status === 404 || /does not implement/.test(String(said.error));
      if (before && !signal?.aborted && performance.now() - changed < 45_000) {
        await Bun.sleep(2000);
        return this.call(r, path, body);
      }
      throw new Stopped(
        answer.status === 404
          ? `${r.url} does not know this computer. Was the host changed or removed somewhere else?`
          : "Something went wrong on the cloud host's Worker.",
        said.error ?? `${r.url} answered ${answer.status}`,
      );
    },
    source: async () => (await import("@hypha/cloud/source", { with: { type: "text" } })).default,
    async gh() {
      const at = Bun.which("gh");
      if (!at) return null;
      const p = Bun.spawn([at, "auth", "token", "--hostname", "github.com"], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      });
      const token = (await new Response(p.stdout).text()).trim();
      return (await p.exited) === 0 && token ? token : null;
    },
    chatgpt: () => chatgpt(tell, signal),
    here: async () => (await found(load().folders)).map((p) => p.name).sort(),
    sleep: (ms) => Bun.sleep(ms),
    hub: signedInAt(),
    recordFile: cloudFile(),
    stage,
    ...(signal && { signal }),
    close() {
      try {
        rmSync(stage, { recursive: true, force: true });
      } catch {
        // Windows holds a file for a moment after its program has ended. Nothing in the folder is secret.
      }
    },
  };
}
