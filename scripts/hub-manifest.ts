// The next release, and the releases a hub can go to it from by itself. List one only after reviewing whether its Worker
// can still use the data that this one stores.
const reviewed = {
  release: "0.40.2",
  from: [
    "0.16.0",
    "0.17.0",
    "0.17.1",
    "0.18.0",
    "0.19.0",
    "0.20.0",
    "0.20.1",
    "0.20.2",
    "0.20.3",
    "0.20.4",
    "0.21.0",
    "0.21.1",
    "0.22.0",
    "0.23.0",
    "0.23.1",
    "0.23.2",
    "0.24.0",
    "0.24.1",
    "0.25.0",
    "0.25.1",
    "0.25.2",
    "0.26.0",
    "0.27.0",
    "0.28.0",
    "0.28.1",
    "0.28.2",
    "0.28.3",
    "0.29.0",
    "0.30.0",
    "0.30.1",
    "0.30.2",
    "0.31.0",
    "0.32.0",
    "0.33.0",
    "0.34.0",
    "0.35.0",
    "0.35.1",
    "0.35.2",
    "0.35.3",
    "0.35.4",
    "0.35.5",
    "0.36.0",
    "0.36.1",
    "0.36.2",
    "0.36.3",
    "0.36.4",
    "0.37.0",
    "0.38.0",
    "0.38.1",
    "0.38.2",
    "0.38.3",
    "0.38.4",
    "0.39.0",
    "0.39.1",
    "0.39.2",
    "0.40.0",
    "0.40.1",
  ],
};

function requireShape(condition: unknown): asserts condition {
  if (!condition) throw new Error("The hub configuration or bundle does not match release format 1.");
}

function fields(value: unknown, keys: string[]) {
  requireShape(value && typeof value === "object" && !Array.isArray(value));
  requireShape(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
  return value as Record<string, unknown>;
}

function names(value: unknown): asserts value is string[] {
  requireShape(Array.isArray(value) && value.every((name) => typeof name === "string" && /^[\w-]+$/.test(name)));
  requireShape(new Set(value).size === value.length);
}

// Wrangler also writes a readme and a source map. The host can carry only the entry module.
export function requireSingleModule(files: string[]) {
  if (!files.includes("index.js") || files.some((file) => !["index.js", "index.js.map", "README.md"].includes(file))) {
    throw new Error("The host needs a single Worker module. Wrangler produced " + files.join(", ") + ".");
  }
}

export const releasePattern = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]{1,20})?$/;

export function manifest(config: unknown, release: string, bundle: Buffer) {
  requireShape(typeof release === "string" && releasePattern.test(release));
  const end = bundle.indexOf(10);
  const prefix = "// hypha-hub ";
  const header = bundle.toString("utf8", 0, end);
  requireShape(end > 0 && end < bundle.length - 1 && header.startsWith(prefix));
  requireShape(JSON.parse(header.slice(prefix.length)).release === release);

  // A new binding type needs a deployment decision before we can sign a manifest that omits it.
  const scheduled = Object.hasOwn(config as object, "triggers");
  const hub = fields(config, [
    "$schema",
    "name",
    "main",
    "compatibility_date",
    "compatibility_flags",
    "observability",
    "vars",
    "durable_objects",
    "kv_namespaces",
    "exports",
    ...(Object.hasOwn(config as object, "ai") ? ["ai"] : []),
    ...(scheduled ? ["triggers"] : []),
  ]);
  if (scheduled) {
    const { crons } = fields(hub.triggers, ["crons"]);
    requireShape(Array.isArray(crons) && crons.length === 1 && crons[0] === "17 4 * * *");
  }
  const { compatibility_date, compatibility_flags, kv_namespaces } = hub;
  requireShape(typeof compatibility_date === "string" && /^\d{4}-\d\d-\d\d$/.test(compatibility_date));
  requireShape(new Date(compatibility_date).toISOString().startsWith(compatibility_date));
  names(compatibility_flags);
  fields(hub.vars, ["CLOSE_AFTER_HOURS", "RETAIN_DAYS"]);
  const objects = fields(hub.durable_objects, ["bindings", "code_update_strategy"]);
  requireShape(fields(objects.code_update_strategy, ["mode"]).mode === "immediate");
  requireShape(Array.isArray(objects.bindings) && objects.bindings.length === 2);
  const bindings = { HUB: "Hub", LINKS: "Links", OAUTH_KV: "kv_namespace" };
  const local = objects.bindings.map((item) => fields(item, ["name", "class_name"]));
  requireShape(local.some((b) => b.name === "HUB" && b.class_name === bindings.HUB));
  requireShape(local.some((b) => b.name === "LINKS" && b.class_name === bindings.LINKS));
  requireShape(Array.isArray(kv_namespaces) && kv_namespaces.length === 1);
  requireShape(fields(kv_namespaces[0], ["binding"]).binding === "OAUTH_KV");

  const parts = Object.entries(hub.exports as object).map(([name, entry]) => {
    const { type, storage } = fields(entry, ["type", "storage"]);
    requireShape(type === "durable-object" && storage === "sqlite");
    return name;
  });
  names(parts);
  requireShape(parts.includes(bindings.HUB) && parts.includes(bindings.LINKS));
  if ("ai" in hub) requireShape(fields(hub.ai, ["binding"]).binding === "AI");
  return {
    format: 1,
    release,
    sha256: new Bun.CryptoHasher("sha256").update(bundle).digest("hex"),
    compatibility_date,
    compatibility_flags,
    // What hubs before 0.24.1 ask for. They leave `objects` and `ai` unread.
    migration: "v1",
    bindings,
    objects: parts,
    ...("ai" in hub && { ai: true }),
    rollbackFrom: release === reviewed.release ? reviewed.from : [],
  };
}
