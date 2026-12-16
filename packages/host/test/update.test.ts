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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asset, clearOld, clearStaged, follows, newer, pick, says, update, type Want } from "../src/update";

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
    expect(r.note).toContain("moves to it by itself once no task is running or waiting");
    expect(r.latest).toBe("0.2.0");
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
    expect(await ask({ current: "0.2.0-beta.2", force: true, runs: () => "0.1.0" })).toMatchObject({
      ok: true,
      updated: true,
    });
    expect(readFileSync(at.self, "utf8")).toBe("any");
  } finally {
    at.done();
  }
});

it("leaves a build whose version is no release's as it is, since every release would count as newer", async () => {
  const at = installed(),
    name = asset()!,
    files = { [name]: "new host", SHA256SUMS: `${sha("new host")}  ${name}\n` };
  try {
    for (const current of ["0.9.0-dev", "0.0.0-rc.0.1", "main"]) {
      const { fetchFn, asked } = releases(["v0.2.0"], files);
      const r = await update(want(at.self, { fetchFn, current }));
      expect(r).toMatchObject({ ok: true, updated: false, latest: "0.2.0" });
      expect(r.note).toContain(`says it is ${current}, which is no release's version, so it is left as it is`);
      expect(asked).toHaveLength(1);
      expect(readFileSync(at.self, "utf8")).toBe("old host");
    }
    // Told to, it takes the newest release.
    expect(
      await update(want(at.self, { fetchFn: releases(["v0.2.0"], files).fetchFn, current: "main", force: true })),
    ).toMatchObject({ ok: true, updated: true });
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
    expect(other.note).toContain(`did not run on this machine when asked its version (it said "${Bun.version}")`);
    expect(other.note).toContain("Nothing was changed.");
    expect(readFileSync(self).equals(readFileSync(join(dir, "kept")))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

it("does not take a file that is the release's by its checksum and still does not run here", async () => {
  const at = installed(),
    name = asset()!,
    next = "not a program for this machine";
  try {
    const { fetchFn } = releases(["v0.2.0"], { [name]: next, SHA256SUMS: `${sha(next)}  ${name}\n` });
    // Asked for real: the file cannot be run at all.
    const { runs: _, ...asked } = want(at.self, { fetchFn });
    const r = await update(asked);
    expect(r).toMatchObject({ ok: false, updated: false });
    expect(r.note).toContain(
      "did not run on this machine when asked its version (it said nothing). Nothing was changed.",
    );
    expect(readFileSync(at.self, "utf8")).toBe("old host");
    expect(readdirSync(at.dir)).toEqual(["hypha-host"]);
  } finally {
    at.done();
  }
});

it("leaves the program alone when the lock was lost, or another program was installed, while it downloaded", async () => {
  const at = installed(),
    name = asset()!,
    files = { [name]: "new host", SHA256SUMS: `${sha("new host")}  ${name}\n` };
  try {
    const lost = await update(want(at.self, { fetchFn: releases(["v0.2.0"], files).fetchFn, owned: () => false }));
    expect(lost).toMatchObject({ ok: false, updated: false });
    expect(lost.note).toBe("Another update took over while this one was downloading. Nothing was changed.");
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
    expect(meanwhile.note).toContain("was replaced or removed while 0.2.0 was downloading, so nothing was put there");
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

    // And when the old one cannot be moved aside in the first place, nothing has moved at all.
    const first = await update(
      want(at.self, {
        fetchFn: releases(["v0.2.0"], files).fetchFn,
        platform: "win32",
        move: () => {
          throw new Error("EACCES: not allowed");
        },
      }),
    );
    expect(first.note).toBe("EACCES: not allowed. Nothing was changed.");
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

it("leaves no half-written file when a download breaks off partway", async () => {
  const at = installed(),
    name = asset()!;
  try {
    const fetchFn = async (url: string) => {
      if (url.startsWith("https://api.github.com/")) return Response.json([{ tag_name: "v0.2.0" }]);
      if (url.endsWith("/SHA256SUMS")) return new Response(`${sha("the whole file")}  ${name}\n`);
      let sent = false;
      return new Response(
        new ReadableStream({
          pull(c) {
            if (sent) return c.error(new Error("the connection was closed"));
            sent = true;
            c.enqueue(new TextEncoder().encode("the whole"));
          },
        }),
      );
    };
    const r = await update(want(at.self, { fetchFn }));
    expect(r).toMatchObject({ ok: false, updated: false });
    expect(r.note).toContain("Nothing was changed.");
    expect(readFileSync(at.self, "utf8")).toBe("old host");
    expect(readdirSync(at.dir)).toEqual(["hypha-host"]);
  } finally {
    at.done();
  }
});

it("clears only downloads that updates left, by their exact names, and never follows a link", () => {
  const at = installed(),
    exe = join(at.dir, "hypha-host.exe");
  try {
    writeFileSync(join(at.dir, "outside"), "someone else's");
    const stay = [
      "hypha-host",
      "outside",
      ".hypha-host.new",
      ".hypha-host.12a.new",
      ".hypha-hosts.12.new",
      ".other.12.new",
    ];
    for (const f of [".hypha-host.12.new", ".hypha-host.99999.new", ".hypha-host.7.new.exe", ...stay.slice(2)])
      writeFileSync(join(at.dir, f), "x");
    if (process.platform !== "win32") {
      symlinkSync(join(at.dir, "outside"), join(at.dir, ".hypha-host.5.new"));
      stay.push(".hypha-host.5.new");
    }
    // One whose run is still going is that run's, and is left.
    clearStaged(at.self, (pid) => pid === 99999);
    expect(readdirSync(at.dir).sort()).toEqual([...stay, ".hypha-host.99999.new", ".hypha-host.7.new.exe"].sort());
    clearStaged(at.self, () => false);
    // The Windows program's downloads end as it does; another program's are not this one's.
    expect(readdirSync(at.dir).sort()).toEqual([...stay, ".hypha-host.7.new.exe"].sort());
    clearStaged(exe, () => false);
    expect(readdirSync(at.dir).sort()).toEqual([...stay].sort());
    expect(readFileSync(join(at.dir, "outside"), "utf8")).toBe("someone else's");
    clearStaged(join(at.dir, "no-such-folder", "hypha-host"), () => false);
  } finally {
    at.done();
  }
});
