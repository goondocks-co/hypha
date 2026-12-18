import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { asName, defaults, load, machineName, save, saveToken, signedInAt, token } from "../src/config";

const was = process.env.HYPHA_HOME;
afterEach(() => {
  if (was === undefined) delete process.env.HYPHA_HOME;
  else process.env.HYPHA_HOME = was;
});
const fresh = () => (process.env.HYPHA_HOME = mkdtempSync(join(tmpdir(), "hypha-config-")));

describe("a host's settings", () => {
  it("start from defaults that take no work, and keep what was saved over them", () => {
    fresh();
    expect(load()).toMatchObject({
      format: 1,
      available: false,
      confine: { on: false }, // the owner's own work runs as the owner does unless they choose the sandbox
      limits: { tasks: 2 },
    });
    save({ ...defaults(), hub: "https://hub.example.test", limits: { ...defaults().limits, tasks: 5 } });
    expect(load()).toMatchObject({ hub: "https://hub.example.test", limits: { tasks: 5, keepDays: 7 } });
  });

  it("set no limit to how long a question waits for a person, and take a file written when there was one", () => {
    const dir = fresh();
    expect(load().limits).toEqual({ tasks: 2, keepDays: 7 });
    // A host set up when a question waited a set number of minutes has that in its file. It loads as it is,
    // the number means nothing any more, and the next save leaves it out.
    writeFileSync(join(dir, "host.json"), JSON.stringify({ format: 1, limits: { answerMinutes: 30, tasks: 3 } }));
    const c = load();
    expect(c.limits).toEqual({ tasks: 3, keepDays: 7 });
    save(c);
    expect(readFileSync(join(dir, "host.json"), "utf8")).not.toContain("answerMinutes");
  });

  it("take a file from when a lead was stopped at a sum of dollars, pull requests were a setting and work without the hub had a limit, and keep none of the three", () => {
    const dir = fresh();
    expect(defaults()).not.toHaveProperty("pullRequests");
    writeFileSync(
      join(dir, "host.json"),
      JSON.stringify({
        format: 1,
        pullRequests: true,
        limits: { tasks: 4, budgetUsd: 5, unreachableMinutes: 15, keepDays: 3 },
      }),
    );
    const c = load();
    expect(c.limits).toEqual({ tasks: 4, keepDays: 3 });
    expect(c).not.toHaveProperty("pullRequests");
    save(c);
    const text = readFileSync(join(dir, "host.json"), "utf8");
    for (const gone of ["budgetUsd", "unreachableMinutes", "pullRequests"]) expect(text).not.toContain(gone);
  });

  it("keep the program current by itself unless the file plainly says not to, on the stable channel unless it says beta", () => {
    const dir = fresh();
    expect(load()).toMatchObject({ autoUpdate: true, channel: "stable" });
    // A file written before the setting existed, and one with something else in its place: on.
    for (const written of [{ format: 1 }, { format: 1, autoUpdate: "off", channel: "nightly" }]) {
      writeFileSync(join(dir, "host.json"), JSON.stringify(written));
      expect(load()).toMatchObject({ autoUpdate: true, channel: "stable" });
    }
    save({ ...load(), autoUpdate: false, channel: "beta" });
    expect(load()).toMatchObject({ autoUpdate: false, channel: "beta" });
  });

  it("run a harness on its default account alone until its owner ticks another, and keep an account by its folder", () => {
    const dir = fresh();
    // A file written before there were accounts says nothing of them.
    writeFileSync(join(dir, "host.json"), JSON.stringify({ format: 1 }));
    expect(load().accounts).toEqual({});
    writeFileSync(
      join(dir, "host.json"),
      JSON.stringify({
        format: 1,
        accounts: { claude: ["default", "~/.claude-work", 7, ""], codex: "all", grok: null },
      }),
    );
    // A folder is read as the person meant it, and what is not a list of folders is as if nothing were said.
    expect(load().accounts).toEqual({ claude: ["default", join(homedir(), ".claude-work")] });
    writeFileSync(join(dir, "host.json"), JSON.stringify({ format: 1, accounts: ["claude"] }));
    expect(load().accounts).toEqual({});
  });

  // Whether a task's branch went to the remote was a setting once. It always does now.
  it("read a file that still says whether to put branches on the remote, and keep nothing of it", () => {
    const dir = fresh();
    for (const share of [false, true]) {
      writeFileSync(join(dir, "host.json"), JSON.stringify({ ...defaults(), share }));
      const c = load();
      expect(c).not.toHaveProperty("share");
      expect(c).toEqual(defaults());
      save(c);
      expect(JSON.parse(readFileSync(join(dir, "host.json"), "utf8"))).not.toHaveProperty("share");
    }
    expect(defaults()).not.toHaveProperty("share");
  });

  it("read a folder written with ~ as one under the person's home", () => {
    fresh();
    save({
      ...defaults(),
      folders: ["~/code", "/srv/code"],
      confine: { ...defaults().confine, read: ["~/docs"], write: ["~"], sockets: ["~/.run/agent.sock"] },
    });
    const c = load(),
      home = homedir();
    expect(c.folders).toEqual([join(home, "code"), "/srv/code"]);
    expect(c.confine).toMatchObject({
      read: [join(home, "docs")],
      write: [home],
      sockets: [join(home, ".run/agent.sock")],
    });
  });

  it("name the host after the machine, in a form every agent's name has", () => {
    expect(defaults().name).toBe(machineName());
    expect(machineName()).toMatch(/^[a-z][a-z0-9-]{1,29}$/);
    expect(
      [
        "Annes-MacBook-Pro.local",
        "DESKTOP-9F3K2A1",
        "ip-10-0-0-5.ec2.internal",
        "build box_2",
        "9lives",
        "x",
        "",
        "Ünïcode",
      ].map(asName),
    ).toEqual([
      "annes-macbook-pro",
      "desktop-9f3k2a1",
      "ip-10-0-0-5",
      "build-box-2",
      "lives",
      "host",
      "host",
      "n-code",
    ]);
    expect(asName("a".repeat(29) + "-bcd")).toBe("a".repeat(29));
  });

  it("are not read from, or saved over, a file something else wrote", () => {
    const home = fresh(),
      theirs = JSON.stringify({ name: "old", work: {}, limits: { share: true } });
    writeFileSync(join(home, "host.json"), theirs);
    expect(() => load()).toThrow("written by an earlier Hypha");
    expect(readFileSync(join(home, "host.json"), "utf8")).toBe(theirs);
  });

  it("keep the sign-in where only the owner can read it, with the hub it is for", () => {
    const home = fresh();
    expect([token(), signedInAt()]).toEqual([null, null]);
    saveToken(`TTEST.hyp_${"a".repeat(64)}`, "https://hub.example.test");
    expect(token()).toMatchObject({ workspace: "TTEST" });
    // Windows keeps who may read a file in its own lists, which the home folder's already close to others.
    if (process.platform !== "win32") expect(statSync(join(home, "token")).mode & 0o777).toBe(0o600);
    expect(signedInAt()).toBe("https://hub.example.test");
  });
});
