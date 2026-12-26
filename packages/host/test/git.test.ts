import { nameOf, type TaskState } from "@hypha/protocol";
import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  putBack,
  bringAlong,
  emptyOld,
  GitError,
  branchOf,
  collect,
  found,
  git,
  handBack,
  hostOf,
  plain,
  prepare,
  projects,
  pushable,
  reachable,
  runs,
  remember,
  rememberMoved,
  share,
  stalled,
  sweep,
  unattended,
  unmerged,
} from "../src/git";
import { inSh } from "./shell";

const sh = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.test",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.test",
    },
  });
  if (r.exitCode) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};
const commit = (dir: string, file: string, text: string) => {
  writeFileSync(join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", `add ${file}`);
  return sh(dir, "rev-parse", "HEAD");
};

/** A remote (a bare repository standing in for one), and a person's checkout of it. */
function world() {
  const top = mkdtempSync(join(tmpdir(), "hypha-git-")),
    remote = join(top, "remotes", "acme", "app.git"),
    checkout = join(top, "code", "app");
  sh(top, "init", "-q", "--bare", "-b", "main", remote);
  sh(top, "clone", "-q", remote, checkout);
  sh(checkout, "config", "user.name", "Pat Example");
  sh(checkout, "config", "user.email", "pat@example.test");
  commit(checkout, "README.md", "hello\n");
  sh(checkout, "push", "-q", "origin", "main");
  return { top, remote, checkout, project: { name: "acme/app", path: checkout, remote } };
}

describe("projects", () => {
  it("names a project from its remote, whatever the address looks like", () => {
    for (const r of [
      "git@example.test:acme/app.git",
      "https://example.test/acme/app",
      "ssh://git@example.test/acme/app.git/",
      "/srv/git/acme/app.git",
    ])
      expect(nameOf(r)).toBe("acme/app");
    // Azure DevOps: one name for a project, however it was cloned.
    for (const [address, name] of [
      ["https://dev.azure.com/org/My%20Team/_git/app", "My-Team/app"],
      ["git@ssh.dev.azure.com:v3/org/My%20Team/app", "My-Team/app"],
      ["https://dev.azure.com/org/M%C3%BCnchen/_git/app", "M-nchen/app"],
      ["git@ssh.dev.azure.com:v3/org/München/app", "M-nchen/app"],
      ["https://org@dev.azure.com/org/_git/app", "app/app"],
      ["git@ssh.dev.azure.com:v3/org/app/app", "app/app"],
      ["https://org.visualstudio.com/_git/app", "app/app"],
      ["https://org.visualstudio.com/DefaultCollection/team/_git/app", "team/app"],
      ["org@vs-ssh.visualstudio.com:v3/org/team/app", "team/app"],
    ] as const)
      expect(nameOf(address)).toBe(name);
  });
  it("finds the checkouts under a folder", async () => {
    const w = world();
    expect(await projects([join(w.top, "code")])).toEqual([w.project]);
  });
  it("says which folder it could not look in and why, and still finds the projects in the others", async () => {
    const w = world(),
      file = join(w.top, "notes.txt");
    writeFileSync(file, "not a folder\n");
    const r = await found([file, join(w.top, "gone"), "code", join(w.top, "code")]);
    expect(r.projects).toEqual([w.project]);
    expect(r.unread).toEqual([
      { folder: file, why: "it is a file, not a folder" },
      { folder: join(w.top, "gone"), why: "there is no such folder" },
      { folder: "code", why: "give the folder's full path, from the top" },
    ]);
    expect(r.folders).toEqual([...r.unread, { folder: join(w.top, "code"), projects: 1 }]);
    const overlapping = await found([join(w.top, "code"), w.checkout, join(w.top, "remotes")]);
    expect(overlapping.projects).toEqual([w.project]);
    expect(overlapping.folders).toEqual([
      { folder: join(w.top, "code"), projects: 1 },
      { folder: w.checkout, projects: 1 },
      { folder: join(w.top, "remotes"), projects: 0 },
    ]);
    expect(await projects([file, join(w.top, "code")])).toEqual([w.project]);
  });
});

describe("git with nobody present", () => {
  it("lets nothing ask a question, and leaves the owner's own choice of ssh as it is", () => {
    expect(unattended({ PATH: "/usr/bin" }, "")).toEqual({
      PATH: "/usr/bin",
      GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=30 -o ServerAliveInterval=15 -o ServerAliveCountMax=4",
      GIT_HTTP_KEEPALIVE_IDLE: "15",
      GIT_HTTP_KEEPALIVE_INTERVAL: "15",
      GIT_HTTP_KEEPALIVE_COUNT: "4",
      GIT_HTTP_LOW_SPEED_LIMIT: "1",
      GIT_HTTP_LOW_SPEED_TIME: "60",
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    });
    // Theirs, wherever they said it: nothing is put in its place or added to it.
    expect(unattended({ GIT_SSH_COMMAND: "ssh -i ~/.ssh/work" }, "").GIT_SSH_COMMAND).toBe("ssh -i ~/.ssh/work");
    expect(unattended({ GIT_SSH: "/usr/local/bin/my-ssh" }, "").GIT_SSH_COMMAND).toBeUndefined();
    expect(unattended({}, "ssh -F ~/.ssh/other").GIT_SSH_COMMAND).toBeUndefined();
    expect(unattended({ GIT_TERMINAL_PROMPT: "1", GCM_INTERACTIVE: "always" }, "x")).toMatchObject({
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    });
  });

  it("ends a read that has gone quiet, never a push, and leaves the owner's own limits as they are", () => {
    const pace = (e: Record<string, string | undefined>) => [e.GIT_HTTP_LOW_SPEED_LIMIT, e.GIT_HTTP_LOW_SPEED_TIME];
    expect(pace(unattended({}, ""))).toEqual(["1", "60"]);
    // A push: the server may check it for minutes after the last byte and say nothing meanwhile.
    expect(pace(unattended({}, "", false))).toEqual([undefined, undefined]);
    // Theirs, from their git settings or from the environment: nothing is put in its place or beside it.
    expect(pace(unattended({}, "", true, true))).toEqual([undefined, undefined]);
    expect(pace(unattended({ GIT_HTTP_LOW_SPEED_TIME: "300" }, ""))).toEqual([undefined, "300"]);
    expect(unattended({ GIT_HTTP_KEEPALIVE_IDLE: "120" }, "")).toMatchObject({
      GIT_HTTP_KEEPALIVE_IDLE: "120",
      GIT_HTTP_KEEPALIVE_INTERVAL: "15",
    });
    // A push still finds a dead connection, by the system's keep-alive and by ssh's.
    expect(unattended({}, "", false)).toMatchObject({ GIT_HTTP_KEEPALIVE_COUNT: "4" });
    expect(unattended({}, "", false).GIT_SSH_COMMAND).toContain("ServerAliveInterval=15");
  });

  it("says in plain words that a remote went quiet, whoever noticed", () => {
    expect(
      stalled(
        "fatal: unable to access 'https://example.test/acme/app.git/': Operation too slow. Less than 1 bytes/sec transferred the last 60 seconds",
      ),
    ).toBe("the remote stopped answering for 60 seconds");
    expect(stalled("Timeout, server example.test not responding.\nfatal: the remote end hung up unexpectedly")).toBe(
      "the remote stopped answering",
    );
    for (const said of [
      "ssh: connect to host example.test port 22: Operation timed out",
      "Connection timed out during banner exchange",
      "fatal: unable to access 'https://example.test/': SSL connection timeout",
      "fatal: unable to access 'https://example.test/': Recv failure: Operation timed out",
    ])
      expect(stalled(said)).toBe("the remote did not answer in time");
    // A remote that answered, and said no.
    expect(stalled("remote: Permission to acme/app.git denied to pat.")).toBeNull();
    expect(stalled("fatal: repository 'https://example.test/acme/app.git/' not found")).toBeNull();
  });

  it("knows which machine a remote is on, and that a folder is on none", () => {
    expect(hostOf("git@example.test:acme/app.git")).toBe("example.test");
    expect(hostOf("example.test:acme/app.git")).toBe("example.test");
    expect(hostOf("ssh://git@example.test:2222/acme/app.git")).toBe("example.test");
    expect(hostOf("https://someone:made-up-password@example.test/acme/app.git")).toBe("example.test");
    expect(hostOf("https://[2001:db8::1]:8443/acme/app.git")).toBe("[2001:db8::1]");
    for (const folder of ["/code/app.git", "./app.git", "C:\\code\\app.git", "C:/code/app.git", "file:///code/app.git"])
      expect(hostOf(folder)).toBeNull();
  });

  describe("when the remote never answers", () => {
    // An ssh that waits, as a real one waits for a passphrase nobody is there to type. It outlives git, and
    // holds git's output open while it does: a call that waited for that output would wait as long.
    const waiting = { GIT_SSH_COMMAND: 'sh -c "sleep 6"' };
    const withEnv = async <T>(vars: Record<string, string>, body: () => Promise<T>): Promise<T> => {
      const before = Object.keys(vars).map((k) => [k, process.env[k]] as const);
      Object.assign(process.env, vars);
      try {
        return await body();
      } finally {
        for (const [k, v] of before) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    };

    it("says it ran out of time and which machine it was waiting for, not that git ended with a number", async () => {
      const w = world();
      sh(w.checkout, "remote", "set-url", "origin", "ssh://git@example.test/acme/app.git");
      const began = Date.now();
      const said = await withEnv(waiting, () =>
        git(w.checkout, ["ls-remote", "--symref", "origin", "HEAD"], 1_000).then(
          () => "it answered",
          (e) => String(e.message),
        ),
      );
      expect(said).toBe("git ls-remote: timed out after 1 s waiting for example.test");
      expect(Date.now() - began).toBeLessThan(5_000); // not the six seconds its ssh went on for
    }, 20_000);

    it("says the same of a project whose remote is asked when the host starts, and nothing of one that answers", async () => {
      const w = world();
      expect(await reachable(w.project)).toBeNull();
      const far = { ...w.project, remote: "git@example.test:acme/app.git" };
      expect(await withEnv(waiting, () => reachable(far, 1_000))).toBe(
        "it did not answer within 1 seconds (example.test)",
      );
      // One that answers no: git's own last line.
      expect(await reachable({ ...w.project, remote: join(w.top, "no-such.git") })).toMatch(
        /repository|does not exist|not found/i,
      );
    }, 20_000);

    /**
     * A remote that takes the connection and then says nothing, as GitHub once did to a host for four minutes
     * in the middle of a task's fetch. The owner's own limit, set here in the environment, is short so the
     * test is: the host's is a minute, and is the same setting.
     */
    const silent = () => Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
    const soon = { GIT_HTTP_LOW_SPEED_LIMIT: "1", GIT_HTTP_LOW_SPEED_TIME: "2" };

    it("ends a call whose remote took the connection and then went quiet, long before its time is up", async () => {
      const server = silent();
      try {
        const began = Date.now();
        const e: GitError = await withEnv(soon, () =>
          git(null, ["ls-remote", `http://127.0.0.1:${server.port}/acme/app.git`], 60_000).then(
            () => {
              throw new Error("it answered");
            },
            (e) => e,
          ),
        );
        expect(e.message).toBe("git ls-remote: the remote stopped answering for 2 seconds (127.0.0.1)");
        expect(e.network).toBe(true);
        expect(Date.now() - began).toBeLessThan(30_000);
      } finally {
        server.stop(true);
      }
    }, 60_000);

    it("ends what git started with it when it gives up on a call, so nothing is left holding the connection", async () => {
      // git speaks https through a program of its own. Ended alone, git leaves that one with its connection open.
      let open = 0;
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: { open: () => void open++, close: () => void open--, data() {} },
      });
      try {
        // The owner's own limit, far off: the call's own time is what gives up here.
        const said = await withEnv({ GIT_HTTP_LOW_SPEED_LIMIT: "1", GIT_HTTP_LOW_SPEED_TIME: "600" }, () =>
          git(null, ["ls-remote", `http://127.0.0.1:${server.port}/acme/app.git`], 2_000).then(
            () => "it answered",
            (e) => String(e.message),
          ),
        );
        expect(said).toBe("git ls-remote: timed out after 2 s waiting for 127.0.0.1");
        for (let n = 0; n < 50 && open > 0; n++) await Bun.sleep(100);
        expect(open).toBe(0);
      } finally {
        server.stop(true);
      }
    }, 30_000);

    it("keeps what it tries ahead of time from a forge while a task's own call to it is under way", async () => {
      // When each request reached the forge, and for which project. Counting open connections instead reads
      // two on Windows now and then: a call that was given up on is gone before the forge sees its
      // connection close, and the next call is already there.
      const asked: { name: string; at: number }[] = [];
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          data(_socket, bytes) {
            const name = /\/acme\/(\w+)\.git/.exec(Buffer.from(bytes).toString("latin1"))?.[1];
            if (name) asked.push({ name, at: Date.now() });
          },
        },
      });
      const w = world(),
        far = (name: string) => ({ ...w.project, remote: `http://127.0.0.1:${server.port}/acme/${name}.git` });
      try {
        // A task's copy asks the forge twice, two seconds each. A try of another project there waits for the
        // call that is under way when it is asked for.
        const [copy, tried] = await withEnv(soon, async () => {
          const copying = prepare(far("app"), "T-64", join(w.top, "tasks", "T-64")).then(
            () => "it was made",
            (e) => String(e.message),
          );
          // The try is asked for once the copy's first call has reached the forge, not after some milliseconds:
          // on a slow machine the copy has not begun to speak to the forge by then, and a try that finds no
          // call under way rightly goes ahead.
          for (let n = 0; n < 2_000 && !asked.some((a) => a.name === "app"); n++) await Bun.sleep(10);
          const tried = await reachable(far("site"), 10_000);
          return [await copying, tried] as const;
        });
        expect(copy).toContain("the remote stopped answering");
        expect(tried).toBe("the remote stopped answering for 2 seconds");
        const app = asked.filter((a) => a.name === "app"),
          site = asked.filter((a) => a.name === "site");
        expect(app.length).toBe(2);
        expect(site.length).toBe(1);
        // What the host promises: a try asked for while a task's call to that forge is under way does not
        // reach the forge until that call has ended. The copy's first call holds it for two seconds of quiet
        // and the try was asked for as soon as that call reached the forge, so without the wait it arrives
        // right after it.
        // Nothing is held about the copy's second call: a task's own call never waits for a try, so on a slow
        // machine the try takes its turn between the two, or runs beside the second.
        expect(site[0]!.at - app[0]!.at).toBeGreaterThanOrEqual(1_500);
      } finally {
        server.stop(true);
      }
    }, 60_000);

    it("asks once more for a task's copy when the remote went quiet, and says why first", async () => {
      const w = world(),
        server = silent(),
        root = join(w.top, "tasks", "T-60"),
        whys: string[] = [];
      try {
        // The connection is back at the second asking.
        const work = await withEnv(soon, () =>
          prepare(
            { ...w.project, remote: `http://127.0.0.1:${server.port}/acme/app.git` },
            "T-60",
            root,
            [],
            undefined,
            (why) => {
              whys.push(why);
              sh(join(root, "host.git"), "remote", "set-url", "origin", w.remote);
            },
          ),
        );
        expect(whys).toEqual(["git ls-remote: the remote stopped answering for 2 seconds (127.0.0.1)"]);
        expect(work).toMatchObject({ branch: "hypha/t-60", base: "main" });
        expect(existsSync(join(work.dir, "README.md"))).toBe(true);
      } finally {
        server.stop(true);
      }
    }, 60_000);

    it("fails a task's copy after the second asking, in words that say what happened", async () => {
      const w = world(),
        server = silent(),
        whys: string[] = [];
      try {
        const said = await withEnv(soon, () =>
          prepare(
            { ...w.project, remote: `http://127.0.0.1:${server.port}/acme/app.git` },
            "T-61",
            join(w.top, "tasks", "T-61"),
            [],
            undefined,
            (why) => whys.push(why),
          ).then(
            () => "it was made",
            (e) => String(e.message),
          ),
        );
        expect(said).toBe("git ls-remote: the remote stopped answering for 2 seconds (127.0.0.1)");
        expect(whys).toHaveLength(1);
      } finally {
        server.stop(true);
      }
    }, 60_000);

    it("does not ask again a remote that answered no, or one that answered", async () => {
      const w = world(),
        whys: string[] = [];
      const again = (why: string) => void whys.push(why);
      await expect(
        prepare({ ...w.project, remote: join(w.top, "no-such.git") }, "T-62", join(w.top, "a"), [], undefined, again),
      ).rejects.toThrow(/repository|does not exist|not found/i);
      await prepare(w.project, "T-63", join(w.top, "b"), [], undefined, again);
      expect(whys).toEqual([]);
    });

    it("leaves a fetch's progress out of what it says went wrong, and knows a connection that broke", async () => {
      // What a fetch asked for its progress leaves behind when the connection breaks in the middle.
      const broke =
        "!printf 'remote: Counting objects: 50%% (1/2)\\rremote: Counting objects: 100%% (2/2), done.\\nReceiving objects:  40%% (2/5)\\rfatal: early EOF\\n' >&2; exit 1";
      const e: GitError = await git(null, ["-c", `alias.broke=${broke}`, "broke"]).then(
        () => {
          throw new Error("it ended well");
        },
        (e) => e,
      );
      expect(e.message).toBe("git -c: fatal: early EOF");
      expect(e.network).toBe(true);
    });
  });
});

describe("trying, before a task needs it, what a task needs of git", () => {
  /** Run with these in the environment git is started with, and put it back as it was. */
  const withEnv = async <T>(vars: Record<string, string>, body: () => Promise<T>): Promise<T> => {
    const before = Object.keys(vars).map((k) => [k, process.env[k]] as const);
    Object.assign(process.env, vars);
    try {
      return await body();
    } finally {
      for (const [k, v] of before) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
  /** Git with no settings of the person's or the machine's: so no sign-in kept anywhere, as on a machine never set up. */
  const neverSetUp = (top: string) => {
    writeFileSync(join(top, "no-settings"), "");
    return { GIT_CONFIG_GLOBAL: join(top, "no-settings"), GIT_CONFIG_NOSYSTEM: "1" };
  };

  it("says whether git runs at all, and that there is none when there is none", async () => {
    expect(await runs()).toBeNull();
    const nowhere = mkdtempSync(join(tmpdir(), "hypha-no-git-"));
    expect(await withEnv({ PATH: nowhere }, runs)).toBe("no `git` program was found on this host's PATH");
  });

  it("asks a remote whether it would take a push, and sends and leaves nothing", async () => {
    const w = world(),
      scratch = join(w.top, "state", "push-check.git"),
      refs = (dir: string) => sh(dir, "for-each-ref", "--format=%(refname) %(objectname)"),
      before = { remote: refs(w.remote), checkout: refs(w.checkout), config: sh(w.checkout, "config", "--list") };
    expect(await pushable(w.project, scratch)).toBeNull();
    // Asked by several at once, and again later, with the one commit made for it.
    const made = refs(scratch);
    expect(await Promise.all([pushable(w.project, scratch), pushable(w.project, scratch)])).toEqual([null, null]);
    expect(refs(scratch)).toBe(made);
    expect(made).toMatch(/^refs\/heads\/check [0-9a-f]{40}$/);
    // Nothing reached the remote, and the person's checkout was not gone into.
    expect(refs(w.remote)).toBe(before.remote);
    expect(refs(w.checkout)).toBe(before.checkout);
    expect(sh(w.checkout, "config", "--list")).toBe(before.config);
    expect(sh(w.checkout, "status", "--porcelain")).toBe("");
    // One that is not there says so in git's words.
    expect(await pushable({ ...w.project, remote: join(w.top, "no-such.git") }, scratch)).toMatch(
      /repository|does not exist|not found/i,
    );
  });

  it("says what git said when the remote wants a sign-in nobody is there to give, and repeats no password", async () => {
    const w = world(),
      scratch = join(w.top, "state", "push-check.git"),
      seen: string[] = [];
    // A remote over HTTP that lets nobody write without signing in, and refuses whoever does.
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        seen.push(new URL(req.url).search);
        return req.headers.get("authorization")
          ? new Response("no", { status: 403 })
          : new Response("sign in", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="made-up"' } });
      },
    });
    try {
      const at = `127.0.0.1:${server.port}/acme/app.git`,
        ask = (remote: string) => withEnv(neverSetUp(w.top), () => pushable({ ...w.project, remote }, scratch, 20_000));
      // Nothing may ask a question, so git says it could not, as on a machine whose sign-in needs a person.
      expect(await ask(`http://${at}`)).toMatch(/terminal prompts disabled|could not read Username/i);
      expect(seen).toContain("?service=git-receive-pack"); // asked as a push is, not as a read
      const refused = await ask(`http://example-user:made-up-password@${at}`);
      expect(refused).toMatch(/403/);
      expect(refused).not.toContain("made-up-password");
      expect(refused).not.toContain("example-user");
    } finally {
      await server.stop(true);
    }
  }, 60_000);

  it("leaves out git's advice after a refusal, and any name or password in an address", async () => {
    const w = world();
    // An ssh that is refused, as one is with no key the remote knows.
    const refusedSsh = {
      GIT_SSH_COMMAND: `sh -c "echo 'git@example.test: Permission denied (publickey).' >&2; exit 255"`,
    };
    const far = { ...w.project, remote: "git@example.test:acme/app.git" };
    expect(await withEnv(refusedSsh, () => reachable(far))).toBe(
      "git@example.test: Permission denied (publickey). fatal: Could not read from remote repository.",
    );
    expect(plain("fatal: unable to access 'https://someone:made-up-password@example.test/acme/app.git/': 403")).toBe(
      "fatal: unable to access 'https://example.test/acme/app.git/': 403",
    );
    expect(plain("ssh://git@example.test/acme/app.git and git@example.test:acme/app.git")).toBe(
      "ssh://example.test/acme/app.git and git@example.test:acme/app.git",
    );
  });
});

describe("a task's copy", () => {
  it("starts on its own branch from the project's base, in the owner's name, apart from their checkout", async () => {
    const w = world(),
      work = await prepare(w.project, "T-12", join(w.top, "tasks", "T-12"));
    expect(work).toMatchObject({ branch: "hypha/t-12", base: "main", resumed: false });
    expect(sh(work.dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("hypha/t-12");
    expect(sh(work.dir, "config", "user.name")).toBe("Pat Example");
    expect(sh(work.dir, "remote", "get-url", "origin")).toBe(w.remote);
    expect(existsSync(join(work.dir, "README.md"))).toBe(true);
    expect(await collect(work)).toMatchObject({ ahead: 0, log: [] });
  });

  it("writes the owner's identity and turns off signing in the work copy even when either setting is missing", async () => {
    const w = world(),
      name = 'Pat "P" Example',
      email = "pat@example.test";
    const global = process.env.GIT_CONFIG_GLOBAL;
    // A missing setting in the checkout must not pick up the test machine's own name or address.
    process.env.GIT_CONFIG_GLOBAL = join(w.top, "empty");
    try {
      sh(w.checkout, "config", "user.name", name);
      sh(w.checkout, "config", "--unset", "user.email");
      const first = await prepare(w.project, "T-12", join(w.top, "T-12"));
      expect(sh(first.dir, "config", "--local", "user.name")).toBe(name);
      expect(sh(first.dir, "config", "--local", "user.email")).toBe("hypha@localhost");
      expect(sh(first.dir, "config", "--local", "commit.gpgsign")).toBe("false");
      expect(sh(first.dir, "config", "--local", "tag.gpgsign")).toBe("false");
      sh(w.checkout, "config", "--unset", "user.name");
      sh(w.checkout, "config", "user.email", email);
      const second = await prepare(w.project, "T-13", join(w.top, "T-13"));
      expect(sh(second.dir, "config", "--local", "user.name")).toBe("Hypha");
      expect(sh(second.dir, "config", "--local", "user.email")).toBe(email);
    } finally {
      if (global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = global;
    }
  });

  it("counts a new commit and shows it first in the log after an unchanged collection", async () => {
    const w = world(),
      work = await prepare(w.project, "T-12", join(w.top, "T-12"));
    commit(work.dir, "one", "first");
    const first = await collect(work);
    expect(first.ahead).toBe(1);
    expect(first.log).toEqual([expect.stringMatching(/^\S+ add one$/)]);
    expect(await collect(work)).toEqual(first);
    commit(work.dir, "two", "second");
    const next = await collect(work);
    expect(next.ahead).toBe(2);
    expect(next.log).toEqual([expect.stringMatching(/^\S+ add two$/), ...first.log]);
  });

  it("gives a URL remote in the task copy a credential-free display address", async () => {
    const w = world();
    const display = "https://example.test/acme/app.git";
    const remote = "https://example-user:placeholder@example.test/acme/app.git";
    const previous = {
      count: process.env.GIT_CONFIG_COUNT,
      key: process.env.GIT_CONFIG_KEY_0,
      value: process.env.GIT_CONFIG_VALUE_0,
    };
    try {
      process.env.GIT_CONFIG_COUNT = "1";
      process.env.GIT_CONFIG_KEY_0 = `url.${w.remote}.insteadOf`;
      process.env.GIT_CONFIG_VALUE_0 = remote;
      const work = await prepare({ ...w.project, remote }, "T-20", join(w.top, "tasks", "T-20"));
      expect(sh(work.dir, "config", "remote.origin.url")).toBe(display);
      expect(sh(work.hostGit, "config", "remote.origin.url")).toBe(remote);
    } finally {
      for (const [key, value] of [
        ["GIT_CONFIG_COUNT", previous.count],
        ["GIT_CONFIG_KEY_0", previous.key],
        ["GIT_CONFIG_VALUE_0", previous.value],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("starts from what the remote has, not what the checkout happens to hold", async () => {
    const w = world(),
      other = join(w.top, "other");
    sh(w.top, "clone", "-q", w.remote, other);
    sh(other, "config", "user.name", "O");
    sh(other, "config", "user.email", "o@example.test");
    commit(other, "later.txt", "x");
    sh(other, "push", "-q", "origin", "main");
    const work = await prepare(w.project, "T-13", join(w.top, "tasks", "T-13"));
    expect(existsSync(join(work.dir, "later.txt"))).toBe(true);
  });

  it("shares its branch and its workers' branches with the remote, and nothing else", async () => {
    const w = world(),
      work = await prepare(w.project, "T-14", join(w.top, "tasks", "T-14"));
    commit(work.dir, "a.txt", "a");
    sh(work.dir, "branch", "hypha/t-14.api");
    sh(work.dir, "branch", "something-else");
    const now = await share(work);
    expect(now.ahead).toBe(1);
    expect(now.log[0]).toEndWith("add a.txt");
    expect(sh(w.remote, "for-each-ref", "--format=%(refname:short)").split("\n").sort()).toEqual([
      "hypha/t-14",
      "hypha/t-14.api",
      "main",
    ]);
  });

  it("is picked up where it was left, on another machine", async () => {
    const w = world(),
      first = await prepare(w.project, "T-15", join(w.top, "tasks", "one"));
    commit(first.dir, "half.txt", "half");
    await share(first);
    const second = await prepare(w.project, "T-15", join(w.top, "tasks", "two"));
    expect(second.resumed).toBe(true);
    expect(existsSync(join(second.dir, "half.txt"))).toBe(true);
    expect((await collect(second)).ahead).toBe(1);
  });

  it("keeps what an earlier run on this machine committed and never shared", async () => {
    const w = world(),
      root = join(w.top, "tasks", "T-19"),
      first = await prepare(w.project, "T-19", root);
    commit(first.dir, "unshared.txt", "x");
    const again = await prepare(w.project, "T-19", root); // the host died and the task came back
    expect(again.resumed).toBe(true);
    expect(existsSync(join(again.dir, "unshared.txt"))).toBe(true);
    expect((await share(again)).ahead).toBe(1);
    expect(existsSync(`${root}.before`)).toBe(false);
  });

  it("leaves nothing behind when the copy cannot be made", async () => {
    const w = world(),
      root = join(w.top, "tasks", "T-48");
    await expect(prepare(w.project, "T-48", root, ["hypha/t-99"])).rejects.toThrow("hypha/t-99");
    expect(existsSync(root)).toBe(false);
  });

  it("puts an earlier run's copy back as it was when the new copy cannot be made", async () => {
    const w = world(),
      root = join(w.top, "tasks", "T-49"),
      first = await prepare(w.project, "T-49", root);
    commit(first.dir, "unshared.txt", "x");
    // The task comes back while the remote cannot be reached.
    const away = { ...w.project, remote: join(w.top, "nowhere.git") };
    await expect(prepare(away, "T-49", root)).rejects.toThrow();
    expect(existsSync(join(root, "work", "unshared.txt"))).toBe(true);
    expect(existsSync(`${root}.before`)).toBe(false);
    // And again when it can: what was committed and never shared is still brought in.
    const again = await prepare(w.project, "T-49", root);
    expect(again.resumed).toBe(true);
    expect(existsSync(join(again.dir, "unshared.txt"))).toBe(true);
    expect((await share(again)).ahead).toBe(1);
    expect(existsSync(`${root}.before`)).toBe(false);
  });

  it("does not overwrite what another machine has put on the branch since", async () => {
    const w = world(),
      first = await prepare(w.project, "T-18", join(w.top, "tasks", "one"));
    commit(first.dir, "mine.txt", "1");
    await share(first);
    const second = await prepare(w.project, "T-18", join(w.top, "tasks", "two"));
    commit(second.dir, "theirs.txt", "2");
    await share(second);
    commit(first.dir, "late.txt", "3"); // the first machine was only cut off, and comes back
    await expect(share(first)).rejects.toThrow();
    expect(sh(w.remote, "log", "--format=%s", "-1", "hypha/t-18")).toBe("add theirs.txt");
    commit(second.dir, "more.txt", "4");
    expect((await share(second)).ahead).toBe(3);
  });

  it("never goes back to a copy that was being removed, and removes what is left of it", async () => {
    const w = world(),
      tasks = join(w.top, "tasks"),
      root = join(tasks, "T-3");
    await prepare(w.project, "T-3", root);
    const work = await prepare(w.project, "T-3", root); // a new copy in the place of one that was whole
    expect(readdirSync(tasks)).toEqual(["T-3"]);
    // Stopped as the one before was going: part of it is there, by a name of its own.
    mkdirSync(join(tasks, "T-3.1798062575090.old", "host.git"), { recursive: true });
    mkdirSync(join(tasks, "T-3.old"));
    putBack(root);
    expect(existsSync(join(work.dir, "README.md"))).toBe(true);
    emptyOld(tasks);
    expect(readdirSync(tasks).sort()).toEqual(["T-3", "T-3.old"]);
  });

  it("goes on top of its own push when that one arrives late, and never over another machine's", async () => {
    for (const again of [false, true]) {
      const w = world(),
        root = join(w.top, "tasks", "T-3"),
        work = await prepare(w.project, "T-3", root);
      commit(work.dir, "a.txt", "a\n");
      let sent = "";
      const cut = () => {
        sent = JSON.stringify(work);
        throw new Error("the run has ended");
      };
      await expect(share(work, undefined, cut)).rejects.toThrow("has ended");
      // The next run looks, and only then does what the one before had sent arrive.
      let next = JSON.parse(sent) as typeof work;
      if (again) {
        next = await prepare(w.project, "T-3", root); // it began again in a new copy
        next.sent = JSON.parse(sent).sent;
      }
      commit(next.dir, "b.txt", "b\n");
      const [late] = next.sent!["hypha/t-3"]!;
      let looked = 0;
      await share(next, undefined, () => {
        if (!looked++) sh(next.hostGit, "push", "-q", w.remote, `${late}:refs/heads/hypha/t-3`);
      });
      expect([next.shared, next.sent]).toEqual([(await collect(next)).heads, undefined]);
      expect(sh(w.remote, "log", "--format=%s", "-2", "hypha/t-3").trim().split("\n")).toHaveLength(2);
      // Another machine's is still another machine's.
      commit(next.dir, "c.txt", "c\n");
      sh(w.remote, "update-ref", "refs/heads/hypha/t-3", "refs/heads/main");
      await expect(share(next)).rejects.toThrow("stale info");
    }
  });

  it("pushes nothing that could not be written down first", async () => {
    const w = world(),
      work = await prepare(w.project, "T-3", join(w.top, "task"));
    commit(work.dir, "a.txt", "a\n");
    const full = () => {
      throw new Error("ENOSPC");
    };
    await expect(share(work, undefined, full)).rejects.toThrow("ENOSPC");
    expect(sh(w.remote, "branch", "--list", "hypha/*").trim()).toBe("");
    expect((await share(work)).heads).toEqual(work.shared);
  });

  it("knows its own commits on the remote after a push whose end it did not see, and nobody else's", async () => {
    const w = world(),
      work = await prepare(w.project, "T-3", join(w.top, "task"));
    let kept = "";
    const save = () => void (kept = JSON.stringify(work));
    writeFileSync(join(work.dir, "a.txt"), "a\n");
    sh(work.dir, "add", "-A");
    sh(work.dir, "commit", "-q", "-m", "one");
    await share(work, undefined, save);
    // The host was stopped as the push had arrived: what is written down is from before it.
    const again = JSON.parse(kept) as typeof work;
    expect([again.shared, Object.keys(again.sent!)]).toEqual([{}, ["hypha/t-3"]]);
    sh(again.dir, "commit", "-q", "--amend", "-m", "one, said better");
    const now = await share(again);
    expect([again.shared, again.sent]).toEqual([now.heads, undefined]);
    expect(sh(w.remote, "log", "-1", "--format=%s", "hypha/t-3").trim()).toBe("one, said better");
    // Another machine's commit there is still never replaced.
    const late = JSON.parse(kept) as typeof work;
    sh(w.checkout, "fetch", "-q", "origin", "hypha/t-3");
    sh(w.checkout, "checkout", "-q", "-b", "theirs", "FETCH_HEAD");
    commit(w.checkout, "b.txt", "b\n");
    sh(w.checkout, "push", "-q", "origin", "theirs:hypha/t-3");
    await expect(share(late)).rejects.toThrow();
    expect(late.shared).toEqual({});
  });

  it("gives the person's checkout the branch without touching their work tree", async () => {
    const w = world(),
      work = await prepare(w.project, "T-16", join(w.top, "tasks", "T-16"));
    commit(work.dir, "b.txt", "b");
    await collect(work);
    expect(await handBack(w.project, work)).toBe(true);
    expect(sh(w.checkout, "log", "--format=%s", "-1", branchOf("T-16"))).toBe("add b.txt");
    expect(sh(w.checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(existsSync(join(w.checkout, "b.txt"))).toBe(false);
  });

  // A finished task's branch, with one commit, as the machine that ran it left it: on the remote when that
  // machine shares, otherwise in the person's checkout.
  async function ended(w: ReturnType<typeof world>, task: string, file: string, shared = true) {
    const work = await prepare(w.project, task, join(w.top, "tasks", task));
    commit(work.dir, file, task);
    if (shared) await share(work);
    else {
      await collect(work);
      expect(await handBack(w.project, work)).toBe(true);
    }
    return sh(work.hostGit, "rev-parse", `refs/heads/${work.branch}`);
  }

  it("starts from another task's branch when it is given one, with the others in the copy to merge", async () => {
    const w = world(),
      first = await ended(w, "T-40", "one.txt"),
      second = await ended(w, "T-41", "two.txt");
    const work = await prepare(w.project, "T-42", join(w.top, "tasks", "T-42"), ["hypha/t-40", "hypha/t-41"]);
    // Its branch begins where the first one ended; a pull request still goes to the project's default branch.
    expect(work).toMatchObject({
      branch: "hypha/t-42",
      base: "main",
      baseAt: first,
      from: ["hypha/t-40", "hypha/t-41"],
      resumed: false,
    });
    expect(sh(work.dir, "rev-parse", "HEAD")).toBe(first);
    expect(existsSync(join(work.dir, "one.txt"))).toBe(true);
    expect(existsSync(join(work.dir, "two.txt"))).toBe(false);
    expect(await collect(work)).toMatchObject({ ahead: 0, log: [] });
    // The other is there for the lead to merge, under the name its instructions give.
    expect(sh(work.dir, "rev-parse", "origin/hypha/t-41")).toBe(second);
    sh(work.dir, "merge", "-q", "--no-edit", "origin/hypha/t-41");
    commit(work.dir, "three.txt", "3");
    // Only the task's own commits are counted: the merge and its own, not what the other task made.
    const now = await share(work);
    expect(now.ahead).toBe(2);
    expect(now.log.map((l) => l.replace(/^\S+ /, ""))).toEqual([
      "add three.txt",
      expect.stringContaining("Merge remote-tracking branch 'origin/hypha/t-41'"),
    ]);
    // And nothing but its own branch goes to the remote in its name.
    expect(sh(w.remote, "rev-parse", "hypha/t-40", "hypha/t-41").split("\n")).toEqual([first, second]);
  });

  it("takes a branch to start from as the remote has it, and from the person's checkout when the remote has none", async () => {
    const w = world(),
      local = await ended(w, "T-43", "local.txt", false);
    expect(sh(w.remote, "branch", "--list", "hypha/t-43")).toBe("");
    const work = await prepare(w.project, "T-44", join(w.top, "tasks", "T-44"), ["hypha/t-43"]);
    expect(work.baseAt).toBe(local);
    expect(existsSync(join(work.dir, "local.txt"))).toBe(true);
    // The checkout holds an older copy of a branch that has since moved on at the remote: the remote's is used.
    const other = join(w.top, "other");
    sh(w.top, "clone", "-q", "--branch", "hypha/t-43", w.checkout, other);
    sh(other, "config", "user.name", "O");
    sh(other, "config", "user.email", "o@example.test");
    commit(other, "later.txt", "x");
    sh(other, "push", "-q", w.remote, "hypha/t-43");
    const next = await prepare(w.project, "T-45", join(w.top, "tasks", "T-45"), ["hypha/t-43"]);
    expect(next.baseAt).toBe(sh(other, "rev-parse", "HEAD"));
    expect(existsSync(join(next.dir, "later.txt"))).toBe(true);
  });

  it("says which branch it could not start from, and what would put it within reach", async () => {
    const w = world();
    await ended(w, "T-46", "one.txt");
    const root = join(w.top, "tasks", "T-47");
    await expect(prepare(w.project, "T-47", root, ["hypha/t-46", "hypha/t-99"])).rejects.toThrow(
      "this task starts from the branch hypha/t-99, which is neither on the project's remote nor in this machine's checkout. The host that ran that task could not push it to the remote (its page says why), so only that machine can go on from it",
    );
  });

  it("does not start a task that was begun again from the others, even when they are gone", async () => {
    const w = world(),
      first = await ended(w, "T-48", "one.txt"),
      one = await prepare(w.project, "T-49", join(w.top, "tasks", "one"), ["hypha/t-48"]);
    commit(one.dir, "mine.txt", "1");
    await share(one);
    // The first task's branch moves on afterwards: the task that was begun stays on what it has.
    const other = join(w.top, "other");
    sh(w.top, "clone", "-q", "--branch", "hypha/t-48", w.remote, other);
    sh(other, "config", "user.name", "O");
    sh(other, "config", "user.email", "o@example.test");
    commit(other, "later.txt", "x");
    sh(other, "push", "-q", "origin", "hypha/t-48");
    const two = await prepare(w.project, "T-49", join(w.top, "tasks", "two"), ["hypha/t-48"]);
    expect(two).toMatchObject({ resumed: true, from: ["hypha/t-48"] });
    expect(existsSync(join(two.dir, "mine.txt"))).toBe(true);
    expect(existsSync(join(two.dir, "later.txt"))).toBe(false);
    expect(sh(two.dir, "merge-base", "HEAD", first)).toBe(first);
    expect((await collect(two)).log.map((l) => l.replace(/^\S+ /, ""))).toEqual(["add mine.txt"]);
    // Merged and cleared from the remote since, as a completed task's branch is: the task still goes on.
    sh(other, "push", "-q", "origin", "--delete", "hypha/t-48");
    const three = await prepare(w.project, "T-49", join(w.top, "tasks", "three"), ["hypha/t-48"]);
    expect(three).toMatchObject({ resumed: true, from: [] });
    expect(existsSync(join(three.dir, "mine.txt"))).toBe(true);
  });

  /** A task that changes finished work, whose branches are these, the latest first. */
  const change = (w: ReturnType<typeof world>, task: string, branches: string[], here = false) =>
    prepare(w.project, task, join(w.top, "tasks", task), [], undefined, undefined, undefined, {
      branches: branches.map((x) => `hypha/${x}`),
      here,
    });
  const at = (repo: string, ref: string) => sh(repo, "rev-parse", ref);

  /** What became of the finished work's branches. */
  const along = async (w: Awaited<ReturnType<typeof change>>) => {
    const { at: _, refused, ...is } = await bringAlong(w);
    return { ...is, ...(refused.length && { refused }) };
  };
  /** Somebody else adds a commit to a branch at the remote. */
  const review = (w: ReturnType<typeof world>, branch: string) => {
    sh(w.checkout, "fetch", "-q", "origin", `+${branch}:review`);
    sh(w.checkout, "switch", "-q", "review");
    const theirs = commit(w.checkout, "theirs.txt", "t");
    sh(w.checkout, "push", "-q", "origin", `review:${branch}`);
    sh(w.checkout, "switch", "-q", "main");
    return theirs;
  };

  it("begins a change where finished work stands, and brings that work's branch along only once it is done", async () => {
    const w = world(),
      first = await ended(w, "T-50", "one.txt"),
      work = await change(w, "T-51", ["t-50"]);
    expect(work).toMatchObject({ branch: "hypha/t-51", resumed: false, from: ["hypha/t-50"], baseAt: first });
    expect(await unmerged(work)).toHaveLength(1);
    commit(work.dir, "two.txt", "2");
    await share(work);
    // Nobody who builds on the finished work meets half of a change.
    expect(at(w.remote, "hypha/t-50")).toBe(first);
    expect(await along(work)).toEqual({ moved: ["hypha/t-50"], left: [] });
    expect(at(w.remote, "hypha/t-50")).toBe(at(work.dir, "HEAD"));
    // Cut off here and gone on with, it brings along what comes after too.
    commit(work.dir, "more.txt", "2");
    await share(work);
    expect(await along(work)).toEqual({ moved: ["hypha/t-50"], left: [] });
    expect(at(w.remote, "hypha/t-50")).toBe(at(work.dir, "HEAD"));

    // Somebody adds to the pull request: the next change starts from there. The older branch is behind, and gets there too.
    const theirs = review(w, "hypha/t-50"),
      next = await change(w, "T-52", ["t-51", "t-50"]);
    expect(next).toMatchObject({ baseAt: theirs, from: ["hypha/t-50"] });
    commit(next.dir, "three.txt", "3");
    await share(next);
    expect(await along(next)).toEqual({ moved: ["hypha/t-50", "hypha/t-51"], left: [] });

    // A lead that drops what is there does not drop it from the pull request.
    const all = at(w.remote, "hypha/t-50"),
      last = await change(w, "T-53", ["t-52", "t-51", "t-50"]);
    sh(last.dir, "reset", "-q", "--hard", "HEAD~2");
    commit(last.dir, "four.txt", "4");
    await share(last);
    expect((await along(last)).moved).toEqual([]);
    expect(at(w.remote, "hypha/t-50")).toBe(all);
  });

  it("leaves alone what somebody added meanwhile, also when another machine goes on, and what is gone stays away", async () => {
    const w = world(),
      first = await ended(w, "T-50", "one.txt"),
      begun = await change(w, "T-51", ["t-50"]);
    commit(begun.dir, "two.txt", "2");
    await share(begun);
    const theirs = review(w, "hypha/t-50");
    expect(await along(begun)).toEqual({ moved: [], left: ["hypha/t-50"] });
    // Another machine has only what is at the remote.
    const work = await prepare(
      w.project,
      "T-51",
      join(w.top, "elsewhere", "T-51"),
      [],
      undefined,
      undefined,
      undefined,
      {
        branches: ["hypha/t-50"],
        here: false,
      },
    );
    expect(work).toMatchObject({ resumed: true, baseAt: first, from: ["hypha/t-50", "hypha/t-50"] });
    expect(await unmerged(work)).toHaveLength(2);
    expect((await collect(work)).ahead).toBe(1);
    commit(work.dir, "more.txt", "2");
    await share(work);
    expect(await along(work)).toEqual({ moved: [], left: ["hypha/t-50"] });
    expect(at(w.remote, "hypha/t-50")).toBe(theirs);
    // The next change has both: what it does not start from is there to be merged.
    const next = await change(w, "T-52", ["t-51", "t-50"]);
    expect(next.from).toEqual(["hypha/t-51", "hypha/t-50"]);
    sh(next.dir, "merge", "-q", "--no-edit", "origin/hypha/t-50");
    await share(next);
    expect(await along(next)).toEqual({ moved: ["hypha/t-50", "hypha/t-51"], left: [] });

    const last = await change(w, "T-53", ["t-52", "t-51", "t-50"]);
    commit(last.dir, "three.txt", "3");
    await share(last);
    // A branch that the remote protects is not said to hold something else.
    const hook = join(w.remote, "hooks", "update");
    writeFileSync(hook, '#!/bin/sh\n[ "$1" != refs/heads/hypha/t-50 ]\n', { mode: 0o700 });
    expect(await along(last)).toEqual({
      moved: ["hypha/t-51", "hypha/t-52"],
      left: [],
      refused: ["hypha/t-50"],
    });
    rmSync(hook);
    for (const b of ["t-52", "t-51", "t-50"]) sh(w.remote, "branch", "-D", `hypha/${b}`);
    expect(await along(last)).toEqual({ moved: [], left: [] });
    expect(sh(w.remote, "branch", "--list", "hypha/*").trim()).toBe("hypha/t-53");
    // With none left it begins at the project's default branch, whatever old copies the checkout has.
    sh(w.remote, "branch", "-D", "hypha/t-53");
    sh(w.checkout, "branch", "hypha/t-53", "review");
    expect(await change(w, "T-54", ["t-53", "t-52"])).toMatchObject({ from: [], base: "main" });
  });

  it("starts from commits that only this machine has, and says so where they are missing", async () => {
    const w = world();
    await ended(w, "T-50", "one.txt");
    const work = await change(w, "T-51", ["t-50"]);
    commit(work.dir, "early.txt", "e");
    await share(work);
    commit(work.dir, "late.txt", "l"); // refused at the remote, and handed to the checkout
    await collect(work);
    expect(await handBack(w.project, work)).toBe(true);
    const next = await change(w, "T-52", ["t-51", "t-50"], true);
    expect(next.baseAt).toBe(at(work.dir, "HEAD"));
    // Its owner puts them there by hand, and somebody goes on from that.
    sh(w.checkout, "push", "-q", "origin", "hypha/t-51");
    const theirs = review(w, "hypha/t-51");
    expect((await change(w, "T-54", ["t-51", "t-50"], true)).baseAt).toBe(theirs);
    sh(w.remote, "branch", "-D", "hypha/t-51");
    sh(w.checkout, "branch", "-D", "hypha/t-51");
    await expect(change(w, "T-53", ["t-51", "t-50"], true)).rejects.toThrow("could not push");
  });

  it("does not run what the lead's copy tells git to run", async () => {
    const w = world(),
      work = await prepare(w.project, "T-17", join(w.top, "tasks", "T-17")),
      mark = join(w.top, "ran");
    commit(work.dir, "c.txt", "c");
    // Settings and hooks in the lead's copy that would run a program if the host used git inside it.
    for (const key of [
      "core.fsmonitor",
      "core.sshCommand",
      "core.pager",
      "uploadpack.packObjectsHook",
      "credential.helper",
    ])
      sh(work.dir, "config", key, `touch ${inSh(mark)}; false`);
    for (const hook of ["pre-push", "post-checkout", "reference-transaction", "pre-auto-gc"]) {
      writeFileSync(join(work.dir, ".git", "hooks", hook), `#!/bin/sh\ntouch ${inSh(mark)}\n`, { mode: 0o755 });
    }
    expect((await share(work)).ahead).toBe(1);
    expect(await handBack(w.project, work)).toBe(true);
    expect(existsSync(mark)).toBe(false);
  });
});

describe("clearing up", () => {
  const heads = (remote: string) =>
    sh(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean).sort();
  // Both branches are on the remote. The lead may have left the only new commit on its helper's branch.
  async function done(task: string, helperOnly?: "ordinary" | "handoff") {
    const w = world();
    const checkpoint =
      helperOnly === "handoff"
        ? { branch: "save/storage", commit: sh(w.checkout, "rev-parse", "HEAD"), taken: false }
        : undefined;
    if (checkpoint) sh(w.checkout, "push", "-q", "origin", "HEAD:refs/heads/save/storage");
    const work = await prepare(w.project, task, join(w.top, "tasks", task), [], undefined, undefined, checkpoint),
      ledger = join(w.top, "tasks", "shared");
    if (helperOnly) sh(work.dir, "switch", "-qc", `${work.branch}.helper`);
    commit(work.dir, "feature.txt", "x\n");
    if (!helperOnly) sh(work.dir, "branch", `${work.branch}.helper`);
    await share(work);
    remember(ledger, w.project, work);
    const problems: string[] = [];
    const run = (state: TaskState, o: { age?: number; running?: boolean; handoff?: "open" | "over" } = {}) =>
      sweep(ledger, {
        log: (p) => problems.push(p),
        stateOf: async () => ({
          state,
          updatedAt: Date.now() - (o.age ?? 0),
          ...(checkpoint && { handoff: o.handoff ?? "open" }),
        }),
        running: () => !!o.running,
        keepMs: 7 * 86_400_000,
        scratch: join(w.top, "sweep"),
      });
    return { ...w, work, ledger, run, problems };
  }

  it("leaves a completed task's branches until its work is in the default branch, then removes them", async () => {
    const t = await done("T-30");
    expect(await t.run("completed")).toEqual([]);
    expect(heads(t.remote)).toEqual(["hypha/t-30", "hypha/t-30.helper", "main"]);
    // Squashed in, as a pull request often is: a different commit, the same content.
    commit(t.checkout, "feature.txt", "x\n");
    sh(t.checkout, "push", "-q", "origin", "main");
    expect(await t.run("working")).toEqual([]); // not while it is still going somewhere
    expect(await t.run("completed", { running: true })).toEqual([]);
    expect(await t.run("completed")).toEqual([
      { task: "T-30", project: "acme/app", branches: ["hypha/t-30", "hypha/t-30.helper"], why: "merged" },
    ]);
    expect(t.problems).toEqual([]);
    expect(heads(t.remote)).toEqual(["main"]);
    expect(existsSync(join(t.ledger, "T-30.json"))).toBe(false);
    expect(existsSync(join(t.checkout, ".git", "refs", "sweep"))).toBe(false); // the owner's checkout was only read
  });

  for (const kind of ["ordinary", "handoff"] as const)
    it(`keeps the only copy of a helper's work when the ${kind} task branch never advanced`, async () => {
      const t = await done("T-35", kind);
      const helper = t.work.branch + ".helper";
      const returned = kind === "handoff" ? { handoff: "over" as const } : {};
      expect(heads(t.remote)).toContain(t.work.branch);
      expect(sh(t.remote, "show", helper + ":feature.txt")).toBe("x");
      expect(await t.run("completed", returned)).toEqual([]);
      expect(heads(t.remote)).toContain(helper);
      expect(existsSync(join(t.ledger, "T-35.json"))).toBe(true);
      commit(t.checkout, "feature.txt", "x\n");
      sh(t.checkout, "push", "-q", "origin", "main");
      expect((await t.run("completed", returned))[0]?.branches).toEqual([t.work.branch, helper]);
      expect(t.problems).toEqual([]);
    });

  for (const kind of ["ordinary", "handoff"] as const)
    it(`takes a helper's work the lead of the ${kind} task never took off after a week, and not before`, async () => {
      const t = await done("T-37", kind),
        day = 86_400_000,
        event = kind === "handoff" ? { handoff: "over" as const } : {};
      expect(await t.run("completed", { age: 6 * day, ...event })).toEqual([]);
      const [gone] = await t.run("completed", { age: 8 * day, ...event });
      expect(gone).toMatchObject({ branches: [t.work.branch, `${t.work.branch}.helper`], why: "expired" });
      expect(t.problems).toEqual([]);
    });

  it("keeps the branches listed for handback until the owner takes back or closes the handoff", async () => {
    const t = await done("T-36", "handoff");
    commit(t.checkout, "feature.txt", "x\n");
    sh(t.checkout, "push", "-q", "origin", "main");
    expect(await t.run("completed")).toEqual([]);
    expect(await t.run("failed", { age: 8 * 86_400_000 })).toEqual([]);
    expect((await t.run("completed", { handoff: "over" }))[0]?.branches).toContain(t.work.branch + ".helper");
  });

  it("clears the ledger when the task branches are gone", async () => {
    const t = await done("T-33");
    sh(t.checkout, "push", "-q", "origin", "--delete", t.work.branch, `${t.work.branch}.helper`);
    expect(await t.run("completed")).toEqual([]);
    expect(existsSync(join(t.ledger, "T-33.json"))).toBe(false);
  });

  it("sweeps remaining worker branches after the completed task branch is gone", async () => {
    const t = await done("T-34");
    sh(t.checkout, "push", "-q", "origin", "--delete", t.work.branch);
    expect(await t.run("completed")).toEqual([]);
    commit(t.checkout, "feature.txt", "x\n");
    sh(t.checkout, "push", "-q", "origin", "main");
    expect(await t.run("completed")).toEqual([
      { task: "T-34", project: "acme/app", branches: [`${t.work.branch}.helper`], why: "merged" },
    ]);
    expect(heads(t.remote)).toEqual(["main"]);
    expect(existsSync(join(t.ledger, "T-34.json"))).toBe(false);
  });

  it("keeps a failed task's branches for a while, then removes them", async () => {
    const t = await done("T-31");
    expect(await t.run("failed", { age: 6 * 86_400_000 })).toEqual([]);
    expect((await t.run("canceled", { age: 8 * 86_400_000 }))[0]).toMatchObject({
      why: "expired",
      branches: ["hypha/t-31", "hypha/t-31.helper"],
    });
    expect(heads(t.remote)).toEqual(["main"]);
  });

  it("clears up finished work and its changes as it does any other", async () => {
    const t = await done("T-38"),
      week = 8 * 86_400_000,
      change = async (task: string, file: string) => {
        const work = await prepare(t.project, task, join(t.top, "tasks", task), [], undefined, undefined, undefined, {
          branches: ["hypha/t-38"],
          here: false,
        });
        commit(work.dir, file, "y\n");
        await share(work);
        return work;
      };
    const look = () =>
      sweep(t.ledger, {
        stateOf: async (task) => ({
          state: ["T-39", "T-41"].includes(task) ? "canceled" : "completed",
          updatedAt: Date.now() - week,
        }),
        running: () => false,
        keepMs: 7 * 86_400_000,
        scratch: join(t.top, "sweep"),
      });
    // One that was stopped goes, and takes nothing of the finished work with it.
    remember(t.ledger, t.project, await change("T-41", "no.txt"));
    expect((await look()).map((x) => [x.task, x.branches, x.why])).toEqual([["T-41", ["hypha/t-41"], "expired"]]);
    expect(heads(t.remote)).toContain("hypha/t-38");
    // What a change brought along stays the finished task's own, and goes once all of it is merged: whatever becomes of
    // the change, stopped at the last moment, and of that one's branch, which looks like one too many.
    for (const task of ["T-39", "T-40"]) {
      const work = await change(task, `${task}.txt`);
      const { at } = await bringAlong(work);
      rememberMoved(t.ledger, t.project, "T-38", at);
      remember(t.ledger, t.project, work);
      if (task === "T-40") sh(t.remote, "branch", "-D", "hypha/t-40");
      await look();
      await look();
      expect(heads(t.remote)).toEqual(["hypha/t-38", "hypha/t-38.helper", "main"]);
    }
    commit(t.checkout, "feature.txt", "x\n");
    for (const task of ["T-39", "T-40"]) commit(t.checkout, `${task}.txt`, "y\n");
    sh(t.checkout, "push", "-q", "origin", "main");
    expect((await look()).map((x) => [x.task, x.why])).toEqual([["T-38", "merged"]]);
    expect(heads(t.remote)).toEqual(["main"]);
  });

  it("never removes a branch someone else has moved on, or one it did not put there", async () => {
    const t = await done("T-32"),
      other = join(t.top, "other");
    sh(t.top, "clone", "-q", "--branch", "hypha/t-32", t.remote, other);
    sh(other, "config", "user.name", "Sam Example");
    sh(other, "config", "user.email", "sam@example.test");
    commit(other, "more.txt", "y\n");
    sh(other, "push", "-q", "origin", "hypha/t-32", "hypha/t-32:hypha/t-99");
    expect((await t.run("failed", { age: 30 * 86_400_000 }))[0]!.branches).toEqual(["hypha/t-32.helper"]);
    expect(heads(t.remote)).toEqual(["hypha/t-32", "hypha/t-99", "main"]);
  });
});

it("takes exactly the handoff commit on the remote branch, even after a later push", async () => {
  const w = world();
  sh(w.checkout, "switch", "-qc", "save/storage");
  commit(w.checkout, "storage", "first");
  const checkpoint = { branch: "save/storage", commit: sh(w.checkout, "rev-parse", "HEAD"), taken: false };
  const take = () => prepare(w.project, "T-1", join(w.top, "task"), [], undefined, undefined, checkpoint);
  await expect(take()).rejects.toThrow("remote branch save/storage");
  sh(w.checkout, "push", "-q", "origin", "HEAD:refs/heads/other");
  sh(w.checkout, "push", "-q", "origin", "main:refs/heads/save/storage");
  await expect(take()).rejects.toThrow(checkpoint.commit);
  commit(w.checkout, "storage", "later");
  sh(w.checkout, "push", "-q", "origin", "HEAD");
  const work = await take();
  expect(sh(work.dir, "rev-parse", "HEAD")).toBe(checkpoint.commit);
  expect(sh(work.dir, "branch", "--show-current")).toBe("hypha/t-1");
  expect((await collect(work)).log).toEqual([]);
  // The host made the copy, but the claim never reached the hub. The same offer comes again.
  expect(sh((await take()).dir, "rev-parse", "HEAD")).toBe(checkpoint.commit);
  sh(w.checkout, "push", "-q", "origin", "HEAD:refs/heads/hypha/t-1");
  await expect(take()).rejects.toThrow("already exists");
});

it("takes moved work up again from its own branch when that was rewritten without the checkpoint", async () => {
  const w = world();
  const start = sh(w.checkout, "rev-parse", "HEAD");
  // Made in another checkout: this machine knows the commit only from the remote.
  const laptop = join(w.top, "laptop");
  sh(w.top, "clone", "-q", w.remote, laptop);
  sh(laptop, "config", "user.name", "Ann");
  sh(laptop, "config", "user.email", "ann@example.test");
  sh(laptop, "switch", "-qc", "save/storage");
  commit(laptop, "storage", "first");
  sh(laptop, "push", "-q", "origin", "HEAD");
  const checkpoint = { branch: "save/storage", commit: sh(laptop, "rev-parse", "HEAD"), taken: false };
  const take = (root: string, taken = true) =>
    prepare(w.project, "T-1", join(w.top, root), [], undefined, undefined, { ...checkpoint, taken });
  const work = await take("here", false);
  sh(work.dir, "reset", "-q", "--hard", start);
  commit(work.dir, "storage", "another way");
  await share(work);
  const tip = sh(work.dir, "rev-parse", "HEAD");
  const goesOn = async (root: string, from: string) => {
    const again = await take(root);
    expect(sh(again.dir, "rev-parse", "HEAD")).toBe(tip);
    expect(again).toMatchObject({ baseAt: from, resumed: true, moved: true });
    expect((await collect(again)).ahead).toBe(1);
  };
  await goesOn("elsewhere", checkpoint.commit);
  // The branch it was on is gone. This host still has the commit; a machine that never had it goes on without.
  sh(laptop, "push", "-q", "origin", "--delete", "save/storage");
  await goesOn("here", checkpoint.commit);
  await goesOn("third", start);
});
