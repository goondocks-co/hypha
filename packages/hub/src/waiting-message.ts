// The message a person gets of a session that waits for them (waiting.ts), once they have not answered it for a while.
import * as card from "./card";
import { first, rows, type Ctx, type Row } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import { post, revise, type Send } from "./slack";
import { escape } from "./slack-text";
import * as waiting from "./waiting";

export const nextDue = (c: Ctx) => first(c, "SELECT MIN(due) AS at FROM waits")?.at as number | null;

/** Folded: who asked, and what was answered or how else it ended. */
function over(r: Row, where: string) {
  const a = waiting.asks(r);
  if (a.exact) return { title: `${r.over} · ${a.exact.title}`, where: a.exact.where };
  // A harness has its answer once its hook says so. Until then what was pressed did not arrive.
  const said = r.over !== "Answered" ? "" : card.complete(a) ? card.answers(a) : String(r.said ?? "");
  return { title: `${r.agent} · ${said || r.over}`, where: said ? `${where} · You answered` : where };
}

/** Write to who has not answered, and close the messages of what is over. */
export async function settle(c: Ctx, send: Send) {
  const now = c.now();
  for (const r of rows(c, "UPDATE waits SET due=? WHERE due<=? RETURNING *", now + 30_000, now)) {
    const id = waiting.receipt(String(r.id)),
      person = String(r.person),
      a = waiting.running(c, person, r.session),
      asks = waiting.asks(r);
    const title = `${r.agent} needs you`,
      where = [a && directory.projectOf(a), a?.card.description].filter(Boolean).join(" · "),
      can = r.hook || (a && people.reachable(a));
    const blocks = card.asked(can ? String(r.id) : undefined, title, where, asks),
      says = (head: string) => escape(`${head}: ${card.plain(asks)}`).slice(0, 2900),
      text = says(title);
    const gone = () => c.sql.exec("DELETE FROM waits WHERE id=?", r.id!);
    if (r.over) {
      const end = over(r, where),
        folded = { text: says(end.title), blocks: [card.folded(blocks[0]!, end.title, end.where)] };
      if (await revise(c, send, id, person, folded, Number(r.at))) gone();
      continue;
    }
    if (!a) {
      waiting.end(c, person, String(r.session), "The session has ended");
      continue;
    }
    const kept = !!first(c, "SELECT 1 FROM slack_posts WHERE id=? AND ts IS NOT NULL", id);
    const body = { channel: person, text, blocks, unfurl_links: false, unfurl_media: false };
    const sent = kept
      ? await revise(c, send, id, person, { text, blocks }, Number(r.at))
      : await post(c, send, id, body, {}).then(
          () => true,
          () => false,
        );
    // Not sent: tried again for an hour. It stays on the list either way. Answered meanwhile: it is due again already.
    if (sent || now - Number(r.at) > 3_600_000)
      c.sql.exec(
        "UPDATE waits SET due=NULL WHERE id=? AND over IS NULL AND due=? AND asks IS ?",
        r.id!,
        now + 30_000,
        r.asks ?? null,
      );
  }
}
