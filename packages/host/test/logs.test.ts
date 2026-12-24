import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forgetOld } from "../src/logs";

const DAY = 24 * 60 * 60 * 1000;

test("takes away a lead log a month old whose task is gone, and nothing else", () => {
  const dir = mkdtempSync(join(tmpdir(), "hypha-logs-")),
    now = Date.now(),
    aged = (name: string, days: number) => {
      writeFileSync(join(dir, name), "{}\n");
      utimesSync(join(dir, name), new Date(now - days * DAY), new Date(now - days * DAY));
    };
  aged("T-1.lead.jsonl", 40); // old, its task gone: goes
  aged("T-2.lead.jsonl", 29); // not a month yet: stays
  aged("T-3.lead.jsonl", 40); // old, but its task still has a folder here (it waits for a person): stays
  mkdirSync(join(dir, "T-3"));
  aged("T-5.mail.json.1797940000000.unread", 40); // put aside, and nobody asked for it: goes
  aged("T-6.json.1797940000000.unread", 40); // as a record is
  aged("T-6.json", 400); // what is written down of a task: only the hub says when that has ended
  aged("notes.txt", 400); // not Hypha's lead log: never touched
  aged("T-4.lead.jsonl.bak", 400);
  mkdirSync(join(dir, "shared"));

  expect(forgetOld(dir, now)).toBe(3);
  expect(readdirSync(dir).sort()).toEqual([
    "T-2.lead.jsonl",
    "T-3",
    "T-3.lead.jsonl",
    "T-4.lead.jsonl.bak",
    "T-6.json",
    "notes.txt",
    "shared",
  ]);
  // Nothing more to do the second time, and a folder that is not there is no error.
  expect(forgetOld(dir, now)).toBe(0);
  expect(forgetOld(join(dir, "none"), now)).toBe(0);
});
