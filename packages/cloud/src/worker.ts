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
  /** Codex's API key. Its other sign-in, ChatGPT's, changes as it is used and is kept by the object (`ChatGPT`). */
  OPENAI_API_KEY?: string;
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
/**
 * A person's ChatGPT sign-in, made for this machine alone: OpenAI ends the last one of a line each time it is renewed,
 * so two holders would sign each other out. This object is its one holder, and renews it.
 */
interface ChatGPT {
  id: string;
  access: string;
  refresh: string;
  account: string;
  /** Counts the renewals. The stand-in for the refresh token names it, so that a program that is behind is known. */
  turn: number;
  at: number;
  /** OpenAI renews it no more, since then; and its person has been told. */
  ended?: number;
  told?: boolean;
}
/** One as Codex writes it down. */
interface Given {
  id_token: string;
  access_token: string;
  refresh_token: string;
  account_id: string;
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
/**
 * A ChatGPT token is a signed text that Codex reads: whose it is, and until when. The machine has it with this in place
 * of the signature, which opens nothing.
 */
const CODEX = { signature: "hypha-stand-in", refresh: "hypha-stand-in-", key: "sk-hypha-stand-in" };
const OPENAI = "https://auth.openai.com";
/** Codex's own name at OpenAI, which its sign-ins are made for. */
const CODEX_CLIENT = "app_EMoamEEZ73f0CkXaXp7hrann";
const unsigned = (token: string) => `${token.split(".").slice(0, 2).join(".")}.${CODEX.signature}`;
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
/** A ChatGPT sign-in is renewed when it is this old, used or not. Codex itself does so after 8 days. */
const RENEW = 7 * DAY;
/** Cloudflare throws a saved machine away 30 days after it was last started. */
const KEEPS = 25 * DAY;
/** How many days before a sign-in ends its person is told, and once more when it has. */
const WARN = [30, 7, 0];
/** How old the programs and projects on it may get before they are brought up to date, which is done when its work is over. */
const FRESH = DAY;

/** Puts the real sign-ins on what the machine sends, each for its own place only. */
export class SignIn extends WorkerEntrypoint<Env, { id: string }> {
  private machine() {
    return this.env.MACHINE.get(this.env.MACHINE.idFromString(this.ctx.props.id));
  }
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
        headers.set("authorization", `Bearer ${await this.machine().hubToken()}`);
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
    } else if (url.hostname === "api.openai.com") {
      if (given === `Bearer ${CODEX.key}` && this.env.OPENAI_API_KEY)
        headers.set("authorization", `Bearer ${this.env.OPENAI_API_KEY}`);
    } else if (url.hostname === "chatgpt.com") {
      const real = given?.endsWith(`.${CODEX.signature}`) ? await this.machine().chatgpt() : null;
      if (real) {
        headers.set("authorization", `Bearer ${real.access}`);
        if (headers.has("chatgpt-account-id")) headers.set("chatgpt-account-id", real.account);
      }
    } else if (url.origin === OPENAI) {
      const body = await req.text(),
        turn = body.split(CODEX.refresh)[1]?.match(/^\d+/)?.[0];
      if (turn === undefined)
        return fetch(new Request(url, { method: req.method, headers, body: body || null, redirect: "manual" }));
      // Codex renews what it has: the object does, and Codex is given the new stand-ins. Signing out there ends nothing.
      if (url.pathname !== "/oauth/token") return Response.json({});
      const now = await this.machine().renewed(Number(turn));
      return now
        ? Response.json(now)
        : Response.json({ error: { code: "refresh_token_invalidated" } }, { status: 401 });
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
npm install -g --silent --no-fund --no-audit @anthropic-ai/claude-code@latest @openai/codex@latest bun@latest
as() { runuser -u hypha -- env -i HOME=/home/hypha USER=hypha LOGNAME=hypha LANG=C.UTF-8 SHELL=/bin/bash NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS" PATH=/home/hypha/.local/bin:/usr/local/bin:/usr/bin:/bin bash -c "$@"; }
# The installer and not "hypha-host update": that asks GitHub's API, which counts requests by address, and Cloudflare's are shared.
as 'curl -fsSL https://raw.githubusercontent.com/goondocks-co/hypha/main/install.sh | sh' > /dev/null
as 'hypha-host --version; claude --version; codex --version'
: > /run/hypha-failed
while read -r project; do
  [ -n "$project" ] || continue
  echo "== $project"
  as 'set -e; d=~/Repos/$0; [ -d "$d/.git" ] || git clone -q "https://github.com/$0" "$d"; cd "$d"; git pull -q --ff-only' "$project" < /dev/null || echo "$project" >> /run/hypha-failed
done < /run/hypha-projects
echo "== ready"`;

/** What an agent there is told of the machine it is on, which Claude Code and Codex read from their user's own notes. */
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
  private renewing?: Promise<ChatGPT> | undefined;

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
    const doors = [
      "api.anthropic.com",
      "api.openai.com",
      "chatgpt.com",
      "auth.openai.com",
      "github.com",
      "api.github.com",
    ];
    for (const host of [...doors, new URL(this.env.HUB).hostname]) await this.box.interceptOutboundHttps(host, door);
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
    await this.run(`${await this.files(await this.hubToken(), projects)}
${this.write("/run/hypha-projects", projects.join("\n") + "\n")}
${this.write("/run/hypha-prepare.sh", PREPARE)}
rm -f /run/hypha-prepared
(setsid sh -c 'bash /run/hypha-prepare.sh > /var/log/hypha-prepare.log 2>&1; echo $? > /run/hypha-prepared' < /dev/null > /dev/null 2>&1 &)`);
    await this.ctx.storage.setAlarm(Date.now() + 5_000);
  }

  /** What the machine's user finds in their home, written at every start. Nothing in it is a real sign-in. */
  private async files(token: string | undefined, projects: string[]): Promise<string> {
    const { HUB, NAME } = this.env,
      has = await this.signIns();
    const claude = { key: { ANTHROPIC_API_KEY: CLAUDE.key }, subscription: { CLAUDE_CODE_OAUTH_TOKEN: CLAUDE.token } };
    const harnesses = [has.claude && "claude", has.codex && has.codex !== "ended" && "codex"].filter(Boolean);
    const lead = (await this.kept<string>("lead")) ?? "claude";
    const gpt = has.codex === "subscription" && (await this.kept<ChatGPT>("chatgpt"));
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
      ".claude/settings.json": JSON.stringify({
        env: { ...(has.claude && claude[has.claude]), NODE_EXTRA_CA_CERTS: CA },
      }),
      ".codex/AGENTS.md": ABOUT,
      ".codex/config.toml": 'cli_auth_credentials_store = "file"\n',
      ...(has.codex === "key" && {
        ".codex/auth.json": JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: CODEX.key }),
      }),
      ...(gpt && {
        ".codex/auth.json": JSON.stringify({
          auth_mode: "chatgpt",
          OPENAI_API_KEY: null,
          tokens: { ...this.standIns(gpt), account_id: gpt.account },
          last_refresh: new Date(gpt.at).toISOString(),
        }),
      }),
      ...(token && {
        ".config/hypha/url": HUB,
        ".config/hypha/token": `${token.split(".")[0]}.${HUB_STAND_IN}`,
        ".config/hypha/host.json": JSON.stringify({
          format: 1,
          hub: HUB,
          name: NAME,
          available: true,
          // Those that are signed in, and the one its person has lead.
          harnesses,
          lead: harnesses.includes(lead) ? lead : (harnesses[0] ?? lead),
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
rm -f ${HOME}/.codex/auth.json
${own.join("\n")}
chown -R hypha:hypha ${HOME}/.config ${HOME}/.claude ${HOME}/.codex ${HOME}/.gitconfig
chmod 700 ${HOME}/.config/hypha 2>/dev/null; chmod 600 ${HOME}/.config/hypha/* 2>/dev/null; true`;
  }

  private async host(): Promise<void> {
    const token = await this.hubToken();
    if (!token || (await this.kept("preparing"))) return;
    if ((await this.run("pgrep -x hypha-host")).code === 0) return;
    // Nothing runs on a machine that has just started, but one started from what was saved gives its programs the
    // same numbers each time. The number the last host left would be runuser's here, taken for a host by its words.
    await this.run(
      `${await this.files(token, (await this.kept<string[]>("projects")) ?? [])}\nrm -f ${HOME}/.local/state/hypha/host.pid`,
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
      gpt = await this.kept<ChatGPT>("chatgpt"),
      next = Math.min(
        (await this.warning(Date.now()))?.at ?? Infinity,
        (kept ?? Infinity) + KEEPS,
        !gpt || gpt.told ? Infinity : gpt.ended ? 0 : gpt.at + RENEW,
      );
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + soonest));
  }
  private async asleep(): Promise<void> {
    const now = Date.now(),
      gpt = await this.kept<ChatGPT>("chatgpt");
    if (gpt && !gpt.told && (gpt.ended || now >= gpt.at + RENEW)) {
      // Not used for a week, or its person could not be told that it ended. What fails now is tried again in an hour.
      const done = gpt.ended ? await this.tellEnded(gpt) : await this.renew(gpt).then(Boolean, () => false);
      return this.rest(done ? 0 : 60 * MINUTE);
    }
    const due = await this.warning(now),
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

  /** Take a ChatGPT sign-in made for this machine, as Codex wrote it down. Null takes away the one it has. */
  async signInChatGPT(given: Given | null) {
    // What is being renewed is written down when that ends, and not over this.
    await this.renewing?.catch(() => {});
    const had = await this.kept<ChatGPT>("chatgpt");
    if (given)
      await this.keep("chatgpt", {
        id: given.id_token,
        access: given.access_token,
        refresh: given.refresh_token,
        account: given.account_id,
        turn: (had?.turn ?? 0) + 1,
        at: Date.now(),
      } satisfies ChatGPT);
    else await this.ctx.storage.delete("chatgpt");
    await this.rest();
  }
  private standIns(gpt: ChatGPT) {
    return {
      id_token: unsigned(gpt.id),
      access_token: unsigned(gpt.access),
      refresh_token: `${CODEX.refresh}${gpt.turn}`,
    };
  }
  /** The real one, for a request of Codex's. Null when there is none, or it has ended. */
  async chatgpt(): Promise<{ access: string; account: string } | null> {
    let gpt = await this.kept<ChatGPT>("chatgpt");
    if (!gpt || gpt.ended) return null;
    const { exp = Infinity } = JSON.parse(atob(gpt.access.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    // One that cannot be renewed this minute may be good for a while yet: OpenAI says so if not.
    if (exp * 1000 < Date.now() + 5 * MINUTE || Date.now() > gpt.at + RENEW)
      gpt = await this.renew(gpt).catch(() => gpt!);
    return gpt.ended ? null : gpt;
  }
  /** Codex asks for new ones in place of those of `turn`: another of its programs may have had them already. */
  async renewed(turn: number) {
    let gpt = await this.kept<ChatGPT>("chatgpt");
    if (gpt && !gpt.ended && gpt.turn <= turn) gpt = await this.renew(gpt);
    return gpt && !gpt.ended ? this.standIns(gpt) : null;
  }
  /** One at a time, since each renewal ends what the one before it gave. Throws when OpenAI cannot be asked now. */
  private renew(gpt: ChatGPT): Promise<ChatGPT> {
    return (this.renewing ??= (async () => {
      // Renewed since it was read: that one is spent.
      const kept = await this.kept<ChatGPT>("chatgpt");
      if (kept && kept.turn > gpt.turn) return kept;
      const r = await fetch(`${OPENAI}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "hypha-host" },
        body: JSON.stringify({ client_id: CODEX_CLIENT, grant_type: "refresh_token", refresh_token: gpt.refresh }),
      });
      const said = (await r.json().catch(() => null)) as Record<string, string> | null;
      if (r.ok && said?.access_token) {
        const next: ChatGPT = {
          ...gpt,
          id: said.id_token ?? gpt.id,
          access: said.access_token,
          refresh: said.refresh_token ?? gpt.refresh,
          turn: gpt.turn + 1,
          at: Date.now(),
        };
        await this.keep("chatgpt", next);
        return next;
      }
      // Only what OpenAI itself says of the sign-in ends it, and not a page of something in between.
      if (!said?.error || ![400, 401].includes(r.status)) throw new Error(`OpenAI answered ${r.status}`);
      const over: ChatGPT = { ...gpt, ended: Date.now() };
      await this.keep("chatgpt", over);
      await this.tellEnded(over);
      return over;
    })().finally(() => (this.renewing = undefined)));
  }
  private async tellEnded(gpt: ChatGPT): Promise<boolean> {
    const day = new Date(gpt.ended!).toISOString().slice(0, 10);
    const r = await this.hook("ends", { day, left: "0", of: "codex" }).catch(() => null);
    if (r?.ok) await this.keep("chatgpt", { ...gpt, told: true });
    return !!r?.ok;
  }
  private async signIns() {
    const gpt = await this.kept<ChatGPT>("chatgpt");
    return {
      claude: this.env.ANTHROPIC_API_KEY ? ("key" as const) : this.env.CLAUDE_TOKEN ? ("subscription" as const) : null,
      codex: this.env.OPENAI_API_KEY
        ? ("key" as const)
        : gpt
          ? gpt.ended
            ? ("ended" as const)
            : ("subscription" as const)
          : null,
      github: !!this.env.GITHUB_TOKEN,
    };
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
    await this.change({ projects: list });
  }
  /** Have this harness lead what is given to it from now on. */
  async leads(lead: string): Promise<void> {
    await this.keep("lead", lead);
    await this.change({ lead });
  }
  /** The host that runs hears of a change as from its own page, which cuts into no task and tells the hub. */
  private async change(settings: object): Promise<void> {
    if (this.box.running && !(await this.kept("preparing")))
      await this.run(`${this.write("/run/hypha-change.json", JSON.stringify(settings))}
curl -s -m 10 -H 'origin: http://127.0.0.1:7878' -H 'content-type: application/json' -d @/run/hypha-change.json http://127.0.0.1:7878/api/config`);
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
      signIns: await this.signIns(),
      lead: (all.lead as string | undefined) ?? "claude",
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
        case "/chatgpt":
          await machine.signInChatGPT(((await req.json()) as { signIn: Given | null }).signIn);
          return Response.json({});
        case "/lead":
          await machine.leads(((await req.json()) as { lead: string }).lead);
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
