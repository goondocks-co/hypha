import { describe, expect, it } from "bun:test";
import { asks, read, versions } from "../src/harness-version";

describe("what a harness's own program says its version is", () => {
  it("is the first thing written like a version in what it printed", () => {
    expect(read("2.1.339 (Claude Code)\n")).toBe("2.1.339");
    expect(read("codex-cli 0.175.0")).toBe("0.175.0");
    expect(read("tool 1.2.3-beta.4 built yesterday")).toBe("1.2.3-beta.4");
    expect(read("no number here")).toBeNull();
    expect(read("")).toBeNull();
  });

  it("is asked of the program itself, and is nothing for a program that is not there", async () => {
    // Bun is here, since it runs this test: it stands in for a harness's program.
    expect(await asks({ bin: process.execPath }, process.env)).toMatch(/^\d+\.\d+\.\d+/);
    expect(await asks({ bin: "no-such-harness-program" }, process.env)).toBeNull();
  });

  it("asks each harness once, and again only when its program is another file than it was", async () => {
    const files: Record<string, string | null> = { claude: "/bin/claude@1", codex: "/bin/codex@1", gone: null };
    const says: Record<string, string | null> = { claude: "2.1.339", codex: null };
    const asked: string[] = [];
    let changes = 0;
    const v = versions({
      installed: () => Object.keys(files).map((name) => ({ name, bin: name })),
      env: {},
      changed: () => void changes++,
      stamp: (d) => files[d.bin] ?? null,
      ask: async (d) => (asked.push(d.bin), says[d.bin] ?? null),
    });
    expect(v.of("claude")).toBeNull(); // nothing is known until it has answered
    await v.look();
    expect([v.of("claude"), v.of("codex"), v.of("gone")]).toEqual(["2.1.339", null, null]);
    expect(asked).toEqual(["claude", "codex"]); // a program that is not there is not asked
    expect(changes).toBe(1);

    // Looking again asks nothing: not the one that answered, and not the one that said nothing.
    await v.look();
    await v.look();
    expect(asked).toEqual(["claude", "codex"]);
    expect(changes).toBe(1);

    // The harness updated itself: its program is another file. It is asked again, and the card is told.
    files.claude = "/bin/claude@2";
    says.claude = "2.2.0";
    await v.look();
    expect(asked).toEqual(["claude", "codex", "claude"]);
    expect(v.of("claude")).toBe("2.2.0");
    expect(changes).toBe(2);

    // Another file that says the same version changes nothing anyone reads.
    files.claude = "/bin/claude@3";
    await v.look();
    expect(changes).toBe(2);
  });

  it("looks once at a time however often it is asked to", async () => {
    let asked = 0;
    const v = versions({
      installed: () => [{ name: "claude", bin: "claude" }],
      env: {},
      stamp: () => "/bin/claude@1",
      ask: async () => (asked++, await Bun.sleep(20), "1.0.0"),
    });
    await Promise.all([v.look(), v.look(), v.look()]);
    expect(asked).toBe(1);
  });
});
