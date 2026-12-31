// A stand-in hub for the tests of whatever calls the hub's hook routes: the session core here, and the two
// plugins' hooks files. It knows nothing of its own. It answers a call only with the exchange
// packages/protocol/src/hook.ts records for the situation a test put it in, and a call the record does not
// hold is kept in `unrecorded`, which every test using it expects to be empty. The hub's own tests prove the
// real hub gives those same answers. And every answer it gives has to be one the oldest hub this program is
// held to work with gave too (held.ts), since a hub is often older than the program that calls it.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { BELL, TO_ACK, SAID_PROTOCOL, hookRoute, recorded, type HookRoute, type HookSituation } from "@hypha/protocol";
import root from "../../../package.json";
import { differs } from "./held";

export const TOKEN = `TTEST.hyp_${"0".repeat(64)}`;
/** The program, run from this checkout. */
export const MAIN = join(import.meta.dir, "../src/main.ts");

export interface Call {
  route: HookRoute;
  fields: Record<string, string>;
  said: string;
  protocol: string | null;
}

export interface StandIn {
  /** Where it listens: what a sign-in's `url` file holds. */
  origin: string;
  /** The release it says it is, as a hub does to whoever connects. Null: one that does not say. */
  release: string | null;
  /** The situation the hub is in, which decides what it answers. A test sets it. */
  given: HookSituation[];
  /** Replaying the recorded offer as a new item gives it a new id, including on the acknowledgement. */
  offerId?: string;
  calls: Call[];
  /** Requests to a route the old hub did not have. */
  missing: HookRoute[];
  /** What it was asked that the record does not hold, or that the oldest hub the program is held to answers otherwise. */
  unrecorded: string[];
  /**
   * True in a test of something only a hub later than that one answers. Such a test says nothing of the
   * older hub: another has to say what the program does when it meets one.
   */
  later: boolean;
  /** What it does as a call arrives, before it answers: a test moves the situation on here. */
  on: Partial<Record<HookRoute, () => void | Promise<void>>>;
  routes(): HookRoute[];
  stop(): void;
}

export function standIn(): StandIn {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/health") return Response.json({ ok: true });
      // A connection's first words, which a hub answers with the release it is (packages/hub/src/mcp.ts).
      if (url.pathname === "/mcp")
        return hub.release
          ? Response.json({
              jsonrpc: "2.0",
              id: 1,
              result: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                serverInfo: { name: "hypha", version: hub.release },
              },
            })
          : new Response("Not found", { status: 404 });
      // A hub that has no bell, as those before 0.36.0: whoever asks waits in its calls instead.
      if (url.pathname === BELL.path) return new Response("Not found", { status: 404 });
      const route = hookRoute(req.method, url.pathname);
      const fields = Object.fromEntries(
        req.method === "GET" ? url.searchParams : new URLSearchParams(await req.text()),
      );
      if (!route || req.headers.get("authorization") !== `Bearer ${TOKEN}`) {
        hub.unrecorded.push(`${req.method} ${url.pathname} without the sign-in`);
        return new Response("no", { status: 599 });
      }
      if (route === "peers" && !hub.later) {
        hub.missing.push(route);
        return new Response("Not found", { status: 404 });
      }
      hub.calls.push({
        route,
        fields,
        said: req.headers.get("user-agent") ?? "",
        protocol: req.headers.get(SAID_PROTOCOL),
      });
      await hub.on[route]?.();
      const replay = hub.offerId && hub.given.includes("an offer waiting");
      const original = replay && route === "ack" && fields.ids === hub.offerId ? { ...fields, ids: "1" } : fields;
      const x = recorded(route, original, hub.given);
      if (!x) {
        hub.unrecorded.push(`${route} ${JSON.stringify(fields)} given ${hub.given.join(", ")}`);
        return new Response("no", { status: 599 });
      }
      // The hub this program meets may be older than the program (held.ts): it has to answer this alike.
      const no = hub.later ? null : differs(x, original, hub.given);
      if (no) hub.unrecorded.push(no);
      return new Response(x.status === 204 ? null : x.body, {
        status: x.status,
        headers: replay && x.headers?.[TO_ACK] === "1" ? { ...x.headers, [TO_ACK]: hub.offerId! } : (x.headers ?? {}),
      });
    },
  });
  const hub: StandIn = {
    origin: server.url.origin,
    release: root.version,
    given: ["signed in"],
    calls: [],
    missing: [],
    unrecorded: [],
    later: false,
    on: {},
    routes: () => hub.calls.map((c) => c.route),
    stop: () => void server.stop(true),
  };
  return hub;
}

/**
 * Put the program in a folder under the name a hook's line looks for, as an installer would: here it is this
 * checkout's, run by the Bun that runs the test. A POSIX shell finds the first file, PowerShell on Windows the second.
 */
export function install(dir: string): void {
  writeFileSync(join(dir, "hypha-host"), `#!/bin/sh\nexec "${process.execPath}" "${MAIN}" "$@"\n`);
  chmodSync(join(dir, "hypha-host"), 0o755);
  if (process.platform === "win32")
    writeFileSync(join(dir, "hypha-host.cmd"), `@"${process.execPath}" "${MAIN}" %*\r\n`);
}

/**
 * What a session's hooks find around them: nothing of the person's own. Windows cannot start much without
 * what it keeps in the environment itself, so there only what Hypha and the harnesses read is left out.
 */
export const around = (): Record<string, string | undefined> =>
  process.platform === "win32"
    ? Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !/^(HYPHA_|CLAUDE|ROUTR_|CODEX|BAGGAGE$|USERNAME$|PATH$)/i.test(k)),
      )
    : {};

/**
 * Removes a test's folder. Windows refuses for as long as anything has the folder open, and what a program
 * started (the core's question to Windows, ended with it) can hold it a moment after the program's own end
 * is told: so it is asked again for a while. A program that never ends still fails the test here, as it should.
 */
export async function remove(dir: string): Promise<void> {
  for (const end = Date.now() + 10_000; ; await Bun.sleep(100)) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      if (Date.now() > end) throw e;
    }
  }
}

export interface Shell {
  name: string;
  kind: "sh" | "powershell" | "cmd";
  /** The command that runs a line in it. */
  run: (line: string) => string[];
  /** The command is given to Windows as written: `cmd` reads its line by rules of its own. */
  verbatim?: boolean;
}
const sh: Shell[] = Bun.which("sh") ? [{ name: "sh", kind: "sh", run: (l) => ["sh", "-c", l] }] : [];

/** The shells a harness runs a hook's line in, of those this machine has: a POSIX shell, and PowerShell on Windows. */
export const SHELLS: Shell[] = [
  ...sh,
  ...(process.platform === "win32" ? ["powershell", "pwsh"] : [])
    .filter((p) => Bun.which(p))
    .map((p): Shell => ({
      name: p,
      kind: "powershell",
      run: (l) => [p, "-NoProfile", "-NonInteractive", "-Command", l],
    })),
];

/**
 * Did the shell itself fall over, before or after the line it was given? PowerShell 7 on the Windows Arm
 * runner now and then ends with code 5 and "Fatal error. Internal CLR error. (0x80131506)": its runtime's
 * crash, seen in two of three runs on one day, each time in a different test. A run that ends so says nothing
 * of the line, so it is run again, twice at most. Nothing else is run again.
 */
export const crashed = (r: { code: number; err: string }): boolean =>
  r.code === 5 && r.err.includes("Internal CLR error");

/** And those Claude Code runs a connector's line in: a POSIX shell, and on Windows `cmd`, as it calls it. */
export const CONNECTOR_SHELLS: Shell[] =
  process.platform === "win32"
    ? [{ name: "cmd", kind: "cmd", run: (l) => ["cmd.exe", "/d", "/s", "/c", `"${l}"`], verbatim: true }]
    : sh;

/**
 * A machine for a plugin's hooks file to be tried on: a person signed in to the stand-in hub, a project that
 * takes part, the program installed on PATH, and one session of a harness, whose hooks are run by their lines.
 */
export function machine(session = "0a1b2c3d-1111-2222-3333-444455556666") {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "hypha-plugin-")));
  const [home, state, app, bin] = ["home", "state", "app", "bin"].map((d) => join(top, d)) as [
    string,
    string,
    string,
    string,
  ];
  for (const d of [home, state, app, bin]) mkdirSync(d);
  Bun.spawnSync(["git", "init", "-q", app]);
  Bun.spawnSync(["git", "-C", app, "remote", "add", "origin", "git@example.test:acme/app.git"]);
  install(bin);
  const hub = standIn();
  writeFileSync(join(home, "token"), TOKEN + "\n");
  writeFileSync(join(home, "url"), hub.origin + "\n");
  writeFileSync(join(home, "projects"), "acme/app\treachable\n");
  // A Codex of a kind: a program of that name with the command line a test gives it, which runs the shell.
  writeFileSync(
    join(top, "codex"),
    `const at = process.argv.indexOf("--");
const p = Bun.spawn(process.argv.slice(at + 1), { stdio: ["inherit", "inherit", "inherit"] });
process.exit(await p.exited);`,
  );
  /** Start a hook: its line in a shell, with the input a harness gives that event, and by a harness started `as` said. */
  function start(shell: Shell, line: string, input: object = {}, env: Record<string, string> = {}, as?: string[]) {
    // Git's shell on Windows starts a script through a process that is gone a moment later, so a hook would find
    // no way back to its session. The installed program is no script. There the shell is given a function of that
    // name in the script's place, which starts it as directly.
    const direct =
      process.platform === "win32" && shell.kind === "sh" && existsSync(join(bin, "hypha-host"))
        ? `hypha-host() { "${process.execPath.replaceAll("\\", "/")}" "${MAIN.replaceAll("\\", "/")}" "$@"; }; `
        : "";
    const run = shell.run(direct + line);
    const p = Bun.spawn(as ? [process.execPath, join(top, "codex"), ...as, "--", ...run] : run, {
      cwd: app,
      windowsVerbatimArguments: !!shell.verbatim,
      env: {
        ...around(),
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        HOME: top,
        HYPHA_HOME: home,
        HYPHA_STATE: state,
        USER: "ann",
        ...env,
      },
      stdin: new Blob([JSON.stringify({ session_id: session, cwd: app, ...input })]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = new Response(p.stdout).text(),
      err = new Response(p.stderr).text();
    return { p, done: Promise.all([p.exited, out, err]).then(([code, o, e]) => ({ code, out: o, err: e })) };
  }
  return {
    top,
    app,
    hub,
    start,
    async run(...a: Parameters<typeof start>) {
      for (let again = 2; ; again--) {
        const r = await start(...a).done;
        if (!again || !crashed(r)) return r;
      }
    },
    /** `seen`: what there was instead, for the failure to say: a wait that runs out with nothing said cannot be read afterwards. */
    async until(test: () => boolean, ms = 30_000, seen?: () => string) {
      for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (test()) return;
      throw new Error(`waited too long${seen ? `: ${seen()}` : ""}`);
    },
    async gone() {
      hub.stop();
      await remove(top);
    },
  };
}
