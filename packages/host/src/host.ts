// A host: one process on a machine that says "this machine takes work: on these projects, with these
// harnesses, within these limits", and starts a lead when work arrives.
import { join } from "node:path";
import { MAX_WAIT_MS, type InboxItem, type Task } from "@hypha/protocol";
import { keyOf, type Account } from "./accounts";
import { home, type Config } from "./config";
import type { Driver } from "./drivers";
import type { Project } from "./git";
import { offerDecided, type Hub } from "./hub";
import { programs } from "./reads";
import { forProject } from "./secrets";
import type { Outcome, Place, Run, Settings } from "./runner";
import type { Sandbox } from "./sandbox";

export interface Deps {
  cfg: Config;
  hub: Hub;
  /** The hub's MCP address. */
  hubUrl: string;
  workspace: string;
  /** The person this machine is signed in as. */
  owner: string;
  /** Null when this machine cannot confine a task; `cannotConfine` then says why. */
  sandbox: Sandbox | null;
  cannotConfine: string | null;
  projects(): Promise<Project[]>;
  /** The harnesses installed here that Hypha can lead with. */
  leads(): Driver[];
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
  start(s: Settings, taskId: string): Run;
  /** Folders the host keeps: tasks' copies, and secrets. */
  tasksDir: string;
  secretsDir: string;
  env: Record<string, string>;
  log(text: string): void;
}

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
  /** The tasks begun here and not ended, and those waiting for room. */
  running(): string[];
  waiting(): string[];
  /** Those of the running that are parked: waiting for a person's answer or for other tasks, their place free for another meanwhile. */
  parked(): string[];
  /** Projects whose remote refused the last push of a task's branch from here, and what git said. */
  unpushed(): { project: string; why: string }[];
  /** True when nothing is running, parked, waiting, or being decided at this moment: a host may stop without ending anything. */
  quiet(): boolean;
  /** Resolves when nothing is running or waiting. */
  idle(): Promise<void>;
  /** The machine is going away: stop every task here without reporting, so each is offered again. */
  leave(why: string): Promise<void>;
}

export const leadName = (host: string) => `${host}-lead`.slice(0, 40);

export function host(d: Deps): Host {
  const { cfg } = d,
    runs = new Map<string, Run>(),
    queue: { id: number; taskId: string; settings: Settings }[] = [];
  // A run that waits for a person or for other tasks is parked: it is still here, and its place among the
  // running tasks is free. `returning` are parked runs that have something to go on with and wait for room.
  // A push that fails is said on the page until one for that project goes through: the work is then on this
  // machine only, and nothing elsewhere can start from it.
  const unpushed = new Map<string, string>();
  const parked = new Set<string>(),
    returning: { taskId: string; go(): void }[] = [];
  /** How many places are taken: the runs here that are not parked. */
  const busy = () => runs.size - parked.size;
  const offers = new Map<number, Promise<boolean>>();
  // Which account each of the owner's own tasks runs on, while it is here, and when each account last began one.
  const on = new Map<string, string>(),
    began = new Map<string, number>();
  let order = 0;
  /**
   * The account a task of the owner's begins on: of those its harness may run on, the one with the fewest of
   * this host's tasks on it now, and of those the one that began a task longest ago. So tasks go across the
   * accounts in turn, and two at once use two subscriptions. A task keeps the one it began on.
   */
  function account(taskId: string, s: Settings): void {
    const all = s.guest ? [] : (d.accounts?.(s.driver.name) ?? []);
    if (!all.length) return;
    const id = (a: Account) => `${a.harness}\n${keyOf(a)}`,
      load = (a: Account) => [...on.values()].filter((x) => x === id(a)).length;
    const a = [...all].sort((x, y) => load(x) - load(y) || (began.get(id(x)) ?? 0) - (began.get(id(y)) ?? 0))[0]!;
    on.set(taskId, id(a));
    began.set(id(a), ++order);
    s.account = { name: a.name, dir: a.dir };
  }
  let quiet: (() => void)[] = [],
    unlisted: string | null = null,
    taking = 0;

  const usable = () => d.leads().filter((l) => !cfg.harnesses || cfg.harnesses.includes(l.name));
  /** Can it lead a confined task? One that could not start inside the sandbox when tried cannot. */
  const confinable = (l: Driver) => !d.unfit?.(l.name);
  // What the machine says it leads with. While the owner's own tasks are confined every task here is, so a
  // harness that cannot start confined leads nothing; with that off it still leads the owner's own.
  const offered = () => usable().filter((l) => !(cfg.confine.on || cfg.pool) || confinable(l));
  const taken = async () =>
    (await d.projects()).filter(
      (p) => !cfg.projects || cfg.projects.some((name) => name.toLowerCase() === p.name.toLowerCase()),
    );

  async function declare(): Promise<void> {
    const mine = await taken(),
      leads = offered();
    const r = await d.hub.call("declare", {
      agent: cfg.name,
      kind: "host",
      available: cfg.available,
      card: {
        description: `Takes work on ${mine.length} project${mine.length === 1 ? "" : "s"}, led by ${leads.map((l) => l.name).join(" or ") || "nothing yet"}.`,
        projects: mine.map((p) => p.name),
        harnesses: leads.map((l) => l.name),
        lead: cfg.lead,
        tasks: { limit: cfg.limits.tasks, running: busy(), waiting: queue.length, parked: parked.size },
        confined: cfg.confine.on || cfg.pool,
        canConfine: !!d.sandbox,
        pool: cfg.pool,
        // It can start a task from other tasks' branches (`from`): a hub gives such a task only to a host that says so.
        startsFrom: true,
        platform: process.platform,
      },
    });
    // A name is the first person's to use it. A machine called what someone else's is has to be called something else.
    const why = r.ok
      ? null
      : r.error === "not_yours"
        ? `This machine is not listed in Hypha: the name ${cfg.name} is already someone else's agent there. Give it another name: set "name" in ${home()}/host.json, then start the host again (hypha-host install, or hypha-host run if you run it yourself).`
        : `could not declare: ${r.message}`;
    if (why && why !== unlisted) d.log(why);
    unlisted = why;
  }
  /** The hub sends work to the host with room, so it is told when how much is running here changes. */
  const changed = () => void declare().catch((e) => d.log(`declare: ${String(e).slice(0, 160)}`));

  /** Fill the places that are free: runs coming back first, then offers that were held for room. */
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

  function begin(id: number, taskId: string, settings: Settings) {
    account(taskId, settings);
    const r = d.start(settings, taskId);
    runs.set(taskId, r);
    offers.set(id, r.acknowledged);
    void r.done.then((o: Outcome) => {
      d.log(`${taskId} ${o.ended}: ${o.detail.split("\n")[0]!.slice(0, 160)}`);
      runs.delete(taskId);
      on.delete(taskId);
      // A run can end while parked (nobody answered, or it was stopped): it is not coming back for a place.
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
    const pending = offers.get(id);
    if (pending) return acknowledge(id, pending);
    if (runs.has(taskId) || queue.some((q) => q.taskId === taskId)) return false;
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
    // The hub may not have heard yet that the owner unticked the box.
    if (!cfg.available)
      return no(`\`${cfg.name}\` is not taking work: its owner has "Take work" unticked on its page.`);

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

    // Work opened by anyone but this machine's owner is always confined, and never runs on the owner's sign-in:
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
    const kept = own && !confined ? [] : forProject(d.secretsDir, project.name);
    const lent = (l: Driver) => kept.some((x) => x.name === l.key.secret && x.host === l.key.host);
    // The owner's own work runs on an account of theirs that is ticked on the page, or confined on a key lent
    // to the project. A harness with neither leads none of it.
    const signedIn = (l: Driver) => !d.accounts || d.accounts(l.name).length > 0 || lent(l);
    const all = usable(),
      able = confined ? all.filter(confinable) : all,
      leads = own ? able.filter(signedIn) : able.filter(lent);
    const driver = leads.find((l) => l.name === cfg.lead) ?? leads[0];
    if (!all.length) return no(`\`${cfg.name}\` has no harness installed that Hypha can lead with.`);
    if (!able.length)
      return no(
        `\`${cfg.name}\` cannot start ${all.map((l) => l.name).join(" or ")} inside its sandbox, so it can lead no confined task: ${d.unfit?.(all[0]!.name) ?? "no reason given"}`,
      );
    if (!driver && own)
      return no(
        `\`${cfg.name}\` has no account of ${able.map((l) => l.name).join(" or ")} to run your work on: none is ticked on its page.`,
      );
    if (!driver)
      return no(
        `\`${cfg.name}\` runs ${cfg.pool ? "work only on a key kept here for its pool" : "other people's work only on a key its owner has lent"}, and keeps none for ${project.name}. Its owner can add one on the host's page: ${all.map((l) => `\`${l.key.secret}\` for ${l.key.host}`).join(", or ")}.`,
      );
    if (confined && !d.sandbox)
      return no(
        `\`${cfg.name}\` cannot confine a task${own ? "" : ", and takes other people's work only confined"}: ${d.cannotConfine ?? "no reason given"}`,
      );

    const settings: Settings = {
      hub: d.hub,
      hubUrl: d.hubUrl,
      workspace: d.workspace,
      host: cfg.name,
      lead: leadName(cfg.name),
      driver,
      sandbox: confined ? d.sandbox : null,
      guest: !own,
      project,
      tasksDir: d.tasksDir,
      secretsDir: d.secretsDir,
      reach: cfg.confine.reach,
      sockets: cfg.confine.sockets,
      write: cfg.confine.write,
      read: [...programs(d.env.PATH ?? "", d.env.HOME ?? "", [driver.bin]), ...cfg.confine.read],
      narrow: (dir) => d.narrow?.(driver.name, dir) ?? false,
      widen: (why, dir) => d.widen?.(driver.name, why, dir),
      pushed: (why) => void (why ? unpushed.set(project.name, why.slice(0, 240)) : unpushed.delete(project.name)),
      pullRequests: cfg.pullRequests,
      place: place(taskId),
      answerMs: cfg.limits.answerMinutes * 60_000,
      unreachableMs: cfg.limits.unreachableMinutes * 60_000,
      env: d.env,
      log: d.log,
      ...(cfg.models[driver.name] && { model: cfg.models[driver.name]! }),
      ...(cfg.limits.budgetUsd > 0 && { budgetUsd: cfg.limits.budgetUsd }),
    };
    if (busy() < cfg.limits.tasks) {
      begin(id, taskId, settings);
      changed();
      return acknowledge(id, offers.get(id)!);
    }
    queue.push({ id, taskId, settings });
    d.log(`${taskId} waits: ${busy()} of ${cfg.limits.tasks} tasks are running`);
    changed();
    return false;
  }

  return {
    harnesses: () => offered().map((l) => l.name),
    running: () => [...runs.keys()],
    waiting: () => queue.map((q) => q.taskId),
    parked: () => [...parked],
    unpushed: () => [...unpushed].map(([project, why]) => ({ project, why })),
    quiet: () => !runs.size && !queue.length && !taking,
    idle: () => (runs.size || queue.length ? new Promise((r) => quiet.push(r)) : Promise.resolve()),

    async leave(why) {
      queue.length = returning.length = 0;
      const all = [...runs.values()];
      for (const r of all) r.abandon(why);
      await Promise.all(all.map((r) => r.done));
    },

    declare,
    changed,
    unlisted: () => unlisted,

    async take(items) {
      const done: number[] = [];
      // Counted while it is decided: an offer being looked at is neither running nor waiting yet.
      taking++;
      try {
        for (const item of items) {
          try {
            if (item.kind === "offer" && item.taskId) {
              if (!(await consider(item.id, item.taskId))) continue;
            }
            // How a task ended is for the run of the task it was opened under: a lead may be waiting for it. A
            // hub before 0.7.0 does not say which that is, and its leads wait for their tasks themselves.
            else if (item.kind === "result") {
              if (typeof item.body.parent === "string") runs.get(item.body.parent)?.deliver(item);
            }
            // Everything else is about a task that is running here; if it is not, there is nobody to tell.
            else if (item.taskId) runs.get(item.taskId)?.deliver(item);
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
export async function serve(h: Host, d: Pick<Deps, "hub" | "cfg" | "log">, signal: AbortSignal): Promise<void> {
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
  const listed = (async () => {
    while (!signal.aborted) {
      await h.declare().catch((e) => d.log(`declare: ${String(e)}`));
      await sleep(60_000);
    }
  })();
  const read = async (agent: string) => {
    let ack: number[] = [];
    while (!signal.aborted) {
      try {
        const r = await d.hub.call<"inbox", { items: InboxItem[] }>("inbox", {
          agent,
          ack,
          wait_s: MAX_WAIT_MS / 1000,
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
      } catch (e) {
        // A host that is stopping closes its line under a read that was waiting: nothing to report.
        if (signal.aborted) break;
        d.log(`the hub could not be reached: ${String(e).slice(0, 160)}`);
        await sleep(10_000);
      }
    }
  };
  await Promise.all([listed, read(d.cfg.name), read(leadName(d.cfg.name))]);
}

export const folders = (stateDir: string, homeDir: string) => ({
  tasksDir: join(stateDir, "tasks"),
  secretsDir: join(homeDir, "secrets"),
});
