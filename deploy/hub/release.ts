// Shared by the installer and the running Worker. The only moving address is the first manifest.
// A release racing the download cannot change the signature or bundle we ask for.
const releases = "https://github.com/goondocks-co/hypha/releases";
const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export const isStable = (value: unknown): value is string => typeof value === "string" && stable.test(value);
export function newer(candidate: string, installed: string) {
  if (!isStable(candidate) || !isStable(installed)) return false;
  const a = candidate.split(".").map(Number),
    b = installed.split(".").map(Number);
  return (a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!) > 0;
}

export type Target = { release: string; sha256: string };
export type Release = Target & {
  format: 1;
  migration: string;
  compatibility_date: string;
  compatibility_flags: string[];
  rollbackFrom: string[];
  bindings: Record<string, string>;
};

async function read(url: string, limit: number, get: typeof fetch) {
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
const decode = (s: string) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0));

export async function discover(pin: string, target?: Target, get = fetch): Promise<Release> {
  if (target && !isStable(target.release)) throw new Error("Invalid target.");
  const m = await signedManifest(pin, target?.release, get);
  if (target && target.sha256 !== m.sha256) throw new Error("Unexpected hub digest.");
  return m;
}

// Only for reconciling the already installed release. Approved upgrades also pin the digest above.
export function installedRelease(pin: string, release: string, get = fetch) {
  if (!isStable(release)) throw new Error("Invalid installed release.");
  return signedManifest(pin, release, get);
}

async function signedManifest(pin: string, tag: string | undefined, get: typeof fetch): Promise<Release> {
  if (!pin.trim()) throw new Error("Missing hub signing key.");
  const source = tag ? "download/v" + tag : "latest/download";
  const bytes = await read(releases + "/" + source + "/hub.json", 8192, get);
  const m: Release = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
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

// New binding shapes and class migrations require a new installer. They must still be announced.
export function compatible(m: Release) {
  const b = m.bindings;
  return (
    m.migration === "v1" &&
    b?.HUB === "Hub" &&
    b.LINKS === "Links" &&
    b.OAUTH_KV === "kv_namespace" &&
    Object.keys(b).length === 3
  );
}
export async function download(m: Release, get = fetch) {
  if (!isStable(m.release) || !compatible(m)) throw new Error("A new hub installer is required.");
  const bytes = await read(releases + "/download/v" + m.release + "/hub.bundle", 16 * 1024 * 1024, get);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(digest, (n) => n.toString(16).padStart(2, "0")).join("") !== m.sha256)
    throw new Error("Hub checksum mismatch.");
  return bytes;
}
