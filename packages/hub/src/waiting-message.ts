// The message a person gets of a session that waits for them (waiting.ts), once they have not answered it for a while.
import { first, rows, type Ctx } from "./db";
import * as directory from "./directory";
import * as people from "./people";
import { post, press, revise, type Send } from "./slack";
import { escape, richText } from "./slack-text";
import * as waiting from "./waiting";

export const nextDue = (c: Ctx) => first(c, "SELECT MIN(due) AS at FROM waits")?.at as number | null;

/** Write to who has not answered, and close the messages of what is over. */
export async function settle(c: Ctx, send: Send) {
  const now = c.now();
  for (const r of rows(c, "UPDATE waits SET due=? WHERE due<=? RETURNING *", now + 30_000, now)) {
    const id = `private:wait:${r.id}`,
      person = String(r.person),
      a = waiting.running(c, person, r.session);
    const title = `${r.agent} needs you`,
      about = a && directory.projectOf(a);
    const blocks = richText([[title, about ? `· ${about}` : ""], String(r.words)]),
      text = escape(`${title}.\n${r.words}`);
    const gone = () => c.sql.exec("DELETE FROM waits WHERE id=?", r.id!);
    if (r.over) {
      const said = {
        text: `${text}\n${escape(String(r.over))}`,
        blocks: [...blocks, ...richText([[String(r.over), ""]])],
      };
      if (await revise(c, send, id, person, said, Number(r.at))) gone();
      continue;
    }
    if (!a) {
      waiting.end(c, person, String(r.session), "The session has ended.");
      continue;
    }
    const write = people.reachable(a) && directory.address(c, a.name);
    const buttons = write ? [{ type: "actions", elements: [press("Answer", "write", write, "primary")] }] : [];
    const body = { channel: person, text, blocks: [...blocks, ...buttons], unfurl_links: false, unfurl_media: false };
    const sent = await post(c, send, id, body, {}).then(
      () => true,
      () => false,
    );
    // Not sent: tried again for an hour. It stays on the list either way.
    if (sent || now - Number(r.at) > 3_600_000)
      c.sql.exec("UPDATE waits SET due=NULL WHERE id=? AND over IS NULL", r.id!);
  }
}
