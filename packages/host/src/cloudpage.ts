// The cloud machine on the host's own page: what the page is told, and what it may have done. The work is cloud.ts's,
// the same as the command's. It runs in the host and not in the page, so it goes on when the page is closed.
//
// `now` is what this computer knows by itself: it asks neither Cloudflare nor the machine, however often the page looks.
// What does ask is done only when the person is on this part of the page or presses something there.
import {
  begin,
  changeSignIns,
  cloudFile,
  goOn,
  isSize,
  logOf,
  needsSignIns,
  parts,
  readRecord,
  remove,
  resize,
  setLead,
  setProjects,
  SIZES,
  startPreparing,
  stateOf,
  STEPS,
  Stopped,
  turnOff,
  working,
  world,
  wrongs,
  type CloudRecord,
  type SignIns,
  type Step,
  type Tell,
  type World,
} from "./cloud";
import { accounts, all, installWrangler, needs, nodeFor, wranglerAt, wranglerDir } from "./cloudflare";

/** What this part of the page needs of the computer, so that a test can stand in for it. */
export interface Tools {
  world(tell: Tell, signal?: AbortSignal): World & { close(): void };
  /** Cloudflare's tool when it is not here yet: which, and where it would be kept. Null when it is. Throws when it cannot be. */
  missing(): Promise<{ version: string; folder: string } | null>;
  install(): Promise<void>;
  recordFile: string;
}
export const tools = (): Tools => ({
  world,
  async missing() {
    const info = await needs(),
      node = await nodeFor(info);
    if ("why" in node) throw new Stopped(node.why);
    return wranglerAt(info.wrangler) ? null : { version: info.wrangler, folder: wranglerDir(info.wrangler) };
  },
  install: async () => void (await installWrangler((await needs()).wrangler)),
  recordFile: cloudFile(),
});

type What = "install" | "login" | "setup" | "prepare" | "projects" | "signin" | "lead" | "size" | "remove";

/** Work under way, as the page shows it. A sign-in the person gave is never part of it. */
interface Job {
  what: What;
  /** Of a set-up: the step it is at, the parts of the preparing so far, and what to type in Slack. */
  step?: Step;
  parts: string[];
  type?: { say: string; until?: number };
  /** Cloudflare's or ChatGPT's sign-in page, for when the browser did not open by itself, and a code it may ask for. */
  link?: string;
  code?: string;
  stopping: boolean;
}

export interface Desk {
  /** What is known without asking anybody. */
  now(): object;
  /** Do what the page asks. The answer comes at once for work that takes long: `now` says how that goes. */
  act(body: Record<string, any>): Promise<object>;
  busy(): boolean;
}

export function desk(t: Tools): Desk {
  let job: (Job & { stop: AbortController }) | null = null;
  // How the last work ended, until the next begins.
  let ended: { id: string; what: What; ok: boolean; message: string; said: string } | null = null;

  /** What is asked and answered at once. */
  async function asked<T>(ask: (w: World, r: CloudRecord) => Promise<T>): Promise<T> {
    const r = readRecord(t.recordFile);
    if (!r) throw new Stopped("No cloud host is set up from this computer.");
    const w = t.world(() => {});
    try {
      return await ask(w, r);
    } finally {
      w.close();
    }
  }

  /** Begin work that takes long. Its end is written down, and what went wrong with it. */
  function run(what: What, work: (w: World, mine: Job) => Promise<string>): object {
    if (job) throw new Stopped("The last thing you asked for is not done yet.");
    const mine: Job & { stop: AbortController } = { what, parts: [], stopping: false, stop: new AbortController() };
    const w = t.world((now) => {
      if ("step" in now) ((mine.step = now.step), delete mine.type);
      else if ("part" in now) mine.parts.push(now.part);
      else if ("open" in now) {
        delete mine.link;
        delete mine.code;
        if (now.open) Object.assign(mine, { link: now.open, ...(now.code && { code: now.code }) });
      } else mine.type = { say: now.type, ...(now.until && { until: now.until }) };
    }, mine.stop.signal);
    job = mine;
    ended = null;
    const end = (ok: boolean, message: string, said = "") => {
      w.close();
      job = null;
      ended = { id: crypto.randomUUID(), what, ok, message, said };
    };
    void work(w, mine).then(
      (message) => end(true, message),
      (e: Error) => end(false, e.message, e instanceof Stopped ? e.said : ""),
    );
    return { ok: true };
  }

  async function login(w: World, mine: Job): Promise<string> {
    const out = await w.wrangler(["login"], {
      hear: (text) => {
        const link = /https:\/\/dash\.cloudflare\.com\/\S+/.exec(text)?.[0];
        if (link) mine.link = link;
      },
    });
    if (w.signal?.aborted) throw new Stopped("You stopped it.");
    // The link in what Wrangler said is of no use any more, and long.
    if (out.code !== 0)
      throw new Stopped("You are not signed in to Cloudflare yet. Try again.", all(out).replace(/https:\/\/\S+/g, "…"));
    return "Signed in to Cloudflare.";
  }

  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const names = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
  /** The sign-ins the page sent: Claude Code's and Codex's as typed or chosen, GitHub's as typed or the one of this computer. */
  async function signIns(w: World, b: Record<string, any>): Promise<SignIns> {
    const claude = text(b.claude),
      codex = text(b.codex);
    let github = text(b.github);
    if (b.gh === true) {
      github = (await w.gh()) ?? "";
      if (!github) throw new Stopped("gh has no sign-in on this computer any more. Paste a GitHub token.");
    }
    return { ...(claude && { claude }), ...(codex && { codex }), ...(github && { github }) };
  }

  async function act(b: Record<string, any>): Promise<object> {
    switch (b.do) {
      // What the form needs to know: is Cloudflare's tool here, is it signed in, which accounts, and does gh have a sign-in.
      case "open": {
        const missing = await t.missing();
        if (missing) return { ok: true, missing };
        const w = t.world(() => {});
        try {
          const [reach, gh] = await Promise.all([accounts(w), w.gh()]);
          return { ok: true, accounts: reach, gh: !!gh };
        } finally {
          w.close();
        }
      }
      case "install":
        return run("install", async () => (await t.install(), "Wrangler is installed."));
      case "login":
        return run("login", login);
      case "setup":
        return run("setup", async (w) => {
          const pending = readRecord(t.recordFile)?.pending;
          if (!pending && !isSize(b.size)) throw new Stopped("Choose one of the sizes.");
          const given = await signIns(w, b);
          const r = pending
            ? await goOn(w, given)
            : await begin(w, {
                account: text(b.account),
                machine: text(b.name),
                size: b.size,
                projects: names(b.projects),
                signIns: given,
              });
          return `${r.machine} is ready. It turns itself off in a few minutes, and on again when it is needed.`;
        });
      case "stop":
        // Only what can be taken up again: a change to a machine that is set up is let come to its end.
        // Of one, only the wait for its person to sign in.
        if (job && (["setup", "login"].includes(job.what) || job.link)) ((job.stopping = true), job.stop.abort());
        return { ok: true };
      case "look":
        return asked(async (w, r) => {
          const s = await stateOf(w, r);
          return { ok: true, state: s, wrongs: wrongs(s), parts: s.preparing ? await parts(w, r) : [] };
        });
      case "lead":
        return run("lead", async (w) => (await setLead(w, text(b.lead)), "Saved."));
      case "log":
        return asked(async (w, r) => ({ ok: true, log: await logOf(w, r) }));
      case "off":
        return asked(async (w, r) => (await turnOff(w, r), { ok: true }));
      case "prepare":
        return run("prepare", async (w) => {
          const r = readRecord(t.recordFile);
          if (!r) throw new Stopped("No cloud host is set up from this computer.");
          await startPreparing(w, r);
          return "";
        });
      case "projects":
        return run("projects", async (w) => {
          // What the page adds and takes off, and not the whole list: the command may have changed that meanwhile.
          const add = names(b.add),
            off = names(b.remove);
          const more = await setProjects(w, (now) => [...now.filter((n) => !off.includes(n)), ...add]);
          if (more) await startPreparing(w, readRecord(t.recordFile)!);
          return more
            ? "Saved. The new projects are there once it is prepared, which waits for the tasks at work."
            : "Saved.";
        });
      case "signin":
        return run("signin", async (w) => {
          const given = await signIns(w, b);
          if (!given.claude && !given.codex && !given.github) throw new Stopped("Nothing was given. Nothing was done.");
          await changeSignIns(w, given);
          return given.codex
            ? "Saved. Codex takes work there once the host is prepared."
            : "Saved. It is used from the host's next request on.";
        });
      case "size":
        return run("size", async (w) => {
          if (!isSize(b.size)) throw new Stopped("Choose one of the sizes.");
          await resize(w, b.size);
          return `It is ${b.size} from its next start.`;
        });
      case "remove":
        return run("remove", async (w) => {
          const r = await remove(w, text(b.name));
          return `${r.machine} is deleted. End its sign-in in Slack too: open Hypha's Home, then your hosts.`;
        });
      default:
        return { ok: false, message: "That is not something this page can do." };
    }
  }

  return {
    now() {
      const r = readRecord(t.recordFile),
        at = working(t.recordFile);
      let doing: Job | null = null;
      if (job) {
        const { stop: _, ...shown } = job;
        doing = shown;
      }
      return {
        // Its key stays here: the page has no use for it.
        machine: r && {
          machine: r.machine,
          name: r.name,
          url: r.url,
          account: r.account,
          size: r.size,
          claudeEnds: r.claudeEnds ?? null,
          behind: r.behind ?? null,
          pending: r.pending ? { ...r.pending, signIns: needsSignIns(r) } : null,
        },
        job: doing,
        // Someone is at it in a terminal.
        elsewhere: at !== null && at !== process.pid,
        ended,
        steps: STEPS,
        sizes: Object.entries(SIZES).map(([size, { is, hour }]) => ({ size, is, hour })),
      };
    },
    act: (body) =>
      act(body).catch((e: Error) => ({ ok: false, message: e.message, said: e instanceof Stopped ? e.said : "" })),
    busy: () => job !== null,
  };
}
