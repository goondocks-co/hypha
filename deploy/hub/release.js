// Shared by the installer and the running Worker. Plain JavaScript with its types in comments: the installer runs
// in the person's own Node, and some builds of it (Ubuntu's package) cannot read TypeScript.
// The only moving address is the first manifest.
// A release racing the download cannot change the signature or bundle we ask for.
const releases = "https://github.com/goondocks-co/hypha/releases";
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
/** @param {unknown} value @returns {value is string} */
export const isStable = (value) => typeof value === "string" && stable.test(value);
/** @param {string} candidate @param {string} installed */
export function newer(candidate, installed) {
  if (!isStable(candidate) || !isStable(installed)) return false;
  const b = installed.split(".").map(Number),
    [major = 0, minor = 0, patch = 0] = candidate.split(".").map((n, i) => Number(n) - (b[i] ?? 0));
  return (major || minor || patch) > 0;
}

/**
 * @typedef {{ release: string; sha256: string }} Target
 * @typedef {Target & {
 *   format: 1;
 *   migration: string;
 *   compatibility_date: string;
 *   compatibility_flags: string[];
 *   rollbackFrom: string[];
 *   bindings: Record<string, string>;
 *   objects?: string[];
 *   ai?: boolean;
 * }} Release
 */

/** @param {string} url @param {number} limit @param {typeof fetch} get */
async function read(url, limit, get) {
  const r = await get(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(30000),
    headers: { "user-agent": "hypha-hub" },
  });
  if (!r.ok || !r.body) throw new Error("Release file unavailable.");
  const reader = r.body.getReader();
  const bytes = new Uint8Array(limit);
  let n = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    if (n + part.value.length > limit) {
      await reader.cancel();
      throw new Error("Oversized release file.");
    }
    bytes.set(part.value, n);
    n += part.value.length;
  }
  return bytes.subarray(0, n);
}
/** @param {string} s */
const decode = (s) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0));

/** @param {string} pin @param {Target} [target] */
export async function discover(pin, target, get = fetch) {
  if (target && !isStable(target.release)) throw new Error("Invalid target.");
  const m = await signedManifest(pin, target?.release, get);
  if (target && target.sha256 !== m.sha256) throw new Error("Unexpected hub digest.");
  return m;
}

// Operator-selected releases are pinned by tag. Build approvals additionally pin the digest above.
/** @param {string} pin @param {string} release */
export function releaseByTag(pin, release, get = fetch) {
  if (!isStable(release)) throw new Error("Invalid release tag.");
  return signedManifest(pin, release, get);
}

/** @param {string} pin @param {string | undefined} tag @param {typeof fetch} get @returns {Promise<Release>} */
async function signedManifest(pin, tag, get) {
  if (!pin.trim()) throw new Error("Missing hub signing key.");
  const source = tag ? "download/v" + tag : "latest/download";
  const bytes = await read(releases + "/" + source + "/hub.json", 8192, get);
  /** @type {Release} */
  const m = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!isStable(m?.release)) throw new Error("Expected a stable release.");
  const sig = await read(releases + "/download/v" + m.release + "/hub.sig", 256, get);
  const key = await crypto.subtle.importKey("spki", decode(pin), "Ed25519", false, ["verify"]);
  if (!(await crypto.subtle.verify("Ed25519", key, decode(new TextDecoder().decode(sig)), bytes)))
    throw new Error("Invalid hub signature.");
  if (
    m.format !== 1 ||
    typeof m.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(m.sha256) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(m.compatibility_date) ||
    !Array.isArray(m.compatibility_flags) ||
    !m.compatibility_flags.every((x) => typeof x === "string" && /^[\w-]+$/.test(x)) ||
    !Array.isArray(m.rollbackFrom) ||
    !m.rollbackFrom.every(isStable) ||
    typeof m.migration !== "string" ||
    (tag !== undefined && tag !== m.release)
  )
    throw new Error("Unexpected hub manifest.");
  return m;
}

// What a hub is made of: `objects` names every class of objects it has, and `ai` says that it calls Cloudflare's models.
// Hubs before 0.24.1 do not read these two. They install such a release without its new parts, and get them with the next.
// Any other new shape requires a new installer. It must still be announced.
/** @param {Release} m */
export function compatible(m) {
  const b = m.bindings,
    { objects = ["Hub", "Links"], ai = false } = m;
  return (
    Array.isArray(objects) &&
    objects.every((x) => typeof x === "string" && /^[A-Z]\w{0,63}$/.test(x)) &&
    new Set(objects).size === objects.length &&
    objects.includes("Hub") &&
    objects.includes("Links") &&
    typeof ai === "boolean" &&
    m.migration === "v1" &&
    b?.HUB === "Hub" &&
    b.LINKS === "Links" &&
    b.OAUTH_KV === "kv_namespace" &&
    Object.keys(b).length === 3
  );
}
/**
 * The parts of a release as Cloudflare takes them, in an upload and in Wrangler's configuration alike.
 * @param {Release} m
 */
export const declared = (m) =>
  m.objects && Object.fromEntries(m.objects.map((name) => [name, { type: "durable-object", storage: "sqlite" }]));
/**
 * Does an uploaded version have the parts of its release, and no others? Asked before it takes traffic.
 * @param {Release} m
 * @param {{ exports?: Record<string, { type?: string; storage?: string }> } | undefined} runtime
 * @param {boolean} ai
 */
export function complete(m, runtime, ai) {
  const has = Object.entries(runtime?.exports ?? {})
    .filter(([, x]) => x.type === "durable-object" && x.storage === "sqlite")
    .map(([name]) => name);
  return ai === !!m.ai && (!m.objects || [...has].sort().join() === [...m.objects].sort().join());
}
/** @param {Release} m */
export async function download(m, get = fetch) {
  if (!isStable(m.release) || !compatible(m)) throw new Error("A new hub installer is required.");
  const bytes = await read(releases + "/download/v" + m.release + "/hub.bundle", 16 * 1024 * 1024, get);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, (n) => n.toString(16).padStart(2, "0")).join("") !== m.sha256)
    throw new Error("Hub checksum mismatch.");
  return bytes;
}
