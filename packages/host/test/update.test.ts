import { expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asset, clearOld, follows, newer, pick, update, type Want } from "../src/update";

it("orders releases: numbers first, then alpha, beta, rc, and the release itself last", () => {
  const order = ["0.9.9", "0.10.0-alpha.2", "0.10.0-beta.1", "0.10.0-beta.2", "0.10.0-rc.1", "0.10.0", "1.0.0"];
  for (let i = 0; i < order.length; i++)
    for (let j = 0; j < order.length; j++) expect(newer(order[i]!, order[j]!)).toBe(i > j);
  // Something that is no release is never the later one, and any release is later than it.
  expect(newer("0.1.0+checkout", "0.0.1")).toBe(false);
  expect(newer("0.0.1", "0.1.0+checkout")).toBe(true);
  expect(newer("1.01.0", "1.0.0")).toBe(false);
});

it("puts a release on both channels, a beta or rc on beta only, and an alpha on neither", () => {
  expect(follows("stable", "1.2.3")).toBe(true);
  expect(follows("beta", "1.2.3")).toBe(true);
  for (const v of ["1.2.3-beta.1", "1.2.3-rc.2"]) {
    expect(follows("stable", v)).toBe(false);
    expect(follows("beta", v)).toBe(true);
  }
  for (const channel of ["stable", "beta"] as const) expect(follows(channel, "1.2.3-alpha.1")).toBe(false);
});

it("picks the newest release on a channel, leaving out drafts and what the channel does not follow", () => {
  const list = [
    { tag_name: "v0.3.0-alpha.1", prerelease: true },
    { tag_name: "v0.3.0", draft: true },
    { tag_name: "v0.2.0-rc.1", prerelease: true },
    { tag_name: "v0.2.0-beta.3", prerelease: true },
    { tag_name: "v0.1.1" },
    { tag_name: "v0.1.2", prerelease: true }, // marked a pre-release by hand: stable does not take it
    { tag_name: "nightly" },
  ];
  expect(pick(list, "stable")).toBe("0.1.1");
  expect(pick(list, "beta")).toBe("0.2.0-rc.1");
  expect(pick([], "stable")).toBeNull();
  expect(pick("not a list", "beta")).toBeNull();
});

it("names a release's file for each machine a host runs on, and none for any other", () => {
  expect(asset("darwin", "arm64")).toBe("hypha-host-darwin-arm64");
  expect(asset("linux", "x64")).toBe("hypha-host-linux-x64");
  expect(asset("win32", "x64")).toBe("hypha-host-windows-x64.exe");
  expect(asset("win32", "arm64")).toBe("hypha-host-windows-arm64.exe");
  expect(asset("freebsd", "x64")).toBeNull();
  expect(asset("linux", "riscv64")).toBeNull();
});

/** A stand-in for GitHub: its list of releases, and one release's two files. */
function releases(tags: string[], files: Record<string, string>) {
  const asked: string[] = [];
  const fetchFn = async (url: string) => {
    asked.push(url);
    if (url.startsWith("https://api.github.com/"))
      return Response.json(tags.map((tag_name) => ({ tag_name, prerelease: tag_name.includes("-") })));
    const name = url.split("/").pop()!;
    return name in files ? new Response(files[name]) : new Response("not found", { status: 404 });
  };
  return { fetchFn, asked };
}

function installed(content = "old host") {
  const dir = mkdtempSync(join(tmpdir(), "hypha-update-")),
    self = join(dir, "hypha-host");
  writeFileSync(self, content);
  chmodSync(self, 0o755);
  return { dir, self, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
const want = (self: string, more: Partial<Want>): Want => ({
  channel: "stable",
  current: "0.1.0",
  self,
  built: true,
  base: (v) => `https://files.test/v${v}`,
  ...more,
});

it("replaces the host's file with the release's, once it matches the release's checksum", async () => {
  const at = installed(),
    name = asset("linux")!,
    next = "#!/bin/sh\necho new host\n";
  try {
    const { fetchFn, asked } = releases(["v0.1.0", "v0.2.0", "v0.3.0-beta.1"], {
      [name]: next,
      SHA256SUMS: `${sha("something else")}  hypha-host-other\n${sha(next)}  ${name}\n`,
    });
    const r = await update(want(at.self, { fetchFn, platform: "linux" }));
    expect(r).toMatchObject({ ok: true, updated: true });
    expect(r.note).toContain("is now 0.2.0 (it was 0.1.0)");
    expect(r.note).toContain("hypha-host install");
    expect(readFileSync(at.self, "utf8")).toBe(next);
    // By the version it compared, never "latest": the file and the checksums are that release's.
    expect(asked).toContain(`https://files.test/v0.2.0/${name}`);
    expect(readdirSync(at.dir)).toEqual(["hypha-host"]);
  } finally {
    at.done();
  }
});

it("on Windows moves the running file aside, since Windows will not replace it, and clears the last one", async () => {
  const at = installed("old host"),
    name = asset("win32")!,
    next = "new host";
  try {
    writeFileSync(`${at.self}.old`, "the one before");
    const { fetchFn } = releases(["v0.2.0"], { [name]: next, SHA256SUMS: `${sha(next)}  ${name}\n` });
    expect(await update(want(at.self, { fetchFn, platform: "win32" }))).toMatchObject({ ok: true, updated: true });
    expect(readFileSync(at.self, "utf8")).toBe(next);
    expect(readFileSync(`${at.self}.old`, "utf8")).toBe("old host");
    expect(readdirSync(at.dir).sort()).toEqual(["hypha-host", "hypha-host.old"]);
  } finally {
    at.done();
  }
});

// A waiter or a keeper of an open session is this program too, running for hours: so what one update moved
// aside is often still running at the next. Windows will neither remove nor rename over a running file.
it("on Windows is not held up by an old file that is still running, and removes each once it no longer is", async () => {
  const at = installed("the second"),
    name = asset("win32")!,
    next = "the third";
  try {
    // What cannot be removed, as a file that something runs from cannot: a folder that is not empty.
    mkdirSync(`${at.self}.old`);
    writeFileSync(join(`${at.self}.old`, "running"), "the first");
    const { fetchFn } = releases(["v0.2.0"], { [name]: next, SHA256SUMS: `${sha(next)}  ${name}\n` });
    expect(await update(want(at.self, { fetchFn, platform: "win32" }))).toMatchObject({ ok: true, updated: true });
    expect(readFileSync(at.self, "utf8")).toBe("the third");
    expect(readFileSync(`${at.self}.2.old`, "utf8")).toBe("the second");
    expect(readdirSync(at.dir).sort()).toEqual(["hypha-host", "hypha-host.2.old", "hypha-host.old"]);
    // Later, when nothing runs from them. What is not one of them is not touched.
    rmSync(`${at.self}.old`, { recursive: true });
    writeFileSync(`${at.self}.old`, "the first");
    for (const other of ["hypha-host.older", "hypha-host.x.old", "hypha-hosts.old", "other.old"])
      writeFileSync(join(at.dir, other), "someone else's");
    clearOld(at.self);
    expect(readdirSync(at.dir).sort()).toEqual([
      "hypha-host",
      "hypha-host.older",
      "hypha-host.x.old",
      "hypha-hosts.old",
      "other.old",
    ]);
    clearOld(join(at.dir, "no-such-folder", "hypha-host")); // nothing there: nothing to do
  } finally {
    at.done();
  }
});

it("changes nothing when the file is not the one the checksums list, or cannot be had", async () => {
  const at = installed(),
    name = asset()!;
  try {
    for (const files of [
      { [name]: "tampered", SHA256SUMS: `${sha("the real one")}  ${name}\n` },
      { [name]: "unlisted", SHA256SUMS: `${sha("unlisted")}  hypha-host-other\n` },
      { SHA256SUMS: `${sha("x")}  ${name}\n` },
      { [name]: "no checksums" },
    ] as Record<string, string>[]) {
      const r = await update(want(at.self, { fetchFn: releases(["v0.2.0"], files).fetchFn }));
      expect(r).toMatchObject({ ok: false, updated: false });
      expect(r.note).toContain("Nothing was changed.");
      expect(readFileSync(at.self, "utf8")).toBe("old host");
      expect(readdirSync(at.dir)).toEqual(["hypha-host"]);
    }
  } finally {
    at.done();
  }
});

it("follows the channel, and never goes back to an older release unless told to", async () => {
  const at = installed(),
    name = asset()!,
    files = { [name]: "any", SHA256SUMS: `${sha("any")}  ${name}\n` },
    tags = ["v0.1.0", "v0.2.0-beta.2"];
  try {
    const ask = (more: Partial<Want>) => update(want(at.self, { fetchFn: releases(tags, files).fetchFn, ...more }));

    // Stable does not see the beta; beta does, and --check only says so.
    expect((await ask({})).note).toBe("This host is 0.1.0, the newest release.");
    const seen = await ask({ channel: "beta", check: true });
    expect(seen).toMatchObject({ ok: true, updated: false });
    expect(seen.note).toContain("0.2.0-beta.2 is out on the beta channel");
    expect(readFileSync(at.self, "utf8")).toBe("old host");

    // On the beta, back on the stable channel: it stays until a release passes it, or it is forced.
    const stays = await ask({ current: "0.2.0-beta.2" });
    expect(stays).toMatchObject({ ok: true, updated: false });
    expect(stays.note).toContain("the older 0.1.0");
    expect(readFileSync(at.self, "utf8")).toBe("old host");
    expect(await ask({ current: "0.2.0-beta.2", force: true })).toMatchObject({ ok: true, updated: true });
    expect(readFileSync(at.self, "utf8")).toBe("any");
  } finally {
    at.done();
  }
});

it("leaves a host run from a checkout to git, and says what the newest release is", async () => {
  const at = installed();
  try {
    const { fetchFn, asked } = releases(["v0.2.0"], {});
    const r = await update(want(at.self, { fetchFn, built: false, current: "0.1.0+checkout" }));
    expect(r).toMatchObject({ ok: true, updated: false });
    expect(r.note).toContain("git pull");
    expect(r.note).toContain("0.2.0");
    expect(asked).toHaveLength(1);
    expect(readFileSync(at.self, "utf8")).toBe("old host");
  } finally {
    at.done();
  }
});

it("says so when GitHub cannot be asked or has no release on the channel", async () => {
  const at = installed();
  try {
    const down = await update(want(at.self, { fetchFn: async () => new Response("no", { status: 503 }) }));
    expect(down).toMatchObject({ ok: false, updated: false });
    expect(down.note).toContain("503");
    const none = await update(want(at.self, { fetchFn: releases(["v0.2.0-beta.1"], {}).fetchFn }));
    expect(none).toMatchObject({ ok: false, updated: false });
    expect(none.note).toContain("no release on the stable channel");
  } finally {
    at.done();
  }
});
