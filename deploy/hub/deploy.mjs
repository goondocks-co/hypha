// The button copies only this directory. A push to that copy can run this command, but only the build
// requested by this installation may replace it. A build has no use for the runtime's secret Deploy Hook.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { declared, discover, download, newer } from "./release.js";

export function wrangler(args) {
  const env = {};
  for (const key of Object.keys(process.env)) {
    if (key !== "UPDATE_TOKEN") env[key] = process.env[key];
  }
  return execFileSync("wrangler", args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000 });
}

export function serving(name, run = wrangler, allowEmpty = false) {
  let history;
  try {
    history = JSON.parse(run(["deployments", "list", "--name", name, "--json"]));
  } catch (e) {
    if (/This Worker does not exist on (your|this) account/.test([e.stderr, e.stdout].join(" "))) return null;
    throw new Error("Cannot determine the current Worker deployment.");
  }
  if (!Array.isArray(history)) throw new Error("Missing deployment history.");
  if (!history.length && allowEmpty) return null;
  const current = history.at(-1);
  const version =
    Array.isArray(current?.versions) &&
    current.versions.length === 1 &&
    current.versions[0].percentage === 100 &&
    current.versions[0].version_id;
  if (!version || !current.id) throw new Error("Expected one active Worker version.");
  return { id: current.id, version };
}

export function view(name, version, run = wrangler) {
  return JSON.parse(run(["versions", "view", version, "--name", name, "--json"]));
}

/** The configuration for one release: this folder can be newer than the release it deploys, or older. */
export function shaped({ exports: _, migrations: __, ai: ___, ...config }, m) {
  return {
    ...config,
    ...(m.objects ? { exports: declared(m) } : { migrations: [{ tag: "v1", new_sqlite_classes: ["Hub", "Links"] }] }),
    ...(m.ai && { ai: { binding: "AI" } }),
  };
}

function inspect(name) {
  const current = serving(name, wrangler, true);
  if (!current) return null;
  const bindings = view(name, current.version).resources.bindings;
  const variable = (key) => bindings.find((b) => b.name === key && b.type === "plain_text")?.text;
  const namespace = bindings.find((b) => b.name === "OAUTH_KV" && b.type === "kv_namespace")?.namespace_id;
  const release = variable("HYPHA_RELEASE");
  const origin = variable("HYPHA_ORIGIN");
  if (!namespace || !release || !origin || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin)
    throw new Error("An existing hub needs its release stamp, OAuth storage and HYPHA_ORIGIN. See the setup guide.");
  return { id: current.id, namespace, release, origin };
}

async function approval(before, build, get) {
  const r = await get(before.origin + "/updates", {
    headers: { "Hypha-Build": build },
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    cache: "no-store",
  });
  const m = r.ok && (await r.json());
  if (!m || !newer(m.release, before.release) || !m.sha256) throw new Error("The hub did not request this build.");
  return m;
}

export async function install({ config, build, pin, current, deploy, get = fetch }) {
  if (!build || !/^[0-9a-f-]{36}$/i.test(build)) throw new Error("Expected a Workers Builds UUID.");
  const before = current();
  const target = before ? await approval(before, build, get) : undefined;
  const m = await discover(pin, target, get);
  if (before && !m.rollbackFrom.includes(before.release)) throw new Error("This release needs manual review.");
  const bytes = await download(m, get);
  // Reuse the namespace that is actually serving. Keep the operator's settings with --keep-vars.
  if (before) {
    config.kv_namespaces = [{ binding: "OAUTH_KV", id: before.namespace }];
    const check = await approval(before, build, get);
    if (check.release !== m.release || check.sha256 !== m.sha256) throw new Error("Update request changed.");
  }
  if (current()?.id !== before?.id) throw new Error("Deployment changed while preparing the release.");
  deploy(
    {
      ...shaped(config, m),
      compatibility_date: m.compatibility_date,
      compatibility_flags: m.compatibility_flags,
      vars: { HYPHA_RELEASE: m.release, HYPHA_BUILD: build },
    },
    bytes,
  );
}

if (import.meta.main) {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
  const name = process.env.WRANGLER_CI_OVERRIDE_NAME || config.name;
  await install({
    config: { ...config, name },
    build: process.env.WORKERS_CI_BUILD_UUID,
    pin: JSON.parse(readFileSync("public-key.json", "utf8")),
    current: () => inspect(name),
    deploy(settings, bytes) {
      mkdirSync("dist", { recursive: true });
      writeFileSync("dist/index.js", bytes);
      writeFileSync("dist/config.json", JSON.stringify({ ...settings, main: "index.js" }));
      execFileSync("wrangler", ["deploy", "--config", "dist/config.json", "--keep-vars"], { stdio: "inherit" });
    },
  });
}
