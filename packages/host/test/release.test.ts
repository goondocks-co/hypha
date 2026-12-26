// What a release tag is refused without (.github/workflows/release.yml), held here so a pull request finds
// it and not the tag. These are about the repository, not the host; they live here because the host is what
// a release builds.
import { expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { newer } from "../src/update";

const root = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

it("keeps one version in the repository: a release's, the same for the whole and for Claude Code's plugin", () => {
  const whole = JSON.parse(read("package.json")).version as string;
  expect(whole).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  expect(JSON.parse(read("packages/plugin/.claude-plugin/plugin.json")).version).toBe(whole);
});

// Codex approves a plugin's hooks together with everything else in the plugin. When anything in it changes, its
// version included, Codex runs none of them until the person approves again, and a session that is open gets them
// back only when it is opened anew. So this plugin stays at the release that last changed what is in it.
it("moves the Codex plugin only when what it holds has changed", () => {
  const holds = { version: "0.20.4", sha256: "82383de98513ec37fe5f9731c2c8f9b1cbc104670f6fe0da2dc39000bf63b023" };
  const { version } = JSON.parse(read("packages/codex/.codex-plugin/plugin.json"));
  const sha256 = createHash("sha256")
    .update(read("packages/codex/.codex-plugin/plugin.json"))
    .update(read("packages/codex/hooks/hooks.json"))
    .update(read("packages/codex/skills/hypha/SKILL.md"))
    .digest("hex");
  // Changed on purpose? Give plugin.json and .agents/plugins/marketplace.json the version of the release this goes
  // into, write both values here, and say in that release's notes that Codex asks for approval again.
  expect({ version, sha256 }).toEqual(holds);
  expect(newer(version, JSON.parse(read("package.json")).version)).toBe(false);
});

// Both harnesses' marketplaces are read from `main`, and each gives its plugin from a tag: so what a person
// installs is a release's, with the program that release publishes, and never what `main` holds that day.
it("gives each plugin from the tag of its release, in both marketplaces", () => {
  for (const [file, path, manifest] of [
    [".claude-plugin/marketplace.json", "packages/plugin", "packages/plugin/.claude-plugin/plugin.json"],
    [".agents/plugins/marketplace.json", "./packages/codex", "packages/codex/.codex-plugin/plugin.json"],
  ] as const) {
    const plugins = JSON.parse(read(file)).plugins as { name: string; source: unknown }[];
    expect(plugins.map((p) => p.name)).toEqual(["hypha"]);
    expect(plugins[0]!.source, file).toEqual({
      source: "git-subdir",
      url: "https://github.com/goondocks-co/hypha.git",
      path,
      ref: `v${JSON.parse(read(manifest)).version}`,
    });
  }
});
