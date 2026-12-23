import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Unusable, look, open, unusable } from "../src/record";
import { windows } from "./shell";

const made = () => mkdtempSync(join(tmpdir(), "hypha-record-"));

test("changes a record whole or not at all, and drops a field given as undefined", () => {
  const dir = made(),
    said: string[] = [],
    kept = open(dir, "T-1", (t) => said.push(t));
  expect([kept.now, look(dir, "T-1")]).toEqual([{ v: 1, task: "T-1", mail: [] }, null]);
  kept.must({ stands: "copying", epoch: 2 });
  const before = kept.now;
  mkdirSync(join(dir, "T-1.json.tmp")); // nothing can be written
  expect(() => kept.must({ epoch: 3 })).toThrow();
  expect([kept.now, look(dir, "T-1")]).toEqual([before, before]);
  // Also here nothing has changed: what it says is always what is on the disk.
  expect(kept.note({ epoch: 4 })).toBe(false);
  expect([kept.now, look(dir, "T-1"), said.length]).toEqual([before, before, 1]);
  unusable(dir, () => {}); // as a host that starts does: what was left half written goes
  expect(kept.note({ epoch: 4, stands: undefined })).toBe(true);
  expect(JSON.parse(readFileSync(join(dir, "T-1.json"), "utf8"))).toEqual({ v: 1, task: "T-1", epoch: 4, mail: [] });
  // One whose run has ended, while the next has the record: it writes nothing over it, and never says that it did.
  const next = open(dir, "T-1", () => {});
  kept.close();
  next.must({ epoch: 6 });
  kept.note({ epoch: 5 });
  expect(() => kept.must({ epoch: 5 })).toThrow("has ended");
  expect(look(dir, "T-1")!.epoch).toBe(6);
  next.end();
  next.must({ epoch: 5 }); // a letter that comes as the run ends makes no new record
  expect(readdirSync(dir)).toEqual([]);
});

test("leaves alone what a version before 0.20.2 kept of a task, and begins nothing beside it", () => {
  for (const name of ["T-1.mail.json", "T-1/waiting.json", "T-1/going.json", "T-1/usage.json"])
    for (const now of [false, true]) {
      const dir = made();
      mkdirSync(join(dir, "T-1", "work"), { recursive: true });
      if (now) open(dir, "T-1", () => {}).must({ stands: "copying" });
      writeFileSync(join(dir, name), "{}");
      const there = () => (readdirSync(dir, { recursive: true }) as string[]).sort(),
        before = there();
      expect(() => open(dir, "T-1", () => {})).toThrow(Unusable);
      expect(unusable(dir, () => {})).toEqual([{ task: "T-1", why: expect.stringContaining("before 0.20.2") }]);
      expect(there()).toEqual(before);
    }
});

test("does not take a record that makes no sense for one, nor one it cannot read now for that", () => {
  const dir = made(),
    task = { id: "T-1", ask: "Do it" },
    wait = { task, for: "answer", summary: "Looked.", told: [] };
  const put = (n: number, what: object) =>
    writeFileSync(join(dir, `T-${n}.json`), JSON.stringify({ v: 1, task: `T-${n}`, mail: [], ...what }));
  const work = { task: "T-1", root: join(dir, "T-1"), dir: join(dir, "T-1", "work"), branch: "b", shared: {} };
  const waiting = { stands: "wait", epoch: 1, harness: "codex", work };
  put(1, { ...waiting, wait });
  expect(unusable(dir, () => {})).toEqual([]);
  // What it waits for decides how it goes on: with that not said, a person's question could be passed by.
  for (const by of [undefined, "result"]) {
    put(1, { ...waiting, wait: { ...wait, for: by } });
    expect(unusable(dir, () => {}).map((x) => x.task)).toEqual(["T-1"]);
  }
  if (windows) return;
  put(2, {});
  chmodSync(join(dir, "T-2.json"), 0);
  const said: string[] = [];
  expect(unusable(dir, (t) => said.push(t)).map((x) => x.task)).toEqual(["T-1"]);
  expect([said.length, said[0]?.includes("T-2 is not run here yet")]).toEqual([1, true]);
});

test("looks at every task although what a stop left half written cannot be taken away", () => {
  if (windows) return;
  const dir = made();
  mkdirSync(join(dir, "T-1.json.tmp", "held"), { recursive: true });
  writeFileSync(join(dir, "T-1.json.tmp", "held", "x"), "");
  chmodSync(join(dir, "T-1.json.tmp", "held"), 0o500);
  writeFileSync(join(dir, "T-2.json"), "{");
  try {
    expect(unusable(dir, () => {}).map((x) => x.task)).toEqual(["T-2"]);
  } finally {
    chmodSync(join(dir, "T-1.json.tmp", "held"), 0o700);
  }
});
