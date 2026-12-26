import { describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRESETS, forProject, lend, permits, put, read, type Secret } from "../src/secrets";

const dir = () => join(mkdtempSync(join(tmpdir(), "hypha-secrets-")), "secrets");
const s = (over: Partial<Secret> = {}): Secret => ({
  name: "EXAMPLE_KEY",
  host: "api.example.test",
  value: "made-up-value",
  projects: null,
  ...over,
});

describe("the store", () => {
  it("keeps secrets in a file only the owner can read, and puts that right if it was widened", () => {
    const d = dir();
    put(d, s());
    // Windows keeps who may read a file in its own lists, which the home folder's already close to others.
    if (process.platform === "win32") return;
    expect(statSync(d).mode & 0o777).toBe(0o700);
    expect(statSync(join(d, "secrets.json")).mode & 0o777).toBe(0o600);
    chmodSync(join(d, "secrets.json"), 0o644);
    expect(read(d)).toHaveLength(1);
    expect(statSync(join(d, "secrets.json")).mode & 0o777).toBe(0o600);
  });

  it("gives a task its project's secrets, the project's own before one kept for all", () => {
    const d = dir();
    put(d, s({ value: "for all" }));
    put(d, s({ value: "for acme", projects: ["acme/app"] }));
    put(d, s({ name: "OTHER", value: "elsewhere", projects: ["acme/other"] }));
    expect(forProject(d, "acme/app").map((x) => x.value)).toEqual(["for acme"]);
    expect(forProject(d, "acme/site").map((x) => x.value)).toEqual(["for all"]);
  });

  it("lends placeholders: the task's side has no value, the proxy's side has both", () => {
    const { env, creds } = lend([s({ only: PRESETS.pr! })]);
    expect(env.EXAMPLE_KEY).toMatch(/^hy_cred_[0-9a-f]{32}$/);
    expect(JSON.stringify(env)).not.toContain("made-up-value");
    expect(creds[0]).toMatchObject({
      placeholder: env.EXAMPLE_KEY,
      value: "made-up-value",
      host: "api.example.test",
      only: PRESETS.pr,
    });
  });
});

describe("a secret limited to some requests", () => {
  const pr = (m: string, p: string) => permits(PRESETS.pr!, "Acme/App", m, p);
  it("allows nothing else", () => {
    for (const [m, p] of [
      ["PUT", "/repos/acme/app/contents/README.md"],
      ["GET", "/repos/acme/app/contents/README.md"],
      ["PUT", "/repos/acme/app/pulls/7/merge"],
      ["POST", "/repos/acme/app/git/refs"],
      ["PATCH", "/repos/acme/app/pulls/7"],
      ["POST", "/repos/acme/app/pulls/7/comments"],
      ["POST", "/graphql"],
      ["GET", "/user"],
      ["GET", "/repos/acme/application"],
      ["GET", "/repos/acme/app2/pulls"],
      ["GET", "/repos/other/app/pulls"],
      ["DELETE", "/repos/acme/app"],
      ["GET", "/repos/acme/app/pulls/../contents/x"],
      ["GET", "/repos/acme/app/pulls%2f..%2fcontents"],
      ["GET", "/repos/acme/app/pulls\\x"],
    ] as const)
      expect([m, p, pr(m, p)]).toEqual([m, p, false]);
  });
});
