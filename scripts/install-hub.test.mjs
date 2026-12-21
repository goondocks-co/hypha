import assert from "node:assert/strict";
import { generateKeyPairSync, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { install } from "../deploy/hub/deploy.mjs";
import { signature } from "./sign-hub.mjs";

const dir = new URL("../deploy/hub/", import.meta.url);
const config = JSON.parse(readFileSync(new URL("wrangler.json", dir), "utf8"));
const bytes = readFileSync(new URL("../packages/hub/dist/hub.bundle", import.meta.url));
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pin = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const build = crypto.randomUUID();
const before = { origin: "https://hub.test", id: "serving", namespace: "keep", release: "0.15.0" };
const metadata = {
  format: 1,
  release: "0.16.0",
  sha256: createHash("sha256").update(bytes).digest("hex"),
  migration: "v1",
  bindings: { HUB: "Hub", LINKS: "Links", OAUTH_KV: "kv_namespace" },
  compatibility_date: config.compatibility_date,
  compatibility_flags: config.compatibility_flags,
  rollbackFrom: [before.release],
};
function trial({ live = before, change = {}, fault = "" } = {}) {
  const m = { ...metadata, ...change };
  const manifest = JSON.stringify(m) + "\n";
  const sig = signature(
    Buffer.from(manifest),
    privateKey.export({ format: "pem", type: "pkcs8" }),
    JSON.stringify(pin),
  );
  let reads = 0,
    checks = 0,
    deployed = 0;
  const urls = [];
  const run = () =>
    install({
      build,
      pin,
      current: () => (++reads === 2 && fault === "rollback" ? { ...before, id: "changed" } : live),
      config: structuredClone(config),
      get: async (url, init) => {
        urls.push(url);
        if (url === before.origin + "/updates") {
          assert.equal(init.headers["Hypha-Build"], build);
          checks++;
          if (fault === "push" || (fault === "disabled" && checks === 2)) return new Response(null, { status: 409 });
          return Response.json({ release: m.release, sha256: fault === "changed" ? "b".repeat(64) : m.sha256 });
        }
        if (url.endsWith("/hub.json")) return new Response(fault === "tamper" ? manifest + " " : manifest);
        if (url.endsWith("/hub.sig")) return new Response(sig);
        assert.ok(url.endsWith("/download/v0.16.0/hub.bundle"));
        return new Response(fault === "checksum" ? "different" : bytes);
      },
      deploy: (settings, payload) => {
        deployed++;
        assert.deepEqual(Buffer.from(payload), bytes);
        assert.equal(settings.vars.HYPHA_BUILD, build);
        assert.equal(settings.vars.HYPHA_RELEASE, m.release);
        assert.equal(settings.kv_namespaces[0].id, live?.namespace);
        assert.equal(settings.vars.RETAIN_DAYS, undefined);
      },
    });
  return { run, urls, count: () => deployed };
}
test("the actual installer parses its files and stops before any deployment outside Workers Builds", () => {
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "deploy.mjs"], {
    cwd: dir,
    encoding: "utf8",
    env: {},
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Expected a Workers Builds UUID/);
});
test("a new install pins the signature and bundle to the first release it discovered", async () => {
  const t = trial({ live: null });
  await t.run();
  assert.equal(t.count(), 1);
  assert.ok(t.urls[0].endsWith("/latest/download/hub.json"));
  assert.ok(t.urls.slice(1).every((url) => url.includes("download/v0.16.0/")));
});
test("an upgrade fetches only the approved tag and preserves the namespace", async () => {
  const t = trial();
  await t.run();
  assert.equal(t.count(), 1);
  assert.equal(t.urls.filter((u) => u.includes("/latest/")).length, 0);
});
for (const fault of [
  "push",
  "disabled",
  "rollback",
  "tamper",
  "checksum",
  "changed",
  "skip",
  "migration",
  "older",
  "beta",
]) {
  test("refuses " + fault + " before deploying", async () => {
    const change = {
      skip: { rollbackFrom: ["0.15.1"] },
      migration: { migration: "v2" },
      older: { release: "0.14.0" },
      beta: { release: "0.16.0-beta.1" },
    }[fault];
    const t = trial({ change, fault });
    await assert.rejects(t.run());
    assert.equal(t.count(), 0);
  });
}
