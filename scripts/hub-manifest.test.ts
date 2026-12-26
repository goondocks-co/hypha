import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest, requireSingleModule } from "./hub-manifest";

const hub = join(import.meta.dir, "../packages/hub");
const config = Bun.JSONC.parse(readFileSync(join(hub, "wrangler.jsonc"), "utf8")) as {
  compatibility_date: string;
  compatibility_flags: string[];
  migrations: { tag: string }[];
  durable_objects: { bindings: unknown[] };
  triggers?: unknown;
};
const release = "1.2.3-beta.4";
const bundle = Buffer.from(`// hypha-hub {"release":"${release}"}\nexport default {};`);

test("the dry-run bundle, header and signed metadata agree", () => {
  const bytes = readFileSync(join(hub, "dist/hub.bundle"));
  const header = JSON.parse(bytes.toString("utf8", 0, bytes.indexOf(10)).slice("// hypha-hub ".length));
  const expected = process.env.TEST_VERSION ?? header.release;
  const saved = JSON.parse(readFileSync(join(hub, "dist/hub.json"), "utf8"));
  expect(saved).toEqual(manifest(config, expected, bytes));
  expect(saved).toEqual({
    format: 1,
    release: expected,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    compatibility_date: config.compatibility_date,
    compatibility_flags: config.compatibility_flags,
    migration: config.migrations.at(-1)!.tag,
    bindings: { HUB: "Hub", LINKS: "Links", OAUTH_KV: "kv_namespace" },
    rollbackFrom: expect.any(Array),
  });
});

test("only the reviewed schedule is supported and the last migration names the schema", () => {
  const base = { ...config, migrations: [...config.migrations, { tag: "v2" }] };
  delete base.triggers;
  const plain = manifest(base, release, bundle);
  expect(plain.migration).toBe("v2");
  expect(plain.rollbackFrom).toEqual([]);
  expect(manifest({ ...base, triggers: { crons: ["17 4 * * *"] } }, release, bundle)).toEqual(plain);
  expect(manifest(base, release, Buffer.concat([bundle, Buffer.from(" ")])).sha256).not.toBe(plain.sha256);
  expect(() => manifest(base, "1.2.3", bundle)).toThrow();
  expect(() => manifest(base, "v" + release, bundle)).toThrow();
});

test("unsupported bindings, schedules and malformed metadata cannot be signed", () => {
  for (const change of [
    { triggers: { crons: [] } },
    { triggers: { crons: ["17 4 * * *", "0 1 * * *"] } },
    { triggers: { crons: ["0 1 * * *"] } },
    { triggers: { crons: ["17 4 * * *"], other: true } },
    { compatibility_date: "2026-02-30" },
    { compatibility_flags: [1] },
    { migrations: [] },
    { migrations: [{ tag: "" }] },
    { migrations: [{ tag: "v1", new_sqlite_classes: ["Other"] }] },
    { migrations: [...config.migrations, ...config.migrations] },
    { kv_namespaces: [{ binding: "OTHER" }] },
    { r2_buckets: [] },
    {
      durable_objects: {
        ...config.durable_objects,
        bindings: [config.durable_objects.bindings[0], config.durable_objects.bindings[0]],
      },
    },
    {
      durable_objects: {
        ...config.durable_objects,
        bindings: [...config.durable_objects.bindings, { name: "OTHER", class_name: "Other" }],
      },
    },
  ])
    expect(() => manifest({ ...config, ...change }, release, bundle)).toThrow();
});

test("the host cannot carry separate Wrangler modules", () => {
  const files = ["index.js", "index.js.map", "README.md"];
  requireSingleModule(files);
  requireSingleModule(["index.js"]);
  for (const extra of ["hash-public-key.txt", "chunk.js", "assets", "module.wasm"])
    expect(() => requireSingleModule([...files, extra])).toThrow();
  expect(() => requireSingleModule(["README.md"])).toThrow();
});

test("the signed rollback review is specific to the tested release pairs", () => {
  const sources = (release: string) =>
    manifest(config, release, Buffer.from(`// hypha-hub {"release":"${release}"}\nexport default {};`)).rollbackFrom;
  expect(sources("0.18.0")).toEqual(["0.16.0", "0.17.0", "0.17.1"]);
  expect(sources("0.19.0")).toEqual(["0.16.0", "0.17.0", "0.17.1", "0.18.0"]);
  expect(sources("0.20.0")).toEqual(["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0"]);
  expect(sources("0.20.1")).toEqual(["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0"]);
  expect(sources("0.20.2")).toEqual(["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0", "0.20.1"]);
  expect(sources("0.20.3")).toEqual(["0.16.0", "0.17.0", "0.17.1", "0.18.0", "0.19.0", "0.20.0", "0.20.1", "0.20.2"]);
  expect(sources("0.20.4")).toEqual([
    "0.16.0",
    "0.17.0",
    "0.17.1",
    "0.18.0",
    "0.19.0",
    "0.20.0",
    "0.20.1",
    "0.20.2",
    "0.20.3",
  ]);
  expect(sources("0.23.0")).toEqual([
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
  ]);
  expect(sources("0.17.1")).toEqual(["0.16.0", "0.17.0"]);
  expect(sources("0.17.0")).toEqual(["0.16.0"]);
  expect(sources("0.16.0")).toEqual([]);
});
