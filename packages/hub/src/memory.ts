// What Hypha's own agent (bot.ts) keeps for its person beyond the talk, in that person's own object.
//
// Notes, which people know as its memory: a few lines that go to the model with every message. Its person says what is in
// them, sees them on Home and changes them there; between that they are kept in order by themselves (upkeep.ts). History: everything that was said, and what the hub says has ended, as it was said. It is written
// without a model, because a model that picks what to keep loses the rest, and it is searched when a question needs it.
import type { Note } from "./own";

const TABLES = `
  CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, words TEXT NOT NULL, at INTEGER NOT NULL, until TEXT, yours INTEGER);
  CREATE TABLE IF NOT EXISTS history (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, who TEXT NOT NULL, words TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS history_at ON history (at, id);
  CREATE VIRTUAL TABLE IF NOT EXISTS history_words
    USING fts5(words, content = 'history', content_rowid = 'id', tokenize = 'porter unicode61');
`;

/** The tables, also where an earlier release made them. */
export function open(sql: SqlStorage): void {
  sql.exec(TABLES);
  if (!sql.exec("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'until'").toArray().length)
    sql.exec("ALTER TABLE notes ADD COLUMN until TEXT; ALTER TABLE notes ADD COLUMN yours INTEGER;");
}

/** The key says what it is, so that the same thing told twice is kept once. */
export interface Said {
  key: string;
  at: number;
  who: string;
  words: string;
}
/** A row of the object holds two million bytes. */
const LONGEST = 500_000;
const PART = 10_000;
export function keep(sql: SqlStorage, said: Said[]): void {
  for (const { key, at, who, words } of said) {
    const [row] = sql
      .exec(
        "INSERT OR IGNORE INTO history (key, at, who, words) VALUES (?, ?, ?, ?) RETURNING id, words",
        key,
        at,
        who,
        words.slice(0, LONGEST),
      )
      .toArray();
    if (row) sql.exec("INSERT INTO history_words (rowid, words) VALUES (?, ?)", row.id!, row.words!);
  }
}

export const notes = (sql: SqlStorage): Note[] =>
  sql
    .exec("SELECT id, words, at, until, yours FROM notes ORDER BY at, rowid")
    .toArray()
    .map((r) => ({
      id: String(r.id),
      words: String(r.words),
      at: Number(r.at),
      ...(r.until && { until: String(r.until) }),
      ...(r.yours && { yours: true as const }),
    }));

/** When this day begins on a clock in this zone. */
export function begins(day: string, zone: string, later = 0): number {
  const utc = Date.parse(`${day}T00:00:00Z`) + later * 86_400_000;
  if (!Number.isFinite(utc)) throw new Error(`Not a day: ${day}`);
  let at = utc;
  // Twice: the first guess can be on the other side of a change of the clocks.
  for (let i = 0; i < 2; i++)
    at += utc - Date.parse(`${new Date(at).toLocaleString("sv-SE", { timeZone: zone }).replace(" ", "T")}Z`);
  return at;
}

const COMMON = new Set(
  "a an the of in on to for and or is was were are be do did does what when why which who how we i you me my our your it that this with about from at".split(
    " ",
  ),
);
/** What its person and it said to each other, for the hub's page. A key says who began: `said:web-` was written there. */
export interface Line {
  id: number;
  at: number;
  who: string;
  words: string;
  /** Written or answered on the hub's page, and so not in Slack. */
  here: boolean;
  /** Part of the talk. The rest of what is kept is how work went. */
  said: boolean;
}
export interface Talk {
  lines: Line[];
  /** There is something earlier, or later. */
  earlier: boolean;
  later: boolean;
  waits: boolean;
}
const SHOWN = 40;
const TALKED = "(key LIKE 'said:%' OR key LIKE 'answer:%')";
const asLine = (r: Record<string, SqlStorageValue>): Line => ({
  id: Number(r.id),
  at: Number(r.at),
  who: String(r.who),
  words: String(r.words),
  here: /^(answer:)?said:web-/.test(String(r.key)),
  said: /^(said|answer):/.test(String(r.key)),
});
/** One thing that is kept, all of it. */
export const one = (sql: SqlStorage, id: number): Line[] =>
  sql.exec("SELECT id, key, at, who, words FROM history WHERE id = ?", id).toArray().map(asLine);
/** The last of it, or what came before an entry. */
export function talk(sql: SqlStorage, before = Number.MAX_SAFE_INTEGER): Omit<Talk, "waits"> {
  const rows = sql
    .exec(
      `SELECT id, key, at, who, words FROM history WHERE ${TALKED} AND id < ? ORDER BY id DESC LIMIT ?`,
      before,
      SHOWN + 1,
    )
    .toArray();
  return {
    lines: rows.slice(0, SHOWN).map(asLine).reverse(),
    earlier: rows.length > SHOWN,
    later: !!sql.exec(`SELECT 1 FROM history WHERE ${TALKED} AND id >= ? LIMIT 1`, before).toArray().length,
  };
}
/** All that is kept with these words in it, the best first. */
export function search(sql: SqlStorage, asked: string): Line[] {
  const words = tell(asked);
  return words.length
    ? sql
        .exec(
          `SELECT h.id, h.key, h.at, h.who, snippet(history_words, 0, '', '', '…', 48) AS words
           FROM history_words JOIN history h ON h.id = history_words.rowid
           WHERE history_words MATCH ? ORDER BY bm25(history_words), h.id DESC LIMIT ?`,
          words.map((w) => `"${w}"`).join(" "),
          SHOWN,
        )
        .toArray()
        .map(asLine)
    : [];
}
const tell = (words: string) =>
  (words.match(/[\p{L}\p{N}][\p{L}\p{N}._/-]*/gu) ?? []).filter((w) => !COMMON.has(w.toLowerCase()));
const FOUND = 20;
const READ = 40;
export interface Look {
  words?: string | null;
  from?: string | null;
  to?: string | null;
  page?: number | null;
  entry?: number | null;
}
/** What was said with any of these words, the best first; without words, all of those days in their order. */
export function look(sql: SqlStorage, zone: string, a: Look): unknown {
  const when = (at: unknown) =>
    new Date(Number(at)).toLocaleString("en-US", { timeZone: zone, dateStyle: "medium", timeStyle: "short" });
  if (a.entry) {
    const [r] = sql.exec("SELECT at, who, words FROM history WHERE id = ?", a.entry).toArray();
    if (!r) return "There is no such entry.";
    const part = Math.max(1, a.page ?? 1),
      words = String(r.words);
    return {
      when: when(r.at),
      who: r.who,
      words: words.slice((part - 1) * PART, part * PART),
      ...(words.length > part * PART && { more: `There is more: ask for page ${part + 1}.` }),
    };
  }
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if ([a.from, a.to].some((d) => d && !day.test(d))) return "Give days as 2026-11-09.";
  const from = a.from ? begins(a.from, zone) : 0,
    to = a.to ? begins(a.to, zone, 1) : Number.MAX_SAFE_INTEGER;
  const telling = tell(a.words ?? "");
  const size = telling.length ? FOUND : READ,
    skip = Math.max(0, (a.page ?? 1) - 1) * size;
  const rows = telling.length
    ? sql.exec(
        `SELECT h.id, h.at, h.who, snippet(history_words, 0, '', '', '…', 64) AS words
         FROM history_words JOIN history h ON h.id = history_words.rowid
         WHERE history_words MATCH ? AND h.at >= ? AND h.at < ? ORDER BY bm25(history_words), h.id DESC LIMIT ? OFFSET ?`,
        telling.map((w) => `"${w}"`).join(" OR "),
        from,
        to,
        size + 1,
        skip,
      )
    : sql.exec(
        `SELECT id, at, who, CASE WHEN length(words) > 400 THEN substr(words, 1, 400) || '…' ELSE words END AS words
         FROM history WHERE at >= ? AND at < ? ORDER BY at, id LIMIT ? OFFSET ?`,
        from,
        to,
        size + 1,
        skip,
      );
  const found = rows.toArray();
  if (!found.length) return skip ? "There is no more." : "Nothing was said with these words then.";
  return {
    said: found
      .slice(0, size)
      .sort((x, y) => Number(x.at) - Number(y.at) || Number(x.id) - Number(y.id))
      .map((r) => ({ entry: r.id, when: when(r.at), who: r.who, words: r.words })),
    ...(found.length > size && { more: `There is more: ask for page ${(a.page ?? 1) + 1}.` }),
  };
}
