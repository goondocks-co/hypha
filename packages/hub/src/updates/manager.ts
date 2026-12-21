import { DeploymentError, type Step } from "./direct";
import { compatible, isStable, newer, type Release, type Target } from "../../../../deploy/hub/release";

const MINUTE = 60000;
const WINDOW = 30 * MINUTE;
const verificationFailure = "Hypha could not verify the latest hub release. Check the release files and signing key.";
const updated = (release: string) => "Hypha updated the hub to " + release + ".";
type Attempt = Target & { from: string; started: number; id: string; build?: string };
export type Installation = { direct?: boolean; release: string; build?: string | undefined; automatic: boolean };
type Progress = {
  last?: Step;
  step: Step;
  code?: number | "expired" | "mismatch" | "unknown" | "refused" | "interrupted";
};
export type Journal = {
  progress?: Progress;
  serving?: string;
  newest?: string;
  attempt?: Attempt;
  held?: string;
  outcome?: string;
  message?: string;
  notified?: string;
};
export type Store = {
  read(): Journal;
  save(value: Journal): void;
  wake(at: number): Promise<void>;
};
export type Services = {
  now(): number;
  discover(): Promise<Release>;
  trigger(): Promise<string>;
  deploy?(release: Release, id: string, active: () => boolean, progress: (step: Step) => void): Promise<void>;
  healthy(): Promise<boolean>;
  notify(message: string): Promise<boolean>;
};

function refused(code: Progress["code"]) {
  return code === "refused" || (typeof code === "number" && code >= 400 && code < 500 && code !== 408);
}
function status(release: string, p: Progress) {
  const stopped = p.code !== undefined;
  const detail =
    "Hypha " +
    release +
    ". Last completed step: " +
    (p.last ?? "none") +
    ". " +
    (stopped ? "Stopped at " : "Current step: ") +
    p.step +
    (stopped ? " (" + p.code + ")" : "") +
    ". ";
  if (p.step === "health") return detail + "Check the serving release and hub health.";
  if (p.step === "switch") {
    return (
      detail +
      (refused(p.code)
        ? "Cloudflare refused the switch. Check Worker permissions and deployment history."
        : "The switch is unconfirmed. Check the serving release and Cloudflare deployments before retrying.")
    );
  }
  return detail + "No switch requested. Check Worker permissions, bindings and deployment history.";
}

function hold(j: Journal, release: string) {
  if (!j.held || newer(release, j.held)) j.held = release;
}

export function approved(j: Journal, live: Installation, build: string, now: number): Target | null {
  const a = j.attempt;
  if (
    live.direct ||
    !live.automatic ||
    !a ||
    !build ||
    a.build !== build ||
    a.from !== live.release ||
    now >= a.started + WINDOW
  )
    return null;
  return { release: a.release, sha256: a.sha256 };
}

// One record belongs to the installation. Never rely on the invocation issuing the POST surviving a deploy.
// A daily check and an alarm can overlap. Read again after I/O, and only finish the attempt we started.
export async function check(store: Store, live: Installation, io: Services, daily: boolean) {
  const finish = async (j: Journal, message: string) => {
    j.message = message;
    store.save(j);
    if (j.notified === message || !(await io.notify(message))) return;
    const current = store.read();
    if (current.message === message) store.save({ ...current, notified: message });
  };
  const report = (j: Journal, message: string) => finish({ ...j, outcome: message }, message);
  let j = store.read();
  if (!isStable(live.release)) return;
  const pending = j.attempt;
  if (pending) {
    if (live.release === pending.release && pending.build && live.build === pending.build) {
      // A matching running stamp settles a lost switch response before the health check starts.
      if (j.progress?.step === "switch") {
        j.progress = { last: "switch", step: "health" };
        store.save({ ...j, message: status(pending.release, j.progress) });
      }
      const healthy = await io.healthy();
      j = store.read();
      if (j.attempt?.id !== pending.id) return;
      if (healthy) {
        delete j.attempt;
        delete j.progress;
        j.serving = live.release;
        return report(j, updated(live.release));
      }
    }
    if (io.now() < pending.started + WINDOW && (live.release === pending.from || live.release === pending.release)) {
      await store.wake(io.now() + 2 * MINUTE);
      return;
    }
    delete j.attempt;
    hold(j, pending.release);
    j.serving = live.release;
    if (j.progress) {
      j.progress.code ??= j.progress.step === "health" ? "expired" : "interrupted";
      return report(j, status(pending.release, j.progress) + " Automatic retries for this release are paused.");
    }
    return report(
      j,
      "Hypha could not confirm the update to " +
        pending.release +
        ". Check Cloudflare deployments. Automatic retries for this release are paused.",
    );
  }
  if (j.serving && newer(j.serving, live.release)) {
    hold(j, j.serving);
    j.serving = live.release;
    return report(j, "The hub returned to " + live.release + ". Automatic updates through " + j.held + " are paused.");
  }
  if (j.serving !== live.release) delete j.outcome;
  j.serving = live.release;
  store.save(j);
  if (!daily) return;
  // A Slack outage must never cause a second deployment or silence the only failure report.
  if (j.outcome && j.notified !== j.outcome) {
    await finish(j, j.outcome);
    j = store.read();
    if (j.attempt || j.serving !== live.release) return;
  }
  let m: Release;
  try {
    m = await io.discover();
  } catch {
    const current = store.read();
    if (!current.attempt && current.serving === live.release) {
      if (current.outcome && current.notified !== current.outcome) return;
      delete current.outcome;
      await finish(current, verificationFailure);
    }
    return;
  }
  j = store.read();
  if (j.attempt || j.serving !== live.release || (j.newest && newer(j.newest, m.release))) return;
  j.newest = m.release;
  if (!newer(m.release, live.release)) {
    if (!j.outcome) {
      j.message = "The hub is up to date.";
      delete j.notified;
    }
    store.save(j);
    return;
  }
  if (j.held && !newer(m.release, j.held)) return;
  delete j.outcome;
  const available = "Hypha " + m.release + " is available. ";
  if (!compatible(m) || !m.rollbackFrom.includes(live.release))
    return finish(j, available + "Review the storage changes before updating the hub manually.");
  if (!live.automatic) return finish(j, available + "See the hub’s /setup page to enable automatic updates.");
  const a: Attempt = {
    from: live.release,
    release: m.release,
    sha256: m.sha256,
    started: io.now(),
    id: crypto.randomUUID(),
  };
  // A self-deploy can interrupt this invocation before the API responds. Persist the expected
  // stamp first. The alarm, even after an ambiguous response, decides what actually took traffic.
  delete j.progress;
  if (live.direct) {
    a.build = a.id;
    j.progress = { step: "preflight" };
  }
  store.save({
    ...j,
    attempt: a,
    message: j.progress ? status(a.release, j.progress) : "Waiting for Hypha " + a.release + ".",
  });
  await store.wake(a.started + 2 * MINUTE);
  if (live.direct) {
    const active = () => store.read().attempt?.id === a.id && io.now() < a.started + WINDOW;
    const progress = (step: Step) => {
      const current = store.read();
      if (current.attempt?.id !== a.id) throw new DeploymentError("expired");
      const last = current.progress?.step;
      if (!last || last === step) return;
      current.progress = { last, step };
      store.save({ ...current, message: status(a.release, current.progress) });
    };
    try {
      await io.deploy!(m, a.id, active, progress);
    } catch (error) {
      const current = store.read();
      if (current.attempt?.id !== a.id || !current.progress) return;
      const p = current.progress;
      const code = error instanceof DeploymentError ? error.code : "unknown";
      p.code = typeof code === "number" && (!Number.isInteger(code) || code < 100 || code > 599) ? "unknown" : code;
      const message = status(a.release, p);
      if (p.step === "health" || (p.step === "switch" && !refused(p.code))) {
        // Only the serving build stamp and health check can settle an ambiguous POST.
        store.save({ ...current, message });
        return;
      }
      delete current.attempt;
      hold(current, a.release);
      await report(current, message + " Automatic retries for this release are paused.");
    }
    return;
  }
  try {
    const build = await io.trigger();
    const current = store.read();
    if (current.attempt?.id === a.id) store.save({ ...current, attempt: { ...a, build } });
  } catch {
    const current = store.read();
    if (current.attempt?.id !== a.id) return;
    delete current.attempt;
    hold(current, a.release);
    await report(
      current,
      available + "Cloudflare did not confirm a new build. Check the Deploy Hook before retrying manually.",
    );
  }
}
