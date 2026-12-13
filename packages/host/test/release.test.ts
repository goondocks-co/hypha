// What a release tag is refused without (.github/workflows/release.yml), held here so a pull request finds
// it and not the tag. These are about the repository, not the host; they live here because the host is what
// a release builds.
import { expect, it } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { newer } from "../src/update";

const root = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(alpha|beta|rc)\.(0|[1-9]\d*))?$/;

it("keeps one version in the repository: a release's, the same for the whole and for the plugin", () => {
  const whole = JSON.parse(read("package.json")).version as string,
    plugin = JSON.parse(read("packages/plugin/.claude-plugin/plugin.json")).version as string;
  expect(whole).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  expect(plugin).toBe(whole);
});

it("names every release's notes by its tag, and none is empty", () => {
  for (const name of readdirSync(join(root, "docs/releases"))) {
    expect(name).toEndWith(".md");
    expect(name.slice(0, -3)).toMatch(TAG);
    expect(read(`docs/releases/${name}`).trim()).not.toBe("");
  }
});

it("keeps the changelog's shape: Unreleased first, then each release, newest first, linking its notes", () => {
  const log = read("CHANGELOG.md"),
    heads = [...log.matchAll(/^## (.+)$/gm)].map((m) => m[1]!);
  expect(heads[0]).toBe("Unreleased");
  const tags = heads.slice(1).map((head) => {
    const m = /^(v\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}$/.exec(head);
    expect(m, `"## ${head}" is not "## vX.Y.Z — YYYY-MM-DD"`).not.toBeNull();
    return m![1]!;
  });
  for (const [i, tag] of tags.entries()) {
    expect(tag).toMatch(TAG);
    if (i > 0) expect(newer(tags[i - 1]!, tag), `${tags[i - 1]} comes before ${tag}`).toBe(true);
    expect(existsSync(join(root, `docs/releases/${tag}.md`)), `docs/releases/${tag}.md`).toBe(true);
    expect(log).toContain(`[Full notes](docs/releases/${tag}.md)`);
  }
});
