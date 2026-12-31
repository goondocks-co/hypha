#!/usr/bin/env bun
// The host's command.   hypha-host link <hub address>   |   run   |   install   |   uninstall   |   update   |   wake <agent>   |   session <what>
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { PROTOCOL_VERSION, isTerminal, type Task } from "@hypha/protocol";
import { home, isToken, load, save, saveToken, signedInAt, state, token } from "./config";
import { harnessFacts, installed } from "./drivers";
import { fitness } from "./fit";
import { accounts as findAccounts, keyOf, shown as folderShown, ticked } from "./accounts";
import { found, projects, pushable, runs, sweep } from "./git";
import { freeName, host, serve } from "./host";
import { connect, hubSaid, releaseOf } from "./hub";
import { ghSignedIn, remotes } from "./remotes";
import { run } from "./runner";
import { serve as servePage } from "./page";
import { cloudFile } from "./cloud";
import { desk, tools } from "./cloudpage";
import { pick } from "./sandbox";
import { shown as keptSecrets } from "./secrets";
import { relay } from "./sandbox/relay";
import { acpTurn } from "./acp-turn";
import { leftElsewhere, tasksDirOf } from "./tasks-dir";
import { machineAgent } from "./standing";
import { endTethered, tether, TETHER } from "./tether";
import { program as findProgram, STORED_PATHS, storedFolders, withFolders } from "./tree";
import { STOP, kept, lingers, openPort, startsSoon, stepFailure, unit } from "./service";
import { leave, session } from "./session";
import { program } from "./session/alive";
import { holder, other, ours } from "./single";
import { lineFor, resultFor } from "./claude-plugin";
import { apart, background, begin, end, files, holder as updating, locked, mover, standing, wish } from "./auto";
import { clearOld, isChannel, update } from "./update";
import { BUILT, VERSION } from "./version";
import { versions } from "./harness-version";
import { models } from "./models";

const log = (text: string) => console.log(`${new Date().toISOString().slice(0, 19)}Z ${text}`);
const windows = process.platform === "win32";
/** What Windows itself sets for every program, which a lead cannot start without. Names there ignore case. */
const WINDOWS_ENV = [
  ..."PATH PATHEXT ComSpec SystemRoot SystemDrive windir OS TEMP TMP LANG".split(" "),
  ..."USERPROFILE HOMEDRIVE HOMEPATH USERNAME USERDOMAIN COMPUTERNAME APPDATA LOCALAPPDATA".split(" "),
  ..."ProgramData ALLUSERSPROFILE PUBLIC ProgramFiles ProgramFiles(x86) ProgramW6432".split(" "),
  ..."CommonProgramFiles CommonProgramFiles(x86) CommonProgramW6432 PSModulePath".split(" "),
  ..."PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS".split(" "),
];
/** Who is signed in, as Task Scheduler names a person: their security identifier. */
function windowsUser(): string {
  const r = Bun.spawnSync(["whoami", "/user", "/fo", "csv", "/nh"], { stderr: "ignore" });
  return /"(S-1-[\d-]+)"/.exec(r.stdout.toString())?.[1] ?? "";
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const [cmd, ...rest] = process.argv.slice(2);
// Inside a task's sandbox on Linux, a release binary is its own relay (see sandbox/relay.ts). Not a command
// for a person, so it is not in the list below. It runs until the task's command ends, and ends with its code.
if (cmd === "relay") {
  relay(rest);
  await new Promise(() => {});
}
// What stands between this host and a lead of its owner's that is outside the sandbox, so that the lead ends when
// the host does (tether.ts). Not a command for a person either. It ends with the lead's code.
if (cmd === "tether") {
  tether(rest);
  await new Promise(() => {});
}
// One turn of a lead that speaks the Agent Client Protocol (acp-turn.ts): what the host starts for such a
// harness in place of the harness itself. Not a command for a person. It ends with the turn.
if (cmd === "acp-turn") process.exit(await acpTurn(rest));
// What a harness's hooks call, for a session that takes part (session/index.ts). Before anything else: a
// session must not be held up or failed by the host's settings. Hooks read the settings they need.
if (cmd === "session")
  process.exit(
    await session(rest, {
      env: process.env,
      stdin: () => Bun.stdin.text(),
      out: (text) => void writeSync(1, text),
      cwd: process.cwd(),
    }),
  );
const usage = `hypha-host <command>

  link [hub address] [--replace]   sign this host in as you; the address may be left out once it is signed in
  install                          keep the host running, now and whenever you sign in to this computer
  settings                         open this host's settings in the browser
  uninstall                        stop it and remove its start-up file; settings and the sign-in stay
  run                              run the host here, in the foreground (what install starts)
  update [--check] [--channel stable|beta] [--force]
                                   move to the newest release; --channel says which releases to follow from now on
  update --auto on|off             whether the program moves to a newer release by itself, once a day (it does unless turned off)
  wake <agent> [--off]             give Hypha the address that starts a cloud agent of yours, or take it away
  hub install|update|status|…      put a hub in your own Cloudflare account and keep it on this release (hypha-host hub --help)
  cloud install|status|projects|…  a host in your own Cloudflare account, for when none of yours is on (hypha-host cloud --help)
  session <what> --harness <name>  what a harness's plugin calls for a session of yours: join, status, its hooks
  --version                        which Hypha this is`;
if (!cmd || cmd === "-h" || cmd === "--help") {
  console.log(usage);
  process.exit(0);
}
if (cmd === "--version" || cmd === "-v") {
  console.log(VERSION);
  process.exit(0);
}
/** Have the program that is in place now, which may be newer than this one, bring its person's cloud machine to its release. */
function updateCloud(): void {
  if (BUILT && existsSync(cloudFile())) apart([process.execPath, "cloud", "update"], state());
}
// A hub of one's own, in one's own Cloudflare account (hubtool.ts). It needs no settings of this host's.
if (cmd === "hub") process.exit(await (await import("./hubtool")).main(rest));
// A machine of one's own there, which Hypha turns on when it is needed (cloudtool.ts).
if (cmd === "cloud") process.exit(await (await import("./cloudtool")).main(rest));
// What a command started to keep the program current (auto.ts). Before the settings are loaded: it reads the
// two it needs by itself, and a settings file this program cannot use must not stop the program being kept
// current, which may be what mends it. Nobody reads what it says: what it did is written down, and shown by
// `update --check`, the host's page and a session's status.
if (cmd === "update" && rest.length === 1 && rest[0] === "--background") {
  if (await background({ current: VERSION, self: process.execPath, built: BUILT, claude: { env: process.env } }))
    updateCloud();
  process.exit(0);
}
try {
  load();
} catch (e) {
  console.error(String((e as Error).message));
  process.exit(1);
}

function linkError(endpoint: string, why: string): never {
  console.error(`Check the hub address. ${endpoint}: ${why}`);
  process.exit(1);
}

if (cmd === "link") {
  const cfg = load(),
    url = URL.parse(rest.find((arg) => arg !== "--replace") ?? cfg.hub);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    console.error("Give the hub's address: hypha-host link https://…");
    process.exit(2);
  }
  const hub = url.href.replace(/\/+$/, "");
  // One folder holds one sign-in. Signing in to a second hub here would cut this machine off from the first.
  const other = signedInAt();
  if (other && (URL.parse(other)?.href.replace(/\/+$/, "") ?? other) !== hub && !rest.includes("--replace")) {
    console.error(
      `${home()} holds this host's sign-in for ${other}.\nTo be signed in to both, keep the new one elsewhere: HYPHA_HOME=<another folder> hypha-host link ${hub}\nTo replace it: hypha-host link ${hub} --replace`,
    );
    process.exit(1);
  }
  const post = async (path: string, body: unknown) => {
    const endpoint = hub + path;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      redirect: "manual",
    }).catch((e) => linkError(endpoint, `the hub could not be reached (${(e as Error).message})`));
    const couldBeExpired = path === "/link/poll" && response.status === 404;
    if (!response.ok && !couldBeExpired) linkError(endpoint, `HTTP ${response.status}`);
    const data = (await response.json().catch((e) => {
      if (e instanceof DOMException && e.name === "TimeoutError")
        linkError(endpoint, `HTTP ${response.status}, the response timed out`);
      return null;
    })) as Record<string, unknown> | null;
    if (couldBeExpired && data?.ok === false && data.error === "not_found") return null;
    if (!response.ok) linkError(endpoint, `HTTP ${response.status}`);
    return { data, endpoint, status: response.status };
  };
  const start = (await post("/link/start", { label: cfg.name }))!;
  const started = start.data;
  if (
    !started ||
    typeof started.device !== "string" ||
    !started.device ||
    typeof started.code !== "string" ||
    !started.code ||
    typeof started.expires !== "number" ||
    !Number.isFinite(started.expires)
  )
    linkError(start.endpoint, `HTTP ${start.status}, unexpected link response`);
  console.log(
    `To sign this host in as you, type this in Slack:\n\n    ${typeof started.say === "string" ? started.say : `/hypha link ${started.code}`}\n${typeof started.page === "string" ? `\nOr open ${started.page} in a browser and type the code ${started.code} there.\n` : ""}\nWaiting…`,
  );
  for (const until = started.expires; Date.now() < until; await Bun.sleep(3_000)) {
    const poll = await post("/link/poll", { device: started.device });
    if (!poll) break;
    const r = poll.data;
    if (!r || r.ok !== true || (r.token !== null && !isToken(r.token)))
      linkError(poll.endpoint, `HTTP ${poll.status}, unexpected link response`);
    if (typeof r.token === "string") {
      saveToken(r.token, hub);
      save({ ...cfg, hub });
      console.log(`Signed in. Settings are in ${home()}.`);
      process.exit(0);
    }
  }
  console.error("The code ran out before it was typed. Run this again for a new one.");
  process.exit(1);
}

if (cmd === "install" || cmd === "uninstall") {
  mkdirSync(state(), { recursive: true, mode: 0o700 });
  const u = unit({
    platform: process.platform,
    home: homedir(),
    uid: userInfo().uid,
    // A release binary is the whole host in one file; from a checkout it is bun and this file.
    program: BUILT ? [process.execPath, "run"] : [process.execPath, join(import.meta.dir, "main.ts"), "run"],
    env: kept(process.platform, process.env),
    log: join(state(), "host.log"),
    ...(windows && { user: windowsUser() }),
  });
  if (!u) {
    console.error(
      `Hypha does not know how to keep a host running on ${process.platform}. Run it yourself: hypha-host run`,
    );
    process.exit(1);
  }
  if (cmd === "install" && (!load().hub || !token())) {
    console.error("Sign this host in first: hypha-host link <hub address>");
    process.exit(1);
  }
  if (cmd === "install") {
    // Someone else's host on this computer has its page there already: this one gets a page of its own.
    const cfg = load();
    if (!holder(state())) {
      const port = await openPort(cfg.port);
      if (port !== cfg.port) save({ ...cfg, port });
    }
    mkdirSync(dirname(u.path), { recursive: true });
    // The owner's alone to read: a proxy's address is kept in it, and one may carry a password.
    const write = (path: string, data: string | Buffer) => {
      writeFileSync(path, data, { mode: 0o600 });
      chmodSync(path, 0o600); // one written by an earlier version was open to read
    };
    write(u.path, u.encoding ? Buffer.from(`\ufeff${u.text}`, u.encoding) : u.text);
    if (u.also) write(u.also.path, u.also.text);
  }
  // Task Scheduler cannot stop a host: ending its task leaves the host running. So a host running on Windows
  // is asked to stop, given the 30 seconds a host has elsewhere to end its tasks and say so, and then ended
  // with whatever it started.
  const was = windows ? holder(state()) : null;
  if (was) {
    writeFileSync(join(state(), STOP), "");
    for (let n = 0; n < 70 && alive(was); n++) Bun.sleepSync(500);
    if (alive(was))
      Bun.spawnSync(["taskkill", "/PID", String(was), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    rmSync(join(state(), STOP), { force: true });
  }
  const invoke = (command: string[]) =>
    Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", env: { ...process.env, LC_ALL: "C" } });
  for (const step of cmd === "install" ? u.start : u.stop) {
    let r = invoke(step.run);
    for (let n = 1; r.exitCode !== 0 && n < (step.tries ?? 1); n++) {
      Bun.sleepSync(1000);
      r = invoke(step.run);
    }
    const error = stepFailure(step, r, invoke);
    if (error !== null) {
      console.error(`${step.run.join(" ")} failed:\n${error}`);
      process.exit(1);
    }
  }
  if (cmd === "uninstall") {
    // Windows refuses to remove a file something still has open, and the script the task ran is open for a
    // moment after the host it started has gone.
    for (const file of [u.path, ...(u.also ? [u.also.path] : [])])
      for (let n = 0; n < 10; n++)
        try {
          rmSync(file, { force: true });
          break;
        } catch {
          Bun.sleepSync(300);
        }
    // An updater that is at work is this program too: it is ended, and what it had downloaded removed.
    end({ ...(BUILT && { self: process.execPath }), is: ours });
    // What waits in the background for sessions open in a harness (a waiter, a keeper) is this program too,
    // and would run on for up to two hours. Each is ended, and the hub told its session has gone.
    const left = await leave(process.env),
      one = left.sessions === 1;
    console.log(
      `The host is stopped and will not start again by itself. Its settings and sign-in are kept.${
        left.sessions
          ? `\n${one ? "One session" : `${left.sessions} sessions`} on this host ${one ? "was" : "were"} listed in Hypha. What waited in the background for ${one ? "it" : "them"} ends within seconds${
              left.told === left.sessions
                ? `, and the hub is told ${one ? "it has" : "they have"} gone`
                : ", but the hub could not be told just now"
            }. A harness that still has the Hypha plugin lists its open sessions again at their next prompt: remove the plugin there to stop that.`
          : ""
      }`,
    );
    process.exit(0);
  }
  console.log(
    `The host is running, and starts whenever you sign in to this computer.\nIts lines go to ${join(state(), "host.log")}. Its settings: http://127.0.0.1:${load().port}${u.note && !lingers(userInfo().username) ? `\n${u.note}` : ""}`,
  );
  process.exit(0);
}

if (cmd === "settings") {
  const url = `http://127.0.0.1:${load().port}`;
  if (!(await fetch(url).catch(() => null))) {
    console.error(`The host is not running, and it is what shows its settings. Start it: hypha-host install`);
    process.exit(1);
  }
  console.log(`This host's settings: ${url}`);
  // Where there is no browser to open, over SSH say, the address is what helps.
  const opener = { darwin: ["open"], win32: ["rundll32", "url.dll,FileProtocolHandler"] }[process.platform as string];
  try {
    Bun.spawn([...(opener ?? ["xdg-open"]), url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  } catch {}
  process.exit(0);
}

if (cmd === "update") {
  const cfg = load(),
    at = rest.indexOf("--channel"),
    named = at < 0 ? undefined : rest[at + 1],
    auto = rest.indexOf("--auto"),
    wanted = auto < 0 ? undefined : rest[auto + 1],
    known = ["--check", "--force", "--channel", "--auto"];
  if (
    (at >= 0 && !isChannel(named)) ||
    (auto >= 0 && wanted !== "on" && wanted !== "off") ||
    rest.some((arg, i) => !known.includes(arg) && !(at >= 0 && i === at + 1) && !(auto >= 0 && i === auto + 1))
  ) {
    console.error("hypha-host update [--check] [--channel stable|beta] [--force]\nhypha-host update --auto on|off");
    process.exit(2);
  }
  // The channel named is the one this host follows from now on, whatever this run then finds to do.
  const channel = isChannel(named) ? named : cfg.channel,
    autoUpdate = auto < 0 ? cfg.autoUpdate : wanted === "on";
  if (channel !== cfg.channel || autoUpdate !== cfg.autoUpdate) save({ ...cfg, channel, autoUpdate });
  // Turning it on or off is all that was asked: nothing is looked for now.
  if (auto >= 0) {
    console.log(standing({ built: BUILT }).line);
    process.exit(0);
  }
  const check = rest.includes("--check"),
    want = { channel, force: rest.includes("--force"), current: VERSION, self: process.execPath, built: BUILT };
  // Looking changes nothing, so it needs no lock. A move is one at a time on a machine, with the updater
  // the program starts by itself, and is written down as that one's are.
  const r: Awaited<ReturnType<typeof locked>> =
    check || !BUILT ? await update({ ...want, check }) : await locked({ ...want, claude: { env: process.env } });
  if (!r) {
    console.error(
      `Another update is at work on this host (process ${updating(files().lock) ?? "unknown"}). Nothing was done; try again in a few minutes.`,
    );
    process.exit(1);
  }
  (r.ok ? console.log : console.error)(r.note);
  if (!check) updateCloud();
  const told = resultFor(r.plugin, process.env);
  if (told) console.log(told);
  // And what the program does by itself here, and how its last try went.
  if (check) {
    const s = standing({ built: BUILT }),
      plugin = lineFor(s.plugin, process.env);
    console.log(plugin ? `${s.line}\n${plugin}` : s.line);
  }
  process.exit(r.ok ? 0 : 1);
}

if (cmd === "wake") {
  // An agent that runs elsewhere and only when called (a cloud agent's routine with a webhook): tell the hub
  // where to call it. The address and key are typed here, or piped in as two lines, so the key never passes
  // through a model or a command line. The hub keeps it and gives it to nobody.
  const name = rest[0]?.toLowerCase(),
    off = rest.includes("--off"),
    cfg = load(),
    mine = token();
  if (!name || name.startsWith("-")) {
    console.error(
      "hypha-host wake <agent>          say where to call it\nhypha-host wake <agent> --off    stop calling it",
    );
    process.exit(2);
  }
  if (!cfg.hub || !mine) {
    console.error("Sign this host in first: hypha-host link <hub address>");
    process.exit(1);
  }
  const lines = console[Symbol.asyncIterator](),
    tty = process.stdin.isTTY;
  const ask = async (prompt: string, hidden = false) => {
    if (tty) {
      process.stdout.write(prompt);
      // Windows has no stty: its own shell reads a line without showing it.
      if (hidden && windows) {
        const r = Bun.spawnSync(
          [
            "powershell",
            "-NoProfile",
            "-Command",
            "$s = Read-Host -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))",
          ],
          { stdin: "inherit", stdout: "pipe", stderr: "inherit" },
        );
        return r.stdout.toString().trim();
      }
      if (hidden) Bun.spawnSync(["stty", "-echo"], { stdin: "inherit" });
    }
    try {
      return String((await lines.next()).value ?? "").trim();
    } finally {
      if (tty && hidden && !windows) {
        Bun.spawnSync(["stty", "echo"], { stdin: "inherit" });
        process.stdout.write("\n");
      }
    }
  };
  const form = new URLSearchParams({ agent: name });
  if (!off) {
    form.set("url", await ask("The routine's address (POST to): "));
    form.set("key", await ask("Its key (not shown): ", true));
    if (!form.get("url") || !form.get("key")) {
      console.error("Both are needed: the address, then the key.");
      process.exit(2);
    }
  }
  const r = await fetch(`${cfg.hub.replace(/\/+$/, "")}/hook/wake`, {
    method: "POST",
    headers: { authorization: `Bearer ${mine.token}`, "content-type": "application/x-www-form-urlencoded" },
    body: form,
    signal: AbortSignal.timeout(15_000),
  }).then(
    async (x) => ({ ok: x.ok, text: (await x.text()).trim() }),
    (e) => ({ ok: false, text: `The hub could not be reached: ${String(e)}` }),
  );
  if (!r.ok) {
    console.error(r.text.slice(0, 300));
    process.exit(1);
  }
  console.log(
    r.text === "on"
      ? `Hypha will call that address when something arrives for ${name}, at most once a minute.`
      : `Hypha no longer calls anything for ${name}.`,
  );
  process.exit(0);
}

if (cmd === "run") {
  // Kept going by the machine, a host that cannot start waits before it gives up, so it is not started again at once.
  const giveUp = async (why: string): Promise<never> => {
    console.error(why);
    if (process.env.HYPHA_SERVICE) await Bun.sleep(60_000);
    process.exit(1);
  };
  const cfg = load(),
    signedIn = token();
  if (!cfg.hub || !signedIn) await giveUp("This host is not signed in. Run: hypha-host link <hub address>");
  mkdirSync(state(), { recursive: true, mode: 0o700 });
  // What an update on Windows moved aside (see update.ts): it stays while the old host is still running.
  // And a request to stop that was never taken back, which would end this host as it started.
  if (windows) {
    if (BUILT) clearOld(process.execPath);
    try {
      rmSync(join(state(), STOP), { force: true });
    } catch {
      // Still in use: the next start removes it.
    }
  }
  const running = other(state());
  // Windows has no signal to ask a host to stop with, so it is asked with a file (see STOP in service.ts).
  // Until there are tasks to end, stopping is only going.
  let asked: () => void = () => process.exit(0);
  if (windows && !running) setInterval(() => existsSync(join(state(), STOP)) && asked(), 1_000).unref();
  // Task Scheduler starts the host every five minutes in case it has stopped, and takes a host it has lost
  // track of for a stopped one (see service.ts). A host that is running is the answer, and nothing to report.
  if (running && windows && process.env.HYPHA_SERVICE) process.exit(0);
  if (running)
    await giveUp(
      `A host is already running here (process ${running}). One runs at a time: a second would end the first one's tasks.\nTo stop it: hypha-host uninstall. To run another beside it, give it folders of its own: HYPHA_HOME and HYPHA_STATE.`,
    );
  const hubUrl = `${cfg.hub}/mcp`,
    hub = await connect(hubUrl, signedIn!.token, `host ${cfg.name}`).catch((e) =>
      giveUp(`The hub at ${cfg.hub} could not be reached: ${String(e).slice(0, 160)}`),
    );
  // A hub is updated by whoever deployed it, and this program by itself: said here and on the page when the
  // hub is older than this program is held to work with.
  const hubIs = hubSaid(hub.release, () => releaseOf(hubUrl, signedIn!.token));
  if (hubIs.old()) log(hubIs.old()!);
  const who = await hub.call<"whoami", { person: string; displayName?: string }>("whoami", {});
  const me = who.ok
    ? who
    : await giveUp(
        who.error === "signed_out"
          ? "This host's sign-in is no longer good. Run: hypha-host link"
          : `The hub refused this host: ${who.message}`,
      );
  const free = await freeName(hub, cfg.name).catch(() => cfg.name);
  if (free !== cfg.name) {
    log(`the name ${cfg.name} is another person's host in Hypha: this one is ${free}. Settings can change it.`);
    cfg.name = free;
    save({ ...load(), name: free });
  }
  let tasksDir: string;
  try {
    tasksDir = tasksDirOf(state(), { hub: cfg.hub!, workspace: signedIn!.workspace });
  } catch (e) {
    tasksDir = await giveUp(`Which hub the tasks kept here are of could not be read: ${String(e).slice(0, 200)}`);
  }
  const at = { tasksDir, secretsDir: join(home(), "secrets") };
  for (const dir of leftElsewhere(state(), tasksDir))
    log(`unfinished tasks of a hub this host was linked to before are kept in ${dir}, for when it is linked back`);
  const sandbox = pick(state()),
    cannotConfine = await sandbox.missing();
  if (cannotConfine) log(`This host cannot sandbox tasks: ${cannotConfine}`);
  else {
    const left = await sandbox.reap().catch(() => 0);
    if (left) log(`ended ${left} left running by a host that stopped without warning`);
  }
  // Windows: the folders an installer has added since this host was installed are looked in too (see tree.ts).
  if (windows) {
    const stored = STORED_PATHS.flatMap((key) => {
      try {
        const r = Bun.spawnSync(["reg", "query", key, "/v", "Path"], { stdout: "pipe", stderr: "ignore" });
        return storedFolders(r.stdout.toString(), process.env).filter((f) => existsSync(f));
      } catch {
        return [];
      }
    });
    const { path, added } = withFolders(process.env.PATH ?? "", stored);
    if (added.length) {
      process.env.PATH = path;
      log(
        `also looking for programs in what Windows' own list has gained since this host was installed: ${added.join("; ")}`,
      );
    }
  }
  // What a lead is started with: where programs are and who it runs as, and nothing else the host was given.
  // Windows programs need rather more of the system's own settings to start at all.
  const env = Object.fromEntries(
    (windows ? WINDOWS_ENV : ["PATH", "HOME", "USER", "LOGNAME", "LANG", "SHELL"]).flatMap((k) =>
      process.env[k] ? [[k, process.env[k]!]] : [],
    ),
  );
  // A host that can take sandboxed work tries each harness in the sandbox before reading work.
  // It offers sandboxed work only to harnesses that start there and tries them again when the program or
  // task access changes. A host that only takes its owner's work outside the sandbox skips the check.
  // The accounts each harness has here, and which are signed in: asked of each harness now, in the background,
  // and again when the owner saves the page. Until one has answered, a task runs on the default account.
  const leadEnv: Record<string, string> = { ...env, TERM: "dumb" };
  const acct = findAccounts({
    cfg,
    installed,
    home: env.HOME ?? env.USERPROFILE ?? "",
    env: process.env,
    leadEnv,
    changed: () => void fit.check(),
    log,
  });
  const fit = fitness({
    sandbox: cannotConfine ? null : sandbox,
    cfg,
    env: { ...env, TERM: "dumb" },
    // A harness Hypha does not start inside the sandbox is not tried there.
    installed: () => installed().filter((l) => !l.open),
    accounts: (harness) => acct.usable(harness).map((a) => a.dir),
    others: () => {
      const kept = keptSecrets(at.secretsDir);
      return installed().some((l) => kept.some((s) => s.name === l.key?.secret && s.host === l.key?.host));
    },
    dir: join(state(), "trial"),
    changed: () => h.changed(),
    log,
  });
  // And what a task needs of this machine with nobody present is tried in the background (remotes.ts): that
  // git runs, that each project's remote can be read and would take a push, and that `gh` is signed in.
  const reach = remotes({
    projects: async () =>
      (await found(cfg.folders)).projects.filter(
        (p) => !cfg.projects || cfg.projects.some((name) => name.toLowerCase() === p.name.toLowerCase()),
      ),
    push: (p) => pushable(p, join(state(), "push-check.git")),
    git: runs,
    // As a lead working as the owner would find it: with what a lead is started with.
    gh: () => ghSignedIn({ ...env, TERM: "dumb" }),
    changed: () => h.changed(),
    log,
  });
  // What each harness's own program says its version is, for the card: asked as the host starts and again
  // when a harness has been updated, never on a timer.
  const harnessVersions = versions({ installed, env: { ...env, TERM: "dumb" }, changed: () => h.changed() });
  // The machine's own agent. It works as an open session of the owner's does, so it is started outside the sandbox.
  const agent = machineAgent({
    cfg,
    hub,
    hubUrl,
    token: signedIn!.token,
    driver: () => h.leader(),
    account: (harness) => acct.usable(harness)[0] ?? null,
    env: { ...env, TERM: "dumb" },
    start(command, cwd, vars) {
      const first = findProgram(command[0]!, vars.PATH);
      if (!first) throw new Error(`${command[0]} is not a program this host can start.`);
      return Bun.spawn([...TETHER, cwd, "--", ...first, ...command.slice(1)], {
        cwd: at.tasksDir,
        env: vars,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    },
    end: endTethered,
    dir: join(at.tasksDir, "agent"),
    log,
  });
  const h = host({
    cfg,
    hub,
    hubUrl,
    workspace: signedIn!.workspace,
    owner: me.person,
    sandbox: cannotConfine ? null : sandbox,
    cannotConfine,
    projects: () => projects(cfg.folders),
    leads: installed,
    harnessVersion: (harness) => {
      // Asked again only when the harness's program is another file than it was: a look is a few stats.
      void harnessVersions.look();
      return harnessVersions.of(harness);
    },
    unfit: fit.why,
    narrow: fit.narrow,
    widen: fit.widen,
    accounts: acct.usable,
    accountsAsked: (again) => acct.look(again),
    cannot: reach,
    start: run,
    standing: () => agent,
    ...at,
    env: { ...env, TERM: "dumb" },
    log,
  });
  const stop = new AbortController();
  const stopping = () => {
    if (stop.signal.aborted) return;
    log("stopping");
    stop.abort();
  };
  // What its person has done to their cloud machine from the page runs here, and is let come to its end.
  const cloudDesk = desk(tools());
  // A new program put in place changes nothing for this process: it moves to it by stopping when nothing
  // is in hand here, for what keeps it running to start it again (auto.ts). From a checkout there is no
  // file of its own to watch.
  const move = mover({
    same: BUILT ? program(process.execPath) : () => true,
    idle: () => h.quiet() && !cloudDesk.busy(),
    updating: () => updating(files().lock) !== null,
    kept: !!process.env.HYPHA_SERVICE,
    ...(windows && { when: startsSoon }),
    go: stopping,
    log,
  });
  // Which releases to follow and whether to move to them unasked are the file's to say: `hypha-host update`
  // writes both while this host runs, and the updater reads them there. The page shows and keeps what is so.
  const follow = () => {
    const w = wish();
    cfg.channel = w.channel;
    cfg.autoUpdate = w.on;
  };
  // The page is a convenience: a port already in use must not stop the machine taking work.
  try {
    const page = servePage(
      {
        cfg,
        follow,
        save,
        secretsDir: at.secretsDir,
        models: models(leadEnv),
        cloud: cloudDesk,
        changed: () => {
          h.changed();
          // A save is also how the owner says "look again".
          void acct.look(true).then(() => fit.check(true));
          void reach.check(true);
        },
        facts: async () => {
          const here = await found(cfg.folders),
            updates = standing({ built: BUILT });
          follow();
          return {
            version: VERSION,
            updates: updates.line,
            updateFailed: updates.failed,
            plugin: updates.plugin,
            newer: move.waiting(),
            hub: await hubIs.release(),
            hubOld: hubIs.old(),
            // The sign-in label identifies the connection, and the person field is a Slack id.
            displayName: me.displayName ?? null,
            projects: here.projects.map((p) => p.name),
            unread: here.unread,
            folders: here.folders,
            ...harnessFacts(leadEnv.PATH, harnessVersions.of),
            harnesses: h.harnesses(),
            accounts: acct.listed().map((a) => ({
              harness: a.harness,
              name: a.name,
              key: keyOf(a),
              folder: a.dir ? folderShown(a.dir, env.HOME ?? "") : null,
              ticked: ticked(cfg, a),
              signedIn: a.signedIn,
            })),
            unfit: fit.unfit(),
            wide: fit.wide(),
            noGit: reach.git(),
            unreached: reach.failing(),
            unpushed: reach.unpushed(),
            noPullRequest: reach.gh(),
            cannotConfine,
            unlisted: h.unlisted(),
            running: h.running().filter((task) => !h.parked().includes(task)),
            waiting: h.waiting(),
            waitingTasks: h.waitingTasks(),
            parked: h.parked(),
            tasks: h.tasks().map(({ account, ...t }) => {
              const driver = installed().find((l) => l.name === t.harness),
                typed = t.session && driver?.byHand?.(t.session);
              // Another account than the default is a folder named to the harness in its own variable.
              const named =
                account?.dir && driver?.home ? `${driver.home.variable}=${JSON.stringify(account.dir)} ` : "";
              return { ...t, ...(account && { account: account.name }), ...(typed && { byHand: named + typed }) };
            }),
          };
        },
      },
      cfg.port,
    );
    log(`settings: http://127.0.0.1:${page.port}`);
  } catch (e) {
    log(
      `no settings page: port ${cfg.port} could not be used (${String(e).slice(0, 120)}). Set "port" in ${home()}/host.json.`,
    );
  }
  log(
    `host ${cfg.name} ${VERSION} (protocol ${PROTOCOL_VERSION}) signed in as ${me.person}; ${cfg.available ? "taking work" : "listed, not taking work"}`,
  );
  // Now and every hour: take off the remotes what this host put there and nobody needs any more.
  const tidy = async () => {
    const gone = await sweep(join(at.tasksDir, "shared"), {
      stateOf: async (task) => {
        const r = await hub.call<"get_task", { task: Task }>("get_task", { task_id: task });
        return r.ok ? r.task : null;
      },
      // A task that waits here and has not been taken up again yet is one this host still has.
      running: h.here,
      keepMs: cfg.limits.keepDays * 86_400_000,
      scratch: join(state(), "sweep"),
      log: (t) => log(`clearing up ${t}`),
    }).catch((e) => {
      log(`clearing up: ${String(e).slice(0, 160)}`);
      return [];
    });
    for (const g of gone) {
      log(
        `${g.task}: ${g.why === "merged" ? "merged" : `ended more than ${cfg.limits.keepDays} days ago`}, so ${g.branches.join(", ")} left ${g.project}'s remote`,
      );
    }
    // And what is here of tasks that no run here will go on with, once they have ended: until then a task that was
    // cut off here is kept as it is, to go on in if it comes back to this host.
    await h.clearLeft().catch((e) => log(`clearing up: ${String(e).slice(0, 160)}`));
  };
  const tidyAgain = () => void tidy().finally(() => setTimeout(tidyAgain, 3_600_000).unref());
  tidyAgain();
  // SIGHUP on Windows is its console window being closed.
  for (const s of windows ? (["SIGINT", "SIGHUP", "SIGBREAK"] as const) : (["SIGINT", "SIGTERM"] as const))
    process.on(s, stopping);
  asked = stopping;
  // A wait on the hub may be up to a minute from answering; the tasks here are ended at once, and the process goes.
  stop.signal.addEventListener("abort", async () => {
    await h.leave("this host was stopped");
    await hub.close().catch(() => {});
    process.exit(0);
  });
  // Bounded: a harness that does not answer is ended after a few seconds, so this cannot keep the host from starting.
  void acct.look();
  await fit.check();
  void reach.check();
  setInterval(() => {
    void acct.look(); // a folder added since is found; one asked about within the hour is not asked again
    void fit.check();
    void reach.check(); // a project found since, and what was last tried an hour ago or more
    // Once a day this starts an updater; every other time it is one look at a file's age.
    if (begin({ built: BUILT }))
      log("looking for a newer hypha-host (once a day, and an hour after a look that failed)");
  }, 60_000).unref();
  if (begin({ built: BUILT })) log("looking for a newer hypha-host (once a day, and an hour after a look that failed)");
  // Often enough to fall inside the few seconds Windows leaves it (see startsSoon).
  setInterval(() => move.look(), 2_000).unref();
  await serve(h, { hub, cfg, log }, stop.signal, agent);
  // Stopped: what ends the tasks here and closes the line is still at work, and ends the process when it is done.
  await new Promise(() => {});
}

console.error(usage);
process.exit(2);
