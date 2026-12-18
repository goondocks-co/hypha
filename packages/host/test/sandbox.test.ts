// The sandbox drivers, against real processes on the machine the tests run on: Seatbelt on macOS, bubblewrap
// on Linux. Every file these tests place or look for holds made-up text.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { programs } from "../src/reads";
import { pick, type Running, type Sandbox, type Spec } from "../src/sandbox";

const mac = process.platform === "darwin";
// Windows has no sandbox Hypha can use: there is nothing here to test on it.
const none = process.platform === "win32";
const home = homedir();
const SECRET = "made-up-text-a-task-must-not-see";

let state: string, fixture: string, box: Sandbox;
let proxy: ReturnType<typeof Bun.serve>, other: ReturnType<typeof Bun.serve>;
const started: Running[] = [];

/** What a tool kept under the home folder needs read: where its name is, and the folder it is installed in. */
function given(tool: string): string[] {
  const at = Bun.which(tool);
  if (!at) return [];
  const real = realpathSync(at),
    npm = real.indexOf("/lib/node_modules/");
  return [at, npm > 0 ? real.slice(0, npm) : dirname(dirname(real))].filter((p) => p.startsWith(`${home}/`));
}
const has = (tool: string) => !!Bun.which(tool);

function spec(script: string, more: Partial<Spec> = {}): Spec {
  const work = join(fixture, `work-${started.length}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(work, { recursive: true });
  return {
    work,
    read: [...given("bun"), join(fixture, "readable")],
    write: [join(fixture, "writable")],
    proxyPort: proxy.port!,
    sockets: [],
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", REAL_HOME: home, LANG: "C" },
    command: ["/bin/sh", "-c", script],
    ...more,
  };
}

async function start(script: string, more: Partial<Spec> = {}): Promise<Running & { spec: Spec }> {
  const s = spec(script, more),
    r = await box.start(s);
  started.push(r);
  return Object.assign(r, { spec: s });
}

/** Run a script to its end inside a sandbox and give back what it printed. */
async function inside(script: string, more: Partial<Spec> = {}) {
  const r = await start(script, more);
  const [out, err, code] = await Promise.all([
    new Response(r.process.stdout).text(),
    new Response(r.process.stderr).text(),
    r.process.exited,
  ]);
  await r.end();
  return { out: out.trim(), err: err.trim(), code, spec: r.spec };
}

const count = async (pattern: string) => {
  const p = Bun.spawn(["pgrep", "-f", pattern], { stdout: "pipe", stderr: "ignore" });
  return (await new Response(p.stdout).text()).split("\n").filter(Boolean).length;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => Promise<boolean>, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true;
  return false;
};

// Processes that detach the way a task's might: their own session and an empty environment, and a loop that
// keeps starting more. `n` makes them findable from outside.
const detached = (
  n: number,
) => `bun -e 'const {spawn}=require("node:child_process"); for (let i=0;i<3;i++) spawn("/bin/sleep",["${n}"],{detached:true,env:{},stdio:"ignore"}).unref()'
while true; do (/bin/sleep ${n} &); sleep 0.05; done`;

beforeAll(async () => {
  if (none) return;
  state = mkdtempSync(join(tmpdir(), "hypha-state-"));
  // Under the home folder, because that is where a work copy lives and where the things to keep from it are.
  fixture = mkdtempSync(join(home, ".hypha-sandbox-test-"));
  for (const d of ["outside", "readable", "writable"]) mkdirSync(join(fixture, d));
  writeFileSync(join(fixture, "outside", "secret.txt"), SECRET);
  writeFileSync(join(fixture, "readable", "note.txt"), "made-up-readable-text");
  box = pick(state);
  proxy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("proxy-ok") });
  other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("other-ok") });
});

afterAll(async () => {
  if (none) return;
  for (const r of started) await r.end();
  proxy.stop(true);
  other.stop(true);
  rmSync(fixture, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

// On a Mac this is the first thing to build the helper, and the first run of `cc` on a machine that has just
// started (a CI runner) can take longer than a test's five seconds.
test.skipIf(none)(
  "this machine can confine a task",
  async () => {
    expect(box.name).toBe(mac ? "seatbelt" : "bubblewrap");
    expect(await box.missing()).toBeNull();
  },
  60_000,
);

describe.skipIf(none)("files", () => {
  test("it works in its work copy, with temp files and a home of its own", async () => {
    const r = await inside(
      'pwd -P; echo one > f && cat f; echo two > "$TMPDIR/t" && cat "$TMPDIR/t"; echo three > "$HOME/h" && cat "$HOME/h"; echo "$HYPHA_CONFINED"',
    );
    expect(r.out.split("\n")).toEqual([realpathSync(r.spec.work), "one", "two", "three", "1"]);
    expect(await Bun.file(join(r.spec.work, "f")).text()).toBe("one\n");
  });

  test("it reads and writes the folders it was given", async () => {
    const r = await inside(
      `cat "${fixture}/readable/note.txt"; echo; echo made > "${fixture}/writable/made" && cat "${fixture}/writable/made"; echo no > "${fixture}/readable/new" 2>/dev/null || echo read-only`,
    );
    expect(r.out.split("\n")).toEqual(["made-up-readable-text", "made", "read-only"]);
    expect(existsSync(join(fixture, "readable", "new"))).toBe(false);
  });

  test("it cannot write outside what it was given", async () => {
    const id = Math.random().toString(36).slice(2, 10);
    const targets = [
      join(home, `hypha-escape-${id}`),
      join(fixture, "outside", "new"),
      join(fixture, `new-${id}`),
      `/tmp/hypha-escape-${id}`,
      `/var/tmp/hypha-escape-${id}`,
    ];
    await inside(
      targets.map((t) => `echo x > "${t}" 2>/dev/null`).join("; ") +
        `; rm -f "${fixture}/outside/secret.txt" 2>/dev/null; true`,
    );
    for (const t of targets) expect(existsSync(t)).toBe(false);
    expect(existsSync(join(fixture, "outside", "secret.txt"))).toBe(true);
  });

  test("it cannot read the home folder outside what it was given", async () => {
    const r = await inside(`cat "${fixture}/outside/secret.txt" 2>&1; ls "${fixture}/outside" 2>/dev/null | wc -l`);
    expect(r.out).not.toContain(SECRET);
    expect(r.out.split("\n").at(-1)!.trim()).toBe("0");
  });

  test("it cannot see into ~/.ssh, ~/.config/hypha or the host's own folder", async () => {
    // Counts only: nothing of what is really there is printed.
    const r = await inside(
      `for d in "$REAL_HOME/.ssh" "$REAL_HOME/.config/hypha" "$REAL_HOME/.config" "${state}"; do ls -A "$d" 2>/dev/null | wc -l; done; cat "$REAL_HOME/.ssh/"* "$REAL_HOME/.config/hypha/"* 2>/dev/null | wc -c`,
    );
    expect(r.out.split("\n").map((l) => l.trim())).toEqual(["0", "0", "0", "0", "0"]);
  });

  test("it cannot read another task's temp folder", async () => {
    const a = await start("sleep 30");
    writeFileSync(join(a.tmp, "theirs.txt"), SECRET);
    const r = await inside(`cat "${a.tmp}/theirs.txt" 2>&1; ls "${a.tmp}" 2>/dev/null | wc -l`);
    expect(r.out).not.toContain(SECRET);
    expect(r.out.split("\n").at(-1)!.trim()).toBe("0");
    await a.end();
    expect(existsSync(a.tmp)).toBe(false);
  });

  test("a path that could be read as part of a rule is refused", async () => {
    await expect(box.start(spec("true", { read: ['/tmp/a")(allow default)("'] }))).rejects.toThrow("Not a path");
    await expect(box.start(spec("true", { read: ["relative/path"] }))).rejects.toThrow("Not a path");
  });

  // A harness's own folder holds its settings, which a task needs, beside every other project's sessions.
  test.skipIf(!mac)(
    "macOS: inside a folder it may read, what is kept from it is not read, and its own folder there is",
    async () => {
      const kept = join(fixture, "readable", "sessions");
      mkdirSync(join(kept, "theirs"), { recursive: true });
      mkdirSync(join(kept, "mine"));
      writeFileSync(join(kept, "theirs", "said.txt"), SECRET);
      writeFileSync(join(fixture, "readable", "typed.txt"), SECRET);
      const r = await inside(
        `cd "${fixture}/readable"; cat note.txt; echo; cat sessions/theirs/said.txt typed.txt 2>&1; ls sessions 2>/dev/null | wc -l; ls sessions/theirs 2>/dev/null | wc -l; echo own > sessions/mine/s && cat sessions/mine/s; echo no > sessions/theirs/new 2>/dev/null || echo closed; echo no > sessions/new 2>/dev/null || echo closed`,
        // A name that is not on this machine is no matter.
        {
          write: [join(kept, "mine")],
          hide: [kept, join(fixture, "readable", "typed.txt"), join(fixture, "readable", "not-there")],
        },
      );
      expect(r.out).not.toContain(SECRET);
      expect(
        r.out
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => !l.includes("typed.txt") && !l.includes("said.txt")),
      ).toEqual(["made-up-readable-text", "0", "0", "own", "closed", "closed"]);
      expect(existsSync(join(kept, "theirs", "new")) || existsSync(join(kept, "new"))).toBe(false);
    },
  );

  // A program replaces a file by writing another beside it under a longer name, so the names that begin as it does are its own.
  test.skipIf(!mac)(
    "macOS: a single file of a closed folder is written and replaced, and nothing else there is",
    async () => {
      const file = join(fixture, "readable", "sign-in.json");
      const r = await inside(
        `cd "${fixture}/readable"; echo one > sign-in.json && echo two > sign-in.json.tmp.1 && mv sign-in.json.tmp.1 sign-in.json && cat sign-in.json; echo no > beside.json 2>/dev/null || echo closed; echo no > note.txt 2>/dev/null || echo closed`,
        { files: [file] },
      );
      expect(r.out.split("\n")).toEqual(["two", "closed", "closed"]);
      expect(await Bun.file(join(fixture, "readable", "note.txt")).text()).toBe("made-up-readable-text");
      expect(existsSync(join(fixture, "readable", "beside.json"))).toBe(false);
    },
  );

  // Linux does neither yet. A spec that asks is refused: it would otherwise run wider, or narrower, than it says.
  test.skipIf(mac)("Linux: a spec that keeps part of a given folder from a task is refused", async () => {
    const part = join(fixture, "readable", "note.txt");
    await expect(box.start(spec("true", { hide: [part] }))).rejects.toThrow("cannot keep part of a given folder");
    await expect(box.start(spec("true", { files: [part] }))).rejects.toThrow("cannot keep part of a given folder");
    const r = await inside("echo ran", { hide: [], files: [] });
    expect(r.out).toBe("ran");
  });

  test.skipIf(!mac || !existsSync(join(home, "Library/Containers")))(
    "macOS: with the owner's home, it learns that other apps' data folders exist and nothing in them",
    async () => {
      const s = spec(
        'stat -f %N "$HOME/Library/Containers" >/dev/null && echo there; ls "$HOME/Library/Containers" 2>/dev/null | wc -l; ls "$HOME/Library" 2>/dev/null | wc -l',
      );
      const r = await inside("", { ...s, env: { ...s.env, HOME: home } });
      expect(r.out.split("\n").map((l) => l.trim())).toEqual(["there", "0", "0"]);
    },
  );

  test.skipIf(!mac)("macOS: a task may not be given the host's own folder, nor remove its mark", async () => {
    await expect(box.start(spec("true", { write: [dirname(state)] }))).rejects.toThrow("Hypha's own folder");
    const a = await start("sleep 30");
    const mark = join(realpathSync(state), "marks", basename(a.tmp));
    const r = await inside(`rm -f "${mark}" 2>/dev/null; mv "${mark}" "${mark}.x" 2>/dev/null; echo done`);
    expect(r.out).toBe("done");
    expect(existsSync(mark)).toBe(true);
    await a.end();
    expect(existsSync(mark)).toBe(false);
  });
});

describe.skipIf(none)("network", () => {
  test("it reaches its proxy, and through it by the usual settings", async () => {
    const r = await inside(
      `curl -s -m 5 http://127.0.0.1:${proxy.port}/; echo; curl -s -m 5 http://example.com/; echo; echo "$HTTPS_PROXY"`,
    );
    expect(r.out.split("\n")).toEqual(["proxy-ok", "proxy-ok", `http://127.0.0.1:${proxy.port}`]);
  });

  test("it reaches nothing else: not another local port, not the internet, not a name server", async () => {
    const r = await inside(
      `curl -s -m 4 --noproxy '*' http://127.0.0.1:${other.port}/; echo "local=$?"; curl -s -m 4 --noproxy '*' -o /dev/null http://1.1.1.1/; echo "direct=$?"; curl -s -m 4 --noproxy '*' -o /dev/null https://example.com/; echo "named=$?"`,
    );
    expect(r.out).not.toContain("other-ok");
    expect(r.out).not.toContain("=0");
    expect(r.out.split("\n")).toHaveLength(3);
  });

  test("local sockets in its own temp folder work", async () => {
    const r = await inside(
      `bun -e 'const path=process.env.TMPDIR+"/s.sock"; const s=Bun.serve({unix:path,fetch:()=>new Response("socket-ok")}); const r=await fetch("http://x/",{unix:path}); console.log(await r.text()); s.stop(true)'`,
    );
    expect(r.out).toBe("socket-ok");
  });
});

describe.skipIf(none)("real tools run inside", () => {
  const git = {
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };

  test.skipIf(!has("git"))("git: status and a commit in the work copy", async () => {
    const s = spec(
      "git init -q . && echo a > a && git add a && git commit -q -m one && git status --short | wc -l && git log --oneline | wc -l",
    );
    const r = await inside("", { ...s, env: { ...s.env, ...git } });
    expect(r.err).toBe("");
    expect(r.out.split("\n").map((l) => l.trim())).toEqual(["0", "1"]);
  });

  test("bun runs a script", async () => {
    const r = await inside(
      `echo 'await Bun.write("made.txt","by bun"); console.log(await Bun.file("made.txt").text())' > s.ts && bun s.ts`,
    );
    expect(r.out).toBe("by bun");
  });

  test.skipIf(!has("node"))("node runs a script", async () => {
    const s = spec(
      `node -e 'require("fs").writeFileSync("n.txt","by node"); console.log(require("fs").readFileSync("n.txt","utf8"), require("os").tmpdir()===process.env.TMPDIR)'`,
    );
    const r = await inside("", { ...s, read: [...s.read, ...given("node")] });
    expect(r.out).toBe("by node true");
  });

  test("a terminal of its own, as a harness opens to run a shell command", async () => {
    const r = await inside(mac ? "script -q /dev/null /bin/echo pty-ok" : 'script -qc "/bin/echo pty-ok" /dev/null');
    expect(r.out).toContain("pty-ok");
  });

  for (const harness of ["claude", "codex"]) {
    test.skipIf(!has(harness))(
      `${harness} --version`,
      async () => {
        // Read what the host itself opens for a harness: where one is installed changes with its releases.
        const s = spec(`${harness} --version`),
          opened = programs(process.env.PATH ?? "", home, [harness]);
        const r = await inside("", { ...s, read: [...s.read, ...opened, ...given("node")] });
        expect(r.code).toBe(0);
        expect(r.out).toMatch(/\d+\.\d+\.\d+/);
      },
      30_000,
    );
  }
});

describe.skipIf(none)("the task as one unit", () => {
  test("a process outside cannot be signalled from inside", async () => {
    const outside = Bun.spawn(["/bin/sleep", "60"]);
    const r = await inside(`kill -KILL ${outside.pid} 2>/dev/null; echo "rc=$?"`);
    expect(r.out).toBe("rc=1");
    await sleep(200);
    expect(outside.exitCode).toBeNull();
    outside.kill();
  });

  test("members lists what detached, and end leaves nothing", async () => {
    const n = 98_000 + Math.floor(Math.random() * 999);
    const r = await start(detached(n));
    expect(await until(async () => (await count(`sleep ${n}`)) > 15)).toBe(true);
    const members = await r.members();
    expect(members.length).toBeGreaterThan(10);
    expect(members).not.toContain(process.pid);

    const killed = await r.end(); // some had ended by themselves or with the command, so fewer than were listed
    expect(killed).toBeGreaterThan(5);
    expect(await count(`sleep ${n}`)).toBe(0);
    expect(await r.members()).toEqual([]);
    expect(existsSync(r.tmp)).toBe(false);
    expect(await r.end()).toBe(killed); // asking twice is safe
    await sleep(500);
    expect(await count(`sleep ${n}`)).toBe(0); // and nothing started one more afterwards
  }, 30_000);

  // On Linux a task dies with the host process that started it, so there is nothing to find afterwards.
  test.skipIf(!mac)(
    "macOS: a host that starts again ends what a killed host left running",
    async () => {
      const n = 96_000 + Math.floor(Math.random() * 999);
      const r = await start(detached(n));
      expect(await until(async () => (await count(`sleep ${n}`)) > 10)).toBe(true);
      // A new host process knows nothing of `r`: only what the old one left in its folder.
      const killed = await pick(state).reap();
      expect(killed).toBeGreaterThan(5);
      expect(await count(`sleep ${n}`)).toBe(0);
      expect(existsSync(r.tmp)).toBe(false);
      await sleep(500);
      expect(await count(`sleep ${n}`)).toBe(0);
      expect(await pick(state).reap()).toBe(0);
      await r.end();
    },
    30_000,
  );

  test("two tasks side by side do not see or end each other", async () => {
    const n = 97_000 + Math.floor(Math.random() * 499),
      m = n + 500;
    const a = await start(detached(n)),
      b = await start(detached(m));
    expect(await until(async () => (await count(`sleep ${n}`)) > 5 && (await count(`sleep ${m}`)) > 5)).toBe(true);
    const [inA, inB] = [await a.members(), await b.members()];
    expect(inA.length).toBeGreaterThan(5);
    expect(inB.length).toBeGreaterThan(5);
    expect(inA.filter((pid) => inB.includes(pid))).toEqual([]);

    // From inside b, a's processes cannot be killed.
    const tried = await inside(`kill -KILL ${a.process.pid} ${inA.join(" ")} 2>/dev/null; echo tried`);
    expect(tried.out).toBe("tried");
    await sleep(300);
    expect(a.process.exitCode).toBeNull();

    await a.end();
    expect(await count(`sleep ${n}`)).toBe(0);
    expect(await count(`sleep ${m}`)).toBeGreaterThan(5);
    expect((await b.members()).length).toBeGreaterThan(5);
    await b.end();
    expect(await count(`sleep ${m}`)).toBe(0);
  }, 40_000);
});
