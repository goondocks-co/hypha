import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { serving, shaped, view, wrangler } from "./deploy.mjs";
import { complete, discover, download, releaseByTag, isStable, newer } from "./release.js";
import base from "./wrangler.json" with { type: "json" };
import publicKey from "./public-key.json" with { type: "json" };

const hex = (value) => typeof value === "string" && /^[a-f0-9]{32}$/i.test(value);
const uuid = (id) => typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
class Refusal extends Error {}

function inspect(name, version, vars, run) {
  if (!uuid(version)) throw new Refusal("Unknown Worker version.");
  const data = view(name, version, run);
  const list = data.resources?.bindings;
  if (data.id !== version || !Array.isArray(list)) throw new Refusal("Cannot verify Worker bindings.");
  const bindings = new Map();
  for (const b of list) {
    if (!b.name || bindings.has(b.name)) throw new Refusal("Ambiguous Worker bindings.");
    bindings.set(b.name, b);
  }
  const kv = bindings.get("OAUTH_KV");
  const stamp = bindings.get("HYPHA_RELEASE");
  if (kv?.type !== "kv_namespace" || !hex(kv.namespace_id) || stamp?.type !== "plain_text" || !isStable(stamp.text))
    throw new Refusal("Expected a stamped Hypha hub with OAuth storage.");
  for (const expected of base.durable_objects.bindings) {
    const b = bindings.get(expected.name);
    if (
      b?.type !== "durable_object_namespace" ||
      b.class_name !== expected.class_name ||
      (b.script_name != null && b.script_name !== name) ||
      b.environment
    )
      throw new Refusal("Unexpected hub Durable Object binding.");
  }
  const token = bindings.get("UPDATE_TOKEN");
  if (token && token.type !== "secret_text") throw new Refusal("UPDATE_TOKEN must be a Worker secret.");
  const changes = [];
  for (const [key, value] of Object.entries(vars)) {
    const b = bindings.get(key);
    if (b && b.type !== "plain_text") throw new Refusal("Expected plain hub settings.");
    if (b?.text !== value) changes.push(key);
    bindings.delete(key);
  }
  bindings.delete("HYPHA_RELEASE");
  const ai = bindings.get("AI")?.type === "ai" && bindings.delete("AI");
  // The parts a release brings are compared with that release. Everything else has to stay as it is.
  const { exports, migration_tag: _, ...runtime } = data.resources.script_runtime ?? {};
  return {
    release: stamp.text,
    namespace: kv.namespace_id,
    token: !!token,
    changes,
    bindings,
    runtime,
    parts: { exports },
    ai,
  };
}

export async function reconcile(mode, input, account, { run = wrangler, get = fetch, pin = publicKey } = {}) {
  if (!hex(account)) throw new Refusal("Set CLOUDFLARE_ACCOUNT_ID to a 32-digit hex ID.");
  const { name, automatic, minimumRelease } = input ?? {};
  if (
    !["plan", "apply"].includes(mode) ||
    typeof name !== "string" ||
    !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ||
    typeof automatic !== "boolean" ||
    (minimumRelease !== undefined && !isStable(minimumRelease)) ||
    Object.keys(input).some((k) => !["name", "automatic", "minimumRelease"].includes(k))
  )
    throw new Refusal("Expected name, automatic (boolean) and optionally minimumRelease (stable version).");
  account = account.toLowerCase();
  const vars = { HYPHA_ACCOUNT_ID: account, HYPHA_WORKER_NAME: name, AUTO_UPDATE: automatic ? "on" : "off" };
  const before = serving(name, run);
  if (before && !uuid(before.id)) throw new Refusal("Unknown deployment.");
  const live = before && inspect(name, before.version, vars, run);
  const status = `UPDATE_TOKEN ${live?.token ? "present" : "missing"}${automatic && live?.token ? "" : " (notices only)"}`;
  const upgrade = live && minimumRelease && newer(minimumRelease, live.release);
  if (live && !upgrade && !live.changes.length) return `Unchanged at ${live.release}. ${status}.`;
  const checkLatest = (expected) => {
    // Wrangler lists deployable versions oldest first. A rollback or an abandoned upload
    // can otherwise silently inherit a different version's secrets.
    const list = JSON.parse(run(["versions", "list", "--name", name, "--json"]));
    if (!Array.isArray(list) || list.at(-1)?.id !== expected)
      throw new Refusal("Unexpected latest Worker version. Review Cloudflare deployments before applying settings.");
  };
  if (live) checkLatest(before.version);
  const m = live
    ? await releaseByTag(pin, upgrade ? minimumRelease : live.release, get)
    : await discover(pin, undefined, get);
  if (minimumRelease && newer(minimumRelease, m.release))
    throw new Refusal("The latest stable release does not meet minimumRelease.");
  if (upgrade && !m.rollbackFrom.includes(live.release))
    throw new Refusal("This upgrade needs manual review. Check the release notes.");
  const bytes = await download(m, get);
  const action = !live
    ? `Create hub at ${m.release}`
    : upgrade
      ? `Upgrade hub from ${live.release} to ${m.release} and apply settings`
      : `Set ${live.changes.join(", ")} at ${m.release}`;
  if (mode === "plan") return `Plan: ${action}. ${status}.`;

  const config = {
    ...shaped(base, m),
    name,
    main: "index.js",
    compatibility_date: m.compatibility_date,
    compatibility_flags: m.compatibility_flags,
    vars: live && !upgrade ? vars : { ...vars, HYPHA_RELEASE: m.release },
  };
  if (live) {
    config.kv_namespaces = [{ binding: "OAUTH_KV", id: live.namespace }];
    // versions deploy syncs non-versioned settings if present in the config.
    delete config.observability;
    delete config.triggers;
  }
  const recheck = () => {
    if (!isDeepStrictEqual(before, serving(name, run))) throw new Refusal("Deployment changed. Plan again.");
  };
  const dir = mkdtempSync(join(tmpdir(), "hypha-hub-"));
  try {
    const file = join(dir, "wrangler.json");
    writeFileSync(join(dir, config.main), bytes);
    writeFileSync(file, JSON.stringify(config));
    if (live) checkLatest(before.version);
    recheck();
    let expected;
    if (!live) run(["deploy", "--config", file]);
    else {
      const out = run(["versions", "upload", "--config", file, "--keep-vars"]);
      const version = /Worker Version ID:\s*([\da-f-]+)/i.exec(out)?.[1];
      // Check what --keep-vars and secret inheritance actually produced before moving traffic.
      const staged = inspect(name, version, vars, run);
      if (
        staged.release !== m.release ||
        staged.changes.length ||
        !complete(m, staged.parts, staged.ai) ||
        !isDeepStrictEqual(live.bindings, staged.bindings) ||
        !isDeepStrictEqual(live.runtime, staged.runtime)
      )
        throw new Refusal("Uploaded version did not preserve hub bindings or runtime settings.");
      checkLatest(version);
      recheck();
      run(["versions", "deploy", version + "@100%", "--config", file, "--yes"]);
      expected = version;
    }
    const after = serving(name, run);
    if (!after || (expected && after.version !== expected))
      throw new Refusal("Cannot confirm the serving deployment. Check Cloudflare and plan again.");
    const applied = inspect(name, after.version, vars, run);
    if (applied.changes.length || applied.release !== m.release)
      throw new Refusal("Cannot confirm the release and settings. Check Cloudflare and plan again.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return `Applied: ${action}. ${status}.`;
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 4) throw new Refusal("Expected one JSON file.");
    // A Workers Builds override belongs to the button, never to a named standalone installation.
    delete process.env.WRANGLER_CI_OVERRIDE_NAME;
    const input = JSON.parse(readFileSync(process.argv[3], "utf8"));
    console.log(await reconcile(process.argv[2], input, process.env.CLOUDFLARE_ACCOUNT_ID));
  } catch (error) {
    // Child process errors include stdout, stderr and arguments. Never echo them.
    console.error(
      error instanceof Refusal
        ? error.message
        : "Hub installation failed. Check JSON, Wrangler access, deployment and signed release.",
    );
    process.exitCode = 1;
  }
}
