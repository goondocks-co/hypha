// A host: one process on a machine that says "this machine takes work: on these projects, with these
// harnesses, within these limits", and starts a lead when work arrives.
import { join } from "node:path";
import { MAX_WAIT_MS, isTerminal, type InboxItem, type Task } from "@hypha/protocol";
import { keyOf, type Account } from "./accounts";
import { home, type Config } from "./config";
import type { Driver } from "./drivers";
import type { Project } from "./git";
import type { Remotes } from "./remotes";
import { offerDecided, type Hub } from "./hub";
import { programs } from "./reads";
import { forProject } from "./secrets";
import { clearLeft, type Outcome, type Place, type Run, type Settings } from "./runner";
import type { Sandbox } from "./sandbox";
import { forgetOld } from "./logs";
import * as record from "./record";
import type { Rec } from "./record";
import type { Standing } from "./standing";
import { VERSION } from "./version";

export interface Deps {
  cfg: Config;
  hub: Hub;
  /** The hub's MCP address. */
  hubUrl: string;
  workspace: string;
  /** The person this machine is signed in as. */
  owner: string;
  /** Null when this machine cannot sandbox a task; `cannotConfine` then says why. */
  sandbox: Sandbox | null;
  cannotConfine: string | null;
  projects(): Promise<Project[]>;
  /** The harnesses installed here that Hypha can lead with. */
  leads(): Driver[];
  /** What a harness's own program says its version is (see harness-version.ts). Null: it has not said. */
  harnessVersion?(harness: string): string | null;
  /** Why a harness cannot start inside this machine's sandbox, when it was tried and could not (see fit.ts); null otherwise. */
  unfit?(harness: string): string | null;
  /** May a task with this harness be held to its own part of the harness's folders, and what to say when one held so lost its session (see fit.ts). */
  narrow?(harness: string, dir?: string | null): boolean;
  widen?(harness: string, why: string, dir?: string | null): void;
  /**
   * The accounts of a harness the owner's own tasks may run on now (accounts.ts): those ticked on the page
   * and signed in. Left out: each harness has its default account alone.
   */
  accounts?(harness: string): Account[];
  /**
   * Resolves when each harness has been asked which of its accounts are signed in (accounts.ts). A task taken
   * up again is given its account only after that: before it, only the default account is known. With
   * `again`, each is asked now though it was asked within the hour: a lead that failed may have found its
   * sign-in gone.
   */
  accountsAsked?(again?: boolean): Promise<void>;
  /**
   * What this machine cannot do now, found by trying it (remotes.ts): run git, push to a project's remote,
   * open a pull request as its owner. Left out: nothing is known of any of it, and nothing is said.
   */
  cannot?: Pick<Remotes, "git" | "unpushed" | "cannotPush" | "pushed" | "noPullRequest"> &
    Partial<Pick<Remotes, "sure">>;
  /** Run a task from an offer, or (`waited`) take one up again that waited here when the host stopped. */
  start(s: Settings, taskId: string, waited?: boolean): Run;
  /** The agent that answers for this machine (standing.ts). Left out: none does. */
  standing?(): Pick<Standing, "answering" | "declare" | "busy">;
  /** Folders the host keeps: tasks' copies, and secrets. */
  tasksDir: string;
  secretsDir: string;
  env: Record<string, string>;
  log(text: string): void;
}

export interface TaskPreview {
  project: string;
  ask?: string;
}

const preview = (s: Settings): TaskPreview => ({
  project: s.project.name,
  ...(s.askPreview !== undefined && { ask: s.askPreview }),
});

export interface Host {
  /** Say to the hub what this machine is and takes. Repeat to stay listed. */
  declare(): Promise<void>;
  /** Tell the hub what changed and log a broken connection. */
  changed(): void;
  /** Why the hub will not list this machine, when it will not (its name is someone else's agent's). Null when it is listed. */
  unlisted(): string | null;
  /** Deal with what has arrived for one of this machine's names. Returns the ids dealt with. */
  take(items: InboxItem[]): Promise<number[]>;
  /** The harnesses this machine says it leads with, by name. */
  harnesses(): string[];
  /** The one that leads when a task names none. */
  leader(): Driver | null;
  /** The tasks begun here and not ended, and those waiting for room. */
  running(): string[];
  waiting(): string[];
  /** Those of the running that are parked: waiting for a person's answer or for other tasks, their place free for another meanwhile. */
  parked(): string[];
  /** Each task begun here: what leads it, on which account, the harness's own id for its session, and the folder it works in. */
  tasks(): ({ task: string; parked: boolean } & TaskPreview & ReturnType<Run["info"]>)[];
  /** Offers already read here but still waiting for a place. */
  waitingTasks(): ({ task: string } & TaskPreview)[];
  /**
   * Take up again the tasks that waited here when this host last stopped, or lost the hub, by what is written
   * down of them (record.ts). Then ask for the tasks it was cut off from and still holds, without waiting for them
   * to be offered again. Asked when the host starts and now and then after; one already taken up is left alone.
   */
  restore(): Promise<void>;
  /** Is this task running here, held for room, or waiting to be taken up again? */
  here(task: string): boolean;
  /** Clear up what is here of tasks that have ended (runner.ts). Done when the host starts and each hour. */
  clearLeft(): Promise<string[]>;
  /**
   * True when no task is at work, held for room, or being decided at this moment: a host may stop without
   * ending anything. A parked task does not count: it is written down, and is taken up again after a stop.
   */
  quiet(): boolean;
  /** Resolves when nothing is running or waiting. */
  idle(): Promise<void>;
  /**
   * The machine is going away: stop every task here without reporting. One that was at work is offered again;
   * one that waited for a person, or for tasks it opened, stays this host's and is taken up when it is back.
   */
  leave(why: string): Promise<void>;
}

export const leadName = (host: string) => `${host}-lead`.slice(0, 40);

/**
 * The name this host is listed under. Computers of two people are often called the same, and a name is the first
 * one's to use it, so the next one takes the name with a number: it is listed at once and nobody has to find out why not.
 */
export async function freeName(hub: Pick<Hub, "call">, name: string): Promise<string> {
  for (let n = 1; n < 10; n++) {
    const next = n === 1 ? name : `${name}-${n}`,
      r = await hub.call("declare", { agent: next, kind: "host" });
    if (r.ok) return next;
    if (r.error !== "not_yours") break;
  }
  return name;
}

export function host(d: Deps): Host {
  const { cfg } = d,
    runs = new Map<string, { run: Run; preview: TaskPreview }>(),
    // `id`: the offer it came by. Null: work this host was cut off from and asked for itself (`takeUp`).
    // `again`: how a task that waits for a place is given its lead anew, when what was known of the harnesses
    // has changed since. Left out for one taken up again in the session it was cut off in.
    queue: {
      id: number | null;
      taskId: string;
      settings: Settings;
      again?: () => Promise<Settings | { no: string }>;
    }[] = [];
  // A run that waits for a person or for other tasks is parked: it is still here, and its place among the
  // running tasks is free. `returning` are parked runs that have something to go on with and wait for room.
  const parked = new Set<string>(),
    returning: { taskId: string; go(): void }[] = [];
  /** How many places are taken: the runs here that are not parked. */
  const busy = () => runs.size - parked.size;
  const offers = new Map<number, Promise<boolean>>();
  // Only a first checkpoint claim waits for git. Keep that offer and its mail unread
  // until a later poll, without holding up another run's answers or stops.
  const preparing = new Set<string>();
  // Which account each of the owner's own tasks runs on, while it is here, and when each account last began one.
  const on = new Map<string, string>(),
    began = new Map<string, number>();
  let order = 0;
  const accountId = (a: Pick<Account, "harness" | "dir">) => `${a.harness}\n${keyOf(a)}`;
  /**
   * The account a task of the owner's begins on: of those its harness may run on, the one with the fewest of
   * this host's tasks on it now, and of those the one that began a task longest ago. So tasks go across the
   * accounts in turn, and two at once use two subscriptions. A task keeps the one it began on.
   */
  function account(taskId: string, s: Settings): void {
    const all = s.guest ? [] : (d.accounts?.(s.driver.name) ?? []);
    if (!all.length) return;
    const id = accountId,
      load = (a: Account) => [...on.values()].filter((x) => x === id(a)).length;
    // A task that was cut off at work here goes on with the account its session is on, while that one may
    // still be used: a session is continued only from the folder it was begun in.
    const left = record.look(d.tasksDir, taskId),
      was =
        record.atWork(left) && left.harness === s.driver.name && left.account
          ? all.find((x) => keyOf(x) === keyOf(left.account!))
          : null;
    const a =
      was ?? [...all].sort((x, y) => load(x) - load(y) || (began.get(id(x)) ?? 0) - (began.get(id(y)) ?? 0))[0]!;
    on.set(taskId, id(a));
    began.set(id(a), ++order);
    s.account = { name: a.name, dir: a.dir };
  }
  /** Waits being looked at now, and those said to be beyond this host, so that each is said once. */
  const restoring = new Set<string>(),
    beyond = new Set<string>();
  /** The tasks this host was cut off from that the hub has been asked about since the host started. */
  const lookedAt = new Set<string>();
  let quiet: (() => void)[] = [],
    unlisted: string | null = null,
    taking = 0;

  // A harness that runs on its owner's sign-in alone (it has no key to run on) is there for this host only
  // while that sign-in is: one that says it is signed out, or whose account is not ticked, is not listed.
  const found = (l: Driver) => !!l.key || !d.accounts || d.accounts(l.name).length > 0;
  const usable = () => d.leads().filter((l) => found(l) && (!cfg.harnesses || cfg.harnesses.includes(l.name)));
  /** Why it cannot lead a sandboxed task: Hypha does not start it inside the sandbox, or it could not start there when tried. Null: it can. */
  const unfit = (l: Driver) =>
    l.open ? `Hypha does not start ${l.name} inside a sandbox yet` : (d.unfit?.(l.name) ?? null);
  const confinable = (l: Driver) => !unfit(l);
  /** Is there a key kept here for this harness and lent to the project? */
  const lentTo = (project: string) => {
    const kept = forProject(d.secretsDir, project);
    return (l: Driver) => kept.some((x) => x.name === l.key?.secret && x.host === l.key?.host);
  };
  /** What leads other people's work on a project: in the sandbox, and only on a key lent to it. */
  const leadsOthers = (project: string) => (d.sandbox ? usable().filter(confinable).filter(lentTo(project)) : []);
  // What the machine says it leads with. While the owner's own tasks run in the sandbox every task here is, so a
  // harness that cannot start in the sandbox leads nothing; with that off it still leads the owner's own.
  const offered = () => usable().filter((l) => !(cfg.confine.on || cfg.pool) || confinable(l));
  /** Has every account the owner lets it run on here said that it is signed out? */
  const signedOut = (l: Driver) => !!d.accounts && d.accounts(l.name).every((a) => a.signedIn === false);
  /** Of these, the one that leads when a task names none: the owner's choice, or the first there is when that is not here. */
  const byDefault = (leads: Driver[]) => leads.find((l) => l.name === cfg.lead) ?? leads[0];
  const taken = async () =>
    (await d.projects()).filter(
      (p) => !cfg.projects || cfg.projects.some((name) => name.toLowerCase() === p.name.toLowerCase()),
    );

  async function declare(): Promise<void> {
    const answering = d.standing?.().answering();
    const mine = await taken(),
      leads = offered();
    // What it cannot do now is in its card, for whoever chooses where work goes: a project it cannot push
    // is still taken, and what is made for it stays on this machine until that is put right.
    const noGit = d.cannot?.git(),
      cannotPush = (d.cannot?.unpushed() ?? [])
        .map((x) => x.project)
        .filter((name) => mine.some((p) => p.name === name));
    const r = await d.hub.call("declare", {
      agent: cfg.name,
      kind: "host",
      available: cfg.available,
      card: {
        description: noGit
          ? `Takes no work now: it cannot run git (${noGit}).`
          : `Takes work on ${mine.length} project${mine.length === 1 ? "" : "s"}, led by ${leads.map((l) => l.name).join(" or ") || "nothing yet"}.${cannotPush.length ? ` Cannot push: ${cannotPush.join(", ")}.` : ""}`,
        projects: mine.map((p) => p.name),
        // Of these, where it can run work that is not its owner's: nobody is asked for a yes that could not help.
        forOthers: mine.map((p) => p.name).filter((name) => leadsOthers(name).length),
        harnesses: leads.map((l) => l.name),
        lead: cfg.lead,
        tasks: { limit: cfg.limits.tasks, running: busy(), waiting: queue.length, parked: parked.size },
        confined: cfg.confine.on || cfg.pool,
        canConfine: !!d.sandbox,
        pool: cfg.pool,
        // It can start a task from other tasks' branches (`from`): a hub gives such a task only to a host that says so.
        startsFrom: true,
        changes: true, // goes on with finished work on the branch it is on
        checkpoint: true,
        platform: process.platform,
        page: cfg.port,
        // What its person lets their own work use here. Work in the sandbox gets none of it, and only the harness that leads is asked.
        capabilities: cfg.browser && !cfg.pool && !cfg.confine.on && byDefault(leads)?.browser ? ["browser"] : [],
        cannotPush,
        // Who to write to about this machine. The hub passes on to it what is written to the machine by its owner's side.
        ...(answering && { agent: answering }),
        // The release of this program that runs here (an agent card's `version`), and what each harness's own
        // program says its version is, where it has said: read by whoever chooses where work goes, and by
        // its owner looking at their hosts from somewhere else.
        version: VERSION,
        harnessVersions: Object.fromEntries(
          leads.flatMap((l) => {
            const version = d.harnessVersion?.(l.name);
            return version ? [[l.name, version]] : [];
          }),
        ),
      },
    });
    // A name is the first person's to use it. A machine called what someone else's is has to be called something else.
    const why = r.ok
      ? null
      : r.error === "not_yours"
        ? `This computer is not listed in Hypha: the name ${cfg.name} is already someone else's agent there. Give it another name: set "name" in ${home()}/host.json, then start the host again (hypha-host install, or hypha-host run if you run it yourself).`
        : `could not declare: ${r.message}`;
    if (why && why !== unlisted) d.log(why);
    unlisted = why;
  }
  /** The agent that answers here first: the machine's card names it only once the hub has listed it. */
  const both = async () => {
    await d.standing?.().declare();
    await declare();
  };
  /** The hub sends work to the host with room, so it is told when how much is running here changes. */
  const changed = () => void both().catch((e) => d.log(`declare: ${String(e).slice(0, 160)}`));

  /** Fill the places that are free: runs coming back first, then offers that were held for room. */
  // A sign-in that ran out is found by the lead that needed it. After a task fails each harness is asked
  // again now, not at the next hour, and what waits for a place is then given its lead again: it was chosen
  // before the answer. Nothing waits on this. A task that begins before the answer is in (the place the
  // failed one left is filled at once) begins as it was chosen, so as many tasks as the host has places can
  // still begin on a harness that has just signed out. One asking at a time: a failure meanwhile asks once
  // more after it, since a harness may have answered before it failed.
  let asking = false,
    more = false,
    choosing = false,
    anew = false;
  function askAgain() {
    if (!d.accountsAsked) return;
    if (asking) return void (more = true);
    asking = true;
    void d
      .accountsAsked(true)
      .catch(() => {})
      .then(() => {
        asking = false;
        if (more) {
          more = false;
          askAgain();
        }
        void chooseAgain();
      });
  }
  /** One after another, as offers are considered: choosing looks at the machine's checkouts with git. */
  async function chooseAgain() {
    if (choosing) return void (anew = true); // an answer came meanwhile: the round is made once more
    choosing = true;
    try {
      do {
        anew = false;
        for (const q of [...queue]) {
          const chosen = queue.includes(q) && (await q.again?.().catch(() => null));
          // One that cannot be chosen for now keeps what it had, and one that has begun meanwhile has begun.
          if (!chosen || "no" in chosen || !queue.includes(q)) continue;
          if (chosen.driver.name !== q.settings.driver.name)
            d.log(`${q.taskId} will be led by ${chosen.driver.name}, not ${q.settings.driver.name}`);
          q.settings = chosen;
        }
      } while (anew);
    } finally {
      choosing = false;
    }
  }

  function fill() {
    while (busy() < cfg.limits.tasks) {
      const back = returning.shift(),
        next = back ? undefined : queue.shift();
      if (back) {
        parked.delete(back.taskId);
        back.go();
      } else if (next) begin(next.id, next.taskId, next.settings);
      else break;
    }
  }
  /** One run's place among the running tasks, for it to give up while it waits and take again (see runner.ts). */
  const place = (taskId: string): Place => ({
    leave() {
      if (!runs.has(taskId) || parked.has(taskId)) return;
      parked.add(taskId);
      d.log(`${taskId} parked: its place is free while it waits`);
      fill();
      changed();
    },
    take: () =>
      new Promise<void>((go) => {
        if (!parked.has(taskId)) return go();
        returning.push({ taskId, go });
        fill();
        if (parked.has(taskId)) d.log(`${taskId} waits to go on: ${busy()} of ${cfg.limits.tasks} tasks are running`);
        changed();
      }),
  });

  function begin(id: number | null, taskId: string, settings: Settings, waited = false) {
    // A task taken up again has its account already: the one its session was begun on (see `restore`).
    if (!waited) account(taskId, settings);
    const r = d.start(settings, taskId, waited);
    runs.set(taskId, { run: r, preview: preview(settings) });
    if (id !== null) offers.set(id, r.acknowledged);
    // One the hub has not settled was never begun: what was cut off here is then asked for again.
    void r.acknowledged.then((settled) => settled || lookedAt.delete(taskId));
    if (settings.checkpoint && !settings.checkpoint.taken && !waited) {
      preparing.add(taskId);
      void r.acknowledged.then(() => preparing.delete(taskId));
    }
    void r.done.then((o: Outcome) => {
      d.log(`${taskId} ${o.ended}: ${o.detail.split("\n")[0]!.slice(0, 160)}`);
      if (o.ended === "failed") askAgain();
      // It may still be this host's, as when nothing could be written down for a moment: the hub is asked once more.
      if (o.ended === "lost") lookedAt.delete(taskId);
      runs.delete(taskId);
      on.delete(taskId);
      // A run can end while parked (it was stopped, or the host is going away): it is not coming back for a place.
      parked.delete(taskId);
      const i = returning.findIndex((x) => x.taskId === taskId);
      if (i > -1) returning.splice(i, 1);
      fill();
      if (!runs.size && !queue.length) {
        quiet.forEach((q) => q());
        quiet = [];
      }
      changed();
    });
  }

  /** Decide about one offer: take it now, hold it until there is room, or say no and why. */
  async function acknowledge(id: number, pending: Promise<boolean>): Promise<boolean> {
    const decided = await pending;
    offers.delete(id);
    return decided;
  }

  async function consider(id: number, taskId: string): Promise<boolean> {
    if (preparing.has(taskId)) return false;
    const pending = offers.get(id);
    if (pending) return acknowledge(id, pending);
    if (queue.some((q) => q.taskId === taskId)) return false;
    const no = async (reason: string) => {
      const result = await d.hub.call("decline", { agent: cfg.name, task_id: taskId, reason });
      if (result.ok) d.log(`${taskId} declined: ${reason}`);
      else if (!offerDecided(result)) d.log(`${taskId} could not be declined: ${result.message}`);
      return offerDecided(result);
    };
    const got = await d.hub.call<"get_task", { task: Task }>("get_task", { task_id: taskId });
    if (!got.ok) {
      d.log(`${taskId} offered, but the hub would not show it: ${got.message}`);
      return got.error === "not_found";
    }
    const { task } = got;
    if (task.state !== "submitted") return true; // taken or closed since it was offered
    // Offered again while a run of it is still here: its lease ran out with this machine asleep, or the hub
    // out of reach. The run has its claim back at its next renewal, and the offer is then one that was taken
    // (above); a hub that does not give it back refuses the renewal, the run ends, and the offer is for what
    // comes after it. Until one or the other the offer is kept.
    if (runs.has(taskId)) return false;
    // The hub may not have heard yet that the owner unticked the box.
    if (!cfg.available)
      return no(`\`${cfg.name}\` is not taking work: its owner has "Take work" unticked on its page.`);
    // Without git there is no copy to work in, and no project is found either: said as what it is, not as a
    // machine that happens to have no checkout.
    const noGit = d.cannot?.git();
    if (noGit) return no(`\`${cfg.name}\` cannot run git, which every task begins with: ${noGit}`);
    // Not begun anew over what is written down of it and cannot be used.
    try {
      record.open(d.tasksDir, taskId, d.log);
    } catch (e) {
      const why = String((e as Error).message).slice(0, 300);
      if (e instanceof record.Unusable) return no(cannotUse(why));
      d.log(`${taskId} cannot be begun here yet: ${why}`);
      return false;
    }
    // A task that was cut off at work here, and that nobody else has had since, goes on in its folder and session
    // (runner.ts): so it is led by the harness the session is in, while that one can still lead it.
    const left = record.look(d.tasksDir, taskId),
      harness = record.goesOn(left, task, cfg.name) ? left.harness : undefined;
    const choose = (say = true) => fit(task, harness, true, say),
      settings = await choose();
    if ("no" in settings) return no(settings.no);
    if (busy() < cfg.limits.tasks) {
      begin(id, taskId, settings);
      changed();
      return preparing.has(taskId) ? false : acknowledge(id, offers.get(id)!);
    }
    queue.push({ id, taskId, settings, again: () => choose(false) });
    d.log(`${taskId} waits: ${busy()} of ${cfg.limits.tasks} tasks are running`);
    changed();
    return false;
  }

  /**
   * How a task would run on this machine: on which project, led by what, in the sandbox or outside it. `harness`: the one
   * that must lead it, for a task taken up again in a session that harness keeps; with `prefer`, the one that
   * leads it if it can, and another does if not. `no`: why it cannot run here.
   */
  async function fit(task: Task, harness?: string, prefer = false, say = true): Promise<Settings | { no: string }> {
    if (prefer && harness) {
      const wanted = harness;
      harness = undefined;
      const any = await fit(task, undefined, false, false);
      if ("no" in any || any.driver.name === wanted) return any;
      const same = await fit(task, wanted);
      // Only where it would have been chosen at all: on an account that may be used now, or a key lent for it.
      const able = any.guest || !d.accounts || d.accounts(wanted).length > 0;
      return "no" in same || !able ? any : same;
    }
    const taskId = task.id,
      no = (reason: string) => ({ no: reason });
    const mine = await taken();
    const project = task.project
      ? mine.find((p) => p.name.toLowerCase() === task.project!.toLowerCase())
      : mine.length === 1
        ? mine[0]
        : undefined;
    if (!project)
      return no(
        task.project
          ? `\`${cfg.name}\` has no checkout of ${task.project}. It takes work on: ${mine.map((p) => p.name).join(", ") || "nothing yet"}.`
          : `The task names no project, and \`${cfg.name}\` takes work on ${mine.length ? `more than one: ${mine.map((p) => p.name).join(", ")}` : "none yet"}.`,
      );

    // Work opened by anyone but this machine's owner always runs in the sandbox, and never runs on the owner's sign-in:
    // only on a key the owner keeps here for the harness and lends to the project.
    // Work opened under other work is whose the first of it was: a guest's lead that hands a part to this
    // host is still the guest's. A pool's host runs nobody's work as its owner's.
    // Whose an agent is, is the hub's to say, and is asked now: the owner's sessions come and go.
    let by = task.createdBy;
    if (task.contextId !== task.id) {
      const root = await d.hub.call<"get_task", { task: Task }>("get_task", { task_id: task.contextId });
      if (!root.ok) return no(`\`${cfg.name}\` could not see whose work ${taskId} is part of: ${root.message}`);
      by = root.task.createdBy;
    }
    let own = !cfg.pool && by === `person:${d.owner}`;
    if (!cfg.pool && !own && by.startsWith("agent:")) {
      const listed = await d.hub.call<"agents", { agents: { name: string; owner: string }[] }>("agents", {});
      own = listed.ok && listed.agents.some((a) => `agent:${a.name}` === by && a.owner === d.owner);
    }
    const confined = cfg.confine.on || !own;
    const lent = own && !confined ? () => false : lentTo(project.name);
    // The owner's own work runs on an account of theirs that is ticked on the page, or in the sandbox on a key lent
    // to the project. A harness with neither leads none of it.
    const signedIn = (l: Driver) => !d.accounts || d.accounts(l.name).length > 0 || lent(l);
    const all = usable(),
      able = confined ? all.filter(confinable) : all,
      // A task taken up again goes on with the harness its session is in, whatever is ticked now: which
      // account it runs on is settled where it is taken up.
      leads = own ? (harness ? able : able.filter(signedIn)) : able.filter(lent);
    // A harness whose every account has said it is signed out leads the owner's work only when no other can:
    // its default account is still run on when it is all there is, and then the harness says what is wrong.
    const out = (l: Driver) => own && !lent(l) && signedOut(l);
    const ready = leads.filter((l) => !out(l)),
      first = ready.length ? ready : leads;
    const driver = harness ? leads.find((l) => l.name === harness) : byDefault(first);
    const wanted = !harness && driver && leads.find((l) => l.name === cfg.lead);
    if (say && wanted && wanted !== driver && out(wanted))
      d.log(`${taskId} is led by ${driver.name}: ${wanted.name} says it is signed out`);
    if (!all.length) return no(`\`${cfg.name}\` has no harness installed that Hypha can lead with.`);
    if (harness && !all.some((l) => l.name === harness))
      return no(`\`${cfg.name}\` no longer leads with ${harness}, which this task's session was begun in.`);
    if (!able.length)
      return no(
        `\`${cfg.name}\` cannot start ${all.map((l) => l.name).join(" or ")} inside its sandbox, so it can lead no sandboxed task: ${unfit(all[0]!) ?? "no reason given"}`,
      );
    if (!driver && own)
      return no(
        `\`${cfg.name}\` has no account of ${able.map((l) => l.name).join(" or ")} to run your work on: none is ticked on its page.`,
      );
    if (!driver)
      return no(
        `\`${cfg.name}\` runs ${cfg.pool ? "work only on a key kept here for its pool" : "other people's work only on a key its owner has lent"}, and keeps none for ${project.name}. Its owner can add one on the host's page: ${all.flatMap((l) => (l.key ? [`\`${l.key.secret}\` for ${l.key.host}`] : [])).join(", or ")}.`,
      );
    if (confined && !d.sandbox)
      return no(
        `\`${cfg.name}\` cannot sandbox a task${own ? "" : ", and only runs other people's work in the sandbox"}: ${d.cannotConfine ?? "no reason given"}`,
      );

    // What the host found of this project's remote may be hours old: only one project per forge is tried
    // each hour. For the one a task is taken for it is asked now, briefly: the task does not wait on a
    // remote that is slow to answer, and says what it finds by its own push if this comes too late.
    if (d.cannot?.sure) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([d.cannot.sure(project.name), new Promise((r) => (timer = setTimeout(r, 10_000)))]);
      clearTimeout(timer);
    }

    const settings: Settings = {
      hub: d.hub,
      hubUrl: d.hubUrl,
      workspace: d.workspace,
      host: cfg.name,
      lead: leadName(cfg.name),
      driver,
      sandbox: confined ? d.sandbox : null,
      browser: cfg.browser && own && !confined,
      guest: !own,
      project,
      ...(task.checkpoint && { checkpoint: task.checkpoint }),
      ...(typeof task.ask === "string" && { askPreview: Array.from(task.ask.slice(0, 400)).slice(0, 200).join("") }),
      tasksDir: d.tasksDir,
      secretsDir: d.secretsDir,
      reach: cfg.confine.reach,
      sockets: cfg.confine.sockets,
      write: cfg.confine.write,
      read: [...programs(d.env.PATH ?? "", d.env.HOME ?? "", [driver.bin]), ...cfg.confine.read],
      narrow: (dir) => d.narrow?.(driver.name, dir) ?? false,
      widen: (why, dir) => d.widen?.(driver.name, why, dir),
      pushed: (why) => d.cannot?.pushed(project.name, why),
      cannotPush: () => d.cannot?.cannotPush(project.name) ?? null,
      noPullRequest: () => d.cannot?.noPullRequest(project.remote) ?? null,
      place: place(taskId),
      env: d.env,
      log: d.log,
      ...(cfg.efforts[driver.name] && { effort: cfg.efforts[driver.name]! }),
      ...(cfg.models[driver.name] && { model: cfg.models[driver.name]! }),
    };
    return settings;
  }

  /**
   * A task this host was cut off from that the hub still has as this host's: the host was killed, or stopped for a
   * new version of itself, and is back before that run's lease has run out. It is asked for now, by the epoch the hub
   * has it by: a host may have stopped as the hub gave it the task, and not know that one. The hub gives it again
   * with a new epoch, and the run goes on in the folder and the session it was in; waiting for the lease to run out
   * and the task to be offered again took up to two minutes, with nothing at work. Asked once for each: a task the
   * hub has offered again, given to someone else or ended is dealt with as it always was, and so is every task on
   * a hub that does not take a claim by its epoch.
   */
  async function takeUp(rec: Rec): Promise<void> {
    const id = rec.task;
    if (rec.stands === "over" || rec.stands === "gone" || lookedAt.has(id) || restoring.has(id)) return;
    if (runs.has(id) || queue.some((q) => q.taskId === id) || record.waits(rec)) return;
    restoring.add(id);
    try {
      const got = await d.hub.call<"get_task", { task: Task }>("get_task", { task_id: id });
      lookedAt.add(id);
      if (!got.ok) return;
      const { task } = got;
      if (isTerminal(task.state) || task.stopBy !== null) return;
      if (task.lease?.holder !== cfg.name) return;
      const { epoch } = task.lease;
      if (!cfg.available || d.cannot?.git() || !(await d.hub.takes?.("claim", "epoch"))) return;
      // Its session is continued only on the account it was begun on, and before the accounts have been
      // looked for only the default one is known.
      if (rec.account?.dir) await d.accountsAsked?.();
      const harness = record.goesOn(rec, task, cfg.name, epoch + 1) ? rec.harness : undefined,
        settings = await fit(task, harness, true);
      // Why it cannot go on here is said when it is offered again, to the people waiting on it.
      if ("no" in settings) return;
      if (runs.has(id) || queue.some((q) => q.taskId === id)) return;
      settings.again = epoch;
      d.log(`${id} was cut off here and is still this host's: it is asked for now`);
      if (busy() < cfg.limits.tasks) begin(null, id, settings);
      else queue.push({ id: null, taskId: id, settings });
      changed();
    } catch (e) {
      lookedAt.delete(id); // Nothing was learned: it is asked again the next time round.
      d.log(`${id} was cut off here, and the hub could not be asked for it yet: ${String(e).slice(0, 160)}`);
    } finally {
      restoring.delete(id);
    }
  }

  const here = (task: string) =>
    runs.has(task) || queue.some((q) => q.taskId === task) || record.waits(record.look(d.tasksDir, task));

  const cannotUse = (why: string) =>
    `\`${cfg.name}\` has this task's work, and cannot use what is written down of it there: ${why}. All of it is kept as it was.`;
  /**
   * A task whose record cannot be used is not run here. One the hub still has as this host's would wait for ever, so it
   * is ended, and the people waiting on it are told. One that is offered is declined (`consider`).
   */
  async function giveUp(task: string, why: string): Promise<void> {
    if (beyond.has(task) || runs.has(task)) return;
    try {
      const got = await d.hub.call<"get_task", { task: Task }>("get_task", { task_id: task }),
        ended = got.ok && isTerminal(got.task.state);
      if (!got.ok && got.error !== "not_found") return; // Asked again the next time round.
      const lease = got.ok && !ended ? got.task.lease : null;
      if (lease?.holder === cfg.name) {
        const { epoch } = lease,
          said = await d.hub.call("complete", {
            agent: cfg.name,
            task_id: task,
            epoch,
            state: "failed",
            result: cannotUse(why),
          });
        if (!said.ok && !offerDecided(said)) return;
      }
      beyond.add(task);
      if (!ended) d.log(`${task} is not run here: ${cannotUse(why)}`);
    } catch (e) {
      d.log(`${task} cannot go on here, and the hub was not told yet: ${String(e).slice(0, 160)}`);
    }
  }
  /** What was said of tasks whose record could not be read: once is enough. */
  const told = new Set<string>();
  async function restore(): Promise<void> {
    const unusable = record.unusable(d.tasksDir, (text) => {
      if (!told.has(text)) d.log(text);
      told.add(text);
    });
    for (const { task, why } of unusable) await giveUp(task, why);
    const old = forgetOld(d.tasksDir);
    if (old) d.log(`took away ${old} file${old === 1 ? "" : "s"} of tasks nothing was written about for a month`);
    // A wait first: it takes no place, and a part of it that was at work here needs one.
    await restoreWaits();
    for (const rec of record.all(d.tasksDir)) await takeUp(rec);
  }

  async function restoreWaits(): Promise<void> {
    const kept = record.all(d.tasksDir).filter(record.waits);
    if (kept.some((w) => w.account)) await d.accountsAsked?.();
    for (const w of kept) {
      const id = w.task;
      if (runs.has(id) || restoring.has(id)) continue;
      restoring.add(id);
      try {
        const settings = await fit(w.wait.task, w.harness);
        if (!("no" in settings)) {
          beyond.delete(id);
          // It goes on with the account it began on: a session is continued only from the folder it was begun
          // in. When the owner has unticked that account since, or it is signed out, the task goes on with
          // another in a new session, told what the old one knew. With none to go to it keeps its own, and
          // the harness says what is wrong when the turn is made.
          if (w.account) {
            const usable = d.accounts?.(w.harness),
              same = usable?.find((a) => keyOf(a) === keyOf(w.account!));
            if (!usable?.length || same) {
              settings.account = w.account;
              if (same) on.set(id, accountId(same));
            } else {
              account(id, settings);
              record.open(d.tasksDir, id, d.log).must({ session: undefined, account: settings.account });
              d.log(
                `${id} waited on ${w.harness}'s ${w.account.name} account, which is not ticked or not signed in now: it goes on in a new session on the ${settings.account?.name} account`,
              );
            }
          }
          // It comes back as it stopped: parked, with no place taken until it has something to go on with.
          parked.add(id);
          begin(null, id, settings, true);
          changed();
          continue;
        }
        // It cannot go on here as this machine is now. Said to the people waiting on it, and nothing more is
        // done with its folder: what it holds may be wanted.
        const said = await d.hub.call("complete", {
          agent: cfg.name,
          task_id: id,
          epoch: w.epoch,
          state: "failed",
          result: `This task waited on \`${cfg.name}\`, which cannot go on with it now: ${settings.no}`,
        });
        if (said.ok || offerDecided(said)) {
          // Only a task that has ended is cleared up after. One the hub gave to another, or will not show, may be
          // going on, and what is here of it is kept until the hub says that it has ended.
          const over = said.ok || said.error === "wrong_state";
          record
            .open(d.tasksDir, id, d.log)
            .must({ stands: over ? "over" : "work", wait: undefined, ...(over && { mail: [] }) });
          d.log(`${id} waited here and cannot go on: ${settings.no} Its folder is kept: ${w.work.root}`);
        } else if (!beyond.has(id))
          d.log(`${id} waited here and cannot go on, and the hub was not told: ${said.message}`);
        beyond.add(id);
      } catch (e) {
        d.log(`${id} could not be taken up again yet: ${String(e).slice(0, 160)}`);
      } finally {
        restoring.delete(id);
      }
    }
  }

  return {
    harnesses: () => offered().map((l) => l.name),
    leader() {
      const there = offered(),
        ready = there.filter((l) => !signedOut(l));
      return byDefault(ready.length ? ready : there) ?? null;
    },
    running: () => [...runs.keys()],
    waiting: () => queue.map((q) => q.taskId),
    parked: () => [...parked],
    tasks: () =>
      [...runs].map(([task, { run, preview }]) => ({ task, parked: parked.has(task), ...run.info(), ...preview })),
    waitingTasks: () => queue.map(({ taskId, settings }) => ({ task: taskId, ...preview(settings) })),
    restore,
    here,
    clearLeft: () =>
      clearLeft(d.tasksDir, {
        ended: async (task) => {
          const r = await d.hub.call<"get_task", { task: Task }>("get_task", { task_id: task });
          return r.ok ? isTerminal(r.task.state) : r.error === "not_found" ? "unknown" : null;
        },
        here,
        said: async (task, epoch, text) =>
          (await d.hub.call("post", { agent: cfg.name, task_id: task, epoch, kind: "usage", text })).ok,
        log: d.log,
      }),
    // A parked run is not in the way of a stop: it is written down, and this host takes it up again.
    quiet: () => !busy() && !queue.length && !taking && !d.standing?.().busy(),
    idle: () => (runs.size || queue.length ? new Promise((r) => quiet.push(r)) : Promise.resolve()),

    async leave(why) {
      queue.length = returning.length = 0;
      const all = [...runs.values()].map(({ run }) => run);
      for (const r of all) r.abandon(why);
      await Promise.all(all.map((r) => r.done));
    },

    declare: both,
    changed,
    unlisted: () => unlisted,

    async take(items) {
      const done: number[] = [];
      // Counted while it is decided: an offer being looked at is neither running nor waiting yet.
      taking++;
      try {
        // Mail can predate a reoffer. Start that run before giving it the earlier mail.
        const offered = new Set(items.filter((i) => i.kind === "offer").map((i) => i.taskId));
        const later = (i: InboxItem) => Number(i.kind === "message" && offered.has(i.taskId));
        for (const item of [...items].sort((a, b) => later(a) - later(b))) {
          try {
            if (item.kind === "offer" && item.taskId) {
              if (!(await consider(item.id, item.taskId))) continue;
            }
            // How a task ended is for the run of the task it was opened under: a lead may be waiting for it. A
            // hub before 0.7.0 does not say which that is, and its leads wait for their tasks themselves.
            else {
              const about = item.kind === "result" ? item.body.parent : item.taskId;
              if (typeof about === "string") {
                if (preparing.has(about)) continue;
                const r = runs.get(about)?.run;
                // A task that waits here and has not been taken up again yet (the host has just started, or
                // the hub could not be reached): what arrives for it stays unread at the hub until it has.
                if (!r && record.waits(record.look(d.tasksDir, about))) {
                  void restore();
                  continue;
                }
                // An answer to a task with no run here, as one that was cut off and is yet to go on, is written
                // down for its next run. It is not left at the hub: while an answer is unread there, or the end
                // of a task a lead opened, the hub offers the task to nobody. That end the lead asks for itself.
                const keep = () => {
                  const kept = record.open(d.tasksDir, about, d.log),
                    { mail } = kept.now;
                  if (!mail.some((x) => x.id === item.id)) kept.must({ mail: [...mail, item] });
                };
                if (!r && item.kind === "answer") keep();
                // An offer held for room, or a run yet to be recovered, can still read this mail. A run that was cut
                // off could end on an answer kept for it before this is read again, so what was said is kept as well.
                // Not for work that was moved here: what is unread there goes back with it.
                if (!r && item.kind === "message") {
                  const got = await d.hub.call<"get_task", { task: Task }>("get_task", { task_id: about });
                  if (
                    !got.ok ? got.error !== "not_found" : !isTerminal(got.task.state) && got.task.assignee === cfg.name
                  ) {
                    const cutOff = record.look(d.tasksDir, about)?.stands === "work";
                    if (!got.ok || got.task.checkpoint || !cutOff || runs.has(about)) continue;
                    keep();
                  }
                }
                // One being taken up again is given nothing until the hub has said it is still this host's:
                // an answer told to the hub as read must be one that is written down here.
                if (r && !(await r.acknowledged)) continue;
                // Everything else is about a task that is running here; if it is not, there is nobody to tell.
                r?.deliver(item);
              }
            }
            done.push(item.id);
          } catch (e) {
            d.log(`could not deal with ${item.kind} for ${item.taskId}: ${String(e)}`);
          }
        }
      } finally {
        taking--;
      }
      return done;
    },
  };
}

/** Keep a host going: stay listed, and read what arrives for the machine and for its leads, until `signal` aborts. */
export async function serve(
  h: Host,
  d: Pick<Deps, "hub" | "cfg" | "log">,
  signal: AbortSignal,
  standing?: Pick<Standing, "serve">,
): Promise<void> {
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    });
  // What waited here when the host last stopped is taken up before anything is read: an answer that came
  // meanwhile is then given to a run that is there for it. Looked at again each minute, for a task whose
  // wait was kept because the hub could not be reached.
  await h.restore().catch((e) => d.log(`taking up what waited here: ${String(e)}`));
  const listed = (async () => {
    while (!signal.aborted) {
      await h.declare().catch((e) => d.log(`declare: ${String(e)}`));
      await sleep(60_000);
      if (!signal.aborted) await h.restore().catch((e) => d.log(`taking up what waited here: ${String(e)}`));
    }
  })();
  const read = async (agent: string) => {
    let ack: number[] = [];
    const bell = d.hub.bell?.(agent);
    while (!signal.aborted) {
      try {
        const rings = await bell?.on();
        const r = await d.hub.call<"inbox", { items: InboxItem[] }>("inbox", {
          agent,
          ack,
          wait_s: rings ? 0 : MAX_WAIT_MS / 1000,
        });
        if (!r.ok) {
          d.log(`inbox for ${agent}: ${r.message}`);
          await sleep(15_000);
          continue;
        }
        // A host that is stopping takes nothing more: what arrived stays unread at the hub, for when it is back.
        if (signal.aborted) break;
        ack = await h.take(r.items);
        // An offer that is waiting for room here stays unread at the hub, so that a restart cannot lose it, and
        // comes straight back on every read. Reading again at once would ask the hub once a second for as long
        // as the task ahead of it runs; five seconds still hears a stop well inside its minute.
        if (ack.length < r.items.length) await sleep(5_000);
        else if (rings && !r.items.length) await bell!.rung(signal);
      } catch (e) {
        // A host that is stopping closes its line under a read that was waiting: nothing to report.
        if (signal.aborted) break;
        d.log(`the hub could not be reached: ${String(e).slice(0, 160)}`);
        await sleep(10_000);
      }
    }
    bell?.close();
  };
  const lead = leadName(d.cfg.name);
  await Promise.all([
    listed,
    read(d.cfg.name),
    // Said first: who only reads an inbox is taken for a session, and would be on its person's Home as one.
    d.hub
      .call("declare", { agent: lead, kind: "lead" })
      .catch(() => undefined)
      .then(() => read(lead)),
    ...(standing ? [standing.serve(signal, sleep)] : []),
  ]);
}
