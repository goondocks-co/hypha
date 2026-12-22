// Run with Bun for standalone examples of the real page. No workspace or sign-in is needed.
import { mkdirSync, writeFileSync } from "node:fs";
import { doc, render, type AgreementRow, type Board, type Card } from "../src/pipeline";

const output = new URL("../dist/leads/", import.meta.url);
mkdirSync(output, { recursive: true });
const at = Date.now(),
  minute = 60000;
const names = ["ann", "robin", "lee", "jo", "kim", "alex", "sam", "noa", "dee", "bo"];
const work = [
  "Moving the search box into the shared header",
  "Checking the new keyboard shortcuts",
  "Making the export work offline",
  null,
  "Investigating slow builds",
];
const leads: Board["leads"] = Array.from({ length: 120 }, (_, i) => ({
  name: "app-" + names[i % 10] + (i >= 10 ? "-" + Math.floor(i / 10) : ""),
  whose: i % 10 === 0 ? "yours" : names[i % 10]!.toUpperCase().slice(0, 1) + names[i % 10]!.slice(1),
  state: i < 5 ? "here" : i < 110 ? "away" : "quiet",
  heard: at - (i < 5 ? 0 : i < 110 ? i : i * 15) * minute,
  workers: i % 4 === 0 ? 2 : 0,
  project: i % 3 === 1 ? "example/site" : "example/app",
  work: work[i % 5]!,
  said: at - (i + 1) * minute,
  talking:
    i < 2
      ? [{ names: [i === 0 ? "app-robin" : "app-ann"], thread: "https://app.slack.com/client/T0/C0/thread/C0-1.0" }]
      : [],
}));
const task: Card = {
  id: "T-5",
  stage: "working",
  state: "working",
  stalled: false,
  held: true,
  ask: "Check the shared header",
  project: "example/app",
  by: "Ann",
  on: "app-ann",
  whose: "Ann",
  waitingFor: null,
  question: null,
  approval: false,
  gate: false,
  waits: [],
  last: null,
  updated: at,
  usd: 0,
  unpriced: 0,
  thread: null,
  link: null,
  result: null,
  parts: [],
};
for (const [file, count, query] of [
  ["none", 0, ""],
  ["one", 1, ""],
  ["many", 120, ""],
  ["away", 120, "&state=quiet"],
  ["second", 120, "&page=2"],
] as const) {
  const board: Board = {
    at,
    viewer: "Ann",
    cards: count ? [task] : [],
    hosts: [],
    agreements: sample([]),
    leads: count === 1 ? [{ ...leads[0]!, talking: [] }] : leads.slice(0, count),
  };
  const path = new URL(file + ".html", output);
  writeFileSync(path, doc("Hypha pipeline", render(board, new URLSearchParams("view=leads" + query)), true));
  console.log(path.pathname);
}
// Keep the examples independent of the hub so every filter opens from disk.
const agreements: AgreementRow[] = Array.from({ length: 120 }, (_, i) => {
  const status = (["waiting", "agreed", "reported", "settled", "ended"] as const)[i % 5]!;
  return {
    status,
    id: "A-" + (i + 1),
    conversation: "C-" + (i + 1),
    project: "example/app",
    since: at - (120 - i) * minute,
    version: i % 5 === 0 ? 2 : 1,
    by: "app-ann",
    terms: "Search can integrate once storage is on main and the migration has run.",
    standing: i % 5 === 0 ? { version: 1, terms: "Wait for storage on main.", by: "app-ann" } : undefined,
    waiting: {
      waiting: "Waiting for acceptance from app-robin.",
      agreed: "Nobody has reported it done yet.",
      reported: "app-robin reported v1 done (report 1). Waiting for confirmation from app-ann.",
      settled: "Settled.",
      ended: "Ended.",
    }[status],
    parties: [
      { name: "app-ann", owner: "yours", state: "here" },
      { name: "app-robin", owner: "Robin", state: i % 3 === 2 ? "ended" : i % 3 === 1 ? "away" : "here" },
    ],
    thread: i % 2 === 0 ? "https://app.slack.com/client/T0/C0/thread/C0-1.0" : null,
  };
});
for (const [file, count, query] of [
  ["none", 0, ""],
  ["one", 1, ""],
  ["many", 120, ""],
  ["second", 120, "&page=2"],
  ["waiting", 120, "&state=waiting"],
  ["agreed", 120, "&state=agreed"],
  ["reported", 120, "&state=reported"],
  ["closed", 120, "&state=closed"],
  ["lead", 120, "&lead=app-ann"],
  ["links", 120, "&view=leads"],
] as const) {
  const board: Board = {
    at,
    viewer: "Ann",
    cards: [],
    hosts: [],
    leads: leads.slice(0, 2),
    agreements: sample(agreements.slice(0, count)),
  };
  const path = new URL("agreements-" + file + ".html", output);
  writeFileSync(
    path,
    doc(
      "Hypha pipeline",
      render(board, new URLSearchParams(file === "links" ? query : "view=agreements" + query)),
      true,
    ),
  );
  console.log(path.pathname);
}

function sample(rows: AgreementRow[]): Board["agreements"] {
  const state = (a: AgreementRow) => (a.status === "ended" || a.status === "settled" ? "closed" : a.status);
  const open = rows.filter((a) => state(a) !== "closed");
  const has = (a: AgreementRow, name: string) => a.parties.some((p) => p.name === name && p.state !== "ended");
  return {
    projects: () => (rows.length ? [{ project: "example/app", open: open.length }] : []),
    byLead: () => new Map(leads.map((l) => [l.name, open.filter((a) => has(a, l.name)).length])),
    list(project, lead) {
      const all = (lead ? open.filter((a) => has(a, lead)) : rows).filter((a) => !project || project === a.project);
      const counts = new Map<string, number>();
      for (const a of all) counts.set(state(a), (counts.get(state(a)) ?? 0) + 1);
      const sorted = [
        ...all.filter((a) => state(a) !== "closed"),
        ...all.filter((a) => state(a) === "closed").reverse(),
      ];
      return {
        counts,
        page: (filter, start, size) => sorted.filter((a) => !filter || state(a) === filter).slice(start, start + size),
      };
    },
  };
}
