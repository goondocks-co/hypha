// One task on this host, from claim to result. The runner holds the lease, makes the task's copy of the
// project, starts the lead and its sandbox, relays questions, answers and stops, shares the
// branch as it grows, and reports the result with what the host itself could check.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Subprocess } from "bun";
import {
  LEASE_MS,
  ON_THIS_HOST,
  RENEW_EVERY_MS,
  STOP_GRACE_MS,
  USAGE_EVERY_MS,
  isTerminal,
  messageWords,
  quote,
  traceparent,
  type InboxItem,
  type Result,
  type Task,
  type TaskEvent,
  type ThreadTask,
  type UsageReport,
} from "@hypha/protocol";
import { trust } from "./authority";
import { leaseNow } from "./clock";
import type { Driver, Setup, Step } from "./drivers";
import {
  arrived,
  branchOf,
  bringAlong,
  collect,
  discard,
  emptyOld,
  handBack,
  prepare,
  pullRequest,
  putBack,
  hostOf,
  plain,
  share,
  type Progress,
  type Project,
  type Work,
  remember,
  rememberMoved,
  remove,
  unlock,
  unmerged,
} from "./git";
import { offerDecided, type Hub } from "./hub";
import { briefed, changePrompt, firstPrompt, requested, instructions, listed, read } from "./instructions";
import { lead as startLead, type Finished, type Lead } from "./lead";
import { start as startProxy, type Proxy, type ProxyEvent } from "./proxy";
import type { Running, Sandbox } from "./sandbox";
import { caches } from "./sandbox/shared";
import { PRESETS, forProject, lend } from "./secrets";
import { endTethered, TETHER } from "./tether";
import { program } from "./tree";
import * as record from "./record";
import type { Kept, Rec, Wait } from "./record";

/** A run's place among the tasks its host runs at once (`limits.tasks`). The host gives each run its own. */
export interface Place {
  /** Give the place up: the run waits for a person or for other tasks, and another task may run meanwhile. */
  leave(): void;
  /** Take a place again, before the lead's next turn: resolves when there is one. At once for a run that never left. */
  take(): Promise<void>;
}

export interface Settings {
  checkpoint?: Task["checkpoint"];
  hub: Hub;
  /** The hub's MCP address, for the lead's own tools. */
  hubUrl: string;
  workspace: string;
  /** This host's agent name, and the name its leads go by. */
  host: string;
  lead: string;
  driver: Driver;
  model?: string;
  effort?: string;
  /** Null: the lead runs outside the sandbox. Only for work the host's owner opened themselves. */
  sandbox: Sandbox | null;
  /** May the lead use the browser of the host's owner? Only for work the owner opened themselves, outside the sandbox. */
  browser?: boolean;
  /** Opened by someone other than this host's owner: it runs on a key lent for its harness, never on the owner's sign-in. */
  guest: boolean;
  project: Project;
  /** The initial ask as shown in the host settings, when the host already has it. */
  askPreview?: string;
  /** Where tasks' folders are made. */
  tasksDir: string;
  secretsDir: string;
  /** Hosts a task may reach, beside those its secrets are for. */
  reach: string[];
  /** More a sandboxed task may read and write, beside its copy and the harness's own folders. */
  read: string[];
  write: string[];
  sockets: string[];
  /**
   * May a sandboxed task on the owner's sign-in be held to its own part of the harness's folders (see Narrow in
   * drivers/index.ts)? Left out: no. `widen` is told when a task held so found its session not kept.
   */
  narrow?: (dir?: string | null) => boolean;
  widen?: (why: string, dir?: string | null) => void;
  /**
   * The account of the harness this task runs on while it runs on the owner's sign-in (accounts.ts): its name,
   * and its folder when that is not the harness's default one. A task keeps it for all its turns: a session
   * can only be taken up again from the folder it began in. Left out: the default account.
   */
  account?: { name: string; dir: string | null };
  /**
   * The epoch this host still holds the task by, from a run that was cut off (record.ts): the task is
   * claimed by it, and the hub gives it again at once with a new one. Left out: it is claimed from an offer.
   */
  again?: number;
  /** Told each time the task's branch was put on the remote (null), or could not be (what git said). */
  pushed?: (why: string | null) => void;
  /**
   * Why this machine could not push to the project's remote when it last tried, with no task at stake
   * (remotes.ts). Null, or left out: it could, or nothing is known. The task runs either way.
   */
  cannotPush?: () => string | null;
  /**
   * Why a lead working as this machine's owner could not open a pull request for the project (remotes.ts).
   * Null, or left out: it can, or nothing is known.
   */
  noPullRequest?: () => string | null;
  place: Place;
  /** Lease length and renewal interval. Tests can shorten them. */
  leaseMs?: number;
  renewEveryMs?: number;
  leaseNow?: () => number;
  /** How often a running task says what it has used so far. Left out: the interval every host keeps. */
  usageEveryMs?: number;
  /** How often a run that waits for tasks it opened looks at them again. Left out: every five minutes. */
  lookEveryMs?: number;
  /** How often a task's branch is sent to the remote as it grows. Left out: every twenty seconds. */
  shareEveryMs?: number;
  /** The environment a lead starts from: PATH, HOME and the like. Nothing secret. */
  env: Record<string, string>;
  log: (text: string) => void;
}

/**
 * Say what a run has used: when asked, and at an interval while the run goes on, so that a pool at its budget
 * can stop the task without waiting for it to end. Only a figure that has changed is said. `totals` gives the
 * whole run so far, so each report replaces the one before; null means there is nothing to say yet.
 */
export function meter(
  post: (text: string) => Promise<Result | void>,
  totals: () => object | null,
  everyMs: number,
  log = console.error,
): { now(): Promise<void>; stop(): void } {
  let said = "",
    posting: Promise<void> | undefined;
  const send = () =>
    (posting ??= (async () => {
      const t = totals(),
        text = t ? JSON.stringify(t) : "";
      if (!text || text === said) return;
      try {
        const result = await post(text);
        if (result && !result.ok) throw new Error(result.message);
        said = text;
      } catch (e) {
        log(`could not report usage: ${String(e).slice(0, 160)}`);
      }
    })().finally(() => {
      posting = undefined;
    }));
  const stop = repeat(send, everyMs);
  return {
    now: async () => {
      if (posting) await posting;
      await send();
    },
    stop,
  };
}

/** Leave a full interval between jobs, even if the last one took longer. */
function repeat(job: () => Promise<void>, ms: number): () => void {
  let stopped = false,
    timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    if (!stopped)
      timer = setTimeout(async () => {
        try {
          await job();
        } finally {
          schedule();
        }
      }, ms);
  };
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export interface Outcome {
  task: string;
  /** How the run ended on this host. `lost`: the hub gave the task to someone else, or could not be reached. */
  ended: "completed" | "failed" | "canceled" | "lost" | "not-claimed";
  detail: string;
}

export interface Run {
  task: string;
  /** Whether the hub settled the claim and can drop the inbox offer. */
  acknowledged: Promise<boolean>;
  /** Something from the inbox that is about this task. */
  deliver(item: InboxItem): void;
  /**
   * What leads it and where: enough for its owner to take the session up by hand. The id once a turn has said
   * it; the account when the task runs on one of its owner's.
   */
  info(): { harness: string; session?: string; account?: { name: string; dir: string | null }; dir?: string };
  /**
   * Stop working on it here without reporting: the host is going away. A host that starts again here asks
   * for the task at once; one that does not is offered it again when its lease has run out.
   */
  abandon(why: string): void;
  done: Promise<Outcome>;
}

interface Tally {
  secret: string;
  host: string;
  model: string;
  input: number;
  cached: number;
  written: number;
  output: number;
  calls: number;
}

/** How long a lead has to end its turn once told to, before it is ended. A stop leaves a minute in all to report. */
const INTERRUPT_GRACE_MS = 10_000;
/**
 * How often a run that waits for tasks it opened asks the hub how they stand. How each ends is sent to it as
 * it happens; this is for one that reached nobody, so that it is not waited for forever.
 */
const LOOK_EVERY_MS = 5 * 60_000;

/** How long after the hub did not answer it is told the same again. */
const AGAIN_MS = 5_000;

/** A service that refuses a key says part of it back, starred out. That part stays out of what is reported. */
export const masked = (text: string) => text.replace(/[A-Za-z0-9_-]{2,16}\*{6,}[A-Za-z0-9_-]{0,8}/g, "[part of a key]");

/**
 * Run a task from an offer, or (`waited`) take one up again that waited here when this host stopped. That one is
 * not claimed: it is held by the epoch it had, if the hub still says so, and goes on in the folder and the
 * session it was left in.
 */
export function run(s: Settings, taskId: string, waited = false): Run {
  // With a record that cannot be read now nothing is begun, and all is left as it is: the offer stays
  // unread and the wait stays kept, so the host tries again.
  let kept: Kept;
  try {
    kept = record.open(s.tasksDir, taskId, s.log);
    if (waited && !record.waits(kept.now)) throw new Error("it does not wait here");
  } catch (e) {
    const detail = `what is written down of it could not be read here: ${String(e).slice(0, 160)}`;
    return {
      task: taskId,
      acknowledged: Promise.resolve(false),
      deliver: () => {
        throw new Error(detail);
      },
      info: () => ({ harness: s.driver.name }),
      abandon: () => {},
      done: Promise.resolve({ task: taskId, ended: waited ? "lost" : "not-claimed", detail }),
    };
  }
  // What had arrived for it here before and was not dealt with comes first. The hub gives again what it was not
  // told was read.
  const inbox: InboxItem[] = [...kept.now.mail],
    had = new Set(inbox.map((x) => x.id)),
    hooks: Hooks = {};
  const claim = Promise.withResolvers<boolean>();
  const deliver = (item: InboxItem) => {
    if (had.has(item.id)) return;
    // Written down before anything else: when that fails, the item stays unread and comes again.
    if (written(item)) kept.must({ mail: [...kept.now.mail, item] });
    had.add(item.id);
    inbox.push(item);
    hooks.wake?.();
  };
  const first = kept.now;
  const done = go(s, taskId, inbox, kept, hooks, claim.resolve, waited).catch((e) => {
    claim.resolve(false);
    return { task: taskId, ended: "failed" as const, detail: String(e) };
  });
  return {
    task: taskId,
    acknowledged: claim.promise,
    deliver,
    info: () =>
      hooks.info?.() ?? {
        harness: s.driver.name,
        ...(waited && first.session && { session: first.session }),
        ...(waited && first.account && { account: first.account }),
        ...(waited && { dir: first.work!.dir }),
      },
    abandon: (why) => {
      hooks.leaving = why;
      hooks.abandon?.(why);
    },
    done,
  };
}

/** Is it kept until a turn has dealt with it? The others only wake the run: what they say it asks the hub. */
const written = (item: InboxItem) => item.kind === "message" || item.kind === "answer";

/** What a run in progress lets its owner do to it. */
interface Hooks {
  leaving?: string;
  wake?: () => void;
  abandon?: (why: string) => void;
  info?: () => ReturnType<Run["info"]>;
}

async function go(
  s: Settings,
  taskId: string,
  inbox: InboxItem[],
  /** What is written down of the task. Only this run changes it while it lasts. */
  kept: Kept,
  hooks: Hooks,
  acknowledge: (settled: boolean) => void,
  waited: boolean,
): Promise<Outcome> {
  const log = (text: string) => s.log(`${taskId} ${text}`);
  if (s.effort && !s.driver.models?.effort)
    log(`${s.driver.product} takes no separate effort. The setting was ignored.`);

  const now = s.leaseNow ?? leaseNow,
    leaseMs = s.leaseMs ?? LEASE_MS;
  // How the task stood here before this run.
  const was = kept.now,
    paused = waited && record.waits(was) ? was : null;
  // What the turn that is under way, or the last one, was given.
  let given: number[] = [];
  const root = join(s.tasksDir, taskId);
  // Written before the hub is asked, whatever stands here: from the moment it says yes the task is this host's, and one
  // that stops then has to know that it was asked for. Where nothing can be written the hub is not asked.
  try {
    const held = was.stands === "gone" && discard(root);
    if (held) throw new Error(`what is left of it here cannot go yet (${held})`);
    const begins = !was.stands || was.stands === "over" || was.stands === "gone";
    kept.must(
      begins ? { stands: "copying", ...(!was.work && existsSync(join(root, "work")) && { unknown: true }) } : {},
    );
  } catch (e) {
    acknowledge(false);
    return {
      task: taskId,
      ended: waited ? "lost" : "not-claimed",
      detail: `it cannot be begun here now: ${String(e).slice(0, 160)}`,
    };
  }
  /** The task did not become this host's: it stands here as it did. */
  const undone = () => {
    // What there is of a copy that could not be made, nor taken away again, may go when it can.
    if (!was.work && !kept.now.unknown && existsSync(root)) kept.note({ stands: "gone" });
    else if (!was.stands && !kept.now.mail.length && !kept.now.usage) kept.end();
    else kept.note({ stands: was.stands, unknown: was.unknown });
  };
  // A handoff changes hands at claim. Make the copy first so a missing checkpoint is a decline.
  let prepared: Work | undefined;
  if (s.checkpoint && !s.checkpoint.taken && !waited) {
    try {
      prepared = await prepare(s.project, taskId, root, [], undefined, log, s.checkpoint);
    } catch (e) {
      if (hooks.leaving !== undefined) {
        undone();
        acknowledge(false);
        return { task: taskId, ended: "not-claimed", detail: hooks.leaving };
      }
      const reason = `Cannot take the handoff. ${(e as Error).message}`;
      const declined = await s.hub.call("decline", { agent: s.host, task_id: taskId, reason });
      undone();
      acknowledge(offerDecided(declined));
      return { task: taskId, ended: "not-claimed", detail: reason };
    }
    // The offer must stay unread so the host can start over when it returns.
    if (hooks.leaving !== undefined) {
      acknowledge(false);
      if (!discard(prepared.root)) undone();
      return { task: taskId, ended: "not-claimed", detail: hooks.leaving };
    }
  }
  const claimedAt = now();
  let claimed: { epoch: number; resume: boolean; task: Task; briefing?: string };
  // What the hub said of a task taken up again: it has been stopped, or it is no longer this host's.
  let halted: string | undefined, gone: string | undefined;
  if (paused) {
    let r: Result;
    try {
      r = await s.hub.call("renew", { agent: s.host, task_id: taskId, epoch: paused.epoch });
    } catch (e) {
      // Nothing is known, so nothing is touched: it is tried again when the hub can be reached.
      acknowledge(false);
      return {
        task: taskId,
        ended: "lost",
        detail: `the hub could not be reached (${String(e).slice(0, 120)}); the task still waits here`,
      };
    }
    acknowledge(true);
    if (!r.ok) {
      if (r.error === "stopped") halted = r.message;
      else gone = r.message;
    }
    claimed = { epoch: paused.epoch, resume: false, task: paused.wait.task };
    log(gone ? "waited here, and is no longer this host's" : "taken up again where it waited");
  } else {
    const c = await s.hub.call<"claim", { epoch: number; resume: boolean; task: Task; briefing?: string }>("claim", {
      agent: s.host,
      task_id: taskId,
      ...(prepared && { checkpoint: prepared.baseAt }),
      ...(s.again !== undefined && { epoch: s.again }),
    });
    acknowledge(offerDecided(c));
    if (!c.ok) {
      // A thrown call may have reached the hub. Only a refusal makes this unused copy disposable.
      if (!prepared || !discard(prepared.root)) undone();
      return { task: taskId, ended: "not-claimed", detail: c.message };
    }
    claimed = c;
    log(
      `claimed${s.again === undefined ? "" : " again, with no wait for its lease to run out"}${claimed.resume ? " (resuming)" : ""}`,
    );
  }
  const { epoch, task } = claimed,
    held = { agent: s.host, task_id: taskId, epoch };

  // ---- holding the lease: a stop, or the loss of the task, arrives as the answer to a renewal ----
  let over: { how: "stopped" | "lost"; why: string } | undefined;
  let running: TaskLead | undefined;
  // Several parts of a run may wait at once: for an answer, for the hub. All look again.
  const waiting = new Set<() => void>(),
    wakeNow = () => [...waiting].forEach((done) => done());
  let interruptTimer: ReturnType<typeof setTimeout> | undefined,
    finished = false;
  // The hub does not answer. The work goes on here for as long as that lasts: no number of minutes ends it.
  // What holds is the lease: once it can no longer be confirmed nothing leaves this machine (below), and when
  // the hub answers again it says whether the task is still this host's.
  let away = false;
  // The hub gave the task to someone else while this host could not confirm its lease: the folder is kept as
  // it is, whatever was committed, since none of it was looked at by anyone.
  let passedOn = false;
  // The hub said the task is not this host's any more: what waited here for it is not kept for later.
  let refused = !!gone;
  let deadline = claimedAt + leaseMs,
    unconfirmed = false,
    leaseTimer: ReturnType<typeof setTimeout> | undefined;
  let retryShare: (() => Promise<void> | undefined) | undefined, sharingAgain: Promise<void> | undefined;
  const confirmed = () => {
    if (now() < deadline) return over?.how !== "lost";
    if (!unconfirmed) {
      unconfirmed = true;
      running?.restrictProxy();
      log("lease unconfirmed: waiting for the hub before pushing work");
    }
    return false;
  };
  // A machine that cannot push says so where the people waiting on the task read it: at the start when it
  // was found beforehand, or when the first push of the task's branch is refused. Once, and once more when
  // a push goes through after all. The task runs all the same: what it commits is here until then.
  let unpushedSaid = false;
  const sayPush = (why: string | null) => {
    if (!!why === unpushedSaid || over || finished) return;
    unpushedSaid = !!why;
    const text = why
      ? `This host cannot push to ${s.project.name}'s remote with nobody present (git said: ${plain(why).slice(0, 240)}). The task runs all the same; what it commits stays on \`${s.host}\` until its owner puts that right, and until then no other host can start from it.`
      : `This host could push after all: the task's branch is on ${s.project.name}'s remote now.`;
    s.hub.call("post", { ...held, kind: "note", text }).then(
      (r) => r.ok || log(`could not say in the thread how the push stands: ${r.message}`),
      (e) => log(`could not say in the thread how the push stands: ${String(e).slice(0, 160)}`),
    );
  };
  // Found before this task came. One taken up again said it when it began.
  const unpushable = paused ? null : (s.cannotPush?.() ?? null);
  if (unpushable) sayPush(unpushable);
  const watchDeadline = () => {
    clearTimeout(leaseTimer);
    if (confirmed()) leaseTimer = setTimeout(watchDeadline, Math.max(1, Math.ceil(deadline - now())));
  };
  const end = (how: "stopped" | "lost", why: string) => {
    if (finished || over) return;
    over = { how, why };
    if (hooks.leaving === undefined) log(`${how}: ${why}`); // The host logs the shutdown outcome after cleanup.
    running?.lead.interrupt();
    // A lead that does not end its turn when asked is ended with everything it started.
    interruptTimer = setTimeout(() => {
      void running?.end();
    }, INTERRUPT_GRACE_MS);
    wakeNow();
  };
  watchDeadline();
  // Something arrived for this task. A stop also comes this way, sooner than the next renewal would say it.
  hooks.wake = () => {
    const i = inbox.findIndex((x) => x.kind === "stop");
    if (i > -1) end("stopped", String(inbox.splice(i, 1)[0]!.body.why ?? "asked to stop"));
    wakeNow();
  };
  hooks.abandon = (why) => {
    end("lost", why);
    wakeNow();
  };
  // What stands here is what is on the disk, and this run ends: the task is taken up again from there.
  kept.onBroken = () => end("lost", kept.broken!);
  if (kept.broken) kept.onBroken();
  if (gone) end("lost", gone);
  else if (halted) end("stopped", halted);
  if (hooks.leaving !== undefined) hooks.abandon(hooks.leaving);
  else hooks.wake();
  let renewing = false;
  const renew = setInterval(async () => {
    if (renewing || over || finished) return;
    renewing = true;
    try {
      const sentAt = now();
      const r = await s.hub.call("renew", held);
      if (over || finished) return;
      if (away) {
        away = false;
        log("the hub answers again");
      }
      if (!r.ok) {
        refused ||= r.error !== "stopped";
        // Said by the hub once this host's lease had run out unconfirmed: the task went on without it.
        passedOn = r.error !== "stopped" && (unconfirmed || now() >= deadline);
        end(r.error === "stopped" ? "stopped" : "lost", r.message);
        return;
      }
      confirmed(); // A late reply can arrive before the old deadline's timer runs.
      deadline = sentAt + leaseMs;
      if (now() < deadline && unconfirmed) {
        unconfirmed = false;
        log("lease confirmed again");
        sharingAgain = retryShare?.();
        wakeNow();
      }
      watchDeadline();
    } catch (e) {
      if (over || finished || away) return;
      away = true;
      log(
        `the hub cannot be reached (${String(e).slice(0, 120)}): the work goes on here, and nothing leaves this host once the lease can no longer be confirmed`,
      );
    } finally {
      renewing = false;
    }
  }, s.renewEveryMs ?? RENEW_EVERY_MS);

  let work: Work | undefined,
    progress: Progress | undefined,
    before: Task | undefined,
    usage: ReturnType<typeof meter> | undefined;
  // What an earlier run of this task left here when it was cut off at work, when nobody else has had it since: this run
  // goes on in that folder, and in that session where it can. Otherwise the task begins from what is on the remote, as
  // on any host.
  const inPlace = !paused && record.goesOn(was, task, s.host, epoch) ? was : null;
  // The session the lead works in, as soon as a turn says it.
  let sessionId: string | undefined =
    paused?.session ?? (inPlace?.harness === s.driver.name ? inPlace.session : undefined);
  let branchChecked = true,
    /** Ends the sending of the branch as it grows, and gives the send that is under way, if one is. */
    stopSharing: (() => Promise<void> | undefined) | undefined;
  const tally = new Map<string, Tally>();
  const usageEvery = s.usageEveryMs ?? USAGE_EVERY_MS;
  let reportedUsage: UsageReport["reported"] = null;
  const totals = (): UsageReport | null =>
    tally.size || reportedUsage
      ? { run: epoch, counted: [...tally.values()].map((t) => ({ ...t })), reported: reportedUsage }
      : null;
  /** What was used, and what the harness has counted for its session up to there, are one change. */
  const saveTally = (counted = kept.now.counted) => {
    const usage = totals() ?? undefined;
    if (JSON.stringify([usage, counted]) !== JSON.stringify([kept.now.usage, kept.now.counted]))
      kept.note({ usage, counted, ...(usage && { unsaid: true }) });
  };
  /** Only what is written down is said to the hub: it goes by the last report, and a host that stops says that one. */
  const written = (): UsageReport | null => {
    if (tally.size || reportedUsage) saveTally();
    return kept.now.usage?.run === epoch ? kept.now.usage : null;
  };
  const report = async (text: string) => {
    const result = await s.hub.call("post", { ...held, kind: "usage", text });
    if (result.ok && JSON.stringify(kept.now.usage) === text) kept.note({ unsaid: undefined });
    return result;
  };
  const wait = (ms?: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiting.delete(done);
        resolve();
      };
      const timer = ms === undefined ? undefined : setTimeout(done, ms);
      waiting.add(done);
    });
  /**
   * Say something to the hub that the task cannot go on without. A line that breaks is no answer: it is said again
   * until there is one, or the task is no longer this run's. The hub may have heard it the first time, and says
   * then that it is so already.
   */
  const insist = async <T>(what: string, say: () => Promise<Result<T>>): Promise<Result<T>> => {
    for (let n = 0; ; n++)
      try {
        const r = await say();
        // A person may stop the task at any moment, and the hub says so to whatever it is asked next.
        if (!r.ok && r.error === "stopped") end("stopped", r.message);
        return r;
      } catch (e) {
        // A host that is going away does not wait for a hub that is away. The task is as it is written down.
        if (hooks.leaving !== undefined) over = { how: "lost", why: hooks.leaving };
        if (!n) log(`the hub did not answer to ${what}, and is told again: ${String(e).slice(0, 160)}`);
        if (over?.how !== "lost") await wait(Math.min(AGAIN_MS, s.renewEveryMs ?? AGAIN_MS));
        if (over?.how === "lost") return { ok: false, error: "stale_epoch", message: over.why };
      }
  };
  /** The finished work this task changes. Says why when the hub does not give it. */
  const changes = async (id: string) => {
    const r = await insist("what the finished work was", () =>
      s.hub.call<"get_task", { task: Task }>("get_task", { task_id: id }),
    );
    if (r.ok) before = r.task;
    return r.ok ? null : r.message;
  };
  const finish = async (
    state: "completed" | "failed" | "canceled",
    said: string,
    details?: () => string | Promise<string>,
  ): Promise<Outcome> => {
    const settle = async () => {
      while (!confirmed() && !over) await wait();
      if (sharingAgain) await sharingAgain;
    };
    await settle();
    let checked = over?.how === "lost" ? "" : ((await details?.()) ?? "");
    usage?.stop();
    await running?.closeProxy();
    await usage?.now(); // A final try while the hub still accepts reports for this lease.
    while (!over && !confirmed()) {
      await settle();
      if (!over) checked = (await details?.()) ?? "";
    }
    if (over?.how === "lost") return { task: taskId, ended: "lost", detail: over.why };
    let result = "";
    /** A person may stop the task as late as between two tries of saying how it ended. */
    const ending = () => {
      const stopped = over?.how === "stopped" && state !== "canceled";
      if (stopped) state = "canceled";
      if (stopped || !result) {
        // A long report loses its end, and never what the host adds to it.
        const [text, added] = [stopped ? `Stopped: ${over!.why}` : said, checked].map((x) => masked(x)) as [
          string,
          string,
        ];
        result = text.slice(0, Math.max(0, MOST_RESULT - added.length)) + added;
      }
    };
    ending();
    // The lead's own report can be truncated or mistaken. Only the host knows what it pushed.
    const { checkpoint } = task;
    const heads = branchChecked && progress?.heads;
    const helpers: NonNullable<Task["checkpoint"]>["helpers"] = [];
    let location: NonNullable<Task["checkpoint"]>["location"];
    if (checkpoint && work && heads) {
      for (const [branch, sha] of Object.entries(heads)) {
        const copy = work.shared[branch] === sha ? "remote" : "host";
        if (branch === work.branch) location = copy;
        else if (sha !== checkpoint.commit) helpers.push({ branch, location: copy });
      }
    }
    let tries = 0;
    const r = await insist("the result", () => {
      tries++;
      ending();
      return s.hub.call("complete", {
        ...held,
        state,
        result: result.slice(0, MOST_RESULT),
        ...(location && { handoff_branch: location }),
        ...(helpers.length && { handoff_helpers: helpers }),
      });
    });
    // "It has ended" to a second try: the first was heard.
    if (!r.ok && !(tries > 1 && r.error === "wrong_state")) {
      log(`could not report the result: ${r.message}`);
      // The task goes on, here or elsewhere, from what is written down and on the remote.
      end("lost", r.message);
      return { task: taskId, ended: "lost", detail: r.message };
    }
    // What it had not read is for nobody now.
    kept.note({ stands: kept.now.stands === "gone" ? "gone" : "over", wait: undefined, mail: [] });
    if (!r.ok) {
      // It may also have ended some other way meanwhile, and never have had this result.
      const now = await insist("how it ended", () =>
        s.hub.call<"get_task", { task: Task }>("get_task", { task_id: taskId }),
      );
      if (now.ok && now.task.state !== state && isTerminal(now.task.state)) {
        log(`had ended before its result was taken: ${now.task.state}`);
        return { task: taskId, ended: now.task.state as Outcome["ended"], detail: now.task.result ?? "" };
      }
    }
    return { task: taskId, ended: state, detail: result.slice(0, 300) };
  };

  // The harness's own id for the lead's session is said to the hub as soon as a turn gives it, and again when
  // a new session is begun: the task then says where it is being worked on, not only this machine's folder.
  // A hub that gives a task's `session` keeps one; a hub before that is not told, and would refuse the post.
  const sayWhere = (id: string) => {
    sessionId = id;
    kept.note({ session: id });
    if (!("session" in task) || over || finished) return;
    const on = running?.account?.name;
    const text = JSON.stringify({ harness: s.driver.name, id, ...(on && { account: on }) });
    s.hub.call("post", { ...held, kind: "session", text }).then(
      (r) => r.ok || log(`could not tell the hub which session the lead works in: ${r.message}`),
      (e) => log(`could not tell the hub which session the lead works in: ${String(e).slice(0, 160)}`),
    );
  };
  hooks.info = () => {
    const session = running?.lead.session ?? sessionId,
      account = running ? running.account : paused?.account;
    return {
      harness: s.driver.name,
      ...(session && { session }),
      ...(account && { account }),
      ...(work && { dir: work.dir }),
    };
  };

  try {
    if (paused) {
      // Taken up again: the folder is as it was left, and nothing is fetched or made.
      work = paused.work;
      if (gone) {
        // Whoever has the task now works from what reached the remote. What did not is kept, as for any lost run.
        branchChecked = false;
        try {
          progress = await collect(work);
          branchChecked = true;
        } catch (e) {
          log(`could not check the branch: ${String((e as Error).message)}`);
        }
        return { task: taskId, ended: "lost", detail: gone };
      }
      if (!existsSync(work.dir)) {
        const at = work.root;
        work = undefined;
        return await finish(
          "failed",
          `This task waited on \`${s.host}\`, and the folder its work was kept in (${at}) is no longer there.`,
        );
      }
    } else {
      // Report an earlier run before preparing a new checkout, which replaces the old folder.
      while (kept.now.unsaid) {
        try {
          const result = await report(JSON.stringify(kept.now.usage));
          if (!result.ok) throw new Error(result.message);
          break;
        } catch (e) {
          log(`could not report previous usage: ${String(e).slice(0, 160)}`);
          if (!over) await wait(usageEvery);
          if (over) {
            if (over.how === "lost") return { task: taskId, ended: "lost", detail: over.why };
            return await finish("canceled", `Stopped: ${over.why}`);
          }
        }
      }
      try {
        if (task.follows && !inPlace) {
          const why = await changes(task.follows[0]!);
          if (over) throw new Error((over as { why: string }).why);
          if (why) throw new Error(`the hub does not give the work to be changed: ${why}`);
        }
        // Going on where it was cut off: the folder is as it was left, committed or not, and nothing is
        // fetched or made.
        if (inPlace) log(`goes on in the folder it was at work in when it was cut off (${inPlace.work.root})`);
        else kept.must({ stands: "copying" });
        // A hub before 0.7.0 says nothing of what a task starts from: it starts from the project's default branch.
        work =
          prepared ??
          (inPlace
            ? inPlace.work
            : await prepare(
                s.project,
                taskId,
                root,
                (task.from ?? []).map(branchOf),
                undefined,
                (why) => log(`making its copy of ${s.project.name} did not get through (${why}): trying once more`),
                task.checkpoint,
                before && {
                  branches: task.follows!.map(branchOf),
                  here: !!before.result?.includes(`, ${ON_THIS_HOST}.`),
                  folder: join(s.tasksDir, task.follows![0]!),
                },
              ));
        // A push of the run before may arrive yet, and is this host's own.
        if (!inPlace && was.work?.sent) work.sent = was.work.sent;
        // Written before the lead begins, so that no lead ever works in a folder nothing is known of.
        kept.must({
          stands: "work",
          epoch,
          harness: s.driver.name,
          session: sessionId,
          work,
          unknown: undefined,
          wait: undefined,
          usage: undefined,
          ...(inPlace ? { base: inPlace.counted } : { account: undefined, counted: undefined, base: undefined }),
        });
      } catch (e) {
        if (over?.how === "lost") return { task: taskId, ended: "lost", detail: over.why };
        // What there is of a first copy is nobody's work, and may go when it can.
        if (!was.work && !kept.now.unknown) kept.note({ stands: "gone" });
        if (over) return await finish("canceled", `Stopped: ${(over as { why: string }).why}`);
        return await finish(
          "failed",
          `This host could not make a copy of ${s.project.name} to work in: ${String((e as Error).message)}`,
        );
      }
    }
    // What it had committed in this folder is known before anything can fail, so that no folder goes with it unseen.
    if (paused || inPlace) {
      branchChecked = false;
      unlock(work);
      try {
        progress = await collect(work);
        branchChecked = true;
      } catch (e) {
        log(`could not check the branch: ${String((e as Error).message)}`);
      }
    }
    const ready = await setUpLead(
      s,
      work,
      task,
      held,
      // The session it was cut off in is continued by the harness that began it, and by no other.
      { from: sessionId, say: sayWhere },
      (e) => {
        const k = `${e.secret} ${e.host} ${e.model}`,
          t = tally.get(k) ?? {
            secret: e.secret,
            host: e.host,
            model: e.model,
            input: 0,
            cached: 0,
            written: 0,
            output: 0,
            calls: 0,
          };
        t.input += e.input;
        t.cached += e.cached;
        t.written += e.written;
        t.output += e.output;
        t.calls++;
        tally.set(k, t);
        saveTally(); // kept as it grows, so a host that dies has still counted
      },
      confirmed,
      insist,
      log,
    );
    if ("why" in ready) {
      if (over?.how === "lost") return { task: taskId, ended: "lost", detail: over.why };
      if (over) return await finish("canceled", `Stopped: ${over.why}`);
      return await finish("failed", ready.why);
    }
    running = ready;
    // And only on the account it was begun on: a harness keeps a session in the folder of the account.
    const sameAccount =
      !!inPlace?.account === !!ready.account && (inPlace?.account?.dir ?? null) === (ready.account?.dir ?? null);
    if (inPlace && !sameAccount) ready.lead.forget();
    sessionId = ready.lead.session;
    // On the disk before the first turn: a session is found again only on the account it was begun on.
    kept.must({
      harness: s.driver.name,
      session: sessionId,
      account: ready.account,
      ...(!sessionId && { counted: undefined, base: undefined }),
    });

    // The branch goes to the remote as it grows, so the work outlives this machine.
    let sharing: Promise<void> | undefined,
      shareSkipped = false;
    const sendBranch = () =>
      (sharing ??= (async () => {
        if (over?.how === "lost") return;
        branchChecked = false;
        shareSkipped = false;
        // Asked only when there is something to send: a look that found nothing new says nothing of the remote.
        let sent = false;
        try {
          progress = await share(
            work!,
            () => {
              if (over?.how === "lost") return false;
              if (confirmed()) return (sent = true);
              shareSkipped = true;
              return false;
            },
            () => kept.must({ work: work! }),
          );
          branchChecked = true;
          remember(join(s.tasksDir, "shared"), s.project, work!);
          kept.note({ work: work! }); // with what of it is on the remote now
          if (sent) {
            s.pushed?.(null);
            sayPush(null);
          }
          return;
        } catch (e) {
          // What git said, without the name of the call: the same words the host's own try of a push gives,
          // so one refusal is one line in the log and on the page whichever of the two met it.
          const why = String((e as Error).message).replace(/^git push: /, "");
          if (kept.broken) return; // Nothing is wrong with the remote, and this run has ended.
          log(`could not push the branch: ${why}`);
          s.pushed?.(why);
          sayPush(why);
        }
        try {
          progress = await collect(work!);
          branchChecked = true;
        } catch (e) {
          log(`could not check the branch: ${String((e as Error).message)}`);
        }
      })().finally(() => {
        sharing = undefined;
      }));
    const keep = async () => {
      if (sharing) await sharing;
      await sendBranch();
    };
    // When the lease is confirmed again: what was held back is sent now. One that is on its way at that
    // moment may not have come to its push yet, and so not yet be known as held back: it is waited for and
    // the branch is sent again, or a run that had finished would report without it.
    retryShare = () => (shareSkipped || sharing ? keep() : undefined);
    // A lead opening a pull request waits for its last commit to reach the remote.
    const noMore = repeat(sendBranch, s.shareEveryMs ?? 20_000);
    stopSharing = () => (noMore(), sharing);

    const where = () => {
      if (!progress || !branchChecked) return "";
      const n = progress.ahead,
        // The commits counted are the task's own: what the branches it started from hold is not among them.
        since =
          task.checkpoint?.commit.slice(0, 7) ??
          (work!.from.length
            ? `${listed([...new Set(work!.from)].map((b) => `\`${b}\``))}, which it started from`
            : `\`${work!.base}\``);
      // The count is for the main branch. A helper can have committed even when it is zero.
      const main = work!.branch;
      if (
        !n &&
        task.checkpoint &&
        Object.entries(progress.heads).some(([b, sha]) => b !== main && sha !== task.checkpoint!.commit)
      )
        return "\n\nA helper committed work on a separate branch.";
      const pushed = task.checkpoint ? work!.shared[main] === progress.heads[main] : shared(work!, progress);
      const kept = `on the branch \`${main}\`, ${pushed ? "on the remote" : ON_THIS_HOST}`;
      // A change that was taken up again may have been on the finished work's branch already.
      if (!n && work!.along && work!.resumed) return `\n\nThe work is ${kept}.`;
      // Where only this host has the finished work, that is still so.
      if (!n && work!.from.length && !pushed) return `\n\nNothing was committed. The work it started from is ${kept}.`;
      return n
        ? `\n\nBranch \`${work!.branch}\`: ${n} commit${n === 1 ? "" : "s"} ahead of ${since}${pushed ? ", on the remote" : `, ${ON_THIS_HOST}`}.`
        : "\n\nNothing was committed.";
    };
    /** As `where`, for work that is done: the pull request of finished work it changed gets the commits first. */
    const landed = async () => {
      let along = "";
      // Not for work that a person has stopped meanwhile.
      if (task.follows && branchChecked && !over)
        try {
          const { at, moved, left, refused } = await bringAlong(work!),
            names = (list: string[]) => listed(list.map((b) => `\`${b}\``));
          for (const id of task.follows)
            if (moved.includes(branchOf(id))) rememberMoved(join(s.tasksDir, "shared"), s.project, id, at);
          if (moved.length && progress?.ahead) along = `\nThese commits are on ${names(moved)} too.`;
          if (left.length)
            along += `\nLeft as it was, because it holds commits that \`${work!.branch}\` does not: ${names(left)}.`;
          if (refused.length)
            along += `\nThe remote did not let this host add these commits to ${names(refused)}. They are on \`${work!.branch}\`.`;
        } catch (e) {
          log(`could not bring the finished work's branches along: ${String((e as Error).message)}`);
          along = `\nThis host could not see whether these commits are on the branch of the work they change. They are on \`${work!.branch}\`.`;
        }
      return where() + along;
    };
    // Usage is reported as totals for this run of the task, so the latest report replaces the one before.
    // `counted` is what the proxy read from model replies that rode on a lent key; `reported` is the harness's own figure.
    // It is said at the end of each turn, and at an interval while a turn goes on: what the proxy has counted grows
    // as the lead works, and a pool at its budget stops the task on the report that reaches it.
    const reported = { input: 0, cached: 0, written: 0, output: 0, costUsd: 0 };
    if (paused?.usage?.run === epoch) {
      // Reports are totals for the run, and the run is the same one: it counts on from where it began to wait.
      for (const c of paused.usage.counted) tally.set(`${c.secret} ${c.host} ${c.model}`, { ...c });
      reportedUsage = paused.usage.reported;
      if (reportedUsage) {
        for (const k of ["input", "cached", "written", "output"] as const) reported[k] = reportedUsage[k];
        reported.costUsd = reportedUsage.costUsd ?? 0;
      }
    }
    usage = meter(report, written, usageEvery, log);
    // A harness whose figures are totals for the session says, in a session this run goes on in, what the run
    // before had used too: that was reported by that run, and is taken off.
    const { base } = kept.now;
    const used = async (t: Finished) => {
      const b = base && t.session === base.session ? base : undefined;
      if (t.usage)
        for (const k of ["input", "cached", "written", "output"] as const)
          reported[k] = s.driver.reports.running ? Math.max(0, t.usage[k] - (b?.[k] ?? 0)) : reported[k] + t.usage[k];
      if (t.costUsd !== undefined)
        reported.costUsd = s.driver.reports.running
          ? Math.max(0, t.costUsd - (b?.costUsd ?? 0))
          : reported.costUsd + t.costUsd;
      const counted =
        s.driver.reports.running && t.usage && t.session && t.status !== "interrupted"
          ? { session: t.session, ...t.usage, ...(t.costUsd !== undefined && { costUsd: t.costUsd }) }
          : undefined;
      if (t.usage) {
        reportedUsage = { harness: s.driver.name, ...reported, ...(!s.driver.reports.cost && { costUsd: null }) };
        saveTally(counted);
      }
      await usage!.now();
    };
    // ---- the turns ----
    const copy = work;
    /** The ask, with what a lead that picks the task up needs to know of what was done before. */
    const ask = requested(task.ask, task.createdBy, s.guest && !task.checkpoint);
    /** What to do first. Finished work that is to be changed: with what it was asked and what it said when it ended. */
    const first = async () => {
      if (!task.follows) return ask;
      if (!before) await changes(task.follows[0]!);
      return changePrompt(ask, {
        task: task.follows[0]!,
        base: copy.base,
        started: copy.from.length > 0,
        log: copy.from.length ? await unmerged(copy) : [],
        open: copy.along ?? [],
        ...(before && { ask: before.ask, result: before.result }),
      });
    };
    const picked = async () => {
      const history = await s.hub.call<"get_task", { events: TaskEvent[] }>("get_task", { task_id: taskId });
      const decisions = history.ok
        ? history.events.filter((e) => e.type === "post" && e.data.kind === "decision").map((e) => String(e.data.text))
        : [];
      return firstPrompt(await first(), { decisions, log: (await collect(copy)).log });
    };
    // A run taken up again has no first prompt: its next turn is what it waited for.
    const prompt = paused
      ? ""
      : inPlace
        ? "The host this task runs on stopped, or lost its hold on the task, while you were at work on it, and has it again now. You are in the same session and the same folder, and what you changed is here as you left it, committed or not. A command that was running then did not finish. Carry on from where you were, and finish as before."
        : briefed(claimed.resume || work.resumed ? await picked() : firstPrompt(await first()), claimed.briefing);

    const turns = await runTurns(s, work, prompt, {
      lead: ready.lead,
      held,
      inbox,
      clear: ready.clear,
      keep,
      used,
      stopped: () => !!over,
      wait,
      wake: wakeNow,
      where,
      landed,
      finish,
      insist,
      ...(paused && { waited: paused.wait }),
      ...(inPlace && { cut: true }),
      park(w) {
        kept.must({ stands: "wait", session: ready.lead.session, wait: { task, ...w } });
      },
      going() {
        const { mail, wait: w } = kept.now,
          later = new Set(inbox.map((x) => x.id));
        given = mail.filter((x) => !later.has(x.id)).map((x) => x.id);
        if (!w) return;
        // The question goes with the wait, and a run after this one may have to be told what was answered.
        const { question } = w,
          bears = (x: InboxItem) => given.includes(x.id) && (x.kind === "answer" || x.body.finishHandoff);
        kept.must({
          stands: "work",
          wait: undefined,
          ...(question && { mail: mail.map((x) => (bears(x) ? { ...x, body: { ...x.body, question } } : x)) }),
        });
      },
      turned() {
        const dealt = given;
        given = [];
        if (dealt.length) kept.must({ mail: kept.now.mail.filter((x) => !dealt.includes(x.id)) });
      },
      afresh: async (next, before) =>
        before.cut
          ? `${await picked()}\n\nYou were at work on this task in this folder when the host it runs on stopped or lost its hold on the task, and the session you worked in could not be continued, so this is a new one. What you had changed is here as you left it, committed or not: look at it first (git status, git log), then carry on, and finish as before.`
          : `${await picked()}\n\nThe session you were working in could not be continued, so this is a new one. Before it ended you had said:\n${quote(before.summary.slice(0, 4000) || "(nothing)")}${before.question ? `\n\nAnd you had asked a person:\n${quote(before.question)}` : ""}\n\n${next}`,
    });
    stopSharing();
    if (turns.outcome) return turns.outcome;
    const { last } = turns;

    // ---- stopped, or lost ----
    if (sharing) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        sharing,
        new Promise<void>((r) => {
          timer = setTimeout(r, STOP_GRACE_MS / 2);
        }),
      ]);
      clearTimeout(timer);
    }
    await ready.clear();
    if (over!.how === "lost") {
      // Nothing is pushed for a task this host no longer holds. What it committed is looked at once more, so the
      // folder is kept if any of it reached nowhere else.
      branchChecked = false;
      try {
        progress = await collect(work);
        branchChecked = true;
      } catch (e) {
        log(`could not check the branch: ${String((e as Error).message)}`);
      }
      return { task: taskId, ended: "lost", detail: over!.why };
    }
    await keep();
    await usage?.now(); // what the turn that was cut short had used
    return await finish(
      "canceled",
      `Stopped: ${over!.why}${last?.text ? `\n\nThe lead's last message:\n${last.text.slice(0, 2000)}` : ""}`,
      where,
    );
  } catch (e) {
    // Something of this host's own went wrong (a setting it cannot use, a program it could not start). The task
    // ends saying what, rather than going quiet and being offered to this host again and again.
    log(`could not run: ${String(e)}`);
    return await finish(
      "failed",
      `This host could not run the task: ${String((e as Error)?.message ?? e).slice(0, 1500)}`,
    );
  } finally {
    finished = true;
    clearInterval(renew);
    clearTimeout(leaseTimer);
    clearTimeout(interruptTimer);
    usage?.stop();
    delete hooks.wake;
    delete hooks.abandon;
    const underWay = stopSharing?.();
    await running?.end();
    await running?.closeProxy();
    // A run that is ended because this host is going away, or because the hub says the task is no longer held by
    // this run, ends with no result, and the task is still open. So all is left exactly as it is, the folder
    // and what is written down: a wait is taken up again, and work goes on in this folder and this session if the
    // task comes back to this host. It is cleared up when the task has ended (`clearLeft`).
    if (over?.how === "lost" && kept.now.stands !== "over") {
      if (kept.now.stands === "wait" && !refused) log("its wait is kept here, to be taken up again");
      else {
        // Nothing is waited for by an epoch the hub gave to another.
        if (kept.now.stands === "wait") kept.note({ stands: "work", wait: undefined });
        if (work)
          log(
            passedOn
              ? `the hub gave this task to someone else while it could not be reached: its work is kept in ${work.root}`
              : `its work is kept in ${work.root}, to go on in if the task comes back to this host`,
          );
      }
      // A push may still be under way, and is not waited for: it can take minutes, and this host may be going. What it
      // has sent is written down. The next run has the record now, and this one changes it no more.
      kept.close();
    } else {
      // The branch is sent every so often, and a send may have begun in the run's last moment, after its
      // result was reported. Until that send ends nothing is known of the branch: so it is waited for.
      await underWay;
      // The record goes last. With no work and a folder here, a copy could not be made: the one before that was put
      // back is for the next clearing up to look at.
      const dealt = work
        ? await cleanWork(
            s.project,
            work,
            progress,
            branchChecked,
            () => over?.how !== "lost" && confirmed(),
            log,
            kept,
          )
        : kept.now.stands === "gone"
          ? !discard(root)
          : !existsSync(root);
      if (dealt) settled(kept, log);
    }
  }
}

/** The task is done with here and its folder dealt with: its record goes too, or waits for the hub to take what it used. */
function settled(kept: Kept, log: Settings["log"]): void {
  try {
    if (!kept.now.unsaid) return kept.end();
    const { usage, epoch } = kept.now;
    const { v: _v, task: _task, ...all } = kept.now;
    kept.must({
      ...(Object.fromEntries(Object.keys(all).map((k) => [k, undefined])) as record.Change),
      stands: "over",
      epoch,
      usage,
      unsaid: true,
      mail: [],
    });
    log("what it used is kept until the hub has taken it");
  } catch (e) {
    // It says that the task is over, so the next clearing up tries again.
    log(`could not take away what was written down of it: ${String(e).slice(0, 160)}`);
  }
}

/**
 * Clear up what is here of tasks that no run here will go on with: those that have ended since they were cut off
 * here, here or on another host, and those whose clearing up was cut off itself. Each is dealt with as the end of a
 * run deals with its own, so a folder that holds commits that reached nowhere else is kept. One whose task is still
 * open is never touched: the task may come back.
 */
export async function clearLeft(
  tasksDir: string,
  o: {
    /** Null: the hub could not say, and nothing is done. "unknown": the hub has no such task, or will not show it. */
    ended(task: string): Promise<boolean | null | "unknown">;
    /** Is it running here, held for room, or waiting to be taken up again? */
    here(task: string): boolean;
    /**
     * Say to the hub what a run here used (its usage report, as it was kept), with that run's epoch. True
     * when the hub took it; false when it would not; it throws when the hub could not be asked. Asked of
     * every task here with a report the hub has not taken, also one that is still open.
     */
    said?(task: string, run: number, text: string): Promise<boolean>;
    log: Settings["log"];
  },
  now = Date.now(),
): Promise<string[]> {
  const cleared: string[] = [];
  emptyOld(tasksDir);
  for (const { task } of record.all(tasksDir)) {
    const log = (text: string) => o.log(`${task} ${text}`);
    /** Its record now. The task may have come back here, and ended again, while the hub was asked. */
    const again = () => (o.here(task) ? null : record.open(tasksDir, task, o.log));
    try {
      let kept = again();
      if (!kept) continue;
      // What a run here had used, when it could not be said then (the hub was out of reach, or would not take it
      // from a host the task had left): said now, whether or not the task has ended, so that it is counted.
      if (o.said && kept.now.unsaid) {
        const { usage } = kept.now,
          text = JSON.stringify(usage),
          took = await o.said(task, usage!.run, text);
        kept = again();
        if (!kept || JSON.stringify(kept.now.usage) !== text) continue;
        if (took) kept.must({ unsaid: undefined });
      }
      const done = kept.now.stands === "over" || kept.now.stands === "gone",
        ended = done || (await o.ended(task).catch(() => null));
      kept = again();
      if (!ended || !kept) continue;
      const { work, stands, unknown } = kept.now,
        root = join(tasksDir, task);
      // A hub forgets a task that ended long ago, and says the same of one it will not show this machine. A folder
      // is not taken away for that: it may hold work nobody else has.
      if (ended === "unknown" && (work || unknown || !record.old(tasksDir, task, now))) continue;
      if (stands === "gone") {
        if (discard(root)) continue; // Still held: tried again at the next look.
        log("the folder it was at work in is gone");
        cleared.push(task);
      } else putBack(root);
      if (work && existsSync(root)) {
        unlock(work);
        await arrived(work); // when the remote cannot be asked it throws, and all stays for the next look
        let progress: Progress | undefined;
        try {
          progress = await collect(work);
        } catch (e) {
          log(`could not check the branch: ${String((e as Error).message)}`);
        }
        kept = again();
        if (!kept) continue;
        if (!(await cleanWork(null, work, progress, !!progress, () => false, log, kept))) continue;
        if (!existsSync(root)) {
          log("has ended, so the folder it was at work in here is gone");
          cleared.push(task);
        }
      } else if (unknown) log(`a folder nothing is known of is kept in ${root}`);
      // A copy that no lead had begun in: a lead begins only once `work` is written down. Any other folder here is
      // one that was kept for its commits, and stays.
      else if (stands === "copying" && discard(root)) continue;
      // The hub will not take what it used, and a month is long enough to ask.
      if (kept.now.unsaid && stands === "over" && record.old(tasksDir, task, now)) kept.must({ unsaid: undefined });
      if (!kept.now.unsaid || stands !== "over") settled(kept, log);
    } catch (e) {
      // Looked at again the next time; the others are dealt with all the same.
      log(`could not be cleared up yet: ${String(e).slice(0, 160)}`);
    }
  }
  return cleared;
}

/**
 * Deal with a finished task's folder: it goes, or is kept for the commits in it. False when it may go and could not yet,
 * or that could not be written down: the task's record stays then, and the next clearing up goes by it.
 */
async function cleanWork(
  project: Project | null,
  work: Work,
  progress: Progress | undefined,
  checked: boolean,
  mayHandBack: () => boolean,
  log: Settings["log"],
  rec: Kept,
): Promise<boolean> {
  // A task that committed nothing may still hold the only copy of the work it started from.
  const alone = work.from.length > 0 && !!progress && !shared(work, progress);
  // Give the person's own checkout the branch when there is work on it.
  const handed =
    checked &&
    (!!progress?.ahead || alone) &&
    !!project &&
    mayHandBack() &&
    (await handBack(project, work).catch(() => false));
  // What the task's package managers downloaded goes with the task, whatever becomes of its commits.
  try {
    remove(join(work.root, CACHE));
  } catch (e) {
    log(`could not remove the task's package cache: ${String((e as Error).message).slice(0, 160)}`);
  }
  // Handback carries only the task's own branch. A worker's branch needs a remote copy of its own.
  const localWorkers =
    progress && Object.entries(progress.heads).some(([b, sha]) => b !== work.branch && work.shared[b] !== sha);
  // Moved work is named where it is taken back, whether it went on, went back or stood still. Its checkpoint may be
  // gone from the branch it was on since, so nothing but a copy on the remote stands in for this one.
  const kept = !!work.moved || !!progress?.ahead || alone;
  if (!checked) {
    log(`work that could not be checked is kept in ${work.root}`);
    return true;
  }
  if (localWorkers || (kept && !handed && !shared(work, progress))) {
    log(`commits that reached neither the remote nor the checkout are kept in ${work.root}`);
    return true;
  }
  // The task has its result either way, and this is no part of it.
  try {
    // That it may go is written down first: a part of it does not say so any more.
    rec.must({ stands: "gone" });
  } catch (e) {
    log(`its folder could not be removed yet: ${String(e).slice(0, 160)}`);
    return false;
  }
  const held = discard(work.root);
  if (held)
    log(
      `its folder cannot be removed yet, some program is still in it (${held.slice(0, 160)}): the host tries again at its next clearing up`,
    );
  return !held;
}

/** A secret's host that is GitHub's API: github.com's, or that of a GitHub Enterprise Cloud tenant (`api.<name>.ghe.com`). */
export const forgeApi = (host: string): boolean => /^api\.(?:github\.com|[a-z0-9-]+\.ghe\.com)$/i.test(host);

const shared = (w: Work, p: Progress | undefined) =>
  !!p && Object.entries(p.heads).every(([b, sha]) => w.shared[b] === sha);

/** The longest result a host gives a task. */
const MOST_RESULT = 11_000;

/** In a task's folder: where its package managers keep what they download, from its first turn to its last. */
const CACHE = "cache";

type Held = { agent: string; task_id: string; epoch: number };

interface TaskLead {
  lead: Lead;
  clear(): Promise<void>;
  end(): Promise<void>;
  closeProxy(): Promise<void>;
  restrictProxy(): void;
  /** The owner's account the lead runs on. Left out: it runs on a key lent to the task. */
  account?: NonNullable<Settings["account"]>;
}

async function setUpLead(
  s: Settings,
  work: Work,
  task: Task,
  held: Held,
  /** `from`: the session a run that waited goes on in. `say`: told the session's id when a turn gives one. */
  session: { from?: string | undefined; say(id: string): void },
  count: (e: Extract<ProxyEvent, { type: "usage" }>) => void,
  confirmed: () => boolean,
  insist: Turns["insist"],
  log: Settings["log"],
): Promise<TaskLead | { why: string }> {
  const taskId = work.task,
    leadDir = join(work.root, "lead"),
    cacheDir = join(work.root, CACHE);
  mkdirSync(leadDir, { recursive: true });
  const mine = forProject(s.secretsDir, s.project.name);
  const remoteHost = hostOf(s.project.remote)?.toLowerCase() ?? "";
  // GitHub takes ssh on port 443 under a second name.
  const apiHost = `api.${remoteHost === "ssh.github.com" ? "github.com" : remoteHost}`;
  // A secret for the project's own API reaches a task only for pull requests, whatever else it was kept for:
  // keeping one here for the project is what lets a sandboxed lead open one. A key for GitHub's API is held
  // to that whatever the remote looks like: a remote may name GitHub by an ssh alias of the owner's, which
  // says nothing of where the project is, and a limit must not hang on recognising it.
  // A lead outside the sandbox is the owner's own work with the owner's own environment: nothing is lent, nothing
  // swapped, and it opens a pull request with whatever sign-in the owner has for the project's forge.
  const lent = s.sandbox
    ? lend(mine.map((x) => (x.host === apiHost || forgeApi(x.host) ? { ...x, only: x.only ?? PRESETS.pr! } : x)))
    : { env: {}, creds: [] };
  // Where the host found beforehand that a pull request cannot be opened from here, the lead is told to open
  // none and why, instead of finding out by trying: its branch would not reach the remote (and a lead waits
  // for it there before opening one), or the owner has no sign-in here for the project's forge.
  const unpushable = s.cannotPush?.() ?? null,
    noPr = unpushable
      ? `this host cannot put your branch on the project's remote now (git said: ${plain(unpushable).slice(0, 200)})`
      : s.sandbox
        ? null
        : (s.noPullRequest?.() ?? null),
    canPr = !noPr && (!s.sandbox || lent.creds.some((c) => c.host === apiHost));
  // A key lent for the harness's own service means the lead runs on that key, in a home folder of its own:
  // the owner's sign-in and the owner's other sessions are not within its reach. A guest's task runs no other way.
  const key = lent.creds.find((c) => c.name === s.driver.key?.secret && c.host === s.driver.key?.host);
  if (s.guest && !key)
    return {
      why: `\`${s.host}\` runs other people's work only on a key lent for ${s.driver.name}, and has none for ${s.project.name}.`,
    };
  const home = key ? join(leadDir, "home") : (s.env.HOME ?? s.env.USERPROFILE ?? "");
  if (key) mkdirSync(home, { recursive: true, mode: 0o700 });
  // On the owner's sign-in the task runs on one of the owner's accounts of this harness. Another than the
  // default is a folder named to the harness in its own variable; the default is found with that unset.
  const account = key ? undefined : s.account,
    dir = (s.driver.home && account?.dir) || null;
  if (dir) log(`runs on ${s.driver.name}'s ${account!.name} account`);
  const token = await insist("its lead's access", () =>
    s.hub.call<"task_token", { token: string }>("task_token", { ...held, lead: s.lead }),
  );
  if (!token.ok) return { why: `This host could not get the lead its own access to the task: ${token.message}` };
  const setup: Setup = {
    cwd: work.dir,
    dir: leadDir,
    instructions: instructions({
      task: taskId,
      project: s.project.name,
      branch: work.branch,
      base: work.base,
      from: work.from,
      ...(work.along && { along: work.along }),
      ...(task.checkpoint && { checkpoint: task.checkpoint.commit }),
      ...(task.handoff && { underHandoff: !task.checkpoint }),
      confined: !!s.sandbox,
      pullRequests: canPr,
      ...(noPr && { noPullRequest: noPr }),
    }),
    hub: { url: s.hubUrl, tokenEnv: "HYPHA_TASK_TOKEN" },
    ...(s.browser && { browser: true }),
    ...(s.effort && s.driver.models?.effort && { effort: s.effort }),
    ...(s.model && { model: s.model }),
  };
  const env: Record<string, string> = {
    ...s.env,
    ...lent.env,
    ...s.driver.prepare(setup),
    ...(key && { [s.driver.key!.env]: key.placeholder, HOME: home }),
    ...(dir && { [s.driver.home!.variable]: dir }),
    HYPHA_TASK_ID: taskId,
    HYPHA_TASK_TOKEN: `${s.workspace}.${token.token}`,
    TRACEPARENT: traceparent(task.traceparent),
    // Which task this session works on, by the name no other hub has for it. An older hub gives none.
    ...(task.uid && {
      BAGGAGE: [s.env.BAGGAGE, `hypha.task=${encodeURIComponent(task.uid)}`].filter(Boolean).join(","),
    }),
  };

  // The lead's own tools are at the hub, so a task can always reach that.
  const at = new URL(s.hubUrl),
    hubAt = `${at.hostname}:${at.port || (at.protocol === "https:" ? 443 : 80)}`;
  let proxy: Proxy | undefined,
    inside: Running | undefined,
    bare: Subprocess | undefined,
    clearing: Promise<void> | undefined;
  const closeProxy = async () => {
    const running = proxy;
    proxy = undefined;
    await running?.stop().catch(() => {});
  };
  try {
    if (s.sandbox) {
      proxy = await startProxy({
        // On a key the harness needs only the key's own host, which every lent secret opens; its sign-in pages stay shut.
        allow: [...(key ? [] : s.driver.reach), ...s.reach, hubAt],
        creds: lent.creds,
        store: s.secretsDir,
        project: s.project.name,
        lease: { confirmed, allow: [...(key ? [key.host] : s.driver.reach), hubAt] },
        on(e) {
          if (e.type === "denied") log(`refused a connection to ${e.host}:${e.port}`);
          if (e.type === "refused") log(`refused ${e.secret} for ${e.method} ${e.path}`);
          if (e.type === "error") log(`proxy: ${e.host}: ${e.text}`);
          if (e.type === "usage") count(e);
        },
      });
      // The owner's own settings folders are closed to a sandboxed task, and tools stop on a file they may not
      // read. So git and the like are pointed at settings of the task's own, which start empty.
      writeFileSync(join(leadDir, "gitconfig"), "");
      Object.assign(env, { GIT_CONFIG_GLOBAL: join(leadDir, "gitconfig"), XDG_CONFIG_HOME: join(leadDir, "config") });
      // And what package managers download is kept in the task's folder, not under a home it may not write.
      mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      Object.assign(env, caches(cacheDir));
      // The lead trusts this machine's authority only when a secret is lent: nothing else is opened on the way.
      if (lent.creds.length) Object.assign(env, trust(s.secretsDir, leadDir));
    }
    // On the owner's sign-in a task reads all of the harness's folders and writes only its own part of them
    // where the harness can be held so (Claude Code on macOS only; Linux, Windows and Codex write all of them, as before) and a trial on
    // this machine found a session kept where the harness's rule says (fit.ts). On a key the home folder is
    // the task's own already.
    let narrow =
      !key && s.sandbox && s.narrow?.(dir) ? (s.driver.narrow?.(home, work.dir, dir ?? undefined) ?? null) : null;
    const own = () => (key ? { read: [], write: [home] } : (narrow ?? s.driver.folders(home, dir ?? undefined)));
    const start = async (command: string[]): Promise<Subprocess<"ignore" | "pipe", "pipe", "pipe">> => {
      if (!s.sandbox) {
        // By its full path: on Windows a bare name could be a script of that name, which a shell would run (see tree.ts).
        const first = program(command[0]!, env.PATH);
        if (!first) throw new Error(`${command[0]} is not a program this host can start.`);
        // Through the tether, which holds the lead to this host: a host that is killed takes its leads with
        // it (tether.ts). The pipe is the hold, and nothing is written to it. Started in the task's own
        // folder, not the project's copy, so that nothing of the project is read by what stands between.
        return (bare = Bun.spawn([...TETHER, work.dir, "--", ...first, ...command.slice(1)], {
          cwd: leadDir,
          env,
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        }));
      }
      inside = await s.sandbox.start({
        work: work.dir,
        read: [leadDir, ...own().read, ...s.read],
        write: [...own().write, cacheDir, ...s.write],
        ...(narrow && { files: narrow.files }),
        proxyPort: proxy!.port,
        sockets: s.sockets,
        env,
        command,
        tmpAs: s.driver.tmpEnv,
      });
      return inside.process;
    };
    /** When a turn's command has ended, nothing it started is left running. */
    const clear = () =>
      (clearing ??= (async () => {
        bare = undefined;
        const n = inside ? await inside.end() : 0;
        inside = undefined;
        if (n) log(`ended ${n} left running inside the task`);
      })().finally(() => {
        clearing = undefined;
      }));

    const on = {
      session: session.say,
      line: (l: string) => appendFileSync(join(s.tasksDir, `${taskId}.lead.jsonl`), l + "\n"),
      // The rule for where a session is kept held in the trial and not for this task: its next turn begins
      // a session again with all of the harness's folders, and so does every later task, rather than fail.
      kept(session: string) {
        if (!narrow || existsSync(join(narrow.sessions, `${session}.jsonl`))) return true;
        log(
          `the lead's session was not kept where ${s.driver.name} was expected to keep it, so its next turn begins again`,
        );
        s.widen?.(`a task's session was not kept in ${narrow.sessions.replace(`${home}/`, "~/")}`, dir);
        narrow = null;
        return false;
      },
      step: (st: Step) => {
        if (st.kind === "tools") log(`the lead's Hypha tools did not connect: ${st.missing.join(", ")}`);
        if (st.kind === "said") log(st.text);
      },
    };
    const theLead = startLead(s.driver, setup, start, on, session.from);
    return {
      lead: theLead,
      ...(account && { account }),
      clear,
      closeProxy,
      restrictProxy: () => proxy?.restrict(),
      async end() {
        if (bare) endTethered(bare);
        await clear().catch(() => {});
      },
    };
  } catch (e) {
    await closeProxy();
    throw e;
  }
}

/** What a lead had said when it began to wait: a session begun anew is told it. */
interface Before {
  question?: string;
  summary: string;
  /** It had said nothing: it was cut off at work, and its changes are in the folder. */
  cut?: true;
}
/** How a wait ended: with the lead's next prompt, with the task's end, or (null) with the run stopped. */
type Waited = { prompt: string; after?: Before } | { outcome: Outcome } | null;

interface Turns {
  lead: Lead;
  held: Held;
  inbox: InboxItem[];
  clear(): Promise<void>;
  keep(): Promise<void>;
  used(turn: Finished): Promise<void>;
  stopped(): boolean;
  /** Resolves after `ms`, or sooner when something arrives, the run is stopped, or `wake` is called. Left out: no limit. */
  wait(ms?: number): Promise<void>;
  wake(): void;
  where(): string;
  /** The same for work that is completed, once its commits are wherever they belong. */
  landed(): Promise<string>;
  insist<T>(what: string, say: () => Promise<Result<T>>): Promise<Result<T>>;
  finish(state: "completed" | "failed", text: string, details?: () => string | Promise<string>): Promise<Outcome>;
  /** The run begins to wait: what it waits for is written down, before its place is given up. */
  park(w: Omit<Wait, "task">): void;
  /** It goes on: the wait is over, and what was written down of it goes. */
  going(): void;
  /** A turn has ended well: what it was given is dealt with. */
  turned(): void;
  /** All a new session needs to go on with `prompt`, when the session that waited cannot be continued. */
  afresh(prompt: string, before: Before): Promise<string>;
  /** The wait this run is taken up in, by a host that stopped while it waited. */
  waited?: Omit<Wait, "task">;
  /** This run goes on where one before it was cut off at work: its first turn continues that session, if it is still there. */
  cut?: boolean;
}

async function runTurns(
  s: Settings,
  work: Work,
  prompt: string,
  t: Turns,
): Promise<{ outcome?: Outcome; last?: Finished }> {
  const { lead, held, inbox, clear, keep, used, stopped, wait, wake, where, landed, finish, insist } = t;
  const next = (kinds: InboxItem["kind"][]) => {
    const i = inbox.findIndex(
      (x) =>
        kinds.includes(x.kind) || (kinds.includes("answer") && x.kind === "message" && x.body.finishHandoff === true),
    );
    return i < 0 ? undefined : inbox.splice(i, 1)[0];
  };
  /** The next thing of these kinds to arrive. Nothing when the run is stopped first, or `ms` pass: left out, it waits as long as it takes. */
  const waitFor = async (kinds: InboxItem["kind"][], ms?: number) => {
    const until = ms === undefined ? Infinity : Date.now() + ms;
    for (;;) {
      const item = next(kinds);
      if (item || stopped() || Date.now() >= until) return item;
      await wait(Math.min(5_000, until - Date.now()));
    }
  };

  // A run that waits for a person or for other tasks has given up its place among the host's running tasks
  // (`place.leave`). It takes one again before its lead's next turn; a stop does not wait for that.
  const back = async () => {
    let placed = false;
    void s.place.take().then(() => {
      placed = true;
      wake();
    });
    while (!placed && !stopped()) await wait();
  };
  /** `question`: the one still open that it bears on, as it was written down for a run that was cut off since. */
  const note = (m: InboxItem, question = m.body.question) => {
    const asked = m.body.question ? `You had asked:\n${quote(String(m.body.question))}\n` : "";
    if (m.kind === "answer")
      return `${asked}The answer to your question, from ${m.body.name ?? String(m.body.by).replace(/^person:/, "a person, ")}:\n${quote(String(m.body.text))}`;
    if (!m.body.finishHandoff) return messageWords(m);
    return `${asked}Your own person (verified by Slack) asks you to finish:\n${quote(String(m.body.text))}${question ? "\nYour question is still unanswered. This request gives no approval. Finish with what you can do without that answer." : ""}`;
  };
  /** The tasks opened under this one, as the hub has them now. Null from a hub that does not say (before 0.7.0). */
  const opened = async (): Promise<ThreadTask[] | null> => {
    const r = await insist("how its tasks stand", () =>
      s.hub.call<"get_task", { thread?: ThreadTask[] }>("get_task", { task_id: held.task_id }),
    );
    if (!r.ok) throw new Error(r.message);
    return r.thread ? r.thread.filter((x) => x.parentId === held.task_id) : null;
  };
  /** The tasks the lead has been told the end of. */
  const told = new Set<string>(t.waited?.told ?? []);
  const nudged = new Set<"blocked" | "missing" | "waiting">();

  /**
   * Wait for a person's answer to a question that has been asked. There is no limit to it: the person may
   * answer in half a minute or next week, and the task goes on then. A handoff's owner can also ask the lead to finish with the question still open.
   */
  const forAnswer = async (b: Before): Promise<Waited> => {
    t.park({ for: "answer", ...(b.question && { question: b.question }), summary: b.summary, told: [...told] });
    // Nothing runs here until a person answers, so the place is another task's meanwhile.
    s.place.leave();
    const answer = await waitFor(["answer"]);
    if (stopped() || !answer) return null;
    await back();
    if (answer.kind === "message")
      return {
        prompt: note(answer, true),
        after: b,
      };
    return {
      prompt: `${note(answer)}\n\nContinue.`,
      after: b,
    };
  };

  /**
   * The lead has opened tasks and waits for them. How each ends is sent to this run (a `result`), and the
   * hub is asked how they all stand: when the lead says it waits, on each result, and now and then.
   * `text`: what the task ends saying when there turns out to be nothing to wait for.
   */
  const forTasks = async (b: Before, text: string): Promise<Waited> => {
    while (next(["result"]));
    let mine: ThreadTask[] | null;
    try {
      mine = await opened();
    } catch (e) {
      return {
        outcome: await finish(
          "failed",
          `The lead waits for tasks it opened, and this host could not see how they stand: ${String((e as Error).message)}\n\n${b.summary}`,
          where,
        ),
      };
    }
    const open = () => (mine ?? []).filter((x) => !isTerminal(x.state)),
      news = () => (mine ?? []).filter((x) => isTerminal(x.state) && !told.has(x.id));
    if (!mine || (!open().length && !news().length)) {
      // Nothing this host can wait for. Said once; a lead that waits again all the same has lost its way.
      if (nudged.has("waiting"))
        return {
          outcome: await finish(
            "failed",
            `${text}\n\n${mine ? "The lead said it was waiting for tasks it opened, and none of them is open." : "The lead said it was waiting for tasks it opened. This hub does not tell a host how they stand: it has to be Hypha 0.7.0 or later for that."}`,
            where,
          ),
        };
      nudged.add("waiting");
      return {
        prompt: mine
          ? `No task opened under ${held.task_id} is still open, so there is nothing to wait for. Go on with the work, and finish as before.`
          : `This hub does not tell this host when the tasks you opened end. Wait for each yourself: call the wait_task tool of the hypha server with its task id, and again until it answers done. Then go on with the work, and finish as before.`,
      };
    }
    const arrived: string[] = [];
    let after: Before | undefined;
    if (!news().length) {
      t.park({ for: "tasks", summary: b.summary, told: [...told] });
      after = b;
      s.place.leave();
      while (open().length && !news().length && !arrived.length) {
        const item = await waitFor(["result", "message"], s.lookEveryMs ?? LOOK_EVERY_MS);
        if (stopped()) break;
        // A result is only the sign to look: the hub says how every one of them stands now.
        for (let m = item; m; m = next(["result", "message"])) if (m.kind === "message") arrived.push(note(m));
        mine = (await opened().catch(() => null)) ?? mine;
      }
      if (stopped()) return null;
      await back();
    }
    const ended = news(),
      still = open();
    for (const x of ended) told.add(x.id);
    return {
      prompt: [
        arrived.length ? `While you waited, this arrived for you:\n${arrived.join("\n")}` : "",
        ended.length
          ? `Of the tasks you opened, these have ended:\n${ended.map((x) => `- ${x.id} ${x.state}:\n${quote((x.result ?? "it gave no result").slice(0, 500))}`).join("\n")}\nThe get_task tool gives a task's whole result.`
          : "",
        still.length
          ? `Still open: ${still.map((x) => `${x.id} (${x.waiting ? `waits for ${x.after.join(", ")}` : x.state})`).join(", ")}. Do what this calls for now. If you still wait for them, end with "VERDICT: waiting" again.`
          : "None is still open. Go on with the work, and finish as before.",
      ]
        .filter(Boolean)
        .join("\n\n"),
      ...(after && { after }),
    };
  };

  let last: Finished | undefined;
  // A run taken up again by a host that had stopped begins in the wait it was left in.
  const before = t.waited && { ...(t.waited.question && { question: t.waited.question }), summary: t.waited.summary };
  // What had arrived before the first turn is in it: a lead that goes on, or begins, knows it before it acts.
  let first = "";
  if (!before) {
    const early = [];
    for (let m; (m = next(["message", "answer"]));) early.push(note(m));
    if (early.length)
      first = `\n\nBefore this turn, this arrived for you:\n${early.join("\n")}\n\nTake it into account.`;
  }
  let pending: Waited | undefined =
    before && !stopped()
      ? await (t.waited!.for === "answer" ? forAnswer(before) : forTasks(before, before.summary))
      : undefined;
  // What it waited for may have come while the host was stopped: there was no wait left to make, and the
  // session it is told in may be gone all the same, as after any stop.
  if (before && pending && "prompt" in pending) pending.after ??= before;
  /** What the lead had said before the wait that has just ended, until its next turn has begun. */
  let after: Before | undefined = t.cut ? { summary: "", cut: true } : undefined;
  for (;;) {
    if (pending !== undefined) {
      if (pending === null) break;
      if ("outcome" in pending) return { outcome: pending.outcome };
      prompt = pending.prompt;
      after = pending.after;
      pending = undefined;
    }
    if (stopped()) break;
    // A session is kept by its harness on this machine, and a task may have waited for weeks: by then it may
    // be gone. The turn then begins a new session, told the ask, what was done and what the old one had said.
    let whole = false;
    if (after && !lead.continues()) {
      prompt = await t.afresh(prompt, after);
      whole = true;
    }
    t.going();
    last = await lead.turn(prompt + first);
    // And one that is there but will not be continued ends the turn at once with nothing said: tried once more, anew.
    if (after && !whole && last.status === "error" && !last.text && !stopped()) {
      s.log(
        `${held.task_id} the lead's session could not be continued (${(last.error ?? "no reason given").slice(0, 160)}), so it begins a new one`,
      );
      await clear();
      lead.forget();
      last = await lead.turn((await t.afresh(prompt, after)) + first);
    }
    first = "";
    after = undefined;
    await clear();
    await keep();
    await used(last);
    if (stopped()) break;
    if (last.status === "error")
      return {
        outcome: await finish(
          "failed",
          `The lead (${s.driver.name}) stopped with an error: ${last.error ?? "no reason given"}${last.text ? `\n\nIts last message:\n${last.text}` : ""}`,
          where,
        ),
      };
    t.turned();

    const said = read(last.text);
    // Anything sent to the lead while it worked is its next turn, whatever it concluded.
    const notes = [];
    // A request to finish leaves the question open. Its answer may arrive during that turn.
    for (let m; (m = next(["message", "answer"]));) notes.push(note(m));
    if (notes.length) {
      prompt = `While you were working, this arrived for you:\n${notes.join("\n")}\n\nTake it into account, then finish as before.`;
      continue;
    }

    if (said.verdict === "blocked" && said.question) {
      let tries = 0;
      const { question, choices } = said;
      /** The last question the hub has of this task. The first try may have been heard, and even answered, by the second. */
      const lastAsked = async () => {
        const r = await s.hub.call<"get_task", { events?: TaskEvent[] }>("get_task", { task_id: held.task_id });
        if (!r.ok) throw new Error(r.message); // Not known, so not asked again yet.
        return r.events?.filter((e) => e.type === "asked").at(-1)?.id ?? 0;
      };
      let had = 0;
      const asked = await insist("the question", async (): Promise<Result<unknown>> => {
        const last = await lastAsked();
        if (!tries) had = last;
        else if (last > had) return { ok: true };
        tries++;
        // A hub from before choices would refuse them. There the question names them in words.
        if (choices && !(await s.hub.takes?.("ask_human", "choices")))
          return await s.hub.call("ask_human", { ...held, question: `${question}\n${choices.join(" / ")}` });
        return await s.hub.call("ask_human", { ...held, question, ...(choices && { choices }) });
      });
      if (stopped()) break;
      // "Already waiting for an answer" to a second try is the first one, heard.
      if (!asked.ok && !(tries > 1 && asked.error === "wrong_state"))
        return {
          outcome: await finish(
            "failed",
            `The lead needed an answer and the question could not be asked: ${asked.message}\n\n${said.summary}`,
            where,
          ),
        };
      pending = await forAnswer({ question: said.question, summary: said.summary });
      continue;
    }
    if (said.verdict === "waiting") {
      pending = await forTasks({ summary: said.summary }, said.summary || last.text);
      continue;
    }
    if (!said.verdict || said.verdict === "blocked") {
      const blocked = said.verdict === "blocked";
      const missing = blocked ? "blocked" : "missing";
      if (nudged.has(missing)) {
        const why = blocked
          ? "The lead said it was blocked but did not ask a question."
          : "The lead did not say whether it had finished.";
        return { outcome: await finish("failed", `${said.summary || last.text}\n\n${why}`, where) };
      }
      nudged.add(missing);
      prompt = blocked
        ? 'Your last message said you were blocked but did not ask a question. End with "VERDICT: blocked" and a line starting "QUESTION: " that asks for the decision you need.'
        : 'Your last message did not end with a verdict. If the work is finished, give the short summary and end with "VERDICT: done" or "VERDICT: partial". If you need a decision from a person, end with "VERDICT: blocked" and a line starting "QUESTION: ".';
      continue;
    }

    // What the lead says, and beside it what this host could see for itself.
    // The pull request's address is said once, by the host, which knows whether it is open.
    const summary = said.pullRequest
      ? said.summary.replace(/^\s*\**PR:\**\s*https?:\/\/\S+\s*$/gim, "").trim() || "Done."
      : said.summary || last.text;
    return {
      outcome: await finish("completed", summary, async () => {
        let checked = await landed();
        if (said.pullRequest)
          checked += `\nPull request: ${said.pullRequest}${(await pullRequest(work)) ? "" : " (this host could not confirm that it is open from the branch as it is now)"}`;
        if (said.verdict === "partial") checked += "\nThe lead says part of the ask is not done.";
        return checked;
      }),
    };
  }
  return last ? { last } : {};
}
