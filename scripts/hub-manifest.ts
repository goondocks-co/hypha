// Only list a release here after reviewing whether the previous Worker can still use its stored data.
const rollbackReviewed = new Map<string, string[]>([
  ["0.17.0", ["0.16.0"]],
  ["0.17.1", ["0.16.0", "0.17.0"]],
  ["0.18.0", ["0.16.0", "0.17.0", "0.17.1"]],
  ["0.19.0", ["0.16.0", "0.17.0", "0.17.1", "0.18.0"]],
  ["0.20.0", ["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0"]],
  ["0.20.1", ["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0"]],
  ["0.20.2", ["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0", "0.20.1"]],
  ["0.20.3", ["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0", "0.20.1", "0.20.2"]],
  ["0.20.4", ["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0", "0.20.1", "0.20.2", "0.20.3"]],
  [
    "0.21.1",
    ["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0", "0.20.1", "0.20.2", "0.20.3", "0.20.4", "0.21.0"],
  ],
  [
    "0.22.0",
    [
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
    ],
  ],
  [
    "0.23.0",
    [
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
    ],
  ],
]);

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
    "migrations",
    ...(scheduled ? ["triggers"] : []),
  ]);
  if (scheduled) {
    const { crons } = fields(hub.triggers, ["crons"]);
    requireShape(Array.isArray(crons) && crons.length === 1 && crons[0] === "17 4 * * *");
  }
  const { compatibility_date, compatibility_flags, kv_namespaces, migrations } = hub;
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

  requireShape(Array.isArray(migrations) && migrations.length > 0);
  const classes: string[] = [];
  const tags = migrations.map((item) => {
    const entry = fields(item, Object.hasOwn(item, "new_sqlite_classes") ? ["tag", "new_sqlite_classes"] : ["tag"]);
    if ("new_sqlite_classes" in entry) {
      names(entry.new_sqlite_classes);
      classes.push(...entry.new_sqlite_classes);
    }
    return entry.tag;
  });
  names(tags);
  requireShape(classes.length === 2 && classes.includes(bindings.HUB) && classes.includes(bindings.LINKS));
  return {
    format: 1,
    release,
    sha256: new Bun.CryptoHasher("sha256").update(bundle).digest("hex"),
    compatibility_date,
    compatibility_flags,
    migration: tags.at(-1)!,
    bindings,
    rollbackFrom: rollbackReviewed.get(release) ?? [],
  };
}
