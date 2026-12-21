// A list comes from the harness itself. Routr's harness registry is the source for its five shared readers.
const fields = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const modelJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const nonempty = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const modelId = (value: unknown): value is string => typeof value === "string" && /^[@a-z0-9][\w.+:@/-]*$/i.test(value);

export function claudeList(text: string): string[] | null {
  const at = text.indexOf("--model <");
  if (at < 0) return null;
  const desc = text
    .slice(at)
    .split(/\n\s*--?[a-z]/i)[0]!
    .replace(/\s+/g, " ");
  const aliases = desc
    .match(/alias[^(]*\(([^)]*)\)/i)?.[1]
    ?.match(/'([a-z0-9.-]+)'/gi)
    ?.map((q) => q.slice(1, -1));
  return aliases?.length ? aliases : null;
}

export function effortsInHelp(text: string) {
  return text.match(/--effort\b[^(]*\((?:e\.g\.\s*)?([a-z]+(?:,\s*[a-z]+)+)\)/i)?.[1]?.split(/,\s*/) ?? null;
}

function codexRows(text: string) {
  const reply = modelJson(text),
    rows = fields(reply).models ?? reply;
  return Array.isArray(rows) ? rows.map(fields).filter((m) => m.visibility !== "hide") : null;
}
export function codexList(text: string) {
  return (
    codexRows(text)
      ?.map((m) => m.slug ?? m.id)
      .filter(nonempty) ?? null
  );
}
export function codexEfforts(text: string) {
  const levels = Object.fromEntries(
    (codexRows(text) ?? []).flatMap((m) => {
      const id = m.slug ?? m.id,
        list = m.supported_reasoning_levels;
      return nonempty(id) && Array.isArray(list) ? [[id, list.map((e) => fields(e).effort ?? e).filter(nonempty)]] : [];
    }),
  );
  return Object.keys(levels).length ? levels : null;
}

export function kiroList(text: string): string[] | null {
  const rows = fields(modelJson(text)).models;
  return Array.isArray(rows) ? rows.map((row) => fields(row).model_id).filter(nonempty) : null;
}

export function grokList(text: string): string[] | null {
  const line = /^\s*(?:-\s+([a-z0-9][\w.-]{0,127})|\*\s+([a-z0-9][\w.-]{0,127})\s+\(default\))\s*$/i;
  const ids = text
    .split("\n")
    .map((l) => l.match(line))
    .filter((m) => m !== null)
    .map((m) => m[1] ?? m[2]!)
    .filter(nonempty);
  return ids.length ? ids : null;
}

export function agyList(text: string): string[] | null {
  const ids = text
    .split("\n")
    .map((l) => /^([a-z0-9][\w.-]+)\t/i.exec(l)?.[1])
    .filter(nonempty);
  return ids.length ? ids : null;
}

// Pi prints a table; the provider keeps models with the same name in different providers distinct.
export function piList(text: string): string[] | null {
  const lines = text.split("\n"),
    header = lines.findIndex((l) => /^provider\s+model\s+context\s+max-out\b/.test(l));
  if (header < 0) return null;
  const ids = lines.slice(header + 1).flatMap((l) => {
    const [provider, model, context, maxOut] = l.trim().split(/\s+/);
    const size = /^\d+(?:\.\d+)?[KM]?$/;
    return modelId(provider) && modelId(model) && context && size.test(context) && maxOut && size.test(maxOut)
      ? [`${provider}/${model}`]
      : [];
  });
  return ids.length ? ids : null;
}

export function opencodeList(text: string): string[] | null {
  const ids = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => modelId(l) && /^[\w.-]+\/.+/.test(l));
  return ids.length ? ids : null;
}
