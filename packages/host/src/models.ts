// The local settings page asks for one harness's models. Nothing is read until the picker asks for it.
import { accountCommand, asks, statusCommand } from "./accounts";
import { driverFor, type Driver } from "./drivers";
import { program } from "./tree";

type List = { ok: true; asked: string; open: boolean; ids: string[]; efforts?: string[] | Record<string, string[]> };
type Answer = List | { ok: false; asked: string; message: string };

const TEN_MINUTES = 600_000;

export function models(env: Record<string, string>, ms = 15_000, now = Date.now) {
  const kept = new Map<string, { list: List; until: number }>();
  const asking = new Map<string, Promise<Answer>>();

  const known = (harness: string) => {
    const old = kept.get(harness);
    return old && old.until > now() ? old.list : undefined;
  };

  async function ask(d: Driver): Promise<Answer> {
    const list = d.models,
      asked = list?.command.join(" ") ?? "",
      fail = (message: string) => ({ ok: false as const, asked, message }),
      name = d.product;
    if (!program(d.bin, env.PATH)) return fail(`${name} is not installed. Install it and try again.`);

    const status = statusCommand(d);
    // Pi uses the list itself to tell whether any provider is signed in. Ask it only once.
    const same = status === list?.command;
    if (status && !same) {
      const signedIn = await asks(d, null, env, ms);
      if (signedIn === false) return fail(`Sign in to ${name}'s default account and try again.`);
      if (signedIn === null) return fail(`Could not check ${name}'s sign-in. Check the default account and try again.`);
    }
    if (!list) return { ok: true, asked, open: true, ids: [] };
    const r = await accountCommand(d, list.command, null, env, true, ms);
    if (r === "unavailable") return fail("The model list command could not be started.");
    if (r === "late") return fail(`The model list command did not answer within ${ms / 1000} seconds.`);
    // The harness can print credentials in a diagnostic. No general scrubber can make that text safe here.
    if (r.code !== 0) return fail(`The model list command failed with exit code ${r.code}.`);
    if (same && d.ready && !d.ready(r.printed)) return fail(`Sign in to ${name}'s default account and try again.`);
    const ids = list.read(r.printed);
    if (ids === null) return fail("The harness did not print a readable model list.");
    const effort = list.effort;
    const help = effort?.command ? await accountCommand(d, effort.command, null, env, true, ms) : r;
    const efforts = typeof help === "object" && help.code === 0 ? effort?.read?.(help.printed) : null;
    return { ok: true, asked, open: list.open, ids: [...new Set(ids)], ...(efforts && { efforts }) };
  }

  return {
    known,
    async forHarness(harness: string): Promise<Answer> {
      const driver = driverFor(harness);
      if (!driver) return { ok: false, asked: "", message: "Choose a harness this host knows." };
      const old = known(harness);
      if (old) return old;
      const inFlight = asking.get(harness);
      if (inFlight) return inFlight;
      const work = ask(driver)
        .then((list) => {
          if (list.ok) kept.set(harness, { list, until: now() + TEN_MINUTES });
          return list;
        })
        .finally(() => asking.delete(harness));
      asking.set(harness, work);
      return work;
    },
  };
}
