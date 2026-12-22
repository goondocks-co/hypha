import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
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
import { leftElsewhere, tasksDirOf } from "../src/tasks-dir";

const one = { hub: "https://one.example.test", workspace: "T1" },
  made = () => mkdtempSync(join(tmpdir(), "hypha-tasks-"));

test("keeps the folder a host before this had, for the hub it is linked to when it is first looked at", () => {
  const state = made(),
    old = join(state, "tasks", "T-1", "work");
  mkdirSync(old, { recursive: true });
  expect(tasksDirOf(state, one)).toBe(join(state, "tasks"));
  expect(tasksDirOf(state, one)).toBe(join(state, "tasks"));
  expect(existsSync(old)).toBe(true);
});

test("gives each hub and each workspace a folder of its own, and the same one again when linked back", () => {
  const state = made(),
    first = tasksDirOf(state, one),
    second = tasksDirOf(state, { ...one, hub: "https://two.example.test" }),
    third = tasksDirOf(state, { ...one, workspace: "T2" });
  expect(new Set([first, second, third]).size).toBe(3);
  mkdirSync(join(first, "T-1"));
  writeFileSync(join(second, "T-1.lead.jsonl"), "{}\n");
  mkdirSync(join(second, "shared"));
  // Only what is unfinished is worth a word: a log and the record of branches are not.
  expect(leftElsewhere(state, third)).toEqual([first]);
  expect(leftElsewhere(state, first)).toEqual([]);
  expect(tasksDirOf(state, one)).toBe(first);
  expect(tasksDirOf(state, { ...one, hub: "https://two.example.test" })).toBe(second);
  expect(readdirSync(join(first))).toContain("T-1");
  expect(tasksDirOf(state, { ...one, hub: `${one.hub}/` })).toBe(first);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "writes over no note when the folders cannot be listed",
  () => {
    const state = made(),
      note = join(tasksDirOf(state, one), "hub.json"),
      was = readFileSync(note, "utf8");
    chmodSync(state, 0o300);
    try {
      expect(() => tasksDirOf(state, { ...one, workspace: "T2" })).toThrow();
      expect(leftElsewhere(state, "")).toEqual([]);
    } finally {
      chmodSync(state, 0o700);
    }
    expect(readFileSync(note, "utf8")).toBe(was);
  },
);

test("goes on when what is left of another hub cannot be looked at", () => {
  const state = made(),
    mine = tasksDirOf(state, one);
  writeFileSync(join(state, "tasks-0123456789ab"), "a file, not a folder");
  expect(leftElsewhere(state, mine)).toEqual([]);
  expect(leftElsewhere(join(state, "gone"), mine)).toEqual([]);
});

test("guesses nothing when the note cannot be read", () => {
  const state = made();
  mkdirSync(join(state, "tasks"));
  for (const text of ["", "null", '{"hub":3}']) {
    writeFileSync(join(state, "tasks", "hub.json"), text);
    expect(() => tasksDirOf(state, one)).toThrow();
  }
});

test("goes by the note in a folder, not by its name", () => {
  const state = made(),
    two = { ...one, hub: "https://two.example.test" },
    first = tasksDirOf(state, one),
    second = tasksDirOf(state, two);
  // The first is taken away: the other hub's stays its own, and does not begin anew in `tasks`.
  rmSync(first, { recursive: true });
  expect(tasksDirOf(state, two)).toBe(second);
  expect(tasksDirOf(state, one)).toBe(first);
  // Each put back in the other's place, by hand.
  renameSync(first, `${first}.aside`);
  renameSync(second, first);
  renameSync(`${first}.aside`, second);
  expect(tasksDirOf(state, two)).toBe(first);
  expect(tasksDirOf(state, one)).toBe(second);
  // A third's folder where this one's would go is not taken.
  writeFileSync(join(second, "hub.json"), JSON.stringify({ hub: "https://three.example.test", workspace: "T1" }));
  writeFileSync(join(first, "hub.json"), JSON.stringify(one));
  expect(() => tasksDirOf(state, two)).toThrow("another's");
});

test("tells of a saved answer to another hub's task that has no folder", () => {
  const state = made(),
    first = tasksDirOf(state, one),
    second = tasksDirOf(state, { ...one, workspace: "T2" });
  writeFileSync(join(first, "T-1.mail.json"), "{}");
  expect(leftElsewhere(state, second)).toEqual([first]);
});
