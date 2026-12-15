import { describe, expect, it, jest, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxItem, Result } from "@hypha/protocol";
import { defaults } from "../src/config";
import type { Driver } from "../src/drivers";
import { host } from "../src/host";
import type { Hub } from "../src/hub";
import { masked, meter, run, type Settings } from "../src/runner";
import { pick, type Sandbox } from "../src/sandbox";
import * as proxy from "../src/proxy";
import { PRESETS, put } from "../src/secrets";
import { SH, windows } from "./shell";

const sh = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args]);
  if (r.exitCode) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};

/** A stand-in harness: each turn runs the shell script the test gave for it, and prints what a harness would. */
function harness(turns: string[], onLine?: (line: string) => void): Driver & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    name: "stand-in",
    bin: "sh",
    reports: { cost: false, running: false },
    prompts,
    folders: () => ({ read: [], write: [] }),
    tmpEnv: [],
    reach: [],
    key: { secret: "EXAMPLE_API_KEY", host: "api.example.test", env: "EXAMPLE_KEY" },
    prepare: () => ({}),
    turn(_s, prompt) {
      prompts.push(prompt);
      return [SH, "-c", turns[prompts.length - 1] ?? "exit 9"];
    },
    read(line, turn) {
      onLine?.(line);
      if (line.startsWith("SAY ")) {
        turn.text = line.slice(4).replace(/\\n/g, "\n");
        turn.status = "ok";
        turn.session = "s-1";
        turn.usage = { input: 10, cached: 0, written: 0, output: 5 };
      }
      return [];
    },
  };
}

/** A stand-in hub that keeps what it was told. */
function hub(over: Partial<Record<string, (a: any) => Result<any> | Promise<Result<any>>>> = {}) {
  const calls: { tool: string; args: any }[] = [];
  const h: Hub = {
    async call(tool, args) {
      calls.push({ tool, args });
      if (over[tool]) return over[tool]!(args) as any;
      if (tool === "claim" && "task_id" in args)
        return {
          ok: true,
          epoch: 1,
          resume: false,
          task: {
            id: args.task_id,
            ask: "Add a file called made.txt",
            traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
          },
        } as any;
      if (tool === "task_token") return { ok: true, token: "hyt_made_up" } as any;
      if (tool === "get_task")
        return { ok: true, events: [{ type: "post", data: { kind: "decision", text: "Use a text file." } }] } as any;
      return { ok: true } as any;
    },
    async close() {},
  };
  return { h, calls, of: (tool: string) => calls.filter((c) => c.tool === tool).map((c) => c.args) };
}

function world(driver: Driver, h: Hub, more: Partial<Settings> = {}) {
  const top = mkdtempSync(join(tmpdir(), "hypha-run-")),
    remote = join(top, "remotes", "acme", "app.git"),
    checkout = join(top, "code", "app"),
    logs: string[] = [];
  sh(top, "init", "-q", "--bare", "-b", "main", remote);
  sh(top, "clone", "-q", remote, checkout);
  sh(checkout, "config", "user.name", "Pat Example");
  sh(checkout, "config", "user.email", "pat@example.test");
  writeFileSync(join(checkout, "README.md"), "hello\n");
  sh(checkout, "add", "-A");
  sh(checkout, "commit", "-q", "-m", "start");
  sh(checkout, "push", "-q", "origin", "main");
  const settings: Settings = {
    hub: h,
    hubUrl: "http://hub.example.test/mcp",
    workspace: "TTEST",
    host: "test-host",
    lead: "test-host-lead",
    driver,
    sandbox: null,
    guest: false,
    project: { name: "acme/app", path: checkout, remote },
    tasksDir: join(top, "tasks"),
    secretsDir: join(top, "secrets"),
    reach: [],
    read: [],
    write: [],
    sockets: [],
    share: true,
    pullRequests: false,
    answerMs: 2_000,
    unreachableMs: 60_000,
    env: { PATH: process.env.PATH!, HOME: top },
    log: (t) => logs.push(t),
    ...more,
  };
  return { top, remote, checkout, settings, logs };
}
const commitAndSay = (text: string) =>
  `echo made > made.txt && git add -A && git commit -q -m 'add made.txt' && printf '%s\\n' 'SAY ${text}'`;
const item = (kind: InboxItem["kind"], body: Record<string, unknown>): InboxItem => ({
  id: 1,
  agent: "test-host",
  kind,
  taskId: "T-1",
  body,
  at: Date.now(),
});

const hasBranch = (repo: string) => sh(repo, "branch", "--list", "hypha/t-1") !== "";
const tick = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await Promise.resolve(); // let the renewal handle its answer
};

describe("a partitioned task", () => {
  it("expires from the claim's send time, closing other tunnels while the lead, model and hub stay up", async () => {
    const claim = Promise.withResolvers<Result<any>>(),
      renewed = Promise.withResolvers<Result<any>>();
    let attempts = 0;
    const pending = Promise.withResolvers<Result<any>>();
    const { h } = hub({
      claim: () => claim.promise,
      renew: () => (attempts++ === 0 ? renewed.promise : pending.promise),
    });
    const ready = Promise.withResolvers<void>();
    const driver = harness(["echo ready; exec sleep 30"], (line) => {
      if (line === "ready") ready.resolve();
    });
    const serve = (name: string, hostname = "127.0.0.1") =>
      Bun.serve({ hostname, port: 0, fetch: () => new Response(name) });
    const model = serve("model", "localhost"),
      other = serve("other"),
      tools = serve("hub");
    const address = (service: typeof model) => service.url.host;
    driver.reach = [address(model)];
    let port = 0,
      exited = false;
    const box = {
      async start(spec) {
        port = spec.proxyPort;
        const process = Bun.spawn(spec.command, {
          cwd: spec.work,
          env: spec.env,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        void process.exited.then(() => {
          exited = true;
        });
        return {
          process,
          async end() {
            process.kill();
            await process.exited;
            return 0;
          },
        };
      },
    } as Sandbox;
    const w = world(driver, h, {
      sandbox: box,
      reach: [address(other)],
      hubUrl: `http://${address(tools)}/mcp`,
      leaseMs: 100,
      renewEveryMs: 20,
      leaseNow: () => performance.now(),
    });
    const request = (service: typeof model) =>
      fetch(`http://${address(service)}/`, { proxy: `http://127.0.0.1:${port}` });
    jest.useFakeTimers();
    const r = run(w.settings, "T-1");
    let socket: ReturnType<typeof connect> | undefined;
    try {
      await tick(60);
      jest.setSystemTime(Date.now() + 60_000);
      claim.resolve({ ok: true, epoch: 1, resume: false, task: { ask: "Continue", traceparent: "" } });
      await ready.promise;
      expect(await (await request(other)).text()).toBe("other");
      const tunnel = connect(port, "127.0.0.1", () => tunnel.write(`CONNECT ${address(other)} HTTP/1.1\r\n\r\n`));
      socket = tunnel;
      const closed = new Promise<void>((resolve) => tunnel.once("close", () => resolve()));
      const handshake = await new Promise<string>((resolve, reject) => {
        tunnel.once("data", (data) => resolve(data.toString()));
        tunnel.once("error", reject);
      });
      expect(handshake).toStartWith("HTTP/1.1 200");
      await tick(39);
      expect((await request(other)).status).toBe(200);
      await tick(1);
      const denied = await request(other);
      expect(denied.status).toBe(403);
      expect(denied.headers.get("x-hypha")).toMatch(/hub cannot be reached.*may not write outside/);
      await closed;
      expect(await (await request(model)).text()).toBe("model");
      expect(await (await request(tools)).text()).toBe("hub");
      expect(w.logs.filter((line) => line.includes("lease unconfirmed"))).toHaveLength(1);
      expect(exited).toBe(false);
      renewed.resolve({ ok: true }); // sent at 80ms, so its deadline is 180ms
      await tick(0);
      expect(await (await request(other)).text()).toBe("other");
      expect(w.logs.filter((line) => line.includes("lease confirmed again"))).toHaveLength(1);
      await tick(80);
      expect((await request(other)).status).toBe(403);
      await tick(100);
      pending.resolve({ ok: true }); // This renewal's own lease has already run out.
      expect((await request(other)).status).toBe(403);
      expect(w.logs.filter((line) => line.includes("lease confirmed again"))).toHaveLength(1);
    } finally {
      socket?.destroy();
      r.abandon("test is over");
      jest.useRealTimers();
      await r.done;
      await Promise.all([model.stop(true), other.stop(true), tools.stop(true)]);
    }
  });

  it.each(["recover", "hang", "lost", "stopped"])(
    "holds a finished turn's push and hand-back through a partition (%s)",
    async (mode) => {
      const ready = Promise.withResolvers<void>(),
        checked = Promise.withResolvers<void>();
      const nextRenewal = Promise.withResolvers<Result<any>>();
      let attempts = 0,
        final = false;
      const { h, of } = hub({
        renew: () => {
          if (++attempts > 1) return nextRenewal.promise;
          throw new Error("offline");
        },
        post: () => {
          checked.resolve();
          return { ok: true };
        },
        complete: () => {
          if (!final) throw new Error("offline");
          return { ok: true };
        },
      });
      const release = "finish-turn";
      const d = harness(
        [`echo ready; while [ ! -e ${release} ]; do sleep 0.01; done; ${commitAndSay("VERDICT: done")}`],
        (line) => {
          if (line === "ready") ready.resolve();
        },
      );
      const w = world(d, h, { leaseMs: 100, renewEveryMs: 50, unreachableMs: 300, leaseNow: () => performance.now() });
      jest.useFakeTimers();
      const r = run(w.settings, "T-1");
      try {
        await ready.promise;
        await tick(50);
        await tick(50);
        const local = join(w.settings.tasksDir, "T-1", "work");
        writeFileSync(join(local, release), "");
        await checked.promise;
        expect(hasBranch(w.remote)).toBe(false);
        expect(hasBranch(w.checkout)).toBe(false);
        expect(of("complete")).toHaveLength(0);
        if (mode === "recover") {
          final = true;
          nextRenewal.resolve({ ok: true });
          expect((await r.done).ended).toBe("completed");
          expect(hasBranch(w.remote)).toBe(true);
          expect(hasBranch(w.checkout)).toBe(true);
          expect(of("complete")[0].result).toContain("on the remote");
        } else if (mode === "hang") {
          await tick(250);
          expect(await r.done).toMatchObject({
            ended: "lost",
            detail: expect.stringContaining("the hub could not be reached"),
          });
          expect(hasBranch(w.remote)).toBe(false);
          expect(hasBranch(w.checkout)).toBe(false);
          expect(sh(local, "log", "-1", "--format=%s")).toBe("add made.txt");
          expect(of("complete")).toHaveLength(0);
        } else {
          final = true;
          nextRenewal.resolve({ ok: false, error: mode === "stopped" ? "stopped" : "not_yours", message: mode });
          expect((await r.done).ended).toBe(mode === "stopped" ? "canceled" : "lost");
          expect(of("complete").map((call) => call.state)).toEqual(mode === "stopped" ? ["canceled"] : []);
          expect(hasBranch(w.remote)).toBe(false);
          expect(hasBranch(w.checkout)).toBe(false);
        }
      } finally {
        r.abandon("test is over");
        jest.useRealTimers();
        await r.done;
      }
    },
  );

  it("leaves an underway push to finish when its lease runs out", async () => {
    const ready = Promise.withResolvers<void>(),
      pending = Promise.withResolvers<Result<any>>();
    const { h } = hub({ renew: () => pending.promise });
    const d = harness(
      [`echo ready; while [ ! -e finish-turn ]; do sleep 0.01; done; ${commitAndSay("VERDICT: done")}`],
      (line) => {
        if (line === "ready") ready.resolve();
      },
    );
    const w = world(d, h, { leaseMs: 100, renewEveryMs: 50, leaseNow: () => performance.now() });
    const pushing = join(w.remote, "pushing"),
      release = join(w.remote, "release-push");
    writeFileSync(
      join(w.remote, "hooks", "pre-receive"),
      "#!/bin/sh\ntouch pushing\nwhile [ ! -e release-push ]; do sleep 0.01; done\n",
      { mode: 0o700 },
    );
    jest.useFakeTimers();
    const r = run(w.settings, "T-1");
    try {
      await ready.promise;
      writeFileSync(join(w.settings.tasksDir, "T-1", "work", "finish-turn"), "");
      // These waits run outside the fake clock so Git can reach its hook without expiring the lease.
      const pause = () => Bun.spawn(windows ? [SH, "-c", "sleep 0.01"] : ["/bin/sleep", "0.01"]).exited;
      for (let i = 0; i < 200 && !existsSync(pushing); i++) await pause();
      expect(existsSync(pushing)).toBe(true);
      await tick(100);
      expect(w.logs.filter((line) => line.includes("lease unconfirmed"))).toHaveLength(1);
      expect(hasBranch(w.remote)).toBe(false);
      writeFileSync(release, "");
      for (let i = 0; i < 200 && !hasBranch(w.remote); i++) await pause();
      expect(hasBranch(w.remote)).toBe(true);
      expect(hasBranch(w.checkout)).toBe(false);
    } finally {
      writeFileSync(release, "");
      r.abandon("test is over");
      jest.useRealTimers();
      await r.done;
    }
  });
});

describe("a task on a host", () => {
  it("is claimed, worked on its own branch, shared, handed back and reported with what the host saw", async () => {
    const d = harness([commitAndSay("Added the file.\\nVERDICT: done")]),
      { h, of } = hub(),
      w = world(d, h);
    const out = await run(w.settings, "T-1").done;
    expect(out.ended).toBe("completed");
    expect(d.prompts).toEqual(["Add a file called made.txt"]);
    const done = of("complete")[0];
    expect(done).toMatchObject({ agent: "test-host", task_id: "T-1", epoch: 1, state: "completed" });
    expect(done.result).toBe("Added the file.\n\nBranch `hypha/t-1`: 1 commit ahead of `main`, on the remote.");
    expect(sh(w.remote, "log", "--format=%s", "-1", "hypha/t-1")).toBe("add made.txt");
    expect(sh(w.checkout, "log", "--format=%s", "-1", "hypha/t-1")).toBe("add made.txt");
    expect(existsSync(join(w.settings.tasksDir, "T-1"))).toBe(false);
    expect(JSON.parse(of("post").find((p) => p.kind === "usage").text)).toEqual({
      run: 1,
      counted: [],
      reported: { harness: "stand-in", input: 10, cached: 0, written: 0, output: 5, costUsd: null },
    });
    expect(of("task_token")[0]).toMatchObject({ lead: "test-host-lead", epoch: 1 });
  });

  it("asks a person when the lead is blocked, and goes on with the answer", async () => {
    const d = harness([
      "printf '%s\\n' 'SAY Two ways to do this.\\nVERDICT: blocked\\nQUESTION: Tabs or spaces?'",
      commitAndSay("Used spaces.\\nVERDICT: done"),
    ]);
    const { h, of } = hub({
      ask_human: () => {
        r.deliver(item("answer", { by: "person:U1", text: "Spaces." }));
        return { ok: true };
      },
    });
    const w = world(d, h);
    const r = run(w.settings, "T-1");
    expect((await r.done).ended).toBe("completed");
    expect(of("ask_human")[0]).toMatchObject({ question: "Tabs or spaces?", epoch: 1 });
    expect(d.prompts[1]).toContain("Spaces.");
  });

  it("gives up when nobody answers", async () => {
    const d = harness(["printf '%s\\n' 'SAY VERDICT: blocked\\nQUESTION: Which one?'"]),
      { h, of } = hub(),
      w = world(d, h, { answerMs: 300 });
    expect((await run(w.settings, "T-1").done).ended).toBe("failed");
    expect(of("complete")[0].result).toContain("Nobody answered");
  });

  it("asks once for a verdict when the lead gave none", async () => {
    const d = harness([
        "printf '%s\\n' 'SAY I looked around.'",
        "printf '%s\\n' 'SAY Nothing to change.\\nVERDICT: done'",
      ]),
      { h, of } = hub(),
      w = world(d, h);
    expect((await run(w.settings, "T-1").done).ended).toBe("completed");
    expect(d.prompts[1]).toContain("did not end with a verdict");
    expect(of("complete")[0].result).toBe("Nothing to change.\n\nNothing was committed.");
  });

  it.each(["I am blocked.\\nVERDICT: blocked", "I did some work."])(
    "fails after one reminder when the lead repeats %s",
    async (text) => {
      const d = harness(Array(2).fill(`printf '%s\\n' 'SAY ${text}'`)),
        { h, of } = hub(),
        w = world(d, h);
      expect((await run(w.settings, "T-1").done).ended).toBe("failed");
      expect(d.prompts).toHaveLength(2);
      expect(d.prompts[1]).toContain(text.includes("blocked") ? "QUESTION:" : "did not end with a verdict");
      expect(of("complete")[0]).toMatchObject({ state: "failed" });
    },
  );

  it.each(["a refusal", "a broken connection"])(
    "retries usage before completing after %s and logs the failure",
    async (failure) => {
      let attempts = 0;
      const { h, of } = hub({
        post: () => {
          if (++attempts > 1) return { ok: true };
          if (failure === "a broken connection") throw new Error("temporary connection failure");
          return { ok: false, error: "invalid", message: "temporary refusal" };
        },
      });
      const w = world(harness(["printf '%s\\n' 'SAY VERDICT: done'"]), h);
      expect((await run(w.settings, "T-1").done).ended).toBe("completed");
      expect(of("post")).toHaveLength(2);
      expect(w.logs.join("\n")).toContain("could not report usage");
    },
  );

  it("keeps a pending usage file until a later attempt is accepted", async () => {
    let attempts = 0;
    const root = "T-1",
      previous = {
        run: 1,
        counted: [
          {
            secret: "KEY",
            host: "api.example.test",
            model: "model-x",
            input: 10,
            cached: 0,
            written: 0,
            output: 5,
            calls: 1,
          },
        ],
      };
    const { h } = hub({
      claim: () => ({
        ok: true,
        epoch: 2,
        resume: false,
        task: { ask: "Continue", traceparent: "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01" },
      }),
      post: (a) => {
        if (JSON.parse(a.text).run !== 1) return { ok: true };
        expect(existsSync(file)).toBe(true);
        return ++attempts === 1 ? { ok: false, error: "invalid", message: "temporary refusal" } : { ok: true };
      },
    });
    const w = world(harness(["printf '%s\\n' 'SAY VERDICT: done'"]), h, { usageEveryMs: 1 });
    const file = join(w.settings.tasksDir, root, "usage.json");
    mkdirSync(join(w.settings.tasksDir, root), { recursive: true });
    writeFileSync(file, JSON.stringify(previous));
    expect((await run(w.settings, root).done).ended).toBe("completed");
    expect(attempts).toBe(2);
    expect(existsSync(file)).toBe(false);
    expect(w.logs.join("\n")).toContain("temporary refusal");
  });

  it("leaves the final usage file on disk when the hub still refuses it", async () => {
    const { h, of } = hub({ post: () => ({ ok: false, error: "invalid", message: "refused" }) });
    const w = world(harness(["printf '%s\\n' 'SAY VERDICT: done'"]), h);
    expect((await run(w.settings, "T-1").done).ended).toBe("completed");
    expect(of("post")).toHaveLength(2);
    expect(await Bun.file(join(w.settings.tasksDir, "T-1", "usage.json")).json()).toMatchObject({
      run: 1,
      reported: { input: 10, output: 5 },
    });
    expect(w.logs.join("\n")).toContain("usage that the hub has not accepted is kept");
  });

  it("gives the lead what was sent to it while it worked, before finishing", async () => {
    const d = harness(
      [
        "printf '%s\\n' 'ready' 'SAY First pass.\\nVERDICT: done'",
        "printf '%s\\n' 'SAY Took that in.\\nVERDICT: done'",
      ],
      (line) => {
        if (line === "ready") r.deliver(item("message", { from: "other-agent", text: "Mind the README." }));
      },
    );
    const { h } = hub(),
      w = world(d, h);
    const r = run(w.settings, "T-1");
    expect((await r.done).ended).toBe("completed");
    expect(d.prompts[1]).toContain("other-agent: Mind the README.");
  });

  it("stops when told to: the lead is ended, what exists is shared, and the task is reported as stopped", async () => {
    const d = harness([`${commitAndSay("partway")} ; exec sleep 30`], (line) => {
      if (line === "SAY partway") r.deliver(item("stop", { why: "Cancelled by a person." }));
    });
    const { h, of } = hub(),
      w = world(d, h);
    jest.useFakeTimers();
    const r = run(w.settings, "T-1");
    let out;
    try {
      out = await r.done;
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
    expect(out.ended).toBe("canceled");
    expect(of("complete")[0]).toMatchObject({ state: "canceled" });
    expect(of("complete")[0].result).toContain("Stopped: Cancelled by a person.");
    expect(of("complete")[0].result).toContain("1 commit ahead");
    expect(sh(w.remote, "log", "--format=%s", "-1", "hypha/t-1")).toBe("add made.txt");
  });

  it("logs a lost task once when the host stops during a turn", async () => {
    const ready = Promise.withResolvers<void>();
    const d = harness(["echo ready; exec sleep 30"], (line) => {
      if (line === "ready") ready.resolve();
    });
    const { h, of } = hub({
      get_task: () => ({
        ok: true,
        task: { id: "T-1", contextId: "T-1", project: "acme/app", state: "submitted", createdBy: "person:U1" },
      }),
    });
    const { settings, logs } = world(d, h),
      cfg = defaults();
    const machine = host({
      ...settings,
      cfg: { ...cfg, name: "test-host", available: true, confine: { ...cfg.confine, on: false } },
      owner: "U1",
      cannotConfine: null,
      projects: async () => [settings.project],
      leads: () => [d],
      start: run,
    });

    expect(await machine.take([item("offer", {})])).toEqual([1]);
    await ready.promise;
    await machine.leave("this host was stopped");
    expect(logs.filter((line) => line.includes("lost:"))).toEqual(["T-1 lost: this host was stopped"]);
    expect(of("complete")).toEqual([]);
    expect(machine.running()).toEqual([]);
  });

  it("reports a lead that failed, with what it left", async () => {
    const d = harness(["echo 'not signed in' >&2; exit 2"]),
      { h, of } = hub(),
      w = world(d, h);
    expect((await run(w.settings, "T-1").done).ended).toBe("failed");
    expect(of("complete")[0]).toMatchObject({ state: "failed" });
    expect(of("complete")[0].result).toContain("not signed in");
  });

  it("does nothing when the claim is refused", async () => {
    const d = harness([]),
      { h, calls } = hub({ claim: () => ({ ok: false, error: "not_yours", message: "T-1 is held by another." }) }),
      w = world(d, h);
    expect(await run(w.settings, "T-1").done).toEqual({
      task: "T-1",
      ended: "not-claimed",
      detail: "T-1 is held by another.",
    });
    expect(calls.map((c) => c.tool)).toEqual(["claim"]);
  });

  it("tells a resumed lead what was decided and committed before", async () => {
    const first = harness([commitAndSay("VERDICT: done")]),
      a = hub(),
      w = world(first, a.h);
    await run(w.settings, "T-1").done;
    const second = harness(["printf '%s\\n' 'SAY Picked up.\\nVERDICT: done'"]),
      b = hub();
    await run({ ...w.settings, driver: second, hub: b.h }, "T-1").done;
    expect(second.prompts[0]).toContain("begun before and interrupted");
    expect(second.prompts[0]).toContain("add made.txt");
    expect(second.prompts[0]).toContain("Use a text file.");
  });

  it("says what it has used while it runs, at an interval, and only when the figure has changed", async () => {
    const posts: any[] = [],
      counted = [
        {
          secret: "EXAMPLE_API_KEY",
          host: "api.example.test",
          model: "model-x",
          input: 0,
          cached: 0,
          written: 0,
          output: 0,
          calls: 0,
        },
      ];
    let down = false,
      next = Promise.withResolvers<void>();
    jest.useFakeTimers();
    const m = meter(
      async (text) => {
        if (down) throw new Error("unreachable");
        posts.push(JSON.parse(text));
      },
      () => {
        next.resolve();
        return counted[0]!.calls ? { run: 3, counted, reported: null } : null;
      },
      20,
      () => {},
    );
    const tick = async () => {
      next = Promise.withResolvers<void>();
      jest.advanceTimersByTime(20);
      await next.promise;
      await m.now(); // waits for that interval's report and checks whether an explicit report is needed
    };
    try {
      await tick();
      expect(posts).toEqual([]);
      counted[0]!.input = 1000;
      counted[0]!.calls = 1;
      await tick();
      expect(posts).toEqual([
        {
          run: 3,
          counted: [
            {
              secret: "EXAMPLE_API_KEY",
              host: "api.example.test",
              model: "model-x",
              input: 1000,
              cached: 0,
              written: 0,
              output: 0,
              calls: 1,
            },
          ],
          reported: null,
        },
      ]);
      counted[0]!.input = 5000;
      counted[0]!.calls = 2;
      await tick();
      expect(posts.map((p) => p.counted[0].input)).toEqual([1000, 5000]);
      down = true;
      counted[0]!.input = 9000;
      await tick();
      down = false;
      await tick();
      expect(posts.map((p) => p.counted[0].input)).toEqual([1000, 5000, 9000]);
      await m.now();
      expect(posts).toHaveLength(3);
      m.stop();
      counted[0]!.input = 10_000;
      jest.advanceTimersByTime(100);
      expect(posts).toHaveLength(3);
    } finally {
      m.stop();
      jest.useRealTimers();
    }
  });

  it("does not queue periodic reports behind a slow report", async () => {
    const slow = Promise.withResolvers<void>();
    let samples = 0;
    jest.useFakeTimers();
    const m = meter(
      async () => slow.promise,
      () => {
        samples++;
        return { input: 1 };
      },
      20,
    );
    try {
      jest.advanceTimersByTime(200);
      slow.resolve();
      await m.now();
      expect(samples).toBe(2); // one periodic check, and the explicit check
    } finally {
      m.stop();
      jest.useRealTimers();
    }
  });

  it("keeps commits when neither the remote nor the owner's checkout takes them", async () => {
    const { h } = hub(),
      d = harness([commitAndSay("VERDICT: done")]),
      w = world(d, h);
    sh(w.checkout, "switch", "-qc", "hypha/t-1");
    const result = await run({ ...w.settings, share: false }, "T-1").done;
    expect(result.ended).toBe("completed");
    const local = join(w.settings.tasksDir, "T-1", "work");
    expect(sh(local, "log", "-1", "--format=%s")).toBe("add made.txt");
    expect(sh(w.checkout, "log", "-1", "--format=%s")).toBe("start");
  });

  it("keeps a worker branch that was never shared, even when the task branch did not move", async () => {
    const { h } = hub(),
      d = harness([`git switch -qc hypha/t-1.helper && ${commitAndSay("VERDICT: done")}`]);
    const w = world(d, h, { share: false });
    expect((await run(w.settings, "T-1").done).ended).toBe("completed");
    const local = join(w.settings.tasksDir, "T-1", "work");
    expect(sh(local, "log", "-1", "--format=%s", "hypha/t-1.helper")).toBe("add made.txt");
  });

  it("keeps commits and reports them as local when the remote refuses the push", async () => {
    const { h, of } = hub(),
      d = harness([commitAndSay("VERDICT: done")]),
      w = world(d, h);
    sh(w.checkout, "switch", "-qc", "hypha/t-1");
    writeFileSync(join(w.remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    expect((await run(w.settings, "T-1").done).ended).toBe("completed");
    expect(of("complete")[0].result).toContain("on this host only");
    expect(sh(join(w.settings.tasksDir, "T-1", "work"), "log", "-1", "--format=%s")).toBe("add made.txt");
  });

  it("keeps the part of a key a service says back out of what is reported", () => {
    expect(masked("Incorrect API key provided: sk-made-********************************0000. You can find")).toBe(
      "Incorrect API key provided: [part of a key]. You can find",
    );
    expect(masked("a **bold** word and a rule ****** stay")).toBe("a **bold** word and a rule ****** stay");
  });

  // From here the tests need a real sandbox, which Windows does not have.
  it.skipIf(windows)(
    "reports the task as failed, with the reason, when something of the host's own stops it starting",
    async () => {
      const { h, of } = hub(),
        w = world(harness(["printf '%s\\n' 'SAY never run'"]), h);
      const o = await run({ ...w.settings, sandbox: pick(join(w.top, "state")), read: ["not/a/whole/path"] }, "T-1")
        .done;
      expect(o.ended).toBe("failed");
      expect(of("complete")[0]).toMatchObject({ state: "failed" });
      expect(of("complete")[0].result).toContain("This host could not run the task");
      expect(of("complete")[0].result).toContain("not/a/whole/path");
    },
  );

  // A lent key goes by the proxy, which makes its certificates with openssl.
  (windows ? it.skip : it).each([
    { enabled: false, stored: true, only: undefined },
    { enabled: true, stored: false, only: undefined },
    { enabled: true, stored: true, only: undefined },
    { enabled: true, stored: true, only: ["GET /repos/{project}"] },
  ])("only lends the project API key for allowed pull requests (%j)", async ({ enabled, stored, only }) => {
    const { h } = hub(),
      driver = harness(["printf '%s\\n' 'SAY VERDICT: done'"]),
      w = world(driver, h);
    const remote = "https://example.test/acme/app.git",
      api = "api.example.test";
    if (stored)
      put(w.settings.secretsDir, {
        name: "PROJECT_KEY",
        host: api,
        value: "made-up-project-key",
        projects: ["acme/app"],
        ...(only && { only: [...only] }),
      });
    const started = spyOn(proxy, "start").mockResolvedValue({ port: 0, restrict: () => {}, stop: async () => {} });
    const box = {
      start: async (spec) => ({
        process: Bun.spawn(spec.command, {
          cwd: spec.work,
          env: spec.env,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
        end: async () => 0,
      }),
    } as Sandbox;
    const prepare = spyOn(driver, "prepare");
    const vars = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${w.remote}.insteadOf`, GIT_CONFIG_VALUE_0: remote };
    const previous = Object.keys(vars).map((key) => [key, process.env[key]] as const);
    Object.assign(process.env, vars);
    try {
      const result = await run(
        { ...w.settings, project: { ...w.settings.project, remote }, sandbox: box, pullRequests: enabled },
        "T-1",
      ).done;
      expect(result.ended).toBe("completed");
      const lent = started.mock.calls[0]![0].creds;
      const instructions = prepare.mock.calls[0]![0].instructions;
      if (enabled && stored) {
        expect(lent).toMatchObject([{ name: "PROJECT_KEY", host: api, only: only ?? PRESETS.pr }]);
        expect(instructions).toContain("open one pull request");
      } else {
        expect(lent).toEqual([]);
        expect(instructions).toContain("Do not open pull requests");
      }
    } finally {
      started.mockRestore();
      prepare.mockRestore();
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it.skipIf(windows)(
    "keeps what a confined task's package managers download in the task's own folder, from turn to turn, and removes it with the task",
    async () => {
      const names = [
        "XDG_CACHE_HOME",
        "npm_config_cache",
        "BUN_INSTALL_CACHE_DIR",
        "PIP_CACHE_DIR",
        "GOCACHE",
        "GOMODCACHE",
      ];
      const { h, of } = hub(),
        driver = harness([
          // A first turn that downloads something, and leaves a folder shut to writing as Go does. No verdict: it is asked for one.
          `mkdir -p "$npm_config_cache" "$GOMODCACHE/shut" && echo kept > "$npm_config_cache/made" && chmod 555 "$GOMODCACHE/shut" "$GOMODCACHE" && printf '%s\n' 'SAY still working'`,
          `printf 'SAY %s${" %s".repeat(names.length)}\\\\nVERDICT: done\\n' "$(cat "$npm_config_cache/made")" ${names.map((n) => `"$${n}"`).join(" ")}`,
        ]),
        w = world(driver, h);
      const box = pick(join(w.top, "state"));
      if (await box.missing()) return; // this machine cannot confine: nothing to see here
      const o = await run(
        { ...w.settings, sandbox: box, env: { PATH: process.env.PATH!, HOME: process.env.HOME! } },
        "T-1",
      ).done;
      expect(o.ended).toBe("completed");
      const [kept, ...at] = String(of("complete")[0].result).split("\n")[0]!.split(" ");
      expect(kept).toBe("kept"); // the second turn found what the first left
      const cache = join(w.settings.tasksDir, "T-1", "cache");
      expect(at).toHaveLength(names.length);
      for (const path of at) expect(path === cache || path.startsWith(`${cache}/`)).toBe(true);
      expect(existsSync(join(w.settings.tasksDir, "T-1"))).toBe(false); // gone with the task, shut folders and all
    },
    30_000,
  );

  it.skipIf(windows)("fails a guest's task when no key is lent for the harness, whatever else is", async () => {
    const { h, of } = hub(),
      w = world(harness(["printf '%s\\n' 'SAY never run'"]), h);
    const o = await run({ ...w.settings, guest: true, sandbox: pick(join(w.top, "state")) }, "T-1").done;
    expect(o.ended).toBe("failed");
    expect(of("complete")[0].result).toContain("only on a key lent for stand-in");
  });

  it.skipIf(windows)(
    "runs on a lent key in a home folder of its own, holding a stand-in and never the key",
    async () => {
      const { h, of } = hub(),
        driver = harness([
          `printf 'SAY %s %s %s\\\\nVERDICT: done\\n' "$EXAMPLE_KEY" "$HOME" "$(ls -a "$HOME" | wc -l | tr -d ' ')"`,
        ]),
        w = world(driver, h);
      put(w.settings.secretsDir, {
        name: "EXAMPLE_API_KEY",
        host: "api.example.test",
        value: "made-up-key-value",
        projects: null,
      });
      const box = pick(join(w.top, "state"));
      if (await box.missing()) return; // this machine cannot confine: nothing to see here
      const o = await run(
        { ...w.settings, guest: true, sandbox: box, env: { PATH: process.env.PATH!, HOME: process.env.HOME! } },
        "T-1",
      ).done;
      expect(o.ended).toBe("completed");
      const [standIn, home, entries] = String(of("complete")[0].result).split("\n")[0]!.split(" ");
      expect(standIn).toMatch(/^hy_cred_[0-9a-f]{32}$/);
      expect(home).toEndWith("/tasks/T-1/lead/home");
      expect(entries).toBe("2"); // only . and ..: nothing of the owner's is in it
      expect(JSON.stringify(of("complete"))).not.toContain("made-up-key-value");
    },
    30_000,
  );
});
