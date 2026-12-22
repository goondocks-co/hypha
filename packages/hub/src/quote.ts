/** What someone else wrote, marked on every line however it is broken, so that none of it reads as Hypha's own words. */
export const quote = (text: string) => "> " + text.replace(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/g, "\n> ");
