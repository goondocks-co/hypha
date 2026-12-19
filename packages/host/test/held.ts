// The hub of the oldest release this program is held to work with (HUB_FROM in src/hub.ts), as text.
//
// A host's program moves to each release by itself; a hub is updated by whoever deployed it. So the program
// has to go on working with a hub older than it is. The files in hub-0.5 are what the hub of release 0.5.0
// takes and answers: what each tool takes and what a host was answered through one task (tools.json, written
// by packages/hub/test/held.test.ts, which also proves a hub still answers so), and the exchanges of the hook
// routes as that release recorded them (hook.json, from packages/protocol/src/hook.ts at its tag). They are
// never made again from this tree. The stand-in hubs of these tests ask here about every call they are given,
// so a call that hub would refuse, or would answer otherwise, fails the test that made it.
import type { HookExchange, HookRoute, HookSituation, Result } from "@hypha/protocol";
import { z } from "zod";
import hooks from "./hub-0.5/hook.json";
import kept from "./hub-0.5/tools.json";

/** The release whose hub is kept. */
export const HELD: string = kept.release;
export const HELD_PROTOCOL: number = kept.protocol;

const takes = new Map(
  Object.entries(kept.tools).map(([name, schema]) => [name, z.fromJSONSchema(schema as never)] as const),
);
export const heldTools = (): string[] => [...takes.keys()];

/** Why that hub would refuse this call of a tool, or null when it takes it. */
export function refuses(tool: string, args: unknown): string | null {
  const t = takes.get(tool);
  if (!t) return `${tool}: the hub of ${HELD} has no such tool`;
  const r = t.safeParse(args);
  return r.success
    ? null
    : `${tool} ${JSON.stringify(args)}: the hub of ${HELD} refuses it (${r.error.issues.map((i) => `${i.path.join(".") || "the call"}: ${i.message}`).join("; ")})`;
}

/**
 * Whether that hub lists this field among what a tool takes: what a host asks before it sends a field only a
 * later hub knows (`Hub.takes`), answered from the same text MCP's tools/list gave.
 */
export const heldTakes = (tool: string, field: string): boolean =>
  field in ((kept.tools as Record<string, { properties?: object }>)[tool]?.properties ?? {});

const refused: string[] = [];
/** Ask about a call a stand-in hub was given. What that hub would have refused is kept for `heldRefused`. */
export const asked = (tool: string, args: unknown): void => {
  const no = refuses(tool, args);
  if (no) refused.push(no);
};
/** The calls since the last time this was asked that the kept hub would have refused. A test expects none. */
export const heldRefused = (): string[] => refused.splice(0);

export type Kept = keyof typeof kept.answers;
/** What that hub answered, by the name the recording gave the call. */
export const answer = <T = Record<string, unknown>>(name: Kept): Result<T> =>
  structuredClone(kept.answers[name].answer) as Result<T>;
/** And what it was sent to answer so. */
export const sent = (name: Kept): Record<string, unknown> => structuredClone(kept.answers[name].args);

/** The exchange that hub's hook routes were recorded to give for this call, found as `recorded` finds one now. */
export function heldExchange(
  route: HookRoute,
  fields: Record<string, string>,
  situations: readonly HookSituation[],
  among: readonly HookExchange[] = hooks.exchanges as HookExchange[],
): HookExchange | undefined {
  const names = Object.keys(fields).sort().join();
  return among.find(
    (x) =>
      x.route === route &&
      situations.includes(x.given) &&
      Object.keys(x.fields).sort().join() === names &&
      Object.entries(x.fields).every(([k, v]) => hooks.free.includes(k) || fields[k] === v),
  );
}

/**
 * Why the hub of that release would not answer this call as the exchange `now` does, or null when it would:
 * what a stand-in hub of today gives has to be what that hub gave, or the program is being tested against
 * something its hub may not do.
 */
export function differs(
  now: HookExchange,
  fields: Record<string, string>,
  situations: readonly HookSituation[],
  among?: readonly HookExchange[],
): string | null {
  const then = heldExchange(now.route, fields, situations, among);
  const what = `${now.route} ${JSON.stringify(fields)} given ${situations.join(", ")}`;
  if (!then) return `${what}: the hub of ${HELD} is not recorded to answer this at all`;
  const same =
    then.status === now.status &&
    then.body === now.body &&
    JSON.stringify(then.headers ?? {}) === JSON.stringify(now.headers ?? {});
  return same ? null : `${what}: the hub of ${HELD} answered ${then.status} ${JSON.stringify(then.body)}`;
}
