// `hypha-host hub`: put a hub in the operator's own Cloudflare account, and keep it on the release of this
// program.
//
// Hypha is open source and every team runs its own hub, so there is no hub of ours to update for them. What
// this gives an operator is one command for the first install and the same program for every update after:
// the hub's built code travels inside `hypha-host`, so the hub a host installs is the hub of that host's own
// release, with no checkout, no Bun and no build on the operator's machine.
//
// Cloudflare is reached through Wrangler, one pinned version of it, the one that built the hub. It is kept in
// a folder of Hypha's own and run with Node directly: a bare `npx wrangler` on a fresh machine downloads
// whatever is current, and takes a secret typed on stdin as the answer to its question about installing.
// Wrangler looks upwards from where it is run for a configuration file, so it is always run in a folder that
// holds only what this program wrote.
//
// The account is asked for and never guessed: with two accounts in sight, a deploy to the one not meant is
// worse than a refusal. It is kept with the Worker's name and what was last deployed in a small file only
// its owner can read, and named on every call after.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import base from "../../hub/wrangler.jsonc";
import manifest from "../../hub/slack-manifest.json";
import { home, state } from "./config";
import { newer } from "./update";
import { BUILT, VERSION } from "./version";

/** What is kept of a hub this machine installed: enough to update it, look at it and go back one deploy. */
export interface HubRecord {
  account: string;
  name: string;
  /** The address people and hosts use: the Worker's own, or the operator's domain. */
  url: string;
  /** The operator's own domain, when the hub is served from one. */
  domain?: string;
  /** The release of the version below. Left out when it is not known: after going back to a version nobody stamped. */
  release?: string;
  /** Cloudflare's id of the version this machine last put in place, and of the one serving before it. */
  version: string;
  previous?: string;
  /** While a removal is under way: the storage namespace the Worker was bound to, so that a second run can finish. */
  storage?: string;
  deployedAt: string;
}

/** The secrets a hub needs for Slack, in the order the guide gives them, and where each is found. */
export const SECRETS: [name: string, where: string][] = [
  ["SLACK_SIGNING_SECRET", "Basic Information → App Credentials → Signing Secret"],
  ["SLACK_CLIENT_ID", "Basic Information → App Credentials → Client ID"],
  ["SLACK_CLIENT_SECRET", "Basic Information → App Credentials → Client Secret"],
  ["SLACK_BOT_TOKEN", "Install App → Bot User OAuth Token"],
];

/**
 * The settings an operator may change, what each takes, and what the hub goes by when it was never set. They
 * are kept by the Worker itself and nowhere on this machine. OPERATORS is kept as a secret, as the Slack
 * values are; the others are plain values of the Worker's.
 */
export const SETTINGS: Record<string, { takes: RegExp; says: string; unset: string; secret?: true }> = {
  CLOSE_AFTER_HOURS: { takes: /^([1-9]\d?|[1-6]\d\d|7[01]\d|720)$/, says: "a number of hours, 1 to 720", unset: "24" },
  RETAIN_DAYS: { takes: /^([1-9]\d?|[1-6]\d\d|7[01]\d|720)$/, says: "a number of days, 1 to 720", unset: "90" },
  SLASH_COMMAND: { takes: /^\/[a-z0-9_-]{1,32}$/, says: "a command's name, such as /hypha2", unset: "/hypha" },
  OPERATORS: {
    takes: /^((T[A-Z0-9]+\.)?[UW][A-Z0-9]+)([\s,]+((T[A-Z0-9]+\.)?[UW][A-Z0-9]+))*$/,
    says: "Slack member IDs, separated by commas or spaces",
    unset: "nobody",
    secret: true,
  },
};

/** All that Wrangler said, for a person to read or to look for a refusal in: what it printed, then what it complained of. */
const all = (r: { out: string; err?: string }): string => `${r.out}\n${r.err ?? ""}`.trim();

/** What the tool needs of the world, so that a test can stand in for Cloudflare, the keyboard and the disk. */
export interface World {
  /** Run Wrangler in the tool's own folder. `input` is written to its stdin, and is how a secret travels. */
  wrangler(
    args: string[],
    o?: { account?: string; input?: string },
  ): Promise<{ code: number; out: string; err?: string }>;
  /** Ask the person. A hidden answer is not shown as it is typed. Null when there is nobody to ask. */
  ask(question: string, hidden?: boolean): Promise<string | null>;
  say(line: string): void;
  /** The hub's built code and the release it is of. */
  bundle(): Promise<string>;
  health(url: string): Promise<{ ok: boolean; release?: string } | null>;
  /** Where the record is kept, and the folder Wrangler is run in. */
  recordFile: string;
  stage: string;
  release: string;
}

export const readRecord = (file: string): HubRecord | null => {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as HubRecord;
    return r && typeof r.account === "string" && typeof r.name === "string" ? r : null;
  } catch {
    return null;
  }
};
const writeRecord = (file: string, r: HubRecord): void => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // Its own temporary file: two commands writing at once each rename a whole record, and the later one stays.
  const next = `${file}.${process.pid}.next`;
  writeFileSync(next, JSON.stringify(r, null, 2) + "\n", { mode: 0o600 });
  renameSync(next, file);
};

/** A Worker's name as Cloudflare takes one. */
const NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const ACCOUNT = /^[0-9a-f]{32}$/;
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * The configuration Wrangler deploys from: the hub's own (`packages/hub/wrangler.jsonc`, carried in this
 * program), pointed at the built file and at this operator's account. `no_bundle`, since the file is already
 * built; with it Wrangler would sweep every file beside the entry into the Worker, so the entry sits alone in
 * a folder and that sweep is turned off.
 */
export function config(
  r: Pick<HubRecord, "account" | "name" | "domain">,
  vars?: Record<string, string>,
): Record<string, unknown> {
  // Not the file's `vars`: a deploy keeps the settings the Worker has (`--keep-vars`), and writing the
  // defaults here would put them back over what an operator set. A setting is in this file only on the
  // deploy that sets it; one never set is not there, and the hub then goes by its default.
  const { $schema: _, vars: __, ...rest } = base as Record<string, unknown>;
  return {
    ...rest,
    name: r.name,
    account_id: r.account,
    main: "worker/index.js",
    no_bundle: true,
    find_additional_modules: false,
    ...(r.domain && { routes: [{ pattern: r.domain, custom_domain: true }] }),
    ...(vars && { vars }),
  };
}

/**
 * The Slack app's manifest with this hub's address in it, ready to paste. `first` leaves the events out: Slack
 * asks the address given for them to answer when the manifest is saved, and a hub answers only once it has
 * the app's signing secret, which Slack shows only once the app exists.
 */
export function slackManifest(url: string, first = false): string {
  const m = structuredClone(manifest) as { settings: Record<string, unknown> };
  if (first) delete m.settings.event_subscriptions;
  return JSON.stringify(m, null, 2).replaceAll("YOUR-HUB-ADDRESS", new URL(url).host);
}

/** A release without its build mark: `0.13.9+checkout` is `0.13.9`. A pre-release keeps its ending. */
const plain = (release: string): string => release.replace(/\+.*$/, "");
/** Are the two one release? A release and its own pre-release are not. */
const same = (a: string, b: string): boolean => !newer(plain(a), plain(b)) && !newer(plain(b), plain(a));

/** The plain value of the Worker's in which a deploy by this command writes its release. */
const STAMP = "HYPHA_RELEASE";

/**
 * The folder Wrangler runs in, emptied but for a configuration that says nothing. Wrangler looks for one in the
 * folder it is run in and then in each folder above: with this one there it reads no file of the operator's.
 */
export function empty(stage: string): void {
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true, mode: 0o700 });
  writeFileSync(join(stage, "wrangler.json"), "{}\n");
}

/** Lay out the folder Wrangler deploys from. Emptied first: a file left from an earlier release would be served. */
async function lay(
  w: World,
  r: Pick<HubRecord, "account" | "name" | "domain">,
  vars?: Record<string, string>,
): Promise<void> {
  rmSync(w.stage, { recursive: true, force: true });
  mkdirSync(join(w.stage, "worker"), { recursive: true });
  writeFileSync(join(w.stage, "worker", "index.js"), await w.bundle());
  // Every deploy writes the release it deploys into a plain value of the Worker's own, which is how a hub is
  // asked its release from any machine. A value and not the deploy's message: setting a secret makes a new
  // version, which keeps the Worker's values and not the message.
  const stamped = { [STAMP]: w.release, ...vars };
  writeFileSync(join(w.stage, "wrangler.json"), JSON.stringify(config(r, stamped), null, 2) + "\n");
}

/** What a deploy said: the version now serving, and the Worker's own address when it printed one. */
export function deployed(out: string): { version: string | null; url: string | null } {
  return {
    version: /Current Version ID:\s*([0-9a-f-]{36})/.exec(out)?.[1] ?? null,
    url: /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(out)?.[0] ?? null,
  };
}

/**
 * Cloudflare saying a Worker is not there, as Wrangler 4 prints it: "on your account" (code 10007) when asked
 * what it serves, "on this account" (code 10090) when told to delete it.
 */
const NO_WORKER = /This Worker does not exist on (your|this) account/;

/** What serves a Worker's traffic: one version, or why that cannot be said. */
type Serving = { id: string } | "absent" | "split" | "unknown";

async function serving(w: World, account: string, name: string): Promise<Serving> {
  const r = await w.wrangler(["deployments", "status", "--name", name, "--json"], { account });
  // Only Cloudflare saying so makes a Worker absent: a call that failed for another reason says nothing.
  if (r.code !== 0) return NO_WORKER.test(all(r)) ? "absent" : "unknown";
  try {
    const versions =
      (JSON.parse(r.out.slice(r.out.indexOf("{"))) as { versions?: { version_id: string; percentage: number }[] })
        .versions ?? [];
    const whole = versions.find((v) => v.percentage === 100);
    return whole ? { id: whole.version_id } : versions.length ? "split" : "unknown";
  } catch {
    return "unknown";
  }
}

/** Why nothing is done to a Worker of which no one version can be named. */
const unsure = (s: "absent" | "split" | "unknown", name: string): string =>
  s === "absent"
    ? `No Worker named ${name} is in that account. Nothing was done.`
    : s === "split"
      ? `The Worker ${name} is serving more than one version at once (a gradual deployment). Finish that or undo it in Cloudflare first. Nothing was done.`
      : `Cloudflare did not say what the Worker ${name} is serving. Is Wrangler signed in (hypha-host hub login)? Nothing was done.`;

/**
 * What a version of the Worker holds: its plain values, the names of its secrets, the storage it is bound
 * to, and the release this command stamped it with at its deploy, from whichever machine. Null when it
 * cannot be read.
 */
async function version(
  w: World,
  r: Pick<HubRecord, "account" | "name">,
  id: string,
): Promise<{
  vars: Record<string, string>;
  secrets: string[];
  release: string | null;
  storage: string | null;
} | null> {
  const v = await w.wrangler(["versions", "view", id, "--name", r.name, "--json"], { account: r.account });
  if (v.code !== 0) return null;
  try {
    const d = JSON.parse(v.out.slice(v.out.indexOf("{"))) as {
      resources?: { bindings?: { name: string; type: string; text?: string; namespace_id?: string }[] };
    };
    const bindings = d.resources?.bindings ?? [];
    const vars = Object.fromEntries(bindings.filter((b) => b.type === "plain_text").map((b) => [b.name, b.text ?? ""]));
    return {
      vars,
      secrets: bindings.filter((b) => b.type === "secret_text").map((b) => b.name),
      release: vars[STAMP] || null,
      storage: bindings.find((b) => b.type === "kv_namespace" && b.name === "OAUTH_KV")?.namespace_id ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * The release a hub runs, by the best that can be learned: the stamp on the version that is serving; else what
 * this machine wrote down, when that version is the one it deployed; else the hub's own answer. Null when
 * nothing says.
 */
async function runs(
  w: World,
  r: Pick<HubRecord, "account" | "name"> & {
    url?: string | undefined;
    release?: string | undefined;
    version?: string | undefined;
  },
  id: string,
): Promise<string | null> {
  // The version's own stamp first: just after a deploy or a rollback the hub can still answer for the version
  // it replaced. What this machine wrote down is of the version it deployed, which another machine may since
  // have replaced. The hub's answer is for a hub nobody stamped: one deployed by hand.
  return (
    (await version(w, r, id))?.release ??
    (r.version === id ? r.release : null) ??
    (r.url ? (await w.health(r.url))?.release : null) ??
    null
  );
}

/**
 * True, and said, when the hub runs a newer release than this program would deploy: its data has been brought
 * up to date for that release, and an older hub over it is not something to do by accident.
 */
function older(w: World, name: string, live: string | null): boolean {
  if (!live || !newer(plain(live), plain(w.release))) return false;
  w.say(
    `The hub ${name} runs Hypha ${live}, newer than this program deploys (${w.release}). Update the program first: hypha-host update. Nothing was done.`,
  );
  return true;
}

/** The accounts this sign-in reaches. Null when Wrangler is not signed in. */
async function accounts(w: World): Promise<{ id: string; name: string }[] | null> {
  const r = await w.wrangler(["whoami", "--json"]);
  try {
    const d = JSON.parse(r.out.slice(r.out.indexOf("{"))) as {
      loggedIn?: boolean;
      accounts?: { id: string; name: string }[];
    };
    return d.loggedIn && d.accounts?.length ? d.accounts : null;
  } catch {
    return null;
  }
}

/** Wait for the hub at that address to say the release just deployed. A new workers.dev name takes a moment. */
async function answers(w: World, url: string, release: string): Promise<string | null> {
  let last: string | null = null;
  for (let i = 0; i < 20; i++) {
    const h = await w.health(url);
    if (h?.ok && h.release) last = h.release;
    if (last && same(last, release)) return last;
    await new Promise((r) => setTimeout(r, i < 3 ? 500 : 3000));
  }
  return last;
}

const flag = (rest: string[], name: string): string | undefined => {
  const at = rest.indexOf(name);
  return at < 0 ? undefined : rest[at + 1];
};
/** An option that was given without its value: named, so that nothing falls back to what was meant to be replaced. */
const bare = (rest: string[], names: string[]): string | undefined =>
  names.find((n) => rest.includes(n) && (flag(rest, n) === undefined || flag(rest, n)!.startsWith("--")));

const USAGE = `hypha-host hub <what>

  login          sign Wrangler in to Cloudflare, in a browser; logout signs it out
  install [--account <id>] [--name <worker>] [--domain <host>] [--yes]
                 put a hub in your Cloudflare account, or take over one that is already there
  manifest [--first]
                 print the Slack app's manifest with this hub's address in it; --first leaves its events out,
                 for the first paste, before the hub has the app's values
  secrets [--all]
                 give the hub its Slack app's four values; --all asks again for those it already has
  set [<NAME> <value>]
                 show the hub's settings, or change one: ${Object.keys(SETTINGS).join(", ")}
                 (OPERATORS none names nobody)
  status         which release the hub runs, and whether this program has a newer one
  update [--yes] [--force]
                 move that hub to this program's release; --force deploys it again though it is already there
  rollback       go back to the version that was serving before the last deploy
  log            show the hub's log as it is written, until Ctrl-C
  remove [<worker>] [--logout]
                 delete the hub, its data and what this command keeps on this machine, once its name is given;
                 --logout also signs Wrangler out of Cloudflare`;

/** One deploy, from laying out the folder to hearing the hub say its release. */
async function deploy(
  w: World,
  r: Omit<HubRecord, "version" | "release" | "deployedAt" | "previous">,
  before: string | null,
  vars?: Record<string, string>,
): Promise<HubRecord | null> {
  await lay(w, r, vars);
  w.say(`Deploying Hypha hub ${w.release} as ${r.name}…`);
  const d = await w.wrangler(
    ["deploy", "--config", "wrangler.json", "--keep-vars", "--message", `Hypha hub ${w.release}`],
    { account: r.account },
  );
  const got = deployed(all(d));
  if (d.code !== 0 || !got.version) {
    w.say(all(d));
    w.say(
      "The deploy did not go through. Nothing was changed on this machine; the hub is as it was unless the lines above say otherwise.",
    );
    return null;
  }
  const url = r.domain ? `https://${r.domain}` : (got.url ?? r.url);
  const record: HubRecord = {
    ...r,
    url,
    release: w.release,
    version: got.version,
    ...(before && before !== got.version && { previous: before }),
    deployedAt: new Date().toISOString(),
  };
  // Written before the hub is asked: whatever the asking finds, this is what is deployed.
  writeRecord(w.recordFile, record);
  if (!url) {
    w.say(
      "Deployed, but Wrangler printed no address for it. Look for the Worker in Cloudflare's dashboard, then run: hypha-host hub install --domain <its host>",
    );
    return record;
  }
  const said = await answers(w, url, w.release);
  if (!said)
    w.say(`Deployed as version ${got.version}, but ${url}/health did not answer yet. Try: hypha-host hub status`);
  else if (plain(said) !== plain(w.release))
    w.say(`Deployed as version ${got.version}, but ${url} still says it is Hypha ${said}. Try: hypha-host hub status`);
  else w.say(`${url} is Hypha ${said}.`);
  return record;
}

export async function hub(rest: string[], w: World): Promise<number> {
  const [what, ...args] = rest;
  const yes = args.includes("--yes");
  const had = readRecord(w.recordFile);
  const none = () => (
    w.say(
      "No hub was installed from this machine. To install one, or take over one already there: hypha-host hub install",
    ),
    1
  );

  if (what === "manifest") {
    if (!had?.url) return none();
    console.log(slackManifest(had.url, args.includes("--first")));
    return 0;
  }

  if (what === "status") {
    if (!had) return none();
    const h = had.url ? await w.health(had.url) : null;
    w.say(`Hub ${had.name} at ${had.url || "(no address known)"}`);
    w.say(
      h?.release
        ? `It runs Hypha ${h.release}.`
        : h?.ok
          ? "It answers, but does not say its release: it is older than Hypha 0.14.0."
          : "It did not answer.",
    );
    w.say(
      `Last deployed from this machine: ${had.release ? `Hypha ${had.release}` : "a version whose release is not known"}, ${had.deployedAt}.`,
    );
    // Only what the hub itself says is compared: what this machine wrote down may be of a version since replaced.
    if (!h?.release) w.say(`This program is Hypha ${w.release}.`);
    else if (same(h.release, w.release)) w.say("That is this program's release.");
    else if (newer(plain(h.release), plain(w.release)))
      w.say(`This program is Hypha ${w.release}, older than the hub. To move the program there: hypha-host update`);
    else w.say(`This program is Hypha ${w.release}. To move the hub to it: hypha-host hub update`);
    return h?.ok ? 0 : 1;
  }

  if (what === "install") {
    const lacks = bare(args, ["--name", "--account", "--domain"]);
    if (lacks) return (w.say(`${lacks} needs a value after it. Nothing was done.`), 2);
    const name = flag(args, "--name") ?? had?.name ?? "hypha-hub";
    const asked = flag(args, "--domain")
      ?.replace(/^https?:\/\//, "")
      .replace(/\/$/, "");
    if (!NAME.test(name))
      return (w.say(`"${name}" is not a name a Worker can have: lower-case letters, digits and hyphens.`), 2);
    if (asked && !HOSTNAME.test(asked)) return (w.say(`"${asked}" is not a host name.`), 2);
    const reach = await accounts(w);
    if (!reach)
      return (w.say("Wrangler is not signed in to Cloudflare. Sign in, then run this again: hypha-host hub login"), 1);
    let account = flag(args, "--account") ?? had?.account;
    if (!account && reach.length === 1) account = reach[0]!.id;
    if (!account) {
      w.say("This sign-in reaches more than one Cloudflare account:");
      reach.forEach((a, i) => w.say(`  ${i + 1}. ${a.name}  ${a.id}`));
      const pick = await w.ask("Which one is the hub for? (number) ");
      account = reach[Number(pick) - 1]?.id;
      if (!account) return (w.say("No account chosen. Name it with --account <id>."), 2);
    }
    if (!ACCOUNT.test(account) || !reach.some((a) => a.id === account))
      return (w.say("That account is not one this sign-in reaches."), 2);
    const whose = reach.find((a) => a.id === account)!.name;
    // What this machine knows of a hub is of that hub alone: its address and its domain are not another's.
    const mine = had && had.account === account && had.name === name ? had : null;
    const domain = asked ?? mine?.domain;
    const at = await serving(w, account, name);
    if (at === "split" || at === "unknown") return (w.say(unsure(at, name)), 1);
    // A Worker already there is asked which release it runs, whether or not this machine installed it.
    const live =
      at === "absent"
        ? null
        : await runs(
            w,
            {
              account,
              name,
              url: mine?.url || (domain && `https://${domain}`) || undefined,
              release: mine?.release,
              version: mine?.version,
            },
            at.id,
          );
    if (!args.includes("--force") && older(w, name, live)) return 1;
    if (had && !mine)
      w.say(
        `This machine installed the hub ${had.name} before. Going on makes ${name} the hub this command works on; ${had.name} stays in Cloudflare as it is.`,
      );
    w.say(
      at === "absent"
        ? `This creates a Worker named ${name} in ${whose}, with its storage, and deploys Hypha hub ${w.release} to it.`
        : `A Worker named ${name} is already in ${whose}, ${live ? `running Hypha ${live}` : "and does not say which release it runs"}. Going on deploys Hypha hub ${w.release} over it; its data, settings and secrets stay.`,
    );
    if (!yes && !/^y(es)?$/i.test((await w.ask("Go on? (y/n) ")) ?? "")) return (w.say("Nothing was done."), 1);
    const record = await deploy(
      w,
      { account, name, url: mine?.url ?? "", ...(domain && { domain }) },
      at === "absent" ? null : at.id,
    );
    if (!record) return 1;
    const got = await secrets(w, record);
    const missing = SECRETS.filter(([n]) => !got?.includes(n)).map(([n]) => n);
    if (missing.length) {
      w.say("");
      w.say("Next, the Slack app (the guide's steps, with this hub's address filled in):");
      w.say("  1. hypha-host hub manifest --first   and paste what it prints at https://api.slack.com/apps,");
      w.say("     in Create New App, as a manifest. Create and install it to your workspace.");
      w.say("  2. hypha-host hub secrets            gives the hub the app's four values.");
      w.say(
        "  3. hypha-host hub manifest           and paste it over the app's manifest (App Manifest), to add its events.",
      );
    }
    return 0;
  }

  if (what === "update") {
    if (!had) return none();
    const at = await serving(w, had.account, had.name);
    if (typeof at === "string") return (w.say(unsure(at, had.name)), 1);
    const force = args.includes("--force");
    const live = await runs(w, had, at.id);
    if (!force && older(w, had.name, live)) return 1;
    if (!force && live && same(live, w.release))
      return (
        w.say(
          `The hub ${had.name} already runs Hypha ${live}. To deploy it again all the same: hypha-host hub update --force`,
        ),
        0
      );
    w.say(
      `${had.name}: Hypha ${live ?? "of a release it does not say"} → ${w.release}. Its data, settings and secrets stay.`,
    );
    if (!yes && !/^y(es)?$/i.test((await w.ask("Go on? (y/n) ")) ?? "")) return (w.say("Nothing was done."), 1);
    return (await deploy(w, had, at.id)) ? 0 : 1;
  }

  if (what === "rollback") {
    if (!had) return none();
    if (!had.previous) return (w.say("No earlier version is known: this machine has deployed this hub once."), 1);
    w.say(
      `${had.name} goes back to version ${had.previous}, the one serving before the last deploy from this machine.`,
    );
    // A version of a Worker holds its settings and secrets beside its code.
    w.say(
      "That version comes back whole: its settings, its operators and its Slack secrets as they were then. One changed since is the older one again.",
    );
    if (!yes && !/^y(es)?$/i.test((await w.ask("Go on? (y/n) ")) ?? "")) return (w.say("Nothing was done."), 1);
    // What is serving now, asked and not remembered: another machine may have deployed since.
    const at = await serving(w, had.account, had.name);
    if (typeof at === "string") return (w.say(unsure(at, had.name)), 1);
    if (at.id === had.previous) return (w.say(`${had.name} is serving that version already.`), 0);
    const r = await w.wrangler(
      ["rollback", had.previous, "--name", had.name, "--yes", "--message", "hypha-host hub rollback"],
      { account: had.account },
    );
    if (r.code !== 0) return (w.say(all(r)), w.say("The hub was not moved back."), 1);
    // Its release is the one it was stamped with at its deploy. The hub's own answer may for a moment still be
    // the other version's, so it is not what is written down.
    const { release: _, previous: __, ...kept } = had;
    const release = (await version(w, had, had.previous))?.release;
    writeRecord(w.recordFile, {
      ...kept,
      version: had.previous,
      previous: at.id,
      ...(release && { release }),
      deployedAt: new Date().toISOString(),
    });
    w.say(release ? `${had.name} is back on Hypha ${release}.` : `${had.name} is back on that version.`);
    return 0;
  }

  if (what === "secrets") {
    if (!had) return none();
    const have = await secrets(w, had);
    if (!have) return (w.say("The hub's secrets could not be listed. Is Wrangler signed in?"), 1);
    const every = args.includes("--all");
    const give: Record<string, string> = {};
    for (const [name, where] of SECRETS) {
      if (have.includes(name) && !every) continue;
      const v = await w.ask(`${name}  (${where}): `, true);
      // Nobody to ask, or Ctrl-C: nothing is given, the ones already typed included.
      if (v === null) return (w.say("Nothing was given, so nothing changed."), 1);
      if (v.trim()) give[name] = v.trim();
    }
    if (!SECRETS.some(([name]) => !have.includes(name)) && !every)
      return (w.say("The hub already has all four. To give them again: hypha-host hub secrets --all"), 0);
    if (!Object.keys(give).length) return (w.say("Nothing was given, so nothing changed."), 1);
    // All in one request, on stdin: never in the command's arguments, and never a client id without its secret.
    const r = await w.wrangler(["secret", "bulk", "--name", had.name], {
      account: had.account,
      input: JSON.stringify(give),
    });
    if (r.code !== 0) return (w.say(refused(all(r), Object.values(give))), 1);
    w.say(`The hub has ${Object.keys(give).join(", ")}.`);
    return 0;
  }

  if (what === "set") {
    if (!had) return none();
    const [name, ...words] = args.filter((a) => a !== "--yes");
    const value = words.join(" ").trim();
    if (!name) {
      const now = await settings(w, had);
      if (!now) return (w.say("The hub's settings could not be read. Is Wrangler signed in?"), 1);
      for (const [n, s] of Object.entries(SETTINGS))
        w.say(
          `${n}  ${s.secret ? (now.secrets.includes(n) ? "set" : s.unset) : (now.vars[n] ?? `${s.unset} (not set)`)}`,
        );
      return 0;
    }
    const setting = SETTINGS[name];
    if (!setting) return (w.say(`There is no setting ${name}. There are: ${Object.keys(SETTINGS).join(", ")}.`), 2);
    // A secret is taken away with the word for it: a value left out by mistake clears nothing.
    const clear = !!setting.secret && value === "none";
    if (!clear && !setting.takes.test(value))
      return (w.say(`${name} takes ${setting.says}${setting.secret ? ", or none to name nobody" : ""}.`), 2);
    if (setting.secret) {
      const r = await w.wrangler(["secret", "bulk", "--name", had.name], {
        account: had.account,
        input: JSON.stringify({ [name]: clear ? null : value }),
      });
      if (r.code !== 0) return (w.say(refused(all(r), [value])), 1);
      w.say(clear ? `${name} names nobody now.` : `${name} is set.`);
      return 0;
    }
    // A plain value of a Worker's changes only with a deploy, and what this program deploys is its own release.
    const at = await serving(w, had.account, had.name);
    if (typeof at === "string") return (w.say(unsure(at, had.name)), 1);
    const live = await runs(w, had, at.id);
    if (older(w, had.name, live)) return 1;
    // The command is the person's word for the setting. It is not their word for another release of the hub.
    if (!live || !same(live, w.release)) {
      w.say(
        `Setting it deploys the hub, and this program deploys Hypha ${w.release}: the hub moves there from ${live ?? "a release it does not say"} too.`,
      );
      if (!yes && !/^y(es)?$/i.test((await w.ask("Go on? (y/n) ")) ?? "")) return (w.say("Nothing was done."), 1);
    }
    if (!(await deploy(w, had, at.id, { [name]: value }))) return 1;
    w.say(`${name} is ${value}.`);
    return 0;
  }

  if (what === "remove") {
    if (!had) return none();
    w.say(
      `This deletes the Worker ${had.name} with every task, event and sign-in it holds, and its storage. It cannot be undone.`,
    );
    w.say("Take every host off first (the guide: Removing a host), and delete the app in Slack afterwards.");
    // Its name, given with the command or typed now, and nothing less: --yes is not a word for this.
    const given = args.find((a) => !a.startsWith("--")) ?? (await w.ask(`Type the Worker's name to delete it: `));
    if (given?.trim() !== had.name) return (w.say("Nothing was done."), 1);
    // Which storage is the hub's is asked of the Worker while it is still there, and written down before it goes,
    // so that a second run can finish what a first one could not.
    // What was written down counts only once the Worker is gone: while it is there, it is asked, and a Worker
    // that cannot be read is not deleted.
    const at = await serving(w, had.account, had.name);
    if (at === "split" || at === "unknown") return (w.say(unsure(at, had.name)), 1);
    let storage = had.storage ?? null;
    if (at !== "absent") {
      const holds = await version(w, had, at.id);
      if (!holds) return (w.say(`What ${had.name} is bound to could not be read. Nothing was done.`), 1);
      storage = holds.storage;
      if (storage && storage !== had.storage) writeRecord(w.recordFile, { ...had, storage });
    }
    // The name is Wrangler's own argument here; no file in the folder it runs in names a Worker.
    empty(w.stage);
    const gone = await w.wrangler(["delete", had.name, "--force"], { account: had.account });
    // A Worker already deleted, by hand or by a run of this that stopped part-way, is gone all the same; any
    // other refusal leaves everything as it is.
    if (gone.code !== 0 && !NO_WORKER.test(all(gone)))
      return (w.say(all(gone)), w.say("The Worker was not deleted. Nothing was changed on this machine."), 1);
    // Its sign-in storage is a namespace of its own, which deleting a Worker leaves. It is deleted only when it
    // is both the one the Worker was bound to and named for this Worker: a namespace an operator bound by
    // hand, or one that merely has the name, is theirs to delete. Until it is gone this machine keeps what it
    // knows of the hub, so the command can be run again.
    const title = `${had.name}-oauth-kv`;
    const again = `The Worker is deleted; its storage namespace, ${title}, is not yet. Run this again, or delete it in Cloudflare's dashboard, under KV.`;
    let left = "";
    if (!storage)
      left = `Which storage namespace was this Worker's could not be read, so none was deleted: look under KV in Cloudflare's dashboard for ${title}.`;
    else {
      const list = await w.wrangler(["kv", "namespace", "list"], { account: had.account });
      let spaces: { id: string; title: string }[];
      try {
        if (list.code !== 0) throw new Error();
        spaces = JSON.parse(list.out.slice(list.out.indexOf("["))) as { id: string; title: string }[];
      } catch {
        return (w.say(again), 1);
      }
      const kv = spaces.find((n) => n.id === storage);
      if (kv && kv.title !== title)
        left = `Its storage namespace is ${kv.title}, which is not one this command made, so it is left: delete it under KV in Cloudflare's dashboard.`;
      else if (kv) {
        const d = await w.wrangler(["kv", "namespace", "delete", "--namespace-id", kv.id, "--skip-confirmation"], {
          account: had.account,
        });
        if (d.code !== 0) return (w.say(again), 1);
      }
    }
    rmSync(w.recordFile, { force: true });
    rmSync(w.stage, { recursive: true, force: true });
    w.say(`The hub ${had.name} is deleted.`);
    if (left) w.say(left);
    return 0;
  }

  w.say(USAGE);
  return what && what !== "--help" && what !== "-h" ? 2 : 0;
}

/** Why Cloudflare refused a secret, in words that say what to do. */
function refused(out: string, given: string[] = []): string {
  // After a rollback the newest version is not the one serving, and Cloudflare takes no secret then.
  return /latest version of your Worker isn't currently deployed/.test(out)
    ? "Cloudflare takes a secret only while the Worker's newest version is the one serving, and this hub was moved back to an earlier one. Deploy it again first (hypha-host hub update --force), then give this again."
    : `${given.reduce((text, value) => (value ? text.split(value).join("***") : text), out)}\nCloudflare refused it. What the hub holds now: hypha-host hub set`;
}

/** The settings the Worker holds: its plain values, and the names of its secrets. Null when they cannot be read. */
async function settings(w: World, r: HubRecord): Promise<{ vars: Record<string, string>; secrets: string[] } | null> {
  const at = await serving(w, r.account, r.name);
  return typeof at === "string" ? null : version(w, r, at.id);
}

/** The names of the secrets the hub holds. Null when they could not be listed. */
async function secrets(w: World, r: HubRecord): Promise<string[] | null> {
  const l = await w.wrangler(["secret", "list", "--name", r.name], { account: r.account });
  if (l.code !== 0) return null;
  try {
    return (JSON.parse(l.out.slice(l.out.indexOf("["))) as { name: string }[]).map((s) => s.name);
  } catch {
    return null;
  }
}

// ---------- the real world ----------

/** A version range of the one shape Wrangler states its Node in: `>=22.19.0`. Anything else is not judged. */
export function nodeIsEnough(has: string, needs: string): boolean {
  const want = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(needs.trim()),
    got = /^v?(\d+)\.(\d+)\.(\d+)/.exec(has.trim());
  if (!want || !got) return true;
  for (let i = 1; i <= 3; i++) if (Number(got[i]) !== Number(want[i])) return Number(got[i]) > Number(want[i]);
  return true;
}

const hubDir = join(import.meta.dir, "..", "..", "hub");

/** What the built hub's first line says of it: its release, the Wrangler that built it, the Node that Wrangler needs. */
export function madeBy(bundle: string): { release: string; wrangler: string; node: string } | null {
  const m = /^\/\/ hypha-hub (\{.*\})\n/.exec(bundle);
  try {
    const d = m && (JSON.parse(m[1]!) as Record<string, unknown>);
    return d && typeof d.release === "string" && typeof d.wrangler === "string" && typeof d.node === "string"
      ? { release: d.release, wrangler: d.wrangler, node: d.node }
      : null;
  } catch {
    return null;
  }
}

/** The hub's built code and what built it. In a release it is in the program; from a checkout it is built now. */
async function built(): Promise<{ bundle: string; release: string; wrangler: string; node: string }> {
  let bundle: string;
  if (BUILT)
    bundle = ((await import("../../hub/dist/hub.bundle", { with: { type: "text" } })) as { default: string }).default;
  else {
    const made = Bun.spawnSync([process.execPath, join(hubDir, "..", "..", "scripts", "build-hub.ts")], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if (made.exitCode !== 0) throw new Error("the hub could not be built from this checkout");
    bundle = readFileSync(join(hubDir, "dist", "hub.bundle"), "utf8");
  }
  const by = madeBy(bundle);
  if (!by) throw new Error("its copy of the hub does not say what built it");
  return { bundle, ...by };
}

/** Where the pinned Wrangler is, installing it into Hypha's own folder first if the person agrees. */
async function tool(version: string, ask: World["ask"], say: World["say"]): Promise<string | null> {
  if (!BUILT) return join(dirname(Bun.resolveSync("wrangler/package.json", hubDir)), "bin", "wrangler.js");
  const dir = join(state(), "tools", `wrangler-${version}`),
    entry = join(dir, "node_modules", "wrangler", "bin", "wrangler.js");
  if (existsSync(entry)) return entry;
  say(
    `Cloudflare is reached with its own tool, Wrangler. This needs Wrangler ${version}, kept in ${dir} (nothing is installed anywhere else).`,
  );
  if (!/^y(es)?$/i.test((await ask("Install it there with npm? (y/n) ")) ?? "")) return null;
  // Node without npm is a thing; starting a program that is not there throws.
  const npmAt = Bun.which(process.platform === "win32" ? "npm.cmd" : "npm");
  if (!npmAt)
    return (
      say("npm was not found. It comes with Node.js: install Node from https://nodejs.org and run this again."),
      null
    );
  // Installed beside where it will be and moved into place whole. The folder is this run's own: two first
  // runs at once each install theirs, and the second to finish finds the first's in place and keeps it.
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(`${dir}.new-`);
  // No Cloudflare value goes to npm: it is given a short list of what it needs.
  const {
    CLOUDFLARE_API_TOKEN: _a,
    CLOUDFLARE_API_KEY: _b,
    CLOUDFLARE_EMAIL: _c,
    CLOUDFLARE_ACCOUNT_ID: _d,
    ...env
  } = process.env;
  const npm = Bun.spawnSync(
    [
      npmAt,
      "install",
      "--prefix",
      stage,
      "--global=false",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      `wrangler@${version}`,
    ],
    { stdout: "pipe", stderr: "pipe", env },
  );
  if (npm.exitCode !== 0 || !existsSync(join(stage, "node_modules", "wrangler", "bin", "wrangler.js"))) {
    say(npm.stderr.toString().trim().split("\n").slice(-5).join("\n"));
    say("Wrangler could not be installed.");
    rmSync(stage, { recursive: true, force: true });
    return null;
  }
  try {
    // Moved onto nothing, or it fails: what another run put in place in the meantime is never removed.
    renameSync(stage, dir);
  } catch {
    // What is there and is no install (a folder left half-made) gives way once.
    if (!existsSync(entry))
      try {
        rmSync(dir, { recursive: true, force: true });
        renameSync(stage, dir);
      } catch {
        // Said below.
      }
  }
  rmSync(stage, { recursive: true, force: true });
  if (!existsSync(entry)) return (say("Wrangler could not be put in place."), null);
  // One Wrangler is kept: the one of an earlier release is of no use to this one.
  // Finished ones only: a folder another run is still installing into is not this run's to remove.
  for (const old of readdirSync(dirname(dir)))
    if (/^wrangler-\d+\.\d+\.\d+$/.test(old) && old !== `wrangler-${version}`)
      rmSync(join(dirname(dir), old), { recursive: true, force: true });
  return entry;
}

/** One line from the keyboard. Hidden: nothing typed is shown. Null when there is no keyboard. */
async function ask(question: string, hidden = false): Promise<string | null> {
  if (!process.stdin.isTTY) return null;
  process.stderr.write(question);
  const stdin = process.stdin;
  if (hidden) stdin.setRawMode(true);
  stdin.resume();
  try {
    return await new Promise<string | null>((done) => {
      let line = "";
      const end = (v: string | null) => (stdin.off("data", on), done(v));
      const on = (chunk: Buffer) => {
        for (const ch of chunk.toString("utf8")) {
          if (ch === "\u0003") return end(null);
          if (ch === "\r" || ch === "\n") return end(line);
          if (ch === "\u007f" || ch === "\b") line = line.slice(0, -1);
          else line += ch;
        }
      };
      stdin.on("data", on);
    });
  } finally {
    if (hidden) (stdin.setRawMode(false), process.stderr.write("\n"));
    stdin.pause();
  }
}

/** `hypha-host hub …` as a person runs it. */
export async function main(rest: string[]): Promise<number> {
  // Not console.error, which a terminal shows in red: most of what is said here is not an error.
  const say = (line: string) => void process.stderr.write(line + "\n");
  const recordFile = join(home(), "hub.json");
  // What is answered without Cloudflare makes nothing on the machine.
  if (answered(rest, recordFile)) return run(rest, recordFile, "", say);
  // The folder Wrangler runs in is this run's alone, so two commands at once cannot deploy each other's files.
  mkdirSync(state(), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(state(), "hub-deploy-"));
  empty(stage);
  try {
    return await run(rest, recordFile, stage, say);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const KNOWN = [
  "login",
  "logout",
  "install",
  "manifest",
  "secrets",
  "set",
  "status",
  "update",
  "rollback",
  "log",
  "remove",
];

/**
 * Is this answered without Cloudflare and without the built hub? The usage, the manifest, a word that is no
 * command, and any command but these three when no hub was installed from here: a slip of the keyboard
 * installs nothing and makes no folder.
 */
const answered = (rest: string[], recordFile: string): boolean =>
  !rest[0] ||
  !KNOWN.includes(rest[0]) ||
  rest[0] === "manifest" ||
  (!["login", "logout", "install"].includes(rest[0]) && !readRecord(recordFile));

async function run(rest: string[], recordFile: string, stage: string, say: World["say"]): Promise<number> {
  // What needs neither Cloudflare nor the built hub is answered without them.
  const quiet: World = {
    wrangler: async () => ({ code: 1, out: "" }),
    ask,
    say,
    bundle: async () => "",
    health: async () => null,
    recordFile,
    stage,
    release: VERSION,
  };
  if (answered(rest, recordFile))
    return hub(rest[0] && KNOWN.includes(rest[0]) && rest[0] !== "manifest" ? ["status"] : rest, quiet);
  let made: Awaited<ReturnType<typeof built>> | null = null;
  const get = async () => (made ??= await built());
  const health: World["health"] = async (url) => {
    try {
      const r = await fetch(new URL("/health", url), { signal: AbortSignal.timeout(8000) });
      return r.ok ? ((await r.json()) as { ok: boolean; release?: string }) : null;
    } catch {
      return null;
    }
  };
  // The release this program would deploy. From a checkout that is the checkout's, with nothing built to ask.
  if (rest[0] === "status")
    return hub(rest, {
      ...quiet,
      health,
      release: BUILT
        ? await get().then(
            (m) => m.release,
            () => VERSION,
          )
        : VERSION,
    });
  let info: { release: string; wrangler: string; node: string };
  try {
    info = await get();
  } catch (e) {
    say(`This program does not carry the hub: ${(e as Error).message}.`);
    return 1;
  }
  const nodeAt = Bun.which("node");
  const node = nodeAt ? Bun.spawnSync([nodeAt, "--version"], { stdout: "pipe", stderr: "ignore" }) : null;
  const has = node?.exitCode === 0 ? node.stdout.toString().trim() : "";
  if (!nodeAt || !has || !nodeIsEnough(has, info.node)) {
    say(
      `Wrangler ${info.wrangler} needs Node ${info.node || "installed"}${has ? `; this machine has ${has}` : ", and none was found"}. Install Node from https://nodejs.org and run this again.`,
    );
    return 1;
  }
  // --yes is the person's word for the whole command, the tool it needs included.
  const entry = await tool(info.wrangler, rest.includes("--yes") ? async () => "y" : ask, say);
  if (!entry) return 1;
  const wrangler: World["wrangler"] = async (args, o) => {
    const p = Bun.spawn([nodeAt, entry, ...args], {
      cwd: stage,
      stdin: o?.input == null ? "ignore" : "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        WRANGLER_HIDE_BANNER: "true",
        WRANGLER_SEND_METRICS: "false",
        ...(o?.account && { CLOUDFLARE_ACCOUNT_ID: o.account }),
      },
    });
    if (o?.input != null && p.stdin) (p.stdin.write(o.input), p.stdin.end());
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    // Wrangler colours what it prints whatever it is told; what is shown of it here is plain text. The two
    // are kept apart: a warning on the one must not spoil what is read from the other.
    const plainly = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
    return { code, out: plainly(out), err: plainly(err) };
  };
  // What is Wrangler's own, with the terminal handed to it: its sign-in, and the hub's log.
  if (rest[0] === "login" || rest[0] === "logout" || rest[0] === "log") {
    const had = readRecord(recordFile);
    const p = Bun.spawn([nodeAt, entry, ...(had && rest[0] === "log" ? ["tail", had.name] : [rest[0]])], {
      cwd: stage,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        WRANGLER_SEND_METRICS: "false",
        ...(had && rest[0] === "log" && { CLOUDFLARE_ACCOUNT_ID: had.account }),
      },
    });
    return p.exited;
  }
  const code = await hub(rest, {
    wrangler,
    ask,
    say,
    bundle: async () => (await get()).bundle,
    health,
    recordFile,
    stage,
    release: info.release,
  });
  // A hub removed leaves nothing of this command's on the machine: the Wrangler it installed goes too. Asked
  // to, it signs out of Cloudflare first, while there is still a Wrangler to do it with.
  if (rest[0] === "remove" && code === 0 && !readRecord(recordFile)) {
    // The removal emptied the folder Wrangler runs in and took it away: the sign-out needs one.
    if (rest.includes("--logout")) empty(stage);
    if (rest.includes("--logout"))
      await Bun.spawn([nodeAt, entry, "logout"], { cwd: stage, stdin: "ignore", stdout: "inherit", stderr: "inherit" })
        .exited;
    rmSync(join(state(), "tools"), { recursive: true, force: true });
  }
  return code;
}
