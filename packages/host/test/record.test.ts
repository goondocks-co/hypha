import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "@hypha/protocol";
import { Unusable, goesOn, look, open, unusable, type Rec } from "../src/record";
import { windows } from "./shell";

const made = () => mkdtempSync(join(tmpdir(), "hypha-record-"));

test("changes a record whole or not at all, and takes no more once a change could not be written", () => {
  const dir = made(),
    said: string[] = [],
    kept = open(dir, "T-1", (t) => said.push(t));
  expect([kept.now, look(dir, "T-1")]).toEqual([{ v: 1, task: "T-1", mail: [] }, null]);
  kept.must({ stands: "copying", epoch: 2 });
  const before = kept.now;
  let told = 0;
  kept.onBroken = () => told++;
  mkdirSync(join(dir, "T-1.json.tmp")); // nothing can be written
  kept.note({ epoch: 3 });
  expect([kept.now, look(dir, "T-1"), said.length, told]).toEqual([before, before, 1, 1]);
  unusable(dir, () => {}); // as a host that starts does: what was left half written goes
  // It can be written again, and yet not by one that went on past a change that is not there.
  kept.note({ epoch: 4 });
  expect(() => kept.must({ epoch: 4 })).toThrow("nothing can be written down here");
  expect([kept.now, look(dir, "T-1"), said.length, told]).toEqual([before, before, 1, 1]);
  const again = open(dir, "T-1", () => {});
  again.must({ epoch: 4, stands: undefined });
  expect(JSON.parse(readFileSync(join(dir, "T-1.json"), "utf8"))).toEqual({ v: 1, task: "T-1", epoch: 4, mail: [] });
  // One whose run has ended, while the next has the record: it writes nothing over it, and never says that it did.
  const next = open(dir, "T-1", () => {});
  again.close();
  next.must({ epoch: 6 });
  again.note({ epoch: 5 });
  expect(() => again.must({ epoch: 5 })).toThrow("has ended");
  expect(look(dir, "T-1")!.epoch).toBe(6);
  next.end();
  next.must({ epoch: 5 }); // a letter that comes as the run ends makes no new record
  expect(readdirSync(dir)).toEqual([]);
});

test("leaves alone what a version before 0.20.2 kept of a task, and begins nothing beside it", () => {
  for (const name of ["T-1.mail.json", "T-1/waiting.json", "T-1/going.json", "T-1/usage.json", "T-1.before/going.json"])
    for (const now of [false, true]) {
      const dir = made();
      mkdirSync(join(dir, name, ".."), { recursive: true });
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
  const work = {
    task: "T-1",
    root: dir,
    dir,
    hostGit: dir,
    branch: "b",
    base: "main",
    baseAt: "c",
    from: [],
    shared: {},
  };
  const waiting = { stands: "wait", epoch: 1, harness: "codex", work };
  put(1, { ...waiting, wait });
  expect(unusable(dir, () => {})).toEqual([]);
  // What it waits for decides how it goes on: with that not said, a person's question could be passed by.
  for (const by of [undefined, "result"]) {
    put(1, { ...waiting, wait: { ...wait, for: by } });
    expect(unusable(dir, () => {}).map((x) => x.task)).toEqual(["T-1"]);
  }
  for (const bad of [
    { ...waiting, wait, work: { ...work, from: undefined } },
    { ...waiting, wait, work: { ...work, shared: undefined } },
    { stands: "over", unsaid: true },
    { stands: "over", unsaid: true, usage: { counted: [] } },
    { ...waiting, wait, usage: { run: 1, counted: [null] } },
  ]) {
    put(1, bad);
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

test("a task goes on in the folder it was cut off in only while nobody else had it since", () => {
  const dir = made(),
    // Held here by its second epoch when it was cut off.
    at = { v: 1, task: "T-1", stands: "work", epoch: 2, harness: "codex", work: { dir }, mail: [] } as unknown as Rec;
  const goes = (task: Partial<Task>, epoch?: number, host = "Mac", r: Rec | null = at) =>
    goesOn(r, task as Task, host, epoch);
  const mine = { holder: "mac", since: 1 },
    other = { holder: "vm", since: 3 };
  // Offered: the hub writes names in small letters, and this machine's file may not.
  expect([goes({ last: mine }), goes({ last: other }), goes({ last: null })]).toEqual([true, false, false]);
  // Claimed: more than once by this host, also by a name it was given since, and after another had it.
  expect(goes({ last: mine }, 4)).toBe(true);
  expect(goes({ last: { holder: "desk", since: 2 } }, 4, "desk")).toBe(true);
  expect(goes({ last: { holder: "mac", since: 4 } }, 4)).toBe(false);
  // By the very next epoch nobody can have had it in between, although the name it had then is another.
  expect(goes({ last: { holder: "desk", since: 3 } }, 3, "desk")).toBe(true);
  // A hub that does not say who had it last.
  const session = (host: string) => ({ session: { harness: "codex", id: "s", host } });
  expect([goes(session("mac"), 4), goes(session("vm"), 4), goes({ session: null }, 4)]).toEqual([true, false, false]);
  expect(goes({ session: null }, 3)).toBe(true);
  // Nothing to go on in.
  for (const r of [null, { ...at, stands: "wait" }, { ...at, work: { dir: join(dir, "gone") } }])
    expect(goes({ last: mine }, 3, "mac", r as Rec | null)).toBe(false);
});
