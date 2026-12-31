// A person's cloud machine: an ordinary Hypha host in a container of their own Cloudflare account, beside the hub
// and not part of it. The hub calls it when work waits and none of its person's other machines is on.
//
// The machine is disposable. It is prepared once, saved, and started from what was saved; what it needs to know is
// written again at every start. It holds no sign-in: it is given stand-ins, and the requests it makes to the places
// the real ones are for pass through this Worker, which puts them on. So none is on its disk or in what is saved.
//
// This file is deployed as it is by `hypha-host cloud` and imports nothing but what the platform has.
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

interface Env {
  MACHINE: DurableObjectNamespace<Machine>;
  /** The hub's address, the name this machine goes by, and Cloudflare's name for its size. */
  HUB: string;
  NAME: string;
  SIZE: string;
  /** What the command that set this up proves itself with. */
  KEY: string;
  /** One of the two: a subscription's long-lived token, or an API key. */
  CLAUDE_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  GITHUB_TOKEN?: string;
  /** The day the long-lived token ends, as 2027-01-27. */
  CLAUDE_ENDS?: string;
}

/** What Cloudflare's container of a Durable Object can do that its published types do not all have yet. */
interface Container {
  running: boolean;
  start(options: Record<string, unknown>): void;
  destroy(): Promise<void>;
  setInactivityTimeout(ms: number): Promise<void>;
  interceptOutboundHttps(host: string, to: unknown): Promise<void>;
  snapshotContainer(options: object): Promise<{ size: number }>;
  exec(
    command: string[],
    options: Record<string, unknown>,
  ): Promise<{ output(): Promise<{ exitCode: number; stdout: ArrayBuffer; stderr: ArrayBuffer }> }>;
}

interface Link {
  /** The machine's sign-in to the hub, and what the hub proves its calls with. */
  token: string;
  key: string;
}
interface Prepared {
  at: number;
  /** 0 when all went well; `failed` names the projects that could not be fetched. */
  code: number;
  failed: string[];
  log: string;
}

const CLAUDE = { token: "sk-ant-oat01-hypha-stand-in", key: "sk-ant-api03-hypha-stand-in" };
const HUB_STAND_IN = "hypha-stand-in";
const GITHUB = "gho_hyphastandin";
const CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
const HOME = "/home/hypha";
const MINUTE = 60_000;
/** Cloudflare's own limit, should this object not come round to stopping the machine. */
const LIVES = 15 * MINUTE;
/** With nothing at work for this long, the machine is saved and stopped. */
const IDLE = 3 * MINUTE;
const PREPARING = 45 * MINUTE;
const DAY = 24 * 60 * MINUTE;
/** Cloudflare throws a saved machine away 30 days after it was last started. */
const KEEPS = 25 * DAY;
/** How many days before a sign-in ends its person is told, and once more when it has. */
const WARN = [30, 7, 0];
/** How old the programs and projects on it may get before they are brought up to date, which is done when its work is over. */
const FRESH = DAY;

/** Puts the real sign-ins on what the machine sends, each for its own place only. */
export class SignIn extends WorkerEntrypoint<Env, { id: string }> {
  override async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url),
      headers = new Headers(req.headers),
      given = headers.get("authorization");
    if (url.hostname === "api.anthropic.com") {
      if (given === `Bearer ${CLAUDE.token}` && this.env.CLAUDE_TOKEN)
        headers.set("authorization", `Bearer ${this.env.CLAUDE_TOKEN}`);
      if (headers.get("x-api-key") === CLAUDE.key && this.env.ANTHROPIC_API_KEY)
        headers.set("x-api-key", this.env.ANTHROPIC_API_KEY);
    } else if (url.origin === new URL(this.env.HUB).origin) {
      // A task's own token goes through as it is: only the machine's is a stand-in.
      if (given?.endsWith(`.${HUB_STAND_IN}`)) {
        const machine = this.env.MACHINE.get(this.env.MACHINE.idFromString(this.ctx.props.id));
        headers.set("authorization", `Bearer ${await machine.hubToken()}`);
      }
    } else if (url.hostname === "github.com" || url.hostname === "api.github.com") {
      // git sends a name and a password, gh a token.
      const real = this.env.GITHUB_TOKEN;
      const git = given === `Basic ${btoa(`x-access-token:${GITHUB}`)}`;
      if (git || given?.toLowerCase() === `bearer ${GITHUB}` || given?.toLowerCase() === `token ${GITHUB}`) {
        // With no sign-in, what is public can still be read.
        if (!real) headers.delete("authorization");
        else headers.set("authorization", git ? `Basic ${btoa(`x-access-token:${real}`)}` : `Bearer ${real}`);
      }
    } else return new Response("Forbidden", { status: 403 });
    return fetch(new Request(url, { method: req.method, headers, body: req.body, redirect: "manual" }));
  }
}

/**
 * What makes a bare machine this person's, and brings it up to date later: the same script for both, so it does only
 * what is not done yet. Run as root. It brings what most projects need; the rest an agent installs when it finds it
 * missing, as it would on its person's own computer, and it stays: the machine is saved when its work is over.
 */
const PREPARE = String.raw`set -eo pipefail
export DEBIAN_FRONTEND=noninteractive
echo "== the machine"
tools="git curl ca-certificates unzip xz-utils bubblewrap procps sudo gh jq ripgrep build-essential python3-venv chromium"
dpkg -s $tools >/dev/null 2>&1 || { apt-get update -qq; apt-get install -y -qq $tools >/dev/null; }
id hypha >/dev/null 2>&1 || useradd -m -s /bin/bash hypha
echo "hypha ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/hypha; chmod 440 /etc/sudoers.d/hypha
npm install -g --silent --no-fund --no-audit @anthropic-ai/claude-code@latest bun@latest
as() { runuser -u hypha -- env -i HOME=/home/hypha USER=hypha LOGNAME=hypha LANG=C.UTF-8 SHELL=/bin/bash NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS" PATH=/home/hypha/.local/bin:/usr/local/bin:/usr/bin:/bin bash -c "$@"; }
# The installer and not "hypha-host update": that asks GitHub's API, which counts requests by address, and Cloudflare's are shared.
as 'curl -fsSL https://raw.githubusercontent.com/goondocks-co/hypha/main/install.sh | sh' > /dev/null
as 'hypha-host --version; claude --version'
: > /run/hypha-failed
while read -r project; do
  [ -n "$project" ] || continue
  echo "== $project"
  as 'set -e; d=~/Repos/$0; [ -d "$d/.git" ] || git clone -q "https://github.com/$0" "$d"; cd "$d"; git pull -q --ff-only' "$project" < /dev/null || echo "$project" >> /run/hypha-failed
done < /run/hypha-projects
echo "== ready"`;

/** What an agent there is told of the machine it is on, in the words Claude Code reads from its user's own notes. */
const ABOUT = `# This machine

A Linux machine in the cloud that is yours to set up. Finish work here from end to end, its checks included.

- Install what a project needs and this machine lacks: \`sudo apt-get install\` works, and so do the project's own
  tools. It stays for the next task. Keep to the versions the project names.
- A task works in a fresh copy of its project: install the project's packages there first.
- \`chromium\` is here for pages. There is no screen: run it with \`--headless=new --no-sandbox\`, and look at the
  pictures it takes.
- What needs macOS or Windows cannot be done here. Say so instead of leaving it out silently.
`;

export class Machine extends DurableObject<Env> {
  private starting?: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // An object that starts again finds its machine running without a limit of its own: it would be stopped at once.
    if (this.box?.running) void ctx.blockConcurrencyWhile(() => this.box.setInactivityTimeout(LIVES));
  }
  private get box(): Container {
    return (this.ctx as unknown as { container: Container }).container;
  }
  private kept<T>(name: string): Promise<T | undefined> {
    return this.ctx.storage.get<T>(name);
  }
  private keep(name: string, value: unknown): Promise<void> {
    return this.ctx.storage.put(name, value);
  }

  /** Run something there as root and hear how it went. */
  private async run(command: string): Promise<{ code: number; out: string }> {
    const p = await this.box.exec(["bash", "-lc", command], { env: { HOME: "/root", NODE_EXTRA_CA_CERTS: CA } });
    const o = await p.output();
    return { code: o.exitCode, out: new TextDecoder().decode(o.stdout).trim() };
  }
  private write(file: string, text: string): string {
    const bytes = String.fromCharCode(...new TextEncoder().encode(text));
    return `mkdir -p "$(dirname ${file})"; echo '${btoa(bytes)}' | base64 -d > ${file}`;
  }

  /** On, with its host running. Twice at once is one start. */
  start(): Promise<void> {
    return (this.starting ??= this.boot().finally(() => (this.starting = undefined)));
  }
  private async boot(): Promise<void> {
    const door = (this.ctx as unknown as { exports: { SignIn(o: object): unknown } }).exports.SignIn({
      props: { id: this.ctx.id.toString() },
    });
    for (const host of ["api.anthropic.com", "github.com", "api.github.com", new URL(this.env.HUB).hostname])
      await this.box.interceptOutboundHttps(host, door);
    if (!this.box.running) {
      // Whatever was being prepared went with the machine it was on.
      await this.ctx.storage.delete("preparing");
      const saved = await this.kept<object>("saved");
      this.box.start({
        ...(saved ? { containerSnapshot: saved } : { image: "cloudflare/debian-trixie" }),
        entrypoint: ["bash", "-c", "while :; do sleep 3600 & wait $!; done"],
        enableInternet: true,
        instance: this.env.SIZE,
      });
    }
    await this.box.setInactivityTimeout(LIVES);
    await this.keep("busy", Date.now());
    await this.ctx.storage.setAlarm(Date.now() + 5_000);
    // What passes through this Worker is signed with a certificate of the machine's own. Every program there must
    // trust it before anything is fetched.
    await this.run(`for i in $(seq 40); do [ -s ${CA} ] && break; sleep 0.25; done
command -v update-ca-certificates || { apt-get update -qq && apt-get install -y -qq ca-certificates; }
cp ${CA} /usr/local/share/ca-certificates/hypha-machine.crt && update-ca-certificates`);
    if (await this.kept("prepared")) await this.host();
    else await this.prepare();
  }

  /** Have the machine prepared: now when no task is at work there, else when the last one has ended. */
  async prepare(): Promise<void> {
    if (await this.kept("preparing")) return;
    if (await this.tasks()) await this.keep("due", true);
    else await this.prepareNow();
  }
  /**
   * It takes minutes, so it goes on there by itself and the alarm sees to its end. The machine is saved as it is
   * before anything on it changes: when this fails, that is what the next start begins from.
   */
  private async prepareNow(): Promise<void> {
    // First, so that a call from the hub does not start the host in between.
    await this.keep("preparing", Date.now());
    await this.ctx.storage.delete(["due", "trouble"]);
    try {
      await this.stopHost();
      if (await this.kept("prepared")) await this.save();
    } catch (e) {
      await this.ctx.storage.delete("preparing");
      await this.host();
      throw e;
    }
    const projects = (await this.kept<string[]>("projects")) ?? [];
    await this.run(`${this.files(await this.hubToken(), projects)}
${this.write("/run/hypha-projects", projects.join("\n") + "\n")}
${this.write("/run/hypha-prepare.sh", PREPARE)}
rm -f /run/hypha-prepared
(setsid sh -c 'bash /run/hypha-prepare.sh > /var/log/hypha-prepare.log 2>&1; echo $? > /run/hypha-prepared' < /dev/null > /dev/null 2>&1 &)`);
    await this.ctx.storage.setAlarm(Date.now() + 5_000);
  }

  /** What the machine's user finds in their home, written at every start. Nothing in it is a real sign-in. */
  private files(token: string | undefined, projects: string[]): string {
    const { HUB, NAME } = this.env;
    const claude = this.env.ANTHROPIC_API_KEY
      ? { ANTHROPIC_API_KEY: CLAUDE.key }
      : { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE.token };
    const files: Record<string, string> = {
      ".gitconfig": `[credential "https://github.com"]
	helper = "!f() { echo username=x-access-token; echo password=${GITHUB}; }; f"
[user]
	name = ${NAME}
	email = ${NAME}@users.noreply.github.com
`,
      ".config/gh/hosts.yml": `github.com:\n    oauth_token: ${GITHUB}\n    git_protocol: https\n`,
      ".claude/CLAUDE.md": ABOUT,
      // The host starts a task with a clean environment, so what Claude Code needs is in its own settings.
      ".claude/settings.json": JSON.stringify({ env: { ...claude, NODE_EXTRA_CA_CERTS: CA } }),
      ...(token && {
        ".config/hypha/url": HUB,
        ".config/hypha/token": `${token.split(".")[0]}.${HUB_STAND_IN}`,
        ".config/hypha/host.json": JSON.stringify({
          format: 1,
          hub: HUB,
          name: NAME,
          available: true,
          // Projects are kept by owner, and the host looks one folder down.
          folders: [...new Set(projects.map((name) => `${HOME}/Repos/${name.split("/")[0]}`))],
          // One that was taken off the list still has its folder there.
          projects,
          agent: { on: false, model: "" },
          autoUpdate: false,
        }),
      }),
    };
    const own = Object.entries(files).map(([file, text]) => this.write(`${HOME}/${file}`, text));
    return `id hypha >/dev/null 2>&1 || useradd -m -s /bin/bash hypha
${own.join("\n")}
chown -R hypha:hypha ${HOME}/.config ${HOME}/.claude ${HOME}/.gitconfig
chmod 700 ${HOME}/.config/hypha 2>/dev/null; chmod 600 ${HOME}/.config/hypha/* 2>/dev/null; true`;
  }

  private async host(): Promise<void> {
    const token = await this.hubToken();
    if (!token || (await this.kept("preparing"))) return;
    if ((await this.run("pgrep -x hypha-host")).code === 0) return;
    // Nothing runs on a machine that has just started, but one started from what was saved gives its programs the
    // same numbers each time. The number the last host left would be runuser's here, taken for a host by its words.
    await this.run(
      `${this.files(token, (await this.kept<string[]>("projects")) ?? [])}\nrm -f ${HOME}/.local/state/hypha/host.pid`,
    );
    // By runuser and not the option `user`, which leaves root's capabilities: the sandbox does not start with them.
    await this.box.exec(
      ["/usr/sbin/runuser", "-u", "hypha", "--", "sh", "-c", "exec hypha-host run >> /tmp/hypha-host.log 2>&1"],
      {
        cwd: HOME,
        stdout: "ignore",
        stderr: "ignore",
        env: {
          HOME,
          USER: "hypha",
          LOGNAME: "hypha",
          LANG: "C.UTF-8",
          SHELL: "/bin/bash",
          PATH: `${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin`,
          NODE_EXTRA_CA_CERTS: CA,
        },
      },
    );
  }
  private async stopHost(): Promise<void> {
    await this.run(
      "pkill -x -TERM hypha-host; for i in $(seq 40); do pgrep -x hypha-host >/dev/null || break; sleep 0.25; done",
    );
  }

  /**
   * The tasks that run there or wait for a place, as the host's own page shows them. A task that waits for a person is
   * neither: the host has written it down, and takes it up again when the answer brings the hub's call.
   */
  private async tasks(): Promise<number> {
    const { out } = await this.run(
      `curl -s -m 10 http://127.0.0.1:7878/api/state | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const x=JSON.parse(s);console.log(x.running.length+(x.waiting?.length??x.waiting??0))})'`,
    );
    return Number(out) || 0;
  }

  /** Looks at the machine while it is on. */
  override async alarm(): Promise<void> {
    if (!this.box.running) return this.asleep();
    const now = Date.now(),
      since = await this.kept<number>("preparing");
    if (since) {
      const end = await this.run("cat /run/hypha-prepared 2>/dev/null");
      if (!end.out && now - since < PREPARING) return this.ctx.storage.setAlarm(now + 5_000);
      await this.prepareEnded(end.out ? Number(end.out) : 124);
      return this.ctx.storage.setAlarm(Date.now() + 5_000);
    }
    if (await this.tasks()) await this.keep("busy", now);
    else if (await this.kept("due")) return this.prepareNow();
    const last = Math.max((await this.kept<number>("busy")) ?? now, (await this.kept<number>("wanted")) ?? 0);
    if (now - last < IDLE) return this.ctx.storage.setAlarm(now + 30_000);
    // Its work is over: the time to bring it up to date, so that nobody waits for that.
    if (now - ((await this.kept<Prepared>("prepared"))?.at ?? 0) > FRESH) return this.prepareNow();
    await this.stopHost();
    await this.save();
    await this.box.destroy();
    // Called while it was being saved: whatever it was called for still waits.
    if (((await this.kept<number>("wanted")) ?? 0) > now) await this.start();
    else await this.rest();
  }
  /** The warning that is due that a sign-in ends, else the next to come. */
  private async warning(now: number): Promise<{ left: number; at: number } | undefined> {
    const day = this.env.ANTHROPIC_API_KEY ? undefined : this.env.CLAUDE_ENDS,
      told = await this.kept<{ day: string; left: number }>("told");
    if (!day) return;
    const open = WARN.filter((left) => told?.day !== day || left < told.left).map((left) => ({
      left,
      at: Date.parse(day) - left * DAY,
    }));
    return open.findLast((w) => w.at <= now) ?? open[0];
  }
  /** Off, with nothing to do before the next warning, or before what was saved would be thrown away. */
  private async rest(soonest = 0): Promise<void> {
    if (this.box.running) return;
    const kept = await this.kept<number>("savedAt"),
      next = Math.min((await this.warning(Date.now()))?.at ?? Infinity, (kept ?? Infinity) + KEEPS);
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + soonest));
  }
  private async asleep(): Promise<void> {
    const now = Date.now(),
      due = await this.warning(now),
      day = this.env.CLAUDE_ENDS!;
    // Started for this alone, it brings itself up to date, is saved again and goes off.
    if (now >= ((await this.kept<number>("savedAt")) ?? Infinity) + KEEPS) return this.start();
    if (!due || due.at > now) return this.rest();
    const left = Math.max(0, Math.ceil((Date.parse(day) - now) / DAY));
    const r = await this.hook("ends", { day, left: String(left) }).catch(() => null);
    if (r?.ok) await this.keep("told", { day, left: due.left });
    await this.rest(r?.ok ? 0 : DAY);
  }
  private async prepareEnded(code: number): Promise<void> {
    const failed = (await this.run("cat /run/hypha-failed 2>/dev/null")).out.split("\n").filter(Boolean);
    const log = (await this.run("tail -c 6000 /var/log/hypha-prepare.log")).out;
    const before = await this.kept<Prepared>("prepared"),
      now: Prepared = { at: Date.now(), code, failed, log };
    if (code === 0) {
      await this.save();
      await this.keep("prepared", now);
      // Only now: until it is saved, a call from the hub must not start the host.
      await this.ctx.storage.delete("preparing");
      // Its quiet time starts now: the preparing alone took longer than that.
      await this.keep("busy", Date.now());
      return this.host();
    }
    // What did not get through is thrown away with the machine: the next start begins from what was saved before it,
    // and one that never was prepared waits for its person instead of trying again and again at their cost.
    if (before) await this.keep("prepared", now);
    else await this.keep("trouble", log);
    const since = await this.kept<number>("preparing");
    await this.box.destroy();
    await this.ctx.storage.delete("preparing");
    if (before && ((await this.kept<number>("wanted")) ?? 0) > since!) await this.start();
  }
  private async save(): Promise<void> {
    await this.keep("saved", await this.box.snapshotContainer({}));
    await this.keep("savedAt", Date.now());
  }
  async stop(): Promise<void> {
    if (this.box.running) {
      await this.stopHost();
      await this.box.destroy();
    }
    await this.ctx.storage.delete(["preparing", "due"]);
    await this.ctx.storage.deleteAlarm();
    await this.rest();
  }

  async hubToken(): Promise<string | undefined> {
    return (await this.kept<Link>("link"))?.token;
  }
  /** The hub's call: something waits for this machine. False when it is not the hub's. */
  async wake(given: string | null): Promise<boolean> {
    const link = await this.kept<Link>("link");
    if (!link || given !== `Bearer ${link.key}`) return false;
    await this.keep("wanted", Date.now());
    this.ctx.waitUntil(this.start());
    return true;
  }
  /** Sign in to the hub as any machine does: a code for its person to give in Slack. The sign-in stays here. */
  async link(): Promise<{ say: string; expires: number }> {
    const r = await this.hub("/link/start", { label: this.env.NAME });
    const s = (await r.json()) as { device: string; code: string; say?: string; expires: number };
    if (!r.ok || !s.device) throw new Error(`the hub answered ${r.status}`);
    await this.keep("device", s.device);
    return { say: s.say ?? `/hypha link ${s.code}`, expires: s.expires };
  }
  async linked(): Promise<{ linked: boolean; gone?: true }> {
    const device = await this.kept<string>("device");
    if (!device) return { linked: !!(await this.hubToken()) };
    const r = await this.hub("/link/poll", { device });
    if (r.status === 404) return { linked: false, gone: true };
    const { token } = (await r.json()) as { token?: string };
    if (!token) return { linked: false };
    await this.keep("link", { token, key: crypto.randomUUID() + crypto.randomUUID() } satisfies Link);
    await this.ctx.storage.delete("device");
    if (this.box.running) await this.host();
    return { linked: true };
  }
  private hub(path: string, body: object): Promise<Response> {
    return fetch(this.env.HUB + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  private async hook(what: string, fields: Record<string, string>): Promise<Response> {
    return fetch(`${this.env.HUB}/hook/${what}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await this.hubToken()}` },
      body: new URLSearchParams({ agent: this.env.NAME, ...fields }),
    });
  }
  /** Tell the hub where to call. It must have heard from this machine's host first. */
  async called(url: string): Promise<{ ok: boolean; says: string }> {
    const link = await this.kept<Link>("link");
    if (!link) return { ok: false, says: "not signed in to the hub" };
    const r = await this.hook("wake", { url, key: link.key });
    return { ok: r.ok, says: (await r.text()).slice(0, 300) };
  }
  async projects(list: string[]): Promise<void> {
    await this.keep("projects", list);
    // The host that runs hears of it as from its own page, which cuts into no task and tells the hub.
    if (this.box.running && !(await this.kept("preparing")))
      await this.run(`${this.write("/run/hypha-list.json", JSON.stringify({ projects: list }))}
curl -s -m 10 -H 'origin: http://127.0.0.1:7878' -H 'content-type: application/json' -d @/run/hypha-list.json http://127.0.0.1:7878/api/config`);
  }
  async state() {
    await this.rest(); // a sign-in may have been changed since
    const all = Object.fromEntries(await this.ctx.storage.list());
    return {
      on: this.box.running,
      linked: !!all.link,
      preparing: (all.preparing as number | undefined) ?? null,
      due: !!all.due,
      prepared: (all.prepared as Prepared | undefined) ?? null,
      trouble: (all.trouble as string | undefined) ?? null,
      projects: (all.projects as string[] | undefined) ?? [],
      signIns: {
        claude: this.env.ANTHROPIC_API_KEY ? "key" : this.env.CLAUDE_TOKEN ? "subscription" : null,
        github: !!this.env.GITHUB_TOKEN,
      },
    };
  }
  async log(): Promise<string> {
    return this.box.running
      ? (await this.run("tail -n 60 /var/log/hypha-prepare.log /tmp/hypha-host.log 2>/dev/null")).out
      : "";
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url),
      given = req.headers.get("authorization"),
      machine = env.MACHINE.getByName("machine");
    if (req.method !== "POST") return new Response(null, { status: 404 });
    if (url.pathname === "/wake") return new Response(null, { status: (await machine.wake(given)) ? 202 : 404 });
    if (!env.KEY || given !== `Bearer ${env.KEY}`) return new Response(null, { status: 404 });
    try {
      switch (url.pathname) {
        case "/state":
          return Response.json(await machine.state());
        case "/link":
          return Response.json(await machine.link());
        case "/linked":
          return Response.json(await machine.linked());
        case "/called":
          return Response.json(await machine.called(`${url.origin}/wake`));
        case "/projects":
          await machine.projects((await req.json()) as string[]);
          return Response.json({});
        case "/prepare":
          await machine.start();
          await machine.prepare();
          return Response.json({});
        case "/start":
          await machine.start();
          return Response.json({});
        case "/stop":
          await machine.stop();
          return Response.json({});
        case "/log":
          return Response.json({ log: await machine.log() });
      }
    } catch (e) {
      return Response.json({ error: String(e) }, { status: 500 });
    }
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
