import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = dirname(import.meta.dir);
const folder = "docs/decisions";
const indexPath = `${folder}/index.md`;
const indexCommand = "bun scripts/decisions.ts index";
const filename = /^(\d{4}-\d{2}-\d{2})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const fields = ["title", "description", "decided", "status", "superseded_by", "applies_to"];
const headings = ["Decision", "Why", "Maintainer's words", "Rejected", "Premises"];

function refuse(
  file: string,
  reason: string,
  fix = `Edit the record using ${folder}/README.md, then run ${indexCommand}.`,
): never {
  console.error(`${file}: ${reason} ${fix}`);
  process.exit(1);
}

const mode = process.argv[2];
if ((mode !== "check" && mode !== "index") || process.argv.length !== 3) {
  refuse("scripts/decisions.ts", "Expected check or index.", `Run bun scripts/decisions.ts check or ${indexCommand}.`);
}

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);

function record(name: string) {
  const file = `${folder}/${name}`;
  const date = filename.exec(name)?.[1];
  if (!date) refuse(file, "Expected a YYYY-MM-DD-<slug>.md filename.", `Rename the file, then run ${indexCommand}.`);
  const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(
    readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n"),
  );
  if (!frontmatter) refuse(file, "Expected YAML frontmatter between two --- lines.");
  const [, header = "", body = ""] = frontmatter;
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(header);
  } catch {
    refuse(file, "Frontmatter is not valid YAML.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) refuse(file, "Expected frontmatter fields.");
  // Bun YAML keeps the last value of a repeated key.
  const seen = new Set<string>();
  let field: string | undefined;
  for (const line of header.split("\n")) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^(?:[ \t]+|-[ \t])/.test(line)) {
      if (field === "applies_to") continue;
      refuse(file, "Only applies_to can span several lines.");
    }
    field = /^([a-z_]+):/.exec(line)?.[1];
    if (!field || !fields.includes(field)) refuse(file, `Unknown frontmatter field in "${line}".`);
    if (seen.has(field)) refuse(file, `Duplicate ${field} field.`);
    seen.add(field);
  }
  const {
    title,
    description,
    decided,
    status,
    superseded_by: next,
    applies_to: paths,
  } = raw as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!seen.has(key)) refuse(file, `Write ${key} on its own frontmatter line.`);
  }
  if (!singleLine(title)) refuse(file, "Title must be one nonempty line.");
  if (!singleLine(description)) refuse(file, "Description must be one nonempty plain line.");
  const time = new Date(date);
  if (decided !== date || !Number.isFinite(+time) || time.toISOString().slice(0, 10) !== date) {
    refuse(file, "Decided must be a real date matching the filename.");
  }
  if (status !== "current" && status !== "superseded") refuse(file, "Status must be current or superseded.");
  if (status === "superseded" && (typeof next !== "string" || !filename.test(next))) {
    refuse(file, "Superseded records need a decision filename in superseded_by.");
  }
  if (status === "current" && seen.has("superseded_by")) refuse(file, "Remove superseded_by from a current record.");
  if (!Array.isArray(paths) || paths.length === 0) refuse(file, "Applies_to must list one or more repository paths.");
  for (const path of paths) {
    if (typeof path !== "string") refuse(file, "Applies_to entries must be repository paths.");
    const fromRoot = path.replace(/\/$/, "");
    if (fromRoot && tracked.some((f) => f === fromRoot || f.startsWith(`${fromRoot}/`))) continue;
    refuse(
      file,
      `Git does not track applies_to path ${JSON.stringify(path)}.`,
      `Use a tracked path or run git add for the path, then run ${indexCommand}.`,
    );
  }

  const sections = Bun.markdown
    .html(body.replace(/<!--[\s\S]*?-->/g, ""), { noHtmlBlocks: true, noHtmlSpans: true })
    .split(/<h2>(.*?)<\/h2>\n/);
  const names = new Set<string>();
  for (let i = 1; i < sections.length; i += 2) {
    const heading = sections[i]!;
    if (!headings.includes(heading)) refuse(file, `Unknown section "${heading}".`);
    if (names.has(heading)) refuse(file, `Duplicate ## ${heading} section.`);
    if (!sections[i + 1]?.trim()) refuse(file, `Empty ## ${heading} section.`);
    names.add(heading);
  }
  for (const required of ["Decision", "Why"]) {
    if (!names.has(required)) refuse(file, `Missing ## ${required} section.`);
  }
  return { file, name, title, description, next: status === "superseded" ? (next as string) : undefined };
}

function singleLine(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !/[\r\n\u0085\u2028\u2029]/.test(value);
}

const records = readdirSync(join(root, folder), { withFileTypes: true })
  .filter(({ name }) => name !== "index.md" && name !== "README.md")
  .sort((a, b) => b.name.localeCompare(a.name, "en"))
  .map((entry) => {
    if (!entry.isFile()) refuse(`${folder}/${entry.name}`, "Expected a decision file.");
    return record(entry.name);
  });
const byName = new Map(records.map((r) => [r.name, r]));
for (const r of records) {
  const seen = new Set<string>();
  let at = r;
  while (at.next) {
    if (seen.has(at.name)) refuse(at.file, `Circular supersession: ${[...seen, at.name].join(" -> ")}.`);
    seen.add(at.name);
    const next = byName.get(at.next);
    if (!next) refuse(at.file, `Superseded_by points to missing decision ${at.next}.`);
    at = next;
  }
}

const escape = (line: string) => line.replace(/[\\`*_\[\]<>&~]/g, "\\$&");
const link = (r: (typeof records)[number]) => `[${escape(r.title)}](${r.name})`;
const entry = (r: (typeof records)[number]) => `- ${link(r)}. ${escape(r.description)}`;
const lines = [
  "# Decisions",
  "",
  `<!-- Generated by ${indexCommand}. -->`,
  "",
  ...records.filter((r) => !r.next).map(entry),
];
const replaced = records.filter((r) => r.next);
if (replaced.length) {
  lines.push("", "## Superseded", "", ...replaced.map((r) => `${entry(r)} Replaced by ${link(byName.get(r.next!)!)}.`));
}
const index = lines.join("\n") + "\n";
if (mode === "index") writeFileSync(join(root, indexPath), index);
else if (!existsSync(join(root, indexPath)) || readFileSync(join(root, indexPath), "utf8") !== index) {
  refuse(indexPath, "The generated index is stale.", `Run ${indexCommand}.`);
} else console.log(`Checked ${records.length} decisions and their index.`);
