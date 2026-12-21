import { compatible, isStable, newer, type Release, type Target } from "../../../../deploy/hub/release";

const MINUTE = 60000;
const WINDOW = 30 * MINUTE;
const verificationFailure = "Hypha could not verify the latest hub release. Check the release files and signing key.";
const updated = (release: string) => "Hypha updated the hub to " + release + ".";
type Attempt = Target & { from: string; started: number; id: string; build?: string };
export type Installation = { direct?: boolean; release: string; build?: string | undefined; automatic: boolean };
export type Journal = {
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
  deploy?(release: Release, id: string, active: () => boolean): Promise<void>;
  healthy(): Promise<boolean>;
  notify(message: string): Promise<boolean>;
};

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
      const healthy = await io.healthy();
      j = store.read();
      if (j.attempt?.id !== pending.id) return;
      if (healthy) {
        delete j.attempt;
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
  if (live.direct) a.build = a.id;
  store.save({ ...j, attempt: a, message: "Waiting for Hypha " + a.release + "." });
  await store.wake(a.started + 2 * MINUTE);
  if (live.direct) {
    const active = () => store.read().attempt?.id === a.id && io.now() < a.started + WINDOW;
    try {
      await io.deploy!(m, a.id, active);
    } catch {
      const current = store.read();
      if (current.attempt?.id === a.id)
        store.save({
          ...current,
          message:
            "Checking whether Cloudflare applied Hypha " +
            a.release +
            ". If unchanged, check the Worker token and deployment history.",
        });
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
