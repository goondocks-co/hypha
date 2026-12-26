import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load, saveToken, signedInAt, token } from "../src/config";

const was = process.env.HYPHA_HOME;
afterEach(() => {
  if (was === undefined) delete process.env.HYPHA_HOME;
  else process.env.HYPHA_HOME = was;
});
const fresh = () => (process.env.HYPHA_HOME = mkdtempSync(join(tmpdir(), "hypha-config-")));

describe("a host's settings", () => {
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
