// `hypha-host cloud`: a person's cloud machine from a terminal. It asks, and says how it goes; what is done is in
// cloud.ts, where the host's page has it done too.
import {
  begin,
  changeSignIns,
  CHATGPT,
  goOn,
  isSize,
  logOf,
  needsSignIns,
  parts,
  prepare,
  readRecord,
  refresh,
  remove,
  resize,
  setLead,
  setProjects,
  SIZES,
  stateOf,
  Stopped,
  turnOff,
  world,
  wrongName,
  wrongProject,
  wrongs,
  wrongSignIn,
  type CloudRecord,
  type SignIns,
  type Tell,
  type World,
} from "./cloud";
import { harnessProduct } from "@hypha/protocol";
import { accounts, ask, cloudflare, installWrangler, needs, wranglerAt, type Ask, type Say } from "./cloudflare";

const YES = /^y(es)?$/i;

const LATER = "A task is at work there. It is prepared as soon as that has ended.";

const USAGE = `hypha-host cloud <what>

  install [--name <name>] [--size small|medium|large] [--account <id>]
                 set up a host in your Cloudflare account that Hypha turns on when none of yours is;
                 again, it goes on with a set-up that stopped
  status         whether it is on, its projects and its sign-ins
  projects [add|remove <owner/name>…]
                 the projects it has; what else they need, its agents install there, and it stays
  prepare        bring its programs and projects up to date now; it does so by itself once a day it is used
  update         bring its Worker to this program's release; the daily update does so by itself
  signin [claude|codex|github]
                 give it another sign-in
  lead <claude|codex>
                 which of the two leads its tasks, when both are signed in
  size <small|medium|large>
                 change its size, from its next start
  log            the end of its log, while it is on
  off            turn it off now, work and all; the next task turns it on again
  remove         take it away, with all that is on it

All of this is on the host's page too, under Cloud host.`;

export async function cloud(rest: string[], o: Omit<World, "tell"> & { ask: Ask; say: Say }): Promise<number> {
  const { ask, say } = o;
  const [what, ...args] = rest;
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  let at: string | null = null;
  const tell: Tell = (now) => {
    if ("type" in now) say(`\nSign the host in as you. In Slack, type:\n\n  ${now.type}\n`);
    else if ("open" in now) {
      if (now.open !== at && (at = now.open)) {
        say(`\nSign in to ChatGPT for the host. If no page opened, open:\n\n  ${now.open}\n`);
        if (now.code) say(`and give it this code:\n\n  ${now.code}\n`);
      }
    } else if ("part" in now) say(`  ${now.part}`);
    else if (now.step === "deploy") say("\nPutting the host in your Cloudflare account…");
    else if (now.step === "prepare") say("Signed in. Preparing it: the first time takes a few minutes.");
  };
  const w: World = { ...o, tell };
  const had = readRecord(w.recordFile);
  try {
    if (what === "install") return await install();
    if (
      !what ||
      !["status", "projects", "prepare", "update", "signin", "lead", "size", "log", "off", "remove"].includes(what)
    )
      return (say(USAGE), !what || what === "--help" || what === "-h" ? 0 : 2);
    if (!had) return (say("No cloud host was set up from this computer. To set one up: hypha-host cloud install"), 1);
    return await look(had);
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
    if (e.said) say(e.said);
    say(e.message);
    if (readRecord(w.recordFile)?.pending)
      say("To go on with setting it up: hypha-host cloud install. To take it away: hypha-host cloud remove");
    return 1;
  }

  async function look(r: CloudRecord): Promise<number> {
    switch (what) {
      case "status":
        return status(r);
      case "projects": {
        const [how, ...names] = args;
        if (!how) return (say((await stateOf(w, r)).projects.join("\n") || "It has no projects yet."), 0);
        if (!["add", "remove"].includes(how) || !names.length) return (say(USAGE), 2);
        const wrong = wrongProject(names);
        if (wrong) return (say(wrong), 2);
        const more = await setProjects(w, (now) =>
          how === "add" ? [...now, ...names] : now.filter((n) => !names.includes(n)),
        );
        if (how === "remove") return (say("Taken off. It is offered no more work for them."), 0);
        return more ? prepared(r) : (say("It has them already."), 0);
      }
      case "prepare":
        return prepared(r);
      case "update":
        return (say(await refresh(w)), 0);
      case "signin": {
        const [which] = args;
        if (which && !["claude", "codex", "github"].includes(which)) return (say(USAGE), 2);
        const given = await signIns(which ? [which] : ["claude", "codex", "github"]);
        if (!given) return 1;
        await changeSignIns(w, given);
        say(
          given.codex
            ? "Saved. Codex takes work there once the host is prepared: hypha-host cloud status"
            : "Saved. It is used from the host's next request on.",
        );
        return 0;
      }
      case "lead":
        if (!args[0]) return (say(USAGE), 2);
        await setLead(w, args[0]);
        return (say(`${harnessProduct(args[0])} leads its tasks from now on.`), 0);
      case "size": {
        const [size] = args;
        if (!isSize(size)) return (say(USAGE), 2);
        await resize(w, size);
        return (say(`It is ${size} from its next start.`), 0);
      }
      case "log":
        return (say((await logOf(w, r)) || "It is off."), 0);
      case "off":
        await turnOff(w, r);
        return (say("It is off."), 0);
      default:
        say(`This deletes ${r.machine} from Cloudflare with all that is on it: work not pushed yet is lost.`);
        await remove(w, (await ask(`Type its name to go on (${r.machine}): `)) ?? "");
        say(`${r.machine} is deleted. End its sign-in in Slack too: open Hypha's Home, then your hosts.`);
        return 0;
    }
  }

  async function install(): Promise<number> {
    if (had && !had.pending)
      return (
        say(`${had.machine} is already set up, in Cloudflare as ${had.name}. To see it: hypha-host cloud status`),
        1
      );
    if (had) {
      say(`Going on with setting up ${had.machine}, from where it stopped.`);
      const given = needsSignIns(had) ? await signIns(["claude", "codex", "github"], true) : {};
      return given ? done(await goOn(w, given)) : 1;
    }
    if (!w.hub) return (say("Sign this computer in to your hub first: hypha-host link <hub address>"), 1);
    const machine = flag("--name") ?? "cloud",
      size = flag("--size") ?? "small";
    const badName = wrongName(machine);
    if (badName) return (say(badName), 2);
    if (!isSize(size)) return (say(USAGE), 2);
    const reach = await accounts(w);
    if (!reach) return (say("Wrangler is not signed in to Cloudflare. Sign in first: hypha-host hub login"), 1);
    let account = flag("--account") ?? (reach.length === 1 ? reach[0]!.id : undefined);
    if (!account) {
      say("This sign-in reaches more than one Cloudflare account:");
      reach.forEach((a, i) => say(`  ${i + 1}. ${a.name}  ${a.id}`));
      account = reach[Number(await ask("Which one is the host for? (number) ")) - 1]?.id;
    }
    const chosen = reach.find((a) => a.id === account);
    if (!chosen) return (say("That account is not one this sign-in reaches."), 2);

    say(`This sets up a host named ${machine} in ${chosen.name}.`);
    say(
      `It needs Cloudflare's Workers Paid plan (from $5 a month). It is ${size}: ${SIZES[size].is}, at most about ${SIZES[size].hour} for each hour it is on.`,
    );
    say("It is on only while it works: Hypha turns it on when a task waits and none of your own hosts is on.");
    if (!args.includes("--yes") && !YES.test((await ask("Go on? (y/n) ")) ?? "")) return (say("Nothing was done."), 1);

    const given = await signIns(["claude", "codex", "github"], true);
    if (!given) return 1;
    const mine = await w.here();
    say("");
    if (mine.length) say(`The projects on this computer:\n  ${mine.join("\n  ")}`);
    const projects = ((await ask("Which projects should it have? (owner/name, with spaces between) ")) ?? "")
      .split(/[\s,]+/)
      .filter(Boolean);
    const wrong = wrongProject(projects);
    if (wrong) return (say(`${wrong} Nothing was done.`), 2);
    return done(await begin(w, { account: chosen.id, machine, size, projects, signIns: given }));
  }
  async function done(r: CloudRecord): Promise<number> {
    const code = outcome(await stateOf(w, r));
    say(`${r.machine} is ready. It turns itself off in a few minutes, and on again when it is needed.`);
    return code;
  }

  /** Ask for sign-ins. Null when none was given that it cannot do without: to set one up, that is Claude Code or Codex. */
  async function signIns(which: string[], first = false): Promise<SignIns | null> {
    const given: SignIns = {},
      none = which.length > 1 ? (first ? ", or Enter for none" : ", or Enter to leave it as it is") : "";
    if (which.includes("claude")) {
      say("\nClaude Code there runs on your own subscription or on an API key. For your subscription, run");
      say("  claude setup-token\nin another terminal; the token it gives is good for a year.");
      const claude = (await ask(`Paste the token, or an API key${none} (it is not shown): `, true))?.trim();
      if (claude) given.claude = claude;
    }
    if (which.includes("codex")) {
      say("\nCodex there runs on your ChatGPT plan or on an OpenAI API key.");
      const codex = (
        await ask(`Type chatgpt to sign in with your plan, or paste an API key${none} (it is not shown): `, true)
      )?.trim();
      if (codex) given.codex = codex.toLowerCase() === CHATGPT ? CHATGPT : codex;
    }
    if (!given.claude && !given.codex && (first || !which.includes("github")))
      return (say("Nothing was given. Nothing was done."), null);
    if (which.includes("github")) {
      // Not asked for more when the first will not do.
      const wrong = wrongSignIn(given);
      if (wrong) return (say(`${wrong} Nothing was done.`), null);
      const mine = await w.gh();
      say("\nGitHub: it reads your projects and pushes branches as you.");
      if (mine && YES.test((await ask("Give it the sign-in gh has on this computer? (y/n) ")) ?? ""))
        given.github = mine;
      else
        given.github = (await ask("Paste a GitHub token, or Enter for none (it is not shown): ", true))?.trim() ?? "";
      if (!given.github) say("None: it can work on public projects, and its branches cannot be pushed.");
    }
    const wrong = wrongSignIn(given);
    return wrong ? (say(`${wrong} Nothing was done.`), null) : given;
  }

  /** Bring it up to date and say how it goes, one line for each part. */
  async function prepared(r: CloudRecord): Promise<number> {
    say("Preparing it. You can leave this and look again with: hypha-host cloud status");
    const s = await prepare(w, r);
    if (s.due) return (say(LATER), 0);
    const code = outcome(s);
    if (!code) say("It is prepared.");
    return code;
  }

  function outcome(s: Awaited<ReturnType<typeof stateOf>>): number {
    const all = wrongs(s);
    for (const { message, said } of all) (said && say(said), say(message));
    if (s.prepared?.failed.length) say("To give it another GitHub sign-in: hypha-host cloud signin github");
    return all.length ? 1 : 0;
  }

  async function status(r: CloudRecord): Promise<number> {
    if (r.pending && !r.url) throw new Stopped(`${r.machine} is not in Cloudflare yet.`);
    const s = await stateOf(w, r);
    say(`${r.machine}: ${s.preparing ? "being prepared" : s.on ? "on" : "off, and turned on when it is needed"}`);
    if (s.due) say(LATER);
    if (s.preparing) for (const part of await parts(w, r)) say(`  ${part}`);
    say(`Size: ${r.size} (${SIZES[r.size].is})`);
    say(`Projects: ${s.projects.join(", ") || "none"}`);
    const until = r.claudeEnds ? `, until ${r.claudeEnds}` : "";
    const claude =
      s.signIns.claude && { subscription: `your subscription${until}`, key: "an API key" }[s.signIns.claude];
    say(`Claude Code: ${claude ?? "not signed in"}`);
    const codex = { subscription: "your ChatGPT plan", key: "an API key", ended: "its sign-in has ended" };
    say(`Codex: ${s.signIns.codex ? codex[s.signIns.codex] : "not signed in"}`);
    if (s.signIns.claude && s.signIns.codex) say(`Leads its tasks: ${harnessProduct(s.lead ?? "claude")}`);
    say(`GitHub: ${s.signIns.github ? "signed in" : "not signed in"}`);
    if (!s.linked) say("It is not signed in to Hypha.");
    if (r.pending) throw new Stopped("It is not set up to the end yet.");
    return outcome(s);
  }
}

/** `hypha-host cloud …` as a person runs it. */
export async function main(rest: string[]): Promise<number> {
  const say = (line: string) => void process.stderr.write(line + "\n");
  const { close, ...w } = world(() => {});
  // Only these reach Cloudflare itself; the others ask the machine's own Worker.
  const reaches = ["install", "signin", "size", "remove"].includes(rest[0] ?? "") && !rest.includes("--help");
  try {
    // Seen to first, and installed when the person says so.
    if (reaches && (rest[0] === "install" || readRecord(w.recordFile)))
      if (!(await cloudflare(await needs(), w.stage, say, rest.includes("--yes")))) return 1;
    // Nobody is there to ask when the daily update runs this. They agreed to a Wrangler here when they set the machine
    // up, and a release may be held to a newer one.
    if (rest[0] === "update" && readRecord(w.recordFile)) {
      const { wrangler } = await needs();
      if (!wranglerAt(wrangler)) await installWrangler(wrangler);
    }
    return await cloud(rest, { ...w, ask, say });
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
    return 1;
  } finally {
    close();
  }
}
