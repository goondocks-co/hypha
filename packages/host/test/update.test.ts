import { expect, it } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asset, clearOld, says, update, type Want } from "../src/update";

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
  // These files are no programs: each is taken to say it is the release most tests offer.
  runs: () => "0.2.0",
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
    expect(r.latest).toBe("0.2.0");
    expect(readFileSync(at.self, "utf8")).toBe(next);
    // By the version it compared, never "latest": the file and the checksums are that release's.
    expect(asked).toContain(`https://files.test/v0.2.0/${name}`);
    expect(readdirSync(at.dir)).toEqual(["hypha-host"]);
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
    expect(await ask({ current: "0.2.0-beta.2", force: true, runs: () => "0.1.0" })).toMatchObject({
      ok: true,
      updated: true,
    });
    expect(readFileSync(at.self, "utf8")).toBe("any");
  } finally {
    at.done();
  }
});

// Nothing stands in for the program here: the release's file is a real one for this machine (the one running
// these tests), downloaded, checked, asked its version and put in place as a release's is.
it("runs the downloaded program once and takes it only if it says it is that release", async () => {
  const exe = process.platform === "win32" ? ".exe" : "",
    dir = mkdtempSync(join(tmpdir(), "hypha-update-")),
    self = join(dir, `hypha-host${exe}`),
    name = asset()!,
    bytes = readFileSync(process.execPath),
    sum = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const fetchFn = async (url: string) =>
    url.startsWith("https://api.github.com/")
      ? Response.json([{ tag_name: `v${Bun.version}` }])
      : url.endsWith("/SHA256SUMS")
        ? new Response(`${sum}  ${name}\n`)
        : new Response(bytes);
  try {
    expect(says(process.execPath)).toBe(Bun.version);
    expect(says(join(dir, "no-such-program"))).toBeNull();
    writeFileSync(self, "old host");
    const ask = (more: Partial<Want> = {}) =>
      update({
        channel: "stable",
        current: "0.0.1",
        self,
        built: true,
        fetchFn,
        base: (v) => `https://files.test/v${v}`,
        ...more,
      });
    const r = await ask();
    expect(r).toMatchObject({ ok: true, updated: true, latest: Bun.version });
    expect(says(self)).toBe(Bun.version);
    expect(readdirSync(dir).filter((f) => !f.endsWith(".old"))).toEqual([`hypha-host${exe}`]);

    // The same file under a release it does not say it is: it ran, said another version, and is not taken.
    copyFileSync(self, join(dir, "kept"));
    const other = await ask({
      fetchFn: async (url: string) =>
        url.startsWith("https://api.github.com/") ? Response.json([{ tag_name: "v999.0.0" }]) : fetchFn(url),
    });
    expect(other).toMatchObject({ ok: false, updated: false, latest: "999.0.0" });
    expect(other.note).toContain(`did not run on this computer when asked its version (it said "${Bun.version}")`);
    expect(other.note).toContain("Nothing was changed.");
    expect(readFileSync(self).equals(readFileSync(join(dir, "kept")))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

it("leaves the program alone when the lock was lost, or another program was installed, while it downloaded", async () => {
  const at = installed(),
    name = asset()!,
    files = { [name]: "new host", SHA256SUMS: `${sha("new host")}  ${name}\n` };
  try {
    const lost = await update(want(at.self, { fetchFn: releases(["v0.2.0"], files).fetchFn, owned: () => false }));
    expect(lost).toMatchObject({ ok: false, updated: false });
    expect(readFileSync(at.self, "utf8")).toBe("old host");

    // Someone ran the install line meanwhile: theirs is the program now, whatever version it is.
    const meanwhile = await update(
      want(at.self, {
        fetchFn: releases(["v0.2.0"], files).fetchFn,
        runs: () => {
          writeFileSync(`${at.self}.theirs`, "installed by hand, and a longer file");
          renameSync(`${at.self}.theirs`, at.self);
          return "0.2.0";
        },
      }),
    );
    expect(meanwhile).toMatchObject({ ok: true, updated: false });
    expect(readFileSync(at.self, "utf8")).toBe("installed by hand, and a longer file");
    expect(readdirSync(at.dir)).toEqual(["hypha-host"]);

    // Or took Hypha off the machine: a program that was deleted is not put back.
    const removed = await update(
      want(at.self, {
        fetchFn: releases(["v0.2.0"], files).fetchFn,
        runs: () => {
          rmSync(at.self);
          return "0.2.0";
        },
      }),
    );
    expect(removed).toMatchObject({ ok: true, updated: false });
    expect(readdirSync(at.dir)).toEqual([]);
  } finally {
    at.done();
  }
});

it("on Windows puts the old program back when the new one cannot be moved in", async () => {
  const at = installed("old host"),
    name = asset("win32")!,
    files = { [name]: "new host", SHA256SUMS: `${sha("new host")}  ${name}\n` };
  try {
    let moves = 0;
    const r = await update(
      want(at.self, {
        fetchFn: releases(["v0.2.0"], files).fetchFn,
        platform: "win32",
        move: (from, to) => {
          if (++moves === 2) throw new Error("EPERM: the file is in use");
          renameSync(from, to);
        },
      }),
    );
    expect(moves).toBe(2);
    expect(r).toMatchObject({ ok: false, updated: false });
    expect(r.note).toBe("EPERM: the file is in use. Nothing was changed.");
    expect(readFileSync(at.self, "utf8")).toBe("old host");
    expect(readdirSync(at.dir)).toEqual(["hypha-host"]);

    // A file just written and run is held for a moment by whatever scans new programs: it is tried again.
    let held = 2;
    const waited = await update(
      want(at.self, {
        fetchFn: releases(["v0.2.0"], files).fetchFn,
        platform: "win32",
        move: (from, to) => {
          if (from !== at.self && held-- > 0)
            throw Object.assign(new Error("EBUSY: held by a scanner"), { code: "EBUSY" });
          renameSync(from, to);
        },
      }),
    );
    expect(waited).toMatchObject({ ok: true, updated: true });
    expect(held).toBe(-1);
    expect(readFileSync(at.self, "utf8")).toBe("new host");
  } finally {
    at.done();
  }
});
