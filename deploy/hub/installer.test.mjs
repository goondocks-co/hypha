import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reconcile } from "./installer.mjs";
import example from "./example.json" with { type: "json" };
import base from "./wrangler.json" with { type: "json" };

/** The release that this checkout makes. */
const NOW = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

const input = { name: example.name, automatic: example.automatic };
const account = "a".repeat(32),
  namespace = "b".repeat(32);
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pin = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const plain = (name, text) => ({ name, type: "plain_text", text });
const owned = { HYPHA_ACCOUNT_ID: account, HYPHA_WORKER_NAME: input.name, AUTO_UPDATE: "on" };
function hub() {
  return [
    plain("HYPHA_RELEASE", "0.16.0"),
    plain("RETAIN_DAYS", "42"),
    { name: "UPDATE_TOKEN", type: "secret_text" },
    { name: "OAUTH_KV", type: "kv_namespace", namespace_id: namespace },
    ...base.durable_objects.bindings.map((b) => ({ ...b, type: "durable_object_namespace" })),
  ];
}

function trial(bindings, fault) {
  const writes = [],
    urls = [];
  let id = crypto.randomUUID(),
    active = crypto.randomUUID(),
    staged;
  let next = crypto.randomUUID(),
    exports;
  const release = bindings && !["tag", "upgrade", "part", "unreviewed"].includes(fault) ? "0.16.0" : NOW;
  const bytes = Buffer.from("bundle " + release);
  const manifest = JSON.stringify({
    release,
    format: 1,
    migration: "v1",
    // The release this checkout makes says what it is made of. The one before it did not.
    ...(release === NOW && { objects: Object.keys(base.exports), ai: !!base.ai }),
    rollbackFrom: ["upgrade", "part"].includes(fault) ? ["0.16.0"] : [],
    bindings: { HUB: "Hub", LINKS: "Links", OAUTH_KV: "kv_namespace" },
    compatibility_date: base.compatibility_date,
    compatibility_flags: base.compatibility_flags,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const get = async (url) => {
    urls.push(url);
    if (url.endsWith("/hub.json")) return new Response(manifest);
    if (url.endsWith("/hub.sig")) return new Response(sign(null, Buffer.from(manifest), privateKey).toString("base64"));
    assert.ok(url.endsWith("/v" + release + "/hub.bundle"));
    return new Response(fault === "digest" ? "bad" : bytes);
  };
  const run = (args) => {
    const command = args.slice(0, 2).join(" ");
    if (command === "deployments list") {
      if (fault === "empty") return "[]";
      if (!bindings) throw Object.assign(new Error(), { stderr: "This Worker does not exist on your account" });
      const versions = [{ version_id: active, percentage: 100 }];
      if (fault === "split") versions.push({ version_id: next, percentage: 0 });
      return JSON.stringify([{ id, versions }]);
    }
    if (command === "versions list")
      return JSON.stringify([{ id: fault === "unpublished" ? next : staged ? next : active }]);
    if (command === "versions view")
      return JSON.stringify({
        id: args[2],
        resources:
          args[2] === active
            ? { bindings }
            : { bindings: staged, script_runtime: { exports: fault === "part" ? { Hub: exports.Hub } : exports } },
      });
    const file = args[args.indexOf("--config") + 1];
    const config = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(readFileSync(join(file, "..", config.main)), bytes);
    writes.push(config);
    exports = config.exports;
    if (args[0] === "deploy") {
      bindings = hub().filter((b) => !["UPDATE_TOKEN", "HYPHA_RELEASE"].includes(b.name));
    } else if (command === "versions upload") {
      assert.ok(args.includes("--keep-vars"));
      if (fault === "race") id = crypto.randomUUID();
    } else {
      assert.equal(command, "versions deploy");
      assert.equal(args[2], next + "@100%");
      if (fault === "no-switch") return "";
      bindings = staged;
      active = next;
      staged = undefined;
      next = crypto.randomUUID();
      return "";
    }
    staged = [
      ...structuredClone(bindings).filter((b) => !Object.hasOwn(config.vars, b.name) && b.name !== "AI"),
      ...(config.ai ? [{ name: config.ai.binding, type: "ai" }] : []),
      ...Object.entries(config.vars).map(([k, v]) => plain(k, v)),
    ];
    if (fault === "storage") staged.find((b) => b.name === "OAUTH_KV").namespace_id = account;
    if (fault === "secret") staged = staged.filter((b) => b.name !== "UPDATE_TOKEN");
    if (args[0] === "deploy") bindings = staged;
    return "Worker Version ID: " + next;
  };
  return {
    writes,
    urls,
    call: (mode = "apply", settings = input) => reconcile(mode, settings, account, { run, get, pin }),
  };
}

test("plan verifies latest without writes, bootstrap uses canonical storage, repeat does nothing", async () => {
  const t = trial(null);
  assert.match(await t.call("plan"), new RegExp(`Create hub at ${NOW}`));
  assert.equal(t.writes.length, 0);
  assert.match(t.urls[0], /latest\/download/);
  assert.match(await t.call(), /UPDATE_TOKEN missing \(notices only\)/);
  assert.deepEqual(t.writes, [{ ...base, main: "index.js", vars: { ...owned, HYPHA_RELEASE: NOW } }]);
  t.urls.length = 0;
  assert.match(await t.call(), /Unchanged/);
  assert.equal(t.urls.length + t.writes.length, 1);
});

test("originless hub keeps signed installed release, storage and operator bindings through settings changes", async () => {
  const t = trial(hub());
  assert.match(await t.call("plan"), /UPDATE_TOKEN present/);
  assert.equal(t.writes.length, 0);
  assert.ok(!(await t.call()).includes(account));
  assert.equal(t.writes.length, 2);
  const [config] = t.writes;
  assert.deepEqual(config.vars, owned);
  assert.ok(config.migrations && !config.exports);
  assert.equal(config.kv_namespaces[0].id, namespace);
  assert.equal(config.observability, undefined);
  assert.equal(config.triggers, undefined);
  assert.match(await t.call(), /Unchanged/);
  assert.equal(t.writes.length, 2);
  assert.match(await t.call("apply", { ...input, automatic: false }), /Set AUTO_UPDATE /);
  assert.equal(t.writes[2].vars.AUTO_UPDATE, "off");
  assert.ok(t.urls.every((u) => u.includes("/download/v0.16.0/")));
});

for (const fault of ["split", "empty", "race", "storage", "secret", "tag", "digest"]) {
  test("no traffic switch on " + fault, async () => {
    const t = trial(hub(), fault);
    await assert.rejects(t.call());
    assert.equal(t.writes.length, ["race", "storage", "secret"].includes(fault) ? 1 : 0);
  });
}
test("rejects unrelated Worker, invalid storage, remote classes and binding collisions", async () => {
  for (const change of [
    (b) => b.shift(),
    (b) => (b[3].namespace_id = "bad"),
    (b) => (b[4].class_name = "Other"),
    (b) => (b[5].script_name = "elsewhere"),
    (b) => b.push({ name: "AUTO_UPDATE", type: "secret_text" }),
    (b) => b.push(b[3]),
  ]) {
    const list = hub();
    change(list);
    const t = trial(list);
    await assert.rejects(t.call());
    assert.equal(t.urls.length + t.writes.length, 0);
  }
});
test("existing numeric-prefix names and missing tokens need no origin", async () => {
  const t = trial(hub().filter((b) => b.name !== "UPDATE_TOKEN"));
  assert.match(await t.call("apply", { ...input, name: "1-hub" }), /missing .*notices only/);
  assert.equal(t.writes[0].name, "1-hub");
  assert.equal(t.writes[0].vars.HYPHA_WORKER_NAME, "1-hub");
});
test("invalid inputs stop before inspection", async () => {
  let calls = 0;
  for (const [value, id] of [
    [input, ""],
    [{ ...input, minimumRelease: "latest" }, account],
    [input, account + "0"],
    [{ ...input, name: "../bad" }, account],
    [{ ...input, automatic: "false" }, account],
    [{ ...input, UPDATE_TOKEN: "bad" }, account],
    [null, account],
  ]) {
    await assert.rejects(reconcile("plan", value, id, { run: () => calls++ }));
  }
  assert.equal(calls, 0);
});
test("CLI hides Wrangler diagnostics and account", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fake-wrangler-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "wrangler"), '#!/bin/sh\necho "$CLOUDFLARE_ACCOUNT_ID private-detail" >&2\nexit 1\n', {
    mode: 0o700,
  });
  const result = spawnSync(process.execPath, ["installer.mjs", "plan", "example.json"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
    env: { PATH: dir, HOME: dir, CLOUDFLARE_ACCOUNT_ID: account },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Hub installation failed/);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(account + "|private-detail"));
});

test("minimumRelease upgrades only a reviewed source, never downgrades or reapplies", async () => {
  const settings = example;
  const t = trial(hub(), "upgrade");
  assert.match(await t.call("plan", settings), new RegExp(`Upgrade hub from 0.16.0 to ${NOW}`));
  assert.equal(t.writes.length, 0);
  await t.call("apply", settings);
  assert.equal(t.writes[0].vars.HYPHA_RELEASE, NOW);
  assert.deepEqual(t.writes[0].exports, base.exports);
  const partial = trial(hub(), "part");
  await assert.rejects(partial.call("apply", settings), /did not preserve/);
  assert.equal(partial.writes.length, 1);
  for (const minimumRelease of ["0.16.0", NOW])
    assert.match(await t.call("apply", { ...input, minimumRelease }), new RegExp(`Unchanged at ${NOW}`));
  assert.equal(t.writes.length, 2);
  for (const other of [trial(hub(), "unreviewed"), trial(hub(), "unpublished"), trial(null)])
    await assert.rejects(other.call("apply", { ...settings, minimumRelease: "99.0.0" }));
  await assert.rejects(trial(hub(), "unreviewed").call("apply", settings), /manual review/);
});

test("a successful CLI exit alone does not confirm the deployment", async () => {
  await assert.rejects(trial(hub(), "no-switch").call(), /Cannot confirm the serving deployment/);
});
