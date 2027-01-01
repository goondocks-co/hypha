import { ASKS_MOST } from "@hypha/protocol";

/** Said of a harness's own check that refused something, which only a person can allow. It goes by what agents call it,
 * and by nothing a harness would have to report: where the words change, the session is only as silent as before. */
const CHECK = "(?:auto[- ]mode|auto(?:matic)?[- ]review(?:er)?)",
  NO = "(?:block|den(?:y|ied)|refus|reject|stopped)",
  REFUSED = new RegExp(`\\b${CHECK}\\b[^.!?]{0,80}\\b${NO}|\\b${NO}\\w*\\b[^.!?]{0,40}\\b${CHECK}\\b`, "i");

/** A paragraph of prose, or a block of fenced code. */
type Part = { text: string; code?: boolean };
/** Code is there for what a person is asked to run or paste. A longer block would push out the words it belongs to. */
const CODE_MOST = 400;

function parts(message: string): Part[] {
  const all: Part[] = [];
  let lines: string[] = [],
    fence = "";
  const end = (code?: boolean) => {
    const text = lines.join("\n");
    if (text.trim() && !(code && text.length > CODE_MOST)) all.push(code ? { text, code } : { text: text.trimEnd() });
    lines = [];
  };
  for (const line of message.split(/\r?\n/)) {
    if (fence) {
      lines.push(line);
      const mark = line.trim();
      if (mark.startsWith(fence) && [...mark].every((c) => c === fence[0])) {
        end(true);
        fence = "";
      }
      continue;
    }
    const opens = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (opens || !line.trim() || /^(?:    |\t)/.test(line)) end();
    if (opens) {
      fence = opens;
      lines = [line];
    } else if (line.trim() && !/^(?:    |\t)/.test(line)) lines.push(line);
  }
  end(!!fence);
  return all;
}

const join = (some: Part[]) => some.map((p) => p.text).join("\n\n");

/** What the turn ended on that waits for a person: a question in the last paragraph of prose, or a refusal the message
 * begins or ends with. One told in the middle was got past. Only prose is looked at. What is sent keeps the code between
 * and after it, the paragraphs leading up to a question whole, and those following a refusal. */
export function closing(message: string): string | undefined {
  const all = parts(message),
    prose = all.filter((p) => !p.code);
  if (!prose.length) return;
  let from = prose.length - 1;
  // The answers to choose from often stand right below the question, in a list of their own.
  if (from && prose[from]!.text.split("\n").every((line) => /^\s*(?:[-*•]|\d+[.)])\s|^\s{2,}\S/.test(line))) from--;
  const last = join(prose.slice(from)).replace(/(`+)[\s\S]*?\1|(?:\w+:\/\/|www\.)[^\s<>)]*/gi, " ");
  if (/\?(?=\s|["'’”»)}\]*_~]|$)/.test(last)) {
    const fits = (some: Part[]) => join(some).length <= ASKS_MOST;
    // Where the code after the question leaves no room for it, the question goes alone.
    const room = fits(all.slice(all.indexOf(prose[from]!))) ? all : prose;
    let at = room.indexOf(prose[from]!);
    if (fits(room.slice(at))) {
      while (at && fits(room.slice(at - 1))) at--;
      return join(room.slice(at));
    }
  }
  if (!REFUSED.test(prose[0]!.text) && !REFUSED.test(prose.at(-1)!.text)) return;
  while (all.length > 1 && join(all).length > ASKS_MOST) all.pop();
  const told = join(all);
  return told.length > ASKS_MOST ? told.slice(0, ASKS_MOST - 1) + "…" : told;
}
