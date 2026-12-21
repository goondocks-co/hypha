import { SELF, env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { approved, check, publicMessage, type Installation, type Journal, type Store } from "../src/updates/manager";
import { installation, trigger, updater } from "../src/updates/cloudflare";
import { RELEASE } from "../src/release";
import type { Release } from "../../../deploy/hub/release";

const release: Release = {
  format: 1,
  release: "0.16.1",
  sha256: "a".repeat(64),
  migration: "v1",
  bindings: { HUB: "Hub", LINKS: "Links", OAUTH_KV: "kv_namespace" },
  compatibility_date: "2026-11-01",
  compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"],
  rollbackFrom: ["0.16.0"],
};
const build = crypto.randomUUID();
function fixture() {
  let j: Journal = {};
  let time = 100;
  const live: Installation = { release: "0.16.0", automatic: true };
  const store: Store = {
    read: () => structuredClone(j),
    save: (value) => {
      j = structuredClone(value);
    },
    wake: vi.fn(async () => {}),
  };
  const io = {
    now: () => time,
    discover: vi.fn(async () => release),
    trigger: vi.fn(async () => build),
    healthy: vi.fn(async () => true),
    notify: vi.fn(async (_message: string) => true),
  };
  return {
    store,
    io,
    live,
    advance: () => {
      time += 31 * 60000;
    },
    run: (daily = true) => check(store, live, io, daily),
  };
}
it("one build can install only its approved release before expiry, and a hook response cannot announce success", async () => {
  const f = fixture();
  await Promise.all([f.run(), f.run()]);
  expect(f.io.trigger).toHaveBeenCalledTimes(1);
  expect(f.io.notify).not.toHaveBeenCalled();
  const target = () => approved(f.store.read(), f.live, build, f.io.now());
  expect(target()).toEqual({ release: release.release, sha256: release.sha256 });
  expect(approved(f.store.read(), f.live, "other", f.io.now())).toBeNull();
  f.live.automatic = false;
  expect(target()).toBeNull();
  f.live.automatic = true;
  f.advance();
  expect(target()).toBeNull();
  await f.run(false);
  await f.run();
  expect(f.store.read().held).toBe(release.release);
  expect(f.io.trigger).toHaveBeenCalledTimes(1);
});
it("checks the running build and workspace, then suppresses the rolled back version", async () => {
  const f = fixture();
  await f.run();
  f.live.release = release.release;
  f.live.build = "other";
  await f.run(false);
  expect(f.io.healthy).not.toHaveBeenCalled();
  f.live.build = build;
  f.io.healthy.mockResolvedValueOnce(false);
  await f.run(false);
  expect(f.io.notify).not.toHaveBeenCalled();
  await f.run(false);
  expect(f.io.notify).toHaveBeenCalledWith("Hypha updated the hub to 0.16.1.");
  f.live.release = "0.16.0";
  await f.run();
  await f.run();
  expect(f.io.trigger).toHaveBeenCalledTimes(1);
  f.io.discover.mockResolvedValue({ ...release, release: "0.16.2" });
  await f.run();
  expect(f.io.trigger).toHaveBeenCalledTimes(2);
});
it("announces without hosts and never applies a changed class, unreviewed schema, older or unverified release", async () => {
  const f = fixture();
  f.live.automatic = false;
  await f.run();
  await f.run();
  expect(f.io.notify).toHaveBeenCalledTimes(1);
  f.live.automatic = true;
  for (const change of [
    { migration: "v2" },
    { rollbackFrom: ["0.15.0"] },
    { release: "0.15.0" },
    { release: "0.17.0-beta.1" },
  ]) {
    f.io.discover.mockResolvedValueOnce({ ...release, ...change });
    await f.run();
  }
  f.io.discover.mockRejectedValueOnce(new Error("verification"));
  await f.run();
  expect(f.io.trigger).not.toHaveBeenCalled();
  expect(f.store.read().message).toContain("could not verify");
  expect(installation(env).automatic).toBe(false);
  expect(installation({ ...env, DEPLOY_HOOK: "set", AUTO_UPDATE: "off" }).automatic).toBe(false);
});
it("a failed hook cannot leak its URL or repeat automatically", async () => {
  const f = fixture();
  f.io.trigger.mockRejectedValueOnce(new Error("private-url"));
  await f.run();
  await f.run();
  expect(f.io.trigger).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.store.read())).not.toContain("private-url");
  await expect(trigger("https://example.com/not-cloudflare")).rejects.toThrow();
});
it("a persistent installation record serves only public status to other builds", async () => {
  const stub = env.LINKS.getByName("updates");
  await runInDurableObject(stub, (_obj, state) => {
    state.storage.kv.put("updates", { message: "waiting", attempt: { build, from: RELEASE, started: Date.now() } });
  });
  const r = await SELF.fetch("https://hub.test/updates");
  expect(await r.json()).toEqual({ release: RELEASE, message: "waiting" });
  expect((await SELF.fetch("https://hub.test/updates", { headers: { "Hypha-Build": "another" } })).status).toBe(409);
  expect(await env.HUB.getByName("update-check").checkRelease()).toBe(RELEASE);
});
it("a second rollback cannot lift a higher hold, and delivery retries do not restart builds", async () => {
  const f = fixture();
  f.io.trigger.mockRejectedValueOnce(new Error("failed"));
  f.io.notify.mockResolvedValueOnce(false);
  await f.run();
  await f.run();
  await f.run();
  expect(f.io.notify).toHaveBeenCalledTimes(2);
  f.live.release = "0.15.9";
  await f.run();
  expect(f.store.read().held).toBe("0.16.1");
  f.io.discover.mockResolvedValue({ ...release, rollbackFrom: ["0.15.9"] });
  await f.run();
  expect(f.io.trigger).toHaveBeenCalledTimes(1);
});
it("requires the runtime hook and the same kind of origin that the installer accepts", () => {
  const setup = { ...env, DEPLOY_HOOK: "https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/test" };
  expect(installation(setup).automatic).toBe(false);
  expect(installation({ ...setup, HYPHA_ORIGIN: "https://hub.test/extra" }).automatic).toBe(false);
  expect(installation({ ...setup, HYPHA_ORIGIN: "https://hub.test" }).automatic).toBe(true);
});
it("retries a missed success notice without repeating the deployment", async () => {
  const f = fixture();
  await f.run();
  f.live.release = release.release;
  f.live.build = build;
  f.io.notify.mockResolvedValueOnce(false);
  await f.run(false);
  await f.run();
  await f.run();
  expect(f.io.notify.mock.calls).toEqual([["Hypha updated the hub to 0.16.1."], ["Hypha updated the hub to 0.16.1."]]);
  expect(f.io.trigger).toHaveBeenCalledTimes(1);
});

it("keeps direct deployments private and reconciles a lost response after the Worker switches", async () => {
  const f = fixture();
  f.live.direct = true;
  const deploy = vi.fn(async (_m: Release, id: string, active: () => boolean, progress: (step: "switch") => void) => {
    expect(active()).toBe(true);
    expect(f.store.read().attempt?.build).toBe(id);
    expect(approved(f.store.read(), f.live, id, f.io.now())).toBeNull();
    progress("switch");
    f.live.release = release.release;
    f.live.build = id;
    throw new Error("lost response with sensitive details");
  });
  const run = () => check(f.store, f.live, { ...f.io, deploy }, true);
  await run();
  expect(f.io.trigger).not.toHaveBeenCalled();
  expect(JSON.stringify(f.store.read())).not.toContain("sensitive");
  expect(f.io.notify).not.toHaveBeenCalled();
  await run();
  expect(f.io.healthy).toHaveBeenCalledTimes(1);
  expect(f.io.notify).toHaveBeenCalledWith("Hypha updated the hub to 0.16.1.");
  expect(deploy).toHaveBeenCalledTimes(1);
});
it("requires a complete target and never falls back to the hook on a partial direct setup", () => {
  const settings = {
    ...env,
    HYPHA_ACCOUNT_ID: "a".repeat(32),
    HYPHA_WORKER_NAME: "test-hub",
    UPDATE_TOKEN: "fixture",
    DEPLOY_HOOK: "https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/example",
    HYPHA_ORIGIN: "https://hub.test",
  };
  expect(installation(settings)).toMatchObject({ direct: true, automatic: true });
  for (const bad of [
    { HYPHA_ACCOUNT_ID: "missing" },
    { HYPHA_WORKER_NAME: "../other" },
    { UPDATE_TOKEN: "" },
    { AUTO_UPDATE: "off" },
  ])
    expect(installation({ ...settings, ...bad }).automatic).toBe(false);
});

it("sends a valid Deploy Hook request and refuses a redirect", async () => {
  const hook = "https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/synthetic";
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(new Request(input, init).redirect).toBe("manual");
    return Response.json({ success: true, result: { build_uuid: build } });
  });
  try {
    await expect(trigger(hook)).resolves.toBe(build);
    transport.mockResolvedValueOnce(Response.redirect("https://example.org/", 307));
    await expect(trigger(hook)).rejects.toThrow("Build refused.");
  } finally {
    transport.mockRestore();
  }
});

it.each(["success", "auth.test", "chat.postMessage"])(
  "acknowledges only delivered Slack notices (%s)",
  async (redirect) => {
    const calls: string[] = [];
    const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input, init);
      expect(req.redirect).toBe("manual");
      calls.push(req.url);
      if (req.url.endsWith("/" + redirect)) return Response.redirect("https://example.org/", 307);
      return Response.json({ ok: true, team_id: "TTEST" });
    });
    try {
      await runInDurableObject(env.LINKS.getByName("notice-" + redirect), async (_obj, state) => {
        state.storage.kv.put("updates", { serving: "999999999.0.0" });
        const settings = { ...env, SLACK_API: "https://slack.test", SLACK_BOT_TOKEN: "synthetic", OPERATORS: "UTEST" };
        await updater(settings, state.storage).check(false);
        const journal = state.storage.kv.get<Journal>("updates")!;
        expect(journal.outcome).toContain("returned");
        expect(journal.notified).toBe(redirect === "success" ? journal.outcome : undefined);
      });
      expect(calls).toEqual(
        redirect === "auth.test"
          ? ["https://slack.test/auth.test"]
          : ["https://slack.test/auth.test", "https://slack.test/chat.postMessage"],
      );
    } finally {
      transport.mockRestore();
    }
  },
);

it.each(["read upload", "switch"] as const)("keeps the last checkpoint after interruption at %s", async (step) => {
  const f = fixture();
  f.live.direct = true;
  let snapshot: Journal = {};
  const deploy = vi.fn(
    async (
      _m: Release,
      _id: string,
      _active: () => boolean,
      progress: (step: "upload" | "read upload" | "check deployment" | "switch") => void,
    ) => {
      progress(step === "switch" ? "check deployment" : "upload");
      progress(step);
      snapshot = f.store.read();
    },
  );
  await check(f.store, f.live, { ...f.io, deploy }, true);
  const restarted = fixture();
  restarted.live.direct = true;
  restarted.store.save(snapshot);
  restarted.advance();
  await check(restarted.store, restarted.live, { ...restarted.io, deploy }, false);
  const j = restarted.store.read();
  expect(j.progress).toEqual({ ...snapshot.progress, code: "interrupted" });
  expect(j.message).toContain(step === "switch" ? "unconfirmed" : "No switch requested");
  expect(j.held).toBe(step === "switch" ? release.release : undefined);
  await check(restarted.store, restarted.live, { ...restarted.io, deploy }, true);
  expect(deploy).toHaveBeenCalledTimes(step === "switch" ? 1 : 2);
});

it("reports health after the running stamp settles a lost response", async () => {
  const f = fixture();
  f.live.direct = true;
  await check(
    f.store,
    f.live,
    {
      ...f.io,
      deploy: async (_m, id, _active, progress) => {
        progress("switch");
        f.live.release = release.release;
        f.live.build = id;
        throw new Error("private");
      },
    },
    true,
  );
  f.io.healthy.mockResolvedValue(false);
  f.advance();
  await f.run(false);
  expect(f.store.read().progress).toEqual({ last: "switch", step: "health", code: "expired" });
  expect(f.store.read().message).toContain("Stopped at health");
});

it("retries a failed first read from a 0.17.1 journal without losing the older hold", async () => {
  const f = fixture();
  f.live.direct = true;
  f.store.save({ serving: f.live.release, held: "0.15.9", newest: f.live.release });
  const deploy = vi.fn(async () => {
    throw new Error("private");
  });
  const daily = () => check(f.store, f.live, { ...f.io, deploy }, true);
  await daily();
  await daily();
  expect(f.store.read().held).toBe("0.15.9");
  expect(f.io.notify).not.toHaveBeenCalled();
  await daily();
  await daily();
  expect(deploy).toHaveBeenCalledTimes(3);
  expect(f.io.notify).toHaveBeenCalledTimes(1);
});

it("a slow overlapping daily check cannot consume tomorrow's attempt", async () => {
  const f = fixture();
  f.live.direct = true;
  const deploy = vi.fn(async () => {
    throw new Error("private");
  });
  let resume!: (m: Release) => void;
  f.io.discover.mockReturnValueOnce(
    new Promise<Release>((resolve) => {
      resume = resolve;
    }),
  );
  const daily = () => check(f.store, f.live, { ...f.io, deploy }, true);
  const slow = daily();
  await daily();
  resume(release);
  await slow;
  expect(deploy).toHaveBeenCalledTimes(1);
  expect(f.store.read().message).toContain("next daily check");
});

function pause<T>() {
  let resume!: (result: T) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pending = new Promise<T>((resolve) => {
    resume = resolve;
  });
  return {
    started,
    resume,
    wait: () => {
      entered();
      return pending;
    },
  };
}

it.each(["notice", "failed discovery"])("keeps a newer stop while another check awaits %s", async (wait) => {
  const f = fixture();
  f.live.direct = true;
  const gate = pause<boolean>();
  if (wait === "notice") {
    f.store.save({ serving: f.live.release, outcome: "Previous outcome." });
    f.io.notify.mockImplementationOnce(gate.wait);
  } else
    f.io.discover.mockImplementationOnce(async () => {
      await gate.wait();
      throw new Error("private");
    });
  const deploy = vi.fn(async () => {
    throw new Error("private");
  });
  const daily = () => check(f.store, f.live, { ...f.io, deploy }, true);
  const slow = daily();
  await gate.started;
  await daily();
  const stopped = f.store.read();
  gate.resume(false);
  await slow;
  expect(deploy).toHaveBeenCalledTimes(1);
  expect(f.store.read()).toEqual(stopped);
  expect(f.io.notify.mock.calls.every(([message]) => message === "Previous outcome.")).toBe(true);
});

it.each([true, false])("does not start an expired attempt after scheduling its alarm (direct %s)", async (direct) => {
  const f = fixture();
  f.live.direct = direct;
  const gate = pause<void>();
  const deploy = vi.fn(async () => {});
  const slow = check({ ...f.store, wake: gate.wait }, f.live, { ...f.io, deploy }, true);
  await gate.started;
  f.advance();
  await f.run(false);
  gate.resume();
  await slow;
  expect(deploy).not.toHaveBeenCalled();
  expect(f.io.trigger).not.toHaveBeenCalled();
});

it.each(["health", "hook", "deploy", "alarm"])(
  "discards late results from %s after another check settles the attempt",
  async (wait) => {
    const f = fixture();
    const gate = pause<void>();
    let slow: Promise<void>;
    if (wait === "health" || wait === "alarm") {
      await f.run();
      if (wait === "health") {
        f.live.build = build;
        f.live.release = release.release;
        f.io.healthy.mockImplementationOnce(async () => {
          await gate.wait();
          return true;
        });
      }
      slow = check({ ...f.store, wake: gate.wait }, f.live, f.io, false);
    } else {
      f.live.direct = wait === "deploy";
      slow = check(
        f.store,
        f.live,
        {
          ...f.io,
          trigger: async () => {
            await gate.wait();
            return build;
          },
          deploy: async () => {
            await gate.wait();
            throw new Error("private");
          },
        },
        true,
      );
    }
    await gate.started;
    f.advance();
    if (wait === "health") f.io.healthy.mockResolvedValue(false);
    await f.run(false);
    const settled = f.store.read();
    gate.resume();
    await slow;
    expect(f.store.read()).toEqual(settled);
    expect(settled.attempt).toBeUndefined();
  },
);

it("keeps the last stop on /updates after a successful retry without repeating it in Slack", async () => {
  const f = fixture();
  f.live.direct = true;
  await check(
    f.store,
    f.live,
    {
      ...f.io,
      deploy: async (_m, _id, _active, progress) => {
        progress("upload");
        progress("read upload");
        throw new Error("private");
      },
    },
    true,
  );
  f.advance();
  await check(
    f.store,
    f.live,
    {
      ...f.io,
      deploy: async (_m, id, _active, progress) => {
        progress("switch");
        progress("health");
        f.live.release = release.release;
        f.live.build = id;
      },
    },
    true,
  );
  await f.run(false);
  await runInDurableObject(env.LINKS.getByName("updates"), (_obj, state) => {
    state.storage.kv.put("updates", f.store.read());
  });
  const page = await (await SELF.fetch("https://hub.test/updates")).json<{ message: string }>();
  expect(page.message).toContain("0.16.1");
  expect(page.message).toContain("Last completed step: upload");
  expect(page.message).toContain("read upload (unknown)");
  expect(page.message).toContain(new Date(100).toISOString());
  expect(page.message).toContain("later attempt");
  expect(page.message).not.toContain("private");
  f.io.discover.mockResolvedValue({ ...release, release: "0.16.2", rollbackFrom: [release.release] });
  await check(
    f.store,
    f.live,
    {
      ...f.io,
      deploy: async (_m, _id, _active, progress) => {
        progress("download");
        throw new Error("private");
      },
    },
    true,
  );
  expect(f.store.read().lastStop).toEqual({
    release: "0.16.2",
    at: f.io.now(),
    last: "preflight",
    step: "download",
    code: "unknown",
  });
  expect(f.io.notify.mock.calls).toEqual([["Hypha updated the hub to 0.16.1."]]);
  // The page keeps the reason when a later check cannot even read the release.
  const shown = () => publicMessage(f.store.read());
  expect(shown().match(/Stopped at download \(unknown\)/g)).toHaveLength(1);
  f.io.discover.mockRejectedValueOnce(new Error("offline"));
  await f.run();
  expect(shown()).toMatch(/could not verify[\s\S]+Previous stop at \S+ for Hypha 0\.16\.2[\s\S]+download \(unknown\)/);
  expect(shown()).not.toContain("later attempt");
});

it("ignores a late switch error once the running stamp has advanced to health", async () => {
  const f = fixture();
  f.live.direct = true;
  const gate = pause<void>();
  const slow = check(
    f.store,
    f.live,
    {
      ...f.io,
      deploy: async (_m, id, _active, progress) => {
        progress("switch");
        f.live.release = release.release;
        f.live.build = id;
        await gate.wait();
        throw new Error("private");
      },
    },
    true,
  );
  await gate.started;
  f.io.healthy.mockResolvedValueOnce(false);
  await f.run(false);
  const checking = f.store.read();
  expect(checking.progress?.step).toBe("health");
  gate.resume();
  await slow;
  expect(f.store.read()).toEqual(checking);
  await f.run(false);
  expect(f.store.read().serving).toBe(release.release);
});
