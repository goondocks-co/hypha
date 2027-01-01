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

/** The message in parts, with code in the one form of fence the hub draws, whatever the agent wrote. */
function parts(message: string): Part[] {
  const all: Part[] = [];
  let lines: string[] = [],
    fence = "",
    language = "",
    indent = 0;
  const end = () => {
    const text = lines.join("\n").trimEnd();
    if (text.trim() && !fence) all.push({ text });
    else if (text.trim() && text.length <= CODE_MOST && !text.includes("```"))
      all.push({ text: `\`\`\`${language}\n${text}\n\`\`\``, code: true });
    lines = [];
  };
  for (const line of message.split(/\r?\n/)) {
    const mark = line.trim();
    if (fence) {
      if (mark.startsWith(fence) && [...mark].every((c) => c === fence[0])) {
        end();
        fence = "";
      } else lines.push(line.slice(Math.min(indent, line.search(/\S|$/))));
      continue;
    }
    const opens = /^(\s*)(`{3,}|~{3,})\s*([\w+#-]*)/.exec(line),
      prose = !opens && mark && !/^(?:    |\t)/.test(line);
    if (prose) lines.push(line);
    else end();
    if (opens) [indent, fence, language] = [opens[1]!.length, opens[2]!, opens[3]!];
  }
  end();
  return all;
}

const join = (some: Part[]) => some.map((p) => p.text).join("\n\n");
const fits = (some: Part[]) => join(some).length <= ASKS_MOST;
const asks = ({ text }: Part) =>
  /\?(?=\s|["'’”»)}\]*_~]|$)/.test(text.replace(/(`+)[\s\S]*?\1|(?:\w+:\/\/|www\.)[^\s<>)]*/gi, " "));
const isList = ({ text }: Part) => text.split("\n").every((line) => /^\s*(?:[-*•]|\d+[.)])\s|^\s{2,}\S/.test(line));

/** What the turn ended on that waits for a person: a question in the last paragraph of prose, or a refusal the message
 * begins or ends with. One told in the middle was got past. Only prose is looked at. What is sent keeps short code where
 * it stood, the paragraphs leading up to a question whole, and those following a refusal. */
export function closing(message: string): string | undefined {
  const all = parts(message),
    prose = all.filter((p) => !p.code);
  if (!prose.length) return;
  let from = prose.length - 1;
  // The answers to choose from often stand below the question, in lists of their own.
  while (from && !asks(prose[from]!) && isList(prose[from]!)) from--;
  const question = prose[from]!;
  if (asks(question)) {
    // Where the code leaves no room for the words, the words go alone.
    const some = fits(all.slice(all.indexOf(question))) ? all : prose;
    let at = some.indexOf(question);
    if (fits(some.slice(at))) {
      while (at && fits(some.slice(at - 1))) at--;
      return join(some.slice(at));
    }
  }
  if (!REFUSED.test(prose[0]!.text) && !REFUSED.test(prose.at(-1)!.text)) return;
  const told = fits(all) ? all : prose;
  while (told.length > 1 && !fits(told)) told.pop();
  const text = join(told);
  return text.length > ASKS_MOST ? text.slice(0, ASKS_MOST - 1) + "…" : text;
}
