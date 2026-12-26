// Asking for changes to finished work. The work goes on in its own thread, as a new task that starts from what was done:
// a task that ended stays as it ended.
import { isTerminal, ON_THIS_HOST, type Result, type Task } from "@hypha/protocol";
import * as channels from "./channels";
import * as conversations from "./conversations";
import type { Ctx } from "./db";
import * as people from "./people";
import * as pools from "./pools";
import * as routing from "./routing";
import * as tasks from "./tasks";

const no = (error: "not_found" | "wrong_state" | "not_yours" | "no_host", message: string) => ({
  ok: false as const,
  error,
  message,
});

/** Can finished work be changed this way at all? Work that was moved goes back to its session instead. */
export const changeable = (t: Task) => t.state === "completed" && !t.parentId && !t.checkpoint && !t.handoff;

/** The work a person may ask to change now, as it stands: a later change to the same work counts, not only the first. */
export function finished(c: Ctx, person: string, id: string): Result<{ task: Task }> {
  const pressed = tasks.get(c, id);
  if (!pressed) return no("not_found", "That work is no longer kept here. Start new work instead.");
  // Whoever asks has it done with their rights and at their cost.
  const whose = routing.asker(c, pressed).person;
  if (whose !== person)
    return no(
      "not_yours",
      `Only ${whose ? `<@${whose}>` : "whoever opened it"} can ask for changes to ${id}: the work is theirs. To start work of your own, mention Hypha and say what you want done.`,
    );
  const same = tasks.thread(c, pressed.contextId).filter((t) => t.id === t.contextId || t.follows);
  const open = same.find((t) => !isTerminal(t.state));
  if (open)
    return no("wrong_state", `${open.id} is at work on this now. When it has ended you can ask for more changes.`);
  if (!changeable(pressed)) return no("wrong_state", `${id} is not finished work that can be changed.`);
  return { ok: true, task: same.findLast((t) => t.state === "completed") ?? pressed };
}

/** Open the task that makes the changes, with whoever did the work before when they still can. */
export function ask(c: Ctx, person: string, id: string, text: string): Result<{ task: Task }> {
  const now = finished(c, person, id);
  if (!now.ok) return now;
  const before = now.task,
    name = tasks.last(c, before.id)?.holder ?? before.assignee,
    named = name ? people.agent(c, name) : undefined,
    // A session may have another name by now, and its name may be another session's. A machine keeps its own.
    address = tasks.claimedBy(c, before.id),
    kind = tasks.claimedKind(c, before.id) ?? named?.kind,
    had = address && kind !== "host" ? people.byAddress(c, address) : named;
  const more = {
    ask: text,
    createdBy: `person:${person}` as const,
    channel: before.channel,
    project: before.project,
    follows: before,
  };
  if (channels.isChannel(before.channel) && !channels.inChannel(c, before.channel, person))
    return no("not_yours", "Slack did not confirm that you are still in the channel of this work.");
  // A host may have been taken off the list since. Only a host says which session of its harness a task was worked on in.
  const hosted = had ? had.kind === "host" || !!pools.of(c, had.name) : kind === "host" || !!before.session;
  if (name && !hosted) {
    if (!had || !conversations.reachable(had))
      return no(
        "no_host",
        `\`${name}\` did this in a session that has ended, and only that session can go on with it.`,
      );
    return routing.open(c, { ...more, assignee: had.name });
  }
  // A host says so when its push was refused: then no other machine has the commits. Nor does the hub know which project
  // a host took for work that named none.
  const only = !before.project || !!before.result?.includes(`, ${ON_THIS_HOST}.`);
  if (only && !had?.available)
    return no("no_host", `Only \`${name}\` can go on with ${before.id}, and it takes no work now.`);
  const able = routing.candidates(c, { person, channel: before.channel, changes: true }, before.project, []);
  // The machine that did it before knows it best. One that is away is waited for only when nobody else can go on.
  const same = only || !able.length || able.some((x) => x.host.name === name);
  return routing.open(c, { ...more, assignee: same && had ? name : null });
}
