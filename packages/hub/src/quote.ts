// Everything a model or a terminal may show as the end of a line.
const BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;

/** What someone else wrote, marked on every line however it is broken, so that none of it reads as Hypha's own words. */
export const quote = (text: string) =>
  text
    .split(BREAK)
    .map((line) => "> " + line)
    .join("\n");
export const firstLine = (text: string) => text.split(BREAK, 1)[0]!;
