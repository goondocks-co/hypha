import { expect, test } from "bun:test";
import root from "../package.json";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { manifest, requireSingleModule } from "./hub-manifest";

const hub = join(import.meta.dir, "../packages/hub");
const config = Bun.JSONC.parse(readFileSync(join(hub, "wrangler.jsonc"), "utf8")) as {
  compatibility_date: string;
  compatibility_flags: string[];
  exports: Record<string, { type: string; storage: string }>;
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
    migration: "v1",
    bindings: { HUB: "Hub", LINKS: "Links", OAUTH_KV: "kv_namespace" },
    objects: Object.keys(config.exports),
    ai: true,
    rollbackFrom: expect.any(Array),
  });
});

test("only the reviewed schedule is supported, and the manifest names every part", () => {
  const object = { type: "durable-object", storage: "sqlite" };
  const base = { ...config, exports: { ...config.exports, Next: object }, ai: { binding: "AI" } };
  delete base.triggers;
  const plain = manifest(base, release, bundle);
  expect(plain).toMatchObject({ migration: "v1", objects: [...Object.keys(config.exports), "Next"], ai: true });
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
    { exports: {} },
    { exports: { ...config.exports, Hub: { type: "durable-object", state: "deleted" } } },
    { ai: { binding: "OTHER" } },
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
  // The version this checkout releases has been reviewed, and no other has.
  expect(sources(root.version)).toContain("0.22.0");
  expect(sources("0.0.1")).toEqual([]);
});
