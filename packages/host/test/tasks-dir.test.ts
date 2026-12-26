import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { leftElsewhere, tasksDirOf } from "../src/tasks-dir";

const one = { hub: "https://one.example.test", workspace: "T1" },
  made = () => mkdtempSync(join(tmpdir(), "hypha-tasks-"));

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
