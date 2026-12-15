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

it("keeps one version in the repository: a release's, the same for the whole and for each plugin", () => {
  const whole = JSON.parse(read("package.json")).version as string;
  expect(whole).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  for (const manifest of ["packages/plugin/.claude-plugin/plugin.json", "packages/codex/.codex-plugin/plugin.json"])
    expect(JSON.parse(read(manifest)).version, manifest).toBe(whole);
});

// Both harnesses' marketplaces are read from `main`, and each gives its plugin from a tag: so what a person
// installs is a release's, with the program that release publishes, and never what `main` holds that day.
it("gives each plugin from the tag of that release, in both marketplaces", () => {
  const tag = `v${JSON.parse(read("package.json")).version}`;
  for (const [file, path] of [
    [".claude-plugin/marketplace.json", "packages/plugin"],
    [".agents/plugins/marketplace.json", "./packages/codex"],
  ] as const) {
    const plugins = JSON.parse(read(file)).plugins as { name: string; source: unknown }[];
    expect(plugins.map((p) => p.name)).toEqual(["hypha"]);
    expect(plugins[0]!.source, file).toEqual({
      source: "git-subdir",
      url: "https://github.com/goondocks-co/hypha.git",
      path,
      ref: tag,
    });
  }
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
