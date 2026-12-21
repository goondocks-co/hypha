import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";

const root = dirname(import.meta.dir);
const files = ["packages/*/src", "packages/*/scripts", "scripts", "site", "deploy/hub"]
  .flatMap((dir) => [...new Bun.Glob(`${dir}/**/*.{ts,tsx,mts,cts}`).scanSync({ cwd: root, absolute: true })])
  .filter((file) => !/\.d\.[cm]?ts$/.test(file))
  .sort();
if (!files.length) throw new Error("No TypeScript source modules found.");
const graph = new Map(files.map((file) => [file, new Set<string>()]));
const ts = new Bun.Transpiler({ loader: "ts" });
const tsx = new Bun.Transpiler({ loader: "tsx" });

for (const [file, edges] of graph) {
  // scanImports rejects the shebang on an executable TypeScript file.
  const code = readFileSync(file, "utf8").replace(/^#![^\r\n]*/, "");
  // Bun's parser omits type-only references and includes static imports, re-exports, and literal imports at runtime.
  for (const { path } of (file.endsWith(".tsx") ? tsx : ts).scanImports(code)) {
    try {
      const target = Bun.resolveSync(path, dirname(file));
      if (graph.has(target)) edges.add(target);
    } catch (error) {
      // Some imports are only available in another runtime or after a build. The typechecks validate imports separately.
      if ((error as { code?: string }).code !== "ERR_MODULE_NOT_FOUND") throw error;
    }
  }
}

const active = new Set<string>();
const visited = new Set<string>();
function visit(file: string): void {
  if (active.has(file)) {
    const path = [...active];
    const cycle = [...path.slice(path.indexOf(file)), file];
    console.error(`Runtime import cycle: ${cycle.map((part) => relative(root, part)).join(" -> ")}`);
    process.exitCode = 1;
    return;
  }
  if (visited.has(file)) return;
  visited.add(file);
  active.add(file);
  for (const target of graph.get(file)!) visit(target);
  active.delete(file);
}

for (const file of files) visit(file);
if (!process.exitCode) console.log(`No runtime import cycles across ${files.length} local TypeScript modules.`);
