// The public home page is written by hand, and the guides are built from the docs at a release. These checks
// read the page and the sources it has to agree with, and fail when the page names a command, a harness or a
// guide heading the program and the current docs no longer have. Nothing here starts a server or makes a request.
import { expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { guides, headingsIn } from "../../../site/guides";

const root = join(import.meta.dir, "../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const page = read("site/index.html");
// Tags hide the words a reader sees, and a command split across lines is still one command.
const text = page
  .replace(/<[^>]+>/g, " ")
  .replace(/&[a-z]+;/g, " ")
  .replace(/\s+/g, " ");

/** The command names in the host's usage text: the first word of each indented line. */
function hostCommands(): Set<string> {
  const usage = /const usage = `([\s\S]*?)`;/.exec(read("packages/host/src/main.ts"))?.[1];
  if (!usage) throw new Error("packages/host/src/main.ts has no usage text");
  const names = new Set<string>();
  for (const line of usage.split("\n")) {
    const name = /^\s+(\S+)/.exec(line)?.[1];
    if (name && !name.startsWith("-") && !name.startsWith("<")) names.add(name);
  }
  if (!names.size) throw new Error("the host usage text names no command");
  return names;
}

/** The Slack commands the hub's help names, each as the words a person types after /hypha. */
function slackCommands(): string[][] {
  const help = /const HELP = \[([\s\S]*?)\]\.join/.exec(read("packages/hub/src/slack.ts"))?.[1];
  if (!help) throw new Error("packages/hub/src/slack.ts has no HELP");
  const commands = [...help.matchAll(/`\/hypha([^`]*)`/g)].map((m) =>
    m[1]!
      .trim()
      .split(/\s+/)
      .filter((word) => word && !word.startsWith("<") && !word.startsWith("[")),
  );
  if (!commands.length) throw new Error("the hub help names no /hypha command");
  return commands;
}

/** A /hypha command on the page is one the help names, allowing the help's own alternatives such as offer|withdraw. */
function slackKnows(words: string[], commands: string[][]): boolean {
  return commands.some((known) => {
    if (words.length > known.length) {
      // Extra words on the page are arguments, and only when the help command itself takes an argument.
      const shown = known.join(" ");
      if (!helpTakesArgument(shown)) return false;
    }
    return known.every((part, i) => {
      const word = words[i];
      if (word === undefined) return i === 0 || known[i - 1] === "";
      return part.split("|").includes(word);
    });
  });
}

function helpTakesArgument(shown: string): boolean {
  const help = /const HELP = \[([\s\S]*?)\]\.join/.exec(read("packages/hub/src/slack.ts"))?.[1] ?? "";
  return help.includes(`\`/hypha ${shown} <`) || help.includes(`\`/hypha ${shown} [`);
}

/**
 * The harnesses a host can lead with, from the list the host defines and the name and command each driver
 * gives. A session driver adds the title a person sees, such as Claude Code.
 */
function harnesses(): { name: string; labels: string[] }[] {
  const listed = /const DRIVERS: Record<string, Driver> = \{([^}]+)\}/.exec(
    read("packages/host/src/drivers/index.ts"),
  )?.[1];
  if (!listed) throw new Error("packages/host/src/drivers/index.ts has no harness list");
  const found: { name: string; labels: string[] }[] = [];
  const own = (file: string) => {
    const source = read(file);
    const name = /name: "([^"]+)"/.exec(source)?.[1];
    const bin = /bin: "([^"]+)"/.exec(source)?.[1];
    if (!name || !bin) throw new Error(`${file} names no harness`);
    const session = file.replace("/drivers/", "/drivers/session/");
    const title = existsSync(join(root, session)) ? /title: "([^"]+)"/.exec(read(session))?.[1] : undefined;
    found.push({ name, labels: [name, bin, ...(title ? [title] : [])] });
  };
  for (const part of listed
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    if (part === "...acpDrivers") {
      const agents = read("packages/host/src/drivers/acp.ts");
      const table = /export const AGENTS: Agent\[] = \[([\s\S]*?)\n\];/.exec(agents)?.[1];
      if (!table) throw new Error("packages/host/src/drivers/acp.ts has no harness table");
      for (const row of table.split(/\n  \{/).slice(1)) {
        const name = /name: "([^"]+)"/.exec(row)?.[1];
        const bin = /bin: "([^"]+)"/.exec(row)?.[1];
        if (!name || !bin) throw new Error("a harness in the host's table has no name");
        found.push({ name, labels: [name, bin] });
      }
    } else own(`packages/host/src/drivers/${part}.ts`);
  }
  if (!found.length) throw new Error("the host lists no harness");
  return found;
}

const mentions = (haystack: string, label: string) =>
  new RegExp(`(?:^|[^A-Za-z0-9])${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^A-Za-z0-9])`, "i").test(haystack);

/** Display names the setup guide uses for the harnesses a host leads with, matched to the host's own names. */
function guideNames(driven: { name: string; labels: string[] }[]): Map<string, string> {
  const doc = read("docs/setup.md");
  const names = new Map<string, string>();
  for (const harness of driven) {
    const row = new RegExp(
      `^\\| ([^|]+?) \\| \`(${harness.labels.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\``,
      "m",
    ).exec(doc);
    if (row) names.set(harness.name, row[1]!.trim());
  }
  // Claude Code and Codex are named in the guide's prose, and a session driver already gives their titles.
  for (const harness of driven) {
    const title = harness.labels.find((label) => label.includes(" ") || label === "Codex");
    if (title) names.set(harness.name, title);
  }
  return names;
}

it("names only hypha-host commands the program's usage names", () => {
  const known = hostCommands();
  const shown = [...page.matchAll(/\bhypha-host\s+([a-z][a-z0-9-]*)/g)].map((m) => m[1]!);
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.filter((name) => !known.has(name))).toEqual([]);
});

it("names only Slack commands the hub's help names", () => {
  const known = slackCommands();
  // Commands the page shows are in code. A plugin command is written /hypha:join, with a colon, and is not a Slack command.
  const shown = [...page.matchAll(/<code>\s*(\/hypha(?!:)[^<]*)</g)].map((m) =>
    m[1]!
      .trim()
      .split(/\s+/)
      .slice(1)
      .filter((word) => /^[a-z][a-z-]*$/.test(word)),
  );
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.filter((words) => !slackKnows(words, known)).map((words) => ["/hypha", ...words].join(" "))).toEqual([]);
});

it("names the harnesses the host drives, and no others", () => {
  const driven = harnesses();
  const display = guideNames(driven);
  const missing = driven.filter((harness) => {
    const labels = [...harness.labels, display.get(harness.name)].filter((label): label is string => !!label);
    return !labels.some((label) => mentions(text, label) || mentions(page, label));
  });
  expect(missing.map((harness) => harness.name)).toEqual([]);

  // A list on the page that already names a harness may not add a name the host does not drive.
  const known = new Set(
    driven.flatMap((harness) =>
      [...harness.labels, display.get(harness.name)].filter((label): label is string => !!label),
    ),
  );
  const strangers: string[] = [];
  for (const sentence of text.split(/(?<=[.])/)) {
    const items = sentence
      .split(/\s*,\s*|\s+or\s+/)
      .map((item) =>
        item
          .replace(/^(?:and|such as)\s+/i, "")
          .replace(/\s*\(.*$/, "")
          .trim(),
      )
      .filter(Boolean);
    if (!items.some((item) => [...known].some((label) => mentions(item, label)))) continue;
    for (const item of items) {
      const name = item.replace(/^.*\b(?:sign in to|leads with|lead with)\s+/i, "").trim();
      if (!/^[A-Z][A-Za-z0-9]*(?: [A-Z][A-Za-z0-9]*)*$/.test(name)) continue;
      if ([...known].some((label) => name.toLowerCase() === label.toLowerCase())) continue;
      strangers.push(name);
    }
  }
  expect(strangers).toEqual([]);
});

it("links only to guides and headings the current docs produce", () => {
  const docs = new Set(readdirSync(join(root, "docs")));
  const headings = new Map(
    guides.map((guide) => {
      expect(docs.has(`${guide.slug}.md`)).toBe(true);
      return [guide.slug, new Set(headingsIn(read(`docs/${guide.slug}.md`)))] as const;
    }),
  );
  const links = [...page.matchAll(/href="(\/(?:setup|using|safety)\/?(?:#[^"]*)?)"/g)].map((m) => m[1]!);
  expect(links.length).toBeGreaterThan(0);
  const bad: string[] = [];
  for (const link of links) {
    const [, slug, hash] = /^\/(setup|using|safety)\/?(?:#([^"]*))?$/.exec(link) ?? [];
    if (!slug || !headings.has(slug)) bad.push(link);
    else if (hash && !headings.get(slug)!.has(hash)) bad.push(link);
  }
  expect(bad).toEqual([]);
});
