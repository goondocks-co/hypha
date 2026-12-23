import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adopt, all, atWork, look, open, waits } from "../src/record";
import { windows } from "./shell";

const made = () => mkdtempSync(join(tmpdir(), "hypha-record-"));
const letter = (id: number, kind = "message") => ({
  id,
  agent: "mac",
  kind,
  taskId: "T-1",
  body: { text: "Hi." },
  at: 0,
});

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
  kept.note({ epoch: 4 });
  expect([kept.now.epoch, look(dir, "T-1")!.epoch, said.length]).toEqual([4, 2, 1]);
  adopt(dir, () => {}); // as a host that starts does: what was left half written goes
  kept.must({ stands: undefined });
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

test("makes one record of the files an earlier program kept, and is done again when it was cut off", () => {
  const dir = made(),
    put = (task: string, name: string, what: object) => {
      mkdirSync(join(dir, task, "work"), { recursive: true });
      writeFileSync(join(dir, task, name), JSON.stringify(what));
    };
  const work = (task: string) => ({
      task,
      root: join(dir, task),
      dir: join(dir, task, "work"),
      branch: "b",
      shared: {},
    }),
    task = { id: "T-1", ask: "Do it" },
    usage = { run: 3, counted: [], reported: null },
    counted = { session: "s-1", input: 1, cached: 0, written: 0, output: 1 };
  // A wait, with the work it is in, and one letter in each of the two places an earlier program kept them.
  put("T-1", "waiting.json", {
    v: 1,
    task,
    epoch: 3,
    harness: "codex",
    session: "s-1",
    account: { name: "work", dir: "/a" },
    work: work("T-1"),
    for: "answer",
    question: "Which?",
    summary: "Looked.",
    told: ["T-9"],
    usage,
    arrived: [letter(4)],
  });
  put("T-1", "going.json", {
    v: 1,
    task: "T-1",
    epoch: 3,
    harness: "codex",
    session: "s-1",
    work: work("T-1"),
    counted,
  });
  writeFileSync(join(dir, "T-1.mail.json"), JSON.stringify({ v: 1, items: [letter(4), letter(5, "answer")] }));
  // Work that was cut off, by a program before the epoch was kept, with a report the hub had not taken.
  put("T-2", "going.json", { v: 1, task: "T-2", harness: "claude", work: work("T-2") });
  put("T-2", "usage.json", { run: 1, counted: [] });
  // A letter alone, and a folder nothing is known of.
  writeFileSync(join(dir, "T-3.mail.json"), JSON.stringify({ v: 1, items: [letter(6)] }));
  mkdirSync(join(dir, "T-5"));
  // Cut off as its copy was made again: the files went aside with the folder they were in.
  put("T-7.before", "going.json", { v: 1, task: "T-7", epoch: 2, harness: "codex", work: work("T-7") });
  mkdirSync(join(dir, "T-7", "host.git"), { recursive: true });
  // Cut off as the copy before was being removed: the new one is whole. And a folder that was done with and held.
  put("T-8", "going.json", { v: 1, task: "T-8", epoch: 2, harness: "codex", work: work("T-8") });
  mkdirSync(join(dir, "T-8.before", "host.git"), { recursive: true });
  mkdirSync(join(dir, "T-10", "work"), { recursive: true });
  writeFileSync(join(dir, "T-10.left"), "");
  const said: string[] = [];
  adopt(dir, (t) => said.push(t));
  const one = look(dir, "T-1");
  expect(one).toEqual({
    v: 1,
    task: "T-1",
    stands: "wait",
    epoch: 3,
    harness: "codex",
    session: "s-1",
    account: { name: "work", dir: "/a" },
    work: work("T-1") as never,
    counted,
    usage,
    wait: { task: task as never, for: "answer", question: "Which?", summary: "Looked.", told: ["T-9"] },
    mail: [letter(4), letter(5, "answer")] as never,
  });
  expect([waits(one), atWork(look(dir, "T-2"))]).toEqual([true, true]);
  expect(look(dir, "T-2")).toMatchObject({ epoch: 0, usage: { run: 1, counted: [], reported: null }, unsaid: true });
  expect(look(dir, "T-3")).toEqual({ v: 1, task: "T-3", mail: [letter(6)] as never });
  expect(all(dir).map((r) => r.task)).toEqual(["T-1", "T-2", "T-3", "T-7", "T-8"]);
  expect([readdirSync(join(dir, "T-7")), existsSync(join(dir, "T-7.before"))]).toEqual([["work"], false]);
  expect(readdirSync(join(dir, "T-1"))).toEqual(["work"]);
  expect(readdirSync(dir).filter((n) => /mail|before|left|old$|T-10/.test(n))).toEqual([]);
  expect(said).toEqual([]);
  // Cut off between the record and the last of the old files: the record stands.
  put("T-1", "waiting.json", { v: 1, task, epoch: 1 });
  utimesSync(join(dir, "T-1", "waiting.json"), 1, 1);
  adopt(dir, () => {});
  expect([look(dir, "T-1"), readdirSync(join(dir, "T-1"))]).toEqual([one, ["work"]]);
  // Written by the earlier program after it, which was put back here meanwhile: neither is thrown away.
  put("T-1", "waiting.json", { v: 1, task, epoch: 9 });
  utimesSync(join(dir, "T-1.json"), 1, 1);
  expect(adopt(dir, () => {}).map((x) => x.task)).toEqual(["T-1"]);
  expect([existsSync(join(dir, "T-1", "waiting.json")), look(dir, "T-1")]).toEqual([true, one]);
  expect(() => open(dir, "T-1", () => {})).toThrow("was written after");
});

test("takes over all that an earlier program kept of a task or nothing, and begins no record beside the rest", () => {
  const work = (dir: string) => ({ task: "T-1", root: join(dir, "T-1"), dir: join(dir, "T-1", "work"), shared: {} }),
    good = {
      going: (dir: string) => ({ v: 1, task: "T-1", epoch: 2, harness: "codex", work: work(dir) }),
      mail: () => ({ v: 1, items: [letter(6)] }),
    };
  const cases: [string, (dir: string) => void][] = [
    ["waiting.json", (dir) => writeFileSync(join(dir, "T-1", "waiting.json"), '{"v":1}')],
    ["going.json", (dir) => writeFileSync(join(dir, "T-1", "going.json"), '{"v":1,"task":')],
    ["usage.json", (dir) => writeFileSync(join(dir, "T-1", "usage.json"), "[]")],
    ["T-1.mail.json", (dir) => writeFileSync(join(dir, "T-1.mail.json"), '{"v":1,"items":[{"id":"x"}]}')],
    [
      "both",
      (dir) => {
        rmSync(join(dir, "T-1", "going.json"));
        mkdirSync(join(dir, "T-1.before", "work"), { recursive: true });
      },
    ],
  ];
  const there = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).sort();
  for (const [name, spoil] of cases) {
    const dir = made();
    mkdirSync(join(dir, "T-1", "work"), { recursive: true });
    writeFileSync(join(dir, "T-1", "going.json"), JSON.stringify(good.going(dir)));
    writeFileSync(join(dir, "T-1.mail.json"), JSON.stringify(good.mail()));
    spoil(dir);
    const before = there(dir),
      said: string[] = [];
    const unusable = adopt(dir, (t) => said.push(t));
    expect([name, unusable.map((x) => x.task), said]).toEqual([name, ["T-1"], []]);
    expect(() => open(dir, "T-1", () => {})).toThrow();
    expect([look(dir, "T-1"), there(dir)]).toEqual([null, before]);
  }
  // No room: nothing is begun beside the old files, and all of it is taken over once there is.
  if (windows) return;
  const dir = made();
  mkdirSync(join(dir, "T-1", "work"), { recursive: true });
  writeFileSync(join(dir, "T-1", "going.json"), JSON.stringify(good.going(dir)));
  writeFileSync(join(dir, "T-1.mail.json"), JSON.stringify(good.mail()));
  chmodSync(dir, 0o500);
  const said: string[] = [];
  adopt(dir, (t) => said.push(t));
  chmodSync(dir, 0o700);
  expect([said.length, said[0]?.includes("could not be read or taken over")]).toEqual([1, true]);
  open(dir, "T-1", () => {}).must({ stands: "copying" });
  adopt(dir, () => {});
  expect(look(dir, "T-1")).toMatchObject({ epoch: 2, stands: "copying", mail: [letter(6)], work: work(dir) });
});
