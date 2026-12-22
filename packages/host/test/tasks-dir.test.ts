import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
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
