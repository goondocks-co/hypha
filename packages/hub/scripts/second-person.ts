// Sharing with a second person, tried on this machine with nobody real (stage.ts): who may ask for what on a person's
// host, what is shown to whom, and pools.
//
//   bun scripts/second-person.ts            every case, one line each, and a count at the end
//   bun scripts/second-person.ts --no-run   leave out the case that starts a harness on a made-up key
//
// Needs git, and for the harness case Claude Code or Codex installed: it makes one request to a model provider with a
// made-up key, which the provider refuses.
import { join } from "node:path";
import type { Hub } from "../../host/src/hub";
import { put } from "../../host/src/secrets";
import {
  flags,
  secret,
  A,
  users,
  slack,
  sleep,
  until,
  n,
  stamp,
  event,
  cmd,
  type Card,
  posts,
  lines,
  said,
  shows,
  cardText,
  mention,
  reply,
  press,
  interact,
  click,
  buttons,
  opens,
  send,
  fill,
  homeOf,
  run,
  machine,
  a,
  task,
  marked,
  channel,
  expect,
  only,
  check,
  finish,
  skip,
  short,
  AWAY,
  B,
  GUEST,
  HOST,
  LISTED,
  ONE,
  OUTSIDE,
  POOL,
  POOL_HOST,
  PROJECT,
  UNLISTED,
  b,
} from "./stage";

const ada = await machine(
    A,
    HOST,
    // Without the case that starts one, no harness is needed, but a host only takes work when it finds one: so it finds
    // a stand-in.
    flags.includes("--no-run") ? '#!/bin/sh\necho "2.1.0 (Claude Code)"\n' : undefined,
  ),
  harnesses = await ada.ready();

/** B asks in a channel where only A's host can take the work, and A is asked. */
async function asked(who: string, ch: string): Promise<Card> {
  const k = await mention(who, ch, "add a line to the README");
  await until(
    `${k.id} to wait for the owner`,
    () =>
      shows(k).includes("waiting for approval") &&
      lines(k).some((l) => l.params.blocks?.some((x: any) => x.type === "actions")),
  );
  return k;
}

await check(
  "A member of the channel asks; the host's owner is asked, by name, with buttons, and nothing reaches the host",
  async () => {
    const k = await asked(B, await channel([A, B, AWAY, LISTED]));
    const q = lines(k).at(-1)!;
    expect(
      String(q.params.text).includes(`<@${B}> asks to run this on \`${HOST}\`. <@${A}>, may it?`),
      `the question reads: ${q.params.text}`,
    );
    expect(
      q.params.blocks
        .find((x: any) => x.type === "actions")
        .elements.map((e: any) => e.action_id)
        .join() === "approve,decline",
      "no Approve and Decline",
    );
    const t = await task(k.id);
    expect(t.task.state === "auth-required" && !t.events.some((e) => e.type === "claimed"), `state ${t.task.state}`);
    // Who is in the channel was read from Slack, a page at a time, and then what kind of person B is.
    const reads = slack.calls.filter(
      (x) => x.params.channel === k.channel && x.method === "conversations.members",
    ).length;
    expect(
      reads === 3 && slack.calls.some((x) => x.method === "users.info" && x.params.user === B),
      `${reads} pages of members read`,
    );
    // A's Home, once A has opened it, has the same question and buttons.
    await event({ type: "app_home_opened", user: A, tab: "home", channel: `D${A.slice(1)}` });
    const view = await until("A's Home", () =>
      slack.calls.filter((x) => x.method === "views.publish" && x.params.user_id === A).at(-1),
    );
    const blocks = JSON.stringify(view.params.view.blocks);
    expect(
      blocks.includes(k.id) && blocks.includes('"action_id":"approve"'),
      "A's Home does not show the question with its buttons",
    );
    // Somebody else pressing, or typing yes, settles nothing.
    await press(B, k, "approve");
    await until("the thread to say whose it is to decide", () =>
      said(k).includes(`Only <@${A}> can decide whether this runs on \`${HOST}\``),
    );
    await reply(AWAY, k, "approve");
    await sleep(1500);
    expect((await task(k.id)).task.state === "auth-required", "someone else's yes was taken");
    await cmd(A, k.channel, `cancel ${k.id}`);
  },
);

await check(
  "The owner presses Approve with no key lent: the host is offered it and declines, saying which key it would need",
  async () => {
    const k = await asked(B, await channel([A, B]));
    await press(A, k, "approve");
    await until("the yes to show", () => said(k).includes(`<@${A}> said yes. Offered to \`${HOST}\``));
    await until("the card to say declined", () => shows(k).includes("declined"), 30_000);
    const why = String((await task(k.id)).task.result ?? "");
    expect(
      why.includes("other people's work only on a key its owner has lent") && why.includes(PROJECT),
      `the reason reads: ${short(why)}`,
    );
    await until("the reason in the thread", () => said(k).includes("other people's work only on a key"));
    return `shown: ${short(why)}`;
  },
);

await check(
  "The owner presses Decline: the task is closed with their name, and the host never hears of it",
  async () => {
    const k = await asked(B, await channel([A, B]));
    await press(A, k, "decline");
    await until("the card to say declined", () => shows(k).includes("declined"));
    const t = await task(k.id);
    expect(
      String(t.task.result).includes(`<@${A}> declined to run this on \`${HOST}\``) &&
        !t.events.some((e) => e.type === "gate_answered"),
      `result: ${t.task.result}`,
    );
    // A press on the same buttons afterwards does nothing.
    await press(A, k, "approve");
    await sleep(1000);
    expect((await task(k.id)).task.state === "rejected", "a later press reopened it");
  },
);

await check(
  'The owner types the answer in the thread: "ok, what is this for?" lets nothing run, "approve" does, "decline, not today" closes',
  async () => {
    const ch = await channel([A, B]),
      k = await asked(B, ch);
    await reply(A, k, "ok, what is this for?");
    await sleep(1500);
    expect((await task(k.id)).task.state === "auth-required", "talk was taken for a yes");
    await reply(A, k, "Approve.");
    await until("the yes to show", () => said(k).includes(`<@${A}> said yes`));
    const k2 = await asked(B, ch);
    await reply(A, k2, "decline, not today");
    await until("the card to say declined", () => shows(k2).includes("declined"));
  },
);

if (flags.includes("--no-run") || !harnesses.length)
  skip(
    "A lent key: the task runs in the sandbox on that key and the provider refuses it",
    harnesses.length ? "left out with --no-run" : "no harness is installed here",
  );
else
  await check(
    "The owner approves with a made-up key lent to the project: the host takes it, runs it in the sandbox using that key, and the provider refuses the key",
    async () => {
      const lead = harnesses.includes("claude")
        ? { secret: "ANTHROPIC_API_KEY", host: "api.anthropic.com" }
        : { secret: "OPENAI_API_KEY", host: "api.openai.com" };
      put(join(ada.home, "secrets"), {
        name: lead.secret,
        host: lead.host,
        value: `made-up-${crypto.randomUUID()}`,
        projects: [PROJECT],
      });
      const k = await asked(B, await channel([A, B]));
      await press(A, k, "approve");
      await until("the host to take it", () => said(k).includes(`\`${HOST}\` took this`), 30_000);
      await until("the task to end", () => /failed|done|stopped/.test(shows(k)), 240_000);
      const t = await task(k.id);
      expect(
        t.task.state === "failed" &&
          /invalid api key|incorrect api key|401|unauthori[sz]ed|authentication/i.test(String(t.task.result)),
        `it ended ${t.task.state}: ${short(String(t.task.result))}`,
      );
      expect(
        t.events.some((e) => e.type === "claimed" && e.actor === `agent:${HOST}`),
        "the host did not take it",
      );
      return `ended failed: ${short(String(t.task.result))}`;
    },
  );

await check(
  "A guest asks: refused with the reason, in the channel; once the host is offered to guests too, the owner is asked",
  async () => {
    const ch = await channel([A, GUEST, ONE]);
    for (const who of [GUEST, ONE]) {
      const k = await mention(who, ch, "add a line to the README");
      await until("the card to say declined", () => shows(k).includes("declined"));
      const why = String((await task(k.id)).task.result);
      expect(
        why.includes(`<@${who}> is a guest in this workspace, and \`${HOST}\` is not offered to guests`),
        `the reason reads: ${short(why)}`,
      );
      await until("the reason in the thread", () => said(k).includes("is a guest in this workspace"));
    }
    await cmd(A, ch, `offer ${HOST} guests`);
    const k = await asked(GUEST, ch);
    await cmd(A, ch, `cancel ${k.id}`);
  },
);

await check(
  "Someone who is not in the channel asks (a mention from outside it): refused, as not confirmed to be in it",
  async () => {
    const k = await mention(AWAY, await channel([A, B]), "add a line to the README");
    await until("the card to say declined", () => shows(k).includes("declined"));
    const why = String((await task(k.id)).task.result);
    expect(
      why.includes(`Slack did not confirm that <@${AWAY}> is in <#${k.channel}>`),
      `the reason reads: ${short(why)}`,
    );
  },
);

await check(
  "A private channel the app is in: a member of it is asked for, and someone not in it is refused",
  async () => {
    const ch = await channel([A, B], { private: true, id: "G0PRIVATE01" });
    const k = await asked(B, ch);
    await cmd(A, ch, `cancel ${k.id}`);
    const k2 = await mention(AWAY, ch, "add a line to the README");
    await until("the card to say declined", () => shows(k2).includes("declined"));
  },
);

await check(
  "A private channel the app is not in: Slack will not say who is in it, so nobody but the owner can use the host there, and nothing can be shown",
  async () => {
    const ch = await channel([A, B], { private: true, app: false, id: "G0PRIVATE02" });
    const before = slack.calls.length;
    await event({
      type: "app_mention",
      user: B,
      channel: ch,
      ts: stamp(),
      text: `<@${slack.bot}> add a line to the README [unseen]`,
    });
    const refused = await until("Slack to refuse the card", () =>
      slack.calls.slice(before).find((x) => x.method === "chat.postMessage" && x.answer.error === "channel_not_found"),
    );
    expect(
      slack.calls
        .slice(before)
        .some((x) => x.method === "conversations.members" && x.answer.error === "channel_not_found"),
      "the members were not asked for",
    );
    const id = refused.params.metadata.event_payload.task_id;
    const t = await task(id, b);
    expect(
      t.task.state === "rejected" && String(t.task.result).includes("Slack did not confirm"),
      `state ${t.task.state}: ${short(String(t.task.result))}`,
    );
    // Slack did not say that A is in that channel, so to A the task is not there.
    expect((await task(id).catch(String)) === `Error: There is no task ${id}.`, "A was shown the task");
    // One conversation Slack will not take posts in does not hold the others up.
    const k = await asked(B, await channel([A, B]));
    await cmd(A, k.channel, `cancel ${k.id}`);
    expect(
      (await cmd(B, "", "")).includes("could not be shown"),
      "the bare command does not say a thread could not be shown",
    );
  },
);

await check(
  "Someone from another workspace, in a shared channel: refused; once the host is offered to people outside too, the owner is asked",
  async () => {
    const ch = await channel([A, B, OUTSIDE]);
    const k = await mention(OUTSIDE, ch, "add a line to the README");
    await until("the card to say declined", () => shows(k).includes("declined"));
    const why = String((await task(k.id)).task.result);
    expect(
      why.includes(`<@${OUTSIDE}> is from outside this workspace, and \`${HOST}\` is not offered to people outside it`),
      `the reason reads: ${short(why)}`,
    );
    await cmd(A, ch, `offer ${HOST} outside`);
    const k2 = await asked(OUTSIDE, ch);
    await cmd(A, ch, `cancel ${k2.id}`);
  },
);

await check(
  "Slack turns the hub away while it reads who is in the channel: refused, nothing remembered; asked again once Slack answers, the owner is asked",
  async () => {
    const ch = await channel([A, LISTED]);
    slack.world.down = "reads";
    const k = await mention(LISTED, ch, "add a line to the README");
    await until("the card to say declined", () => shows(k).includes("declined"));
    slack.world.down = null;
    expect(String((await task(k.id)).task.result).includes("Slack did not confirm"), "not refused as unconfirmed");
    const k2 = await asked(LISTED, ch);
    await cmd(A, ch, `cancel ${k2.id}`);
  },
);

await check(
  "Another person's agent names the host, and another person offers or withdraws it: each refused",
  async () => {
    const r = await b.call("create_task", {
      agent: "ben-session",
      ask: "add a line to the README",
      assignee: HOST,
      project: PROJECT,
    });
    expect(!r.ok && r.error === "not_yours", `create_task answered ${JSON.stringify(r).slice(0, 160)}`);
    const ch = await channel([A, B], { offer: false });
    expect(
      (await cmd(B, ch, `offer ${HOST}`)).includes(`\`${HOST}\` is <@${A}>'s. Only they can offer it.`),
      "B could offer A's host",
    );
    // With the host not offered here, B's mention finds nowhere to run.
    const k = await mention(B, ch, "add a line to the README");
    await until("the card to say declined", () => shows(k).includes("declined"));
  },
);

// A's own session, played by this script through A's sign-in.
const SESSION = "ada-web";
const heard = async () => {
  const r = await a.call<"inbox", { items: { kind: string; body: Record<string, any> }[] }>("inbox", {
    agent: SESSION,
  });
  return r.ok ? r.items : [];
};
const sessionHere = () =>
  a.call("declare", {
    agent: SESSION,
    kind: "session",
    available: true,
    working_on: "The sign-in page",
    card: { project: PROJECT },
  });
const openHome = (user: string) => event({ type: "app_home_opened", user, tab: "home", channel: `D${user.slice(1)}` });
await check(
  "A's session shows on A's Home by itself with what it does; Message writes to it, and its answer names A in a private thread",
  async () => {
    await event({ type: "app_home_opened", user: A, tab: "home", channel: `D${A.slice(1)}` });
    await sessionHere();
    const row = await until("the session on A's Home", () =>
      homeOf(A).find((x) => String(x.text?.text).startsWith(`*The sign-in page*\n${PROJECT}\n\`${SESSION}\``)),
    );
    const answer = await fill(A, row.accessory, "Is it <done>?");
    expect(answer?.response_action === "update", `the form was answered ${JSON.stringify(answer)}`);
    const got = (await heard()).find((i) => i.kind === "message")?.body;
    expect(got?.text === "Is it <done>?" && got.own === true, `the session heard ${JSON.stringify(got)}`);
    await a.call("message", { agent: SESSION, conversation: got!.conversation, text: "Nearly." });
    const post = await until("the answer in Slack", () =>
      posts().find((x) => String(x.params.text) === `<@${A}> \`${SESSION}\` Nearly.`),
    );
    expect(post.params.thread_ts && String(post.answer.channel).startsWith("D"), "it is not in a private thread");
  },
);

await check(
  "A question with choices shows them as buttons; one pressed on Home answers it and the thread's buttons go; Stop on the card stops the task",
  async () => {
    await sessionHere();
    await openHome(A);
    const k = await mention(A, await channel([A, B]), `${SESSION}: fix the build`);
    const claimed = await a.call<"claim", { epoch: number }>("claim", { agent: SESSION, task_id: k.id });
    if (!claimed.ok) throw new Error(claimed.message);
    const held = { agent: SESSION, task_id: k.id, epoch: claimed.epoch };
    const r = await a.call("ask_human", { ...held, question: "Rebase or merge?", choices: ["Rebase", "Merge"] });
    expect(r.ok, `ask_human answered ${JSON.stringify(r)}`);
    const question = await until("the question in the thread", () =>
      lines(k).find((x) => String(x.params.text).startsWith(`<@${A}> \`${SESSION}\` asks: Rebase or merge?`)),
    );
    const names = (blocks: any[]) => buttons(blocks).map((x) => x.text.text);
    expect(names(question.params.blocks).join() === "Rebase,Merge", `it shows ${names(question.params.blocks)}`);
    const merge = await until("the same choice on Home", () =>
      buttons(homeOf(A)).find((x) => x.text.text === "Merge" && x.value.startsWith(`${k.id} `)),
    );
    await click(A, merge, "view");
    await until("the answer to arrive", async () =>
      (await heard()).some((i) => i.kind === "answer" && i.body.text === "Merge"),
    );
    const now = await until("the thread's question to be settled", () =>
      slack.calls.find((x) => x.method === "chat.update" && x.params.ts === question.answer.ts),
    );
    expect(!names(now.params.blocks).length, "its buttons are still there");

    const stop = buttons(slack.calls.find((x) => x.answer.ts === k.ts)!.params.blocks).find(
      (x) => x.action_id === "stop",
    );
    expect(stop?.confirm, "Stop does not ask first");
    await click(OUTSIDE, stop);
    await sleep(800);
    expect((await a.call("renew", held)).ok, "someone who may not see the task stopped it");
    await click(A, stop);
    await until("the card to say stopping", () => shows(k).includes("stopping"));
    const renewed = await a.call("renew", held);
    expect(!renewed.ok && renewed.error === "stopped", `renew answered ${JSON.stringify(renewed)}`);
    await a.call("complete", { ...held, state: "canceled", result: "Stopped." });
    await until("the card to say stopped", () => shows(k).includes("stopped"));
  },
);

await check(
  "Hand to Hypha in a message's menu opens the form with its words, and the card links to it; asking for changes on finished work goes back to the same session, in the same thread",
  async () => {
    await sessionHere();
    const ch = await channel([A, B]),
      ts = stamp(),
      words = marked("The sign-in page is slow");
    const view = await opens("Hand to Hypha", () =>
      interact(A, {
        type: "message_action",
        callback_id: "hand",
        channel: { id: ch },
        message: { ts, text: words, user: B },
      }),
    );
    const who = view.blocks.find((x: any) => x.element?.action_id === "who").element;
    who.initial_option = [...(who.options ?? []), ...(who.option_groups ?? []).flatMap((g: any) => g.options)].find(
      (o: any) => o.text.text.includes(SESSION),
    );
    const answer = await send(A, view);
    expect(answer?.response_action === "update", `the form was answered ${JSON.stringify(answer)}`);
    const made = await until("the card", () =>
      posts().find((x) => !x.params.thread_ts && String(x.params.text).includes(words)),
    );
    const k: Card = {
      id: made.params.metadata.event_payload.task_id,
      channel: made.answer.channel,
      ts: made.answer.ts,
      marker: words,
    };
    expect(k.channel === ch && cardText(k).includes(`${ch}-${ts}|a message>`), `the card reads ${short(cardText(k))}`);

    /** Do a task as the session, and give the button that asks for changes to what it ended with. */
    const end = async (id: string, result: string) => {
      const claimed = await a.call<"claim", { epoch: number }>("claim", { agent: SESSION, task_id: id });
      if (!claimed.ok) throw new Error(claimed.message);
      await a.call("complete", { agent: SESSION, task_id: id, epoch: claimed.epoch, result });
      const said = await until("the result", () => lines(k).find((x) => String(x.params.text).includes(result)));
      return buttons(said.params.blocks);
    };
    const url = `https://github.com/${PROJECT}/pull/7`,
      first = await end(k.id, `Faster now.\n\nPR: ${url}`);
    expect(
      first.map((x) => x.text.text).join() === "Open pull request,Ask for changes…" && first[0].url === url,
      `it shows ${first.map((x) => x.text.text)}`,
    );
    // Someone else sees the button and is told whose it is.
    const theirs = await opens("Ask for changes", () => click(B, first[1]));
    expect(!theirs.blocks.some((x: any) => x.type === "input"), "someone else could ask for changes");
    const sent = await fill(A, first[1], "Also the sign-up page.", "message");
    expect(sent === null, `the form was answered ${JSON.stringify(sent)}`);
    const offer = await until("the offer", async () => (await heard()).find((i) => i.body.changes === k.id));
    expect(offer.body.ask === "Also the sign-up page.", `the offer reads ${JSON.stringify(offer)}`);
    await until("the thread to say it", () => said(k).includes(`asks for changes to ${k.id}: Also the sign-up page.`));
    const next = (await task(k.id)).task;
    expect(next.state === "completed", `${k.id} is ${next.state}`);
    const id = (await a.call<"get_task", any>("get_task", { task_id: k.id })).thread.at(-1).id;
    await end(id, "That one too.");
    expect(said(k).includes("picked this up again."), "the thread does not say that the session went on");
  },
);

// From here the real host is not needed, and is stopped: the hub counts it as here for two minutes more, so
// work can still be offered to it and nothing will start.
await check(
  "The owner's own mention in a channel where their host is offered is offered to it at once: no question, no reading of Slack",
  async () => {
    ada.process.kill();
    await ada.process.exited;
    const ch = await channel([A, B]),
      before = slack.calls.length;
    const k = await mention(A, ch, "add a line to the README");
    await until("the card to say who it is offered to", () => cardText(k).includes(`offered to \`${HOST}\``));
    expect(shows(k).includes("waiting to be taken"), `the card says: ${shows(k)}`);
    expect(
      !slack.calls.slice(before).some((x) => x.method === "conversations.members" || x.method === "users.info"),
      "Slack was asked who is in the channel",
    );
    expect(!(await task(k.id)).events.some((e) => e.type === "gate_asked"), "the owner was asked about their own work");
    await cmd(A, ch, `cancel ${k.id}`);
  },
);

// A pool: a host that says it runs on shared keys, the pool's own list, and a budget. The pool's host here is
// played by this script through A's sign-in, so what it reports having used can be made up.
const poolCard = {
  projects: [PROJECT],
  harnesses: ["claude"],
  tasks: { limit: 1, running: 0, waiting: 0 },
  pool: true,
  confined: true,
  canConfine: true,
};
const present = () => a.call("declare", { agent: POOL_HOST, kind: "host", available: true, card: poolCard });
const offers = async (h: Hub) => {
  const r = await h.call<"inbox", { items: { id: number; kind: string; taskId: string }[] }>("inbox", {
    agent: POOL_HOST,
  });
  return r.ok ? r.items : [];
};
let poolChannel = "",
  pooled: Card | undefined;
await check(
  "A pool attached to a channel: someone on its list is given its host with no question asked; someone in the channel but not on the list is refused",
  async () => {
    await present();
    poolChannel = await channel([A, LISTED, UNLISTED], { offer: false });
    expect((await cmd(A, poolChannel, `pool create ${POOL}`)).includes("You run it"), "the pool was not made");
    expect(
      (await cmd(A, poolChannel, `pool ${POOL} host add ${POOL_HOST}`)).includes(`\`${POOL_HOST}\``),
      "the host was not added",
    );
    await cmd(A, poolChannel, `pool ${POOL} member add <@${LISTED}>`);
    expect(
      (await cmd(B, poolChannel, `pool attach ${POOL}`)).includes("Only the people who run"),
      "someone who does not run the pool attached it",
    );
    await cmd(A, poolChannel, `pool attach ${POOL}`);
    const before = slack.calls.length,
      k = await mention(LISTED, poolChannel, "add a line to the README");
    await until("the offer to show", () => said(k).includes(`Offered to \`${POOL_HOST}\` (pool \`${POOL}\`)`));
    expect(
      !slack.calls.slice(before).some((x) => x.method === "conversations.members"),
      "a pool's list should not depend on what Slack says of the channel",
    );
    expect(
      (await offers(a)).some((i) => i.kind === "offer" && i.taskId === k.id),
      "the pool's host was not offered it",
    );
    const k2 = await mention(UNLISTED, poolChannel, "add a line to the README");
    await until("the card to say declined", () => shows(k2).includes("declined"));
    const why = String((await task(k2.id)).task.result);
    expect(why.includes(`<@${UNLISTED}> is not on pool \`${POOL}\`'s list`), `the reason reads: ${short(why)}`);
    // Carried on below: k is still offered to the pool's host.
    pooled = k;
  },
);

await check(
  "A pool's budget: a report of use that passes it stops the run within the report, and the next ask is refused at the door",
  async () => {
    if (!pooled) throw new Error("the case before this one did not get far enough");
    await cmd(A, poolChannel, "price made-up-model 10 1 50");
    await cmd(A, poolChannel, `pool ${POOL} budget 1`);
    const claimed = await a.call<"claim", { epoch: number }>("claim", { agent: POOL_HOST, task_id: pooled.id });
    if (!claimed.ok) throw new Error(`the pool's host could not take it: ${claimed.message}`);
    const report = (output: number) =>
      a.call("post", {
        agent: POOL_HOST,
        task_id: pooled!.id,
        epoch: claimed.epoch,
        kind: "usage",
        text: JSON.stringify({
          run: claimed.epoch,
          counted: [
            {
              secret: "ANTHROPIC_API_KEY",
              host: "api.anthropic.com",
              model: "made-up-model",
              input: 0,
              cached: 0,
              written: 0,
              output,
              calls: 1,
            },
          ],
          reported: null,
        }),
      });
    await report(10_000); // $0.50 of $1
    await sleep(800);
    expect(
      !(await task(pooled.id)).events.some((e) => e.type === "stop_requested"),
      "stopped before the budget was reached",
    );
    await report(30_000); // $1.50
    await until("the stop to show", () => said(pooled!).includes(`Pool \`${POOL}\` has used its budget`));
    const renewed = await a.call("renew", { agent: POOL_HOST, task_id: pooled.id, epoch: claimed.epoch });
    expect(!renewed.ok && renewed.error === "stopped", `renew answered ${JSON.stringify(renewed).slice(0, 160)}`);
    await a.call("complete", {
      agent: POOL_HOST,
      task_id: pooled.id,
      epoch: claimed.epoch,
      state: "canceled",
      result: "Stopped: the pool is at its budget.",
    });
    await present();
    const k = await mention(LISTED, poolChannel, "add another line");
    await until("the card to say declined", () => shows(k).includes("declined"));
    const why = String((await task(k.id)).task.result);
    expect(why.includes(`Pool \`${POOL}\` has used its budget ($1.50 of $1.00`), `the reason reads: ${short(why)}`);
    expect(
      (await cmd(LISTED, poolChannel, "usage")).includes(`<@${LISTED}> on pool \`${POOL}\`: 1 task, $1.50`),
      "usage does not show it",
    );
  },
);

await check(
  "A second person is put in charge of the pool and changes it; a second pool on the same channel takes what the first cannot pay for; the first pool serves a second channel",
  async () => {
    if (!pooled) throw new Error("the pool cases before this one did not get far enough");
    expect(
      (await cmd(B, poolChannel, `pool ${POOL} budget none`)).includes("Only the people who run"),
      "someone who does not run the pool changed its budget",
    );
    expect(
      (await cmd(A, poolChannel, `pool ${POOL} admin add <@${B}>`)).includes(`Run by: <@${A}>, <@${B}>`),
      "B was not put in charge",
    );
    // B's own pool, with a host of B's, attached to the same channel.
    await b.call("declare", { agent: "ben-pool", kind: "host", available: true, card: poolCard });
    await cmd(B, poolChannel, "pool create benpool");
    expect(
      (await cmd(B, poolChannel, "pool benpool host add ben-pool")).includes("`ben-pool`"),
      "B's host was not added to B's pool",
    );
    expect(
      (await cmd(B, poolChannel, `pool ${POOL} host add ben-pool`)).includes("already in pool `benpool`"),
      "one host went into two pools",
    );
    await cmd(B, poolChannel, `pool benpool member add <@${LISTED}>`);
    await cmd(B, poolChannel, "pool attach benpool");
    await present();
    const k = await mention(LISTED, poolChannel, "add a third line"); // the first pool is still at its budget
    await until("the offer to show", () => said(k).includes("Offered to `ben-pool` (pool `benpool`)"));
    await cmd(B, poolChannel, `cancel ${k.id}`);
    // B, who now runs the first pool, lifts its budget and attaches it to another channel.
    expect(
      (await cmd(B, poolChannel, `pool ${POOL} budget none`)).includes("Budget, 30 days: none set"),
      "B could not change the pool they now run",
    );
    const other = await channel([A, LISTED], { offer: false });
    expect(
      (await cmd(B, other, `pool attach ${POOL}`)).includes("is attached here"),
      "B could not attach the pool they now run",
    );
    await present();
    const k2 = await mention(LISTED, other, "add a fourth line");
    await until("the offer to show", () => said(k2).includes(`Offered to \`${POOL_HOST}\` (pool \`${POOL}\`)`));
    expect(
      (await cmd(A, other, "here")).includes(`Pools: \`${POOL}\``) &&
        (await cmd(A, poolChannel, "here")).includes(`Pools: \`benpool\`, \`${POOL}\``),
      "`here` does not list the pools",
    );
    await cmd(A, other, `cancel ${k2.id}`);
  },
);

await finish();
