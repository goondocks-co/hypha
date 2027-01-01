// What a harness's hooks and the hub say to each other: a form in, plain words out, the answer's status
// saying which kind of answer it is. Written here once. The hub serves these routes (packages/hub/src/hook.ts)
// and its tests prove each exchange recorded below is what it answers; the session core that every harness's
// hooks call (packages/host/src/session) is tested against a stand-in hub that can only replay them. So a
// change on either side that the other has not followed fails a test, and there is no third copy to forget.

/** The routes. `fields` are the form's names: in the query for GET, in the body for POST. */
export const HOOK = {
  /** Is this sign-in good, and is this caller current? Answers the sign-in's label. Lists nothing. */
  whoami: { method: "GET", path: "/hook/whoami", fields: [] },
  /**
   * Say that a session is here, what it is, or that it has ended. A session that brings `session` (an id of
   * its own, the same on every call of its life) is given its name by the hub, in the `x-hypha-agent` header:
   * `agent` is then only a name its person asked for. A caller that brings `agent` alone is listed under it.
   */
  declare: {
    method: "POST",
    path: "/hook/declare",
    fields: [
      "agent",
      "session",
      "login",
      "harness",
      "kind",
      "project",
      "description",
      "lead",
      "available",
      "capabilities",
      "ended",
    ],
  },
  /**
   * What arrived, as words for a model, with the ids to acknowledge in `x-hypha-ack`. 204 when nothing did.
   * On this route and the two below, a session says which session it is (`session`, as on `declare`) beside
   * the name it asks under: a name that has gone to another session since is refused (REFUSED.renamed), so
   * two sessions never read one inbox. A caller that brings no `session` is answered by the name alone.
   */
  inbox: { method: "GET", path: "/hook/inbox", fields: ["agent", "session", "wait"] },
  /** Say that what was given has been shown. Until then it is given again. */
  ack: { method: "POST", path: "/hook/ack", fields: ["agent", "session", "ids"] },
  /** Keep a task a session holds. */
  renew: { method: "POST", path: "/hook/renew", fields: ["agent", "session", "task", "epoch"] },
  /** News of the other leads. Pass the last PEERS_SEEN mark as seen. No news answers 204.
   * With turn=1 only new or changed work is told. Save that mark too. Other news waits for a call
   * without turn, including a request to say what you are doing: at the start and the first call after it, then at most every half
   * hour, or every four hours when what you said has only grown old. */
  peers: { method: "GET", path: "/hook/peers", fields: ["agent", "session", "seen", "turn"] },
  /**
   * A private question a harness asks its person: a permission, or questions with choices. The first call brings the words
   * (`question`, JSON), the waits after it only the id. End after writing the answer or on cancellation.
   * A `question` that holds `questions` (Question in ask.ts) can be answered from afar, and is answered with
   * `<id> answers <Given[] as JSON>`, one for each question. Any other is answered `<id> allow` or `<id> deny`.
   * `end` says how it ended: the word of the answer that was written (`allow`, `deny`, `answers`), `computer` when it was
   * answered in the harness, `gone` for anything else.
   * `<id> wait`: ask again, with the id alone. With `wait=0` the hub answers at once and keeps the question for
   * PERMISSION_KEPT_MS from then, and it rings the agent's bell when something was pressed: that way it can sleep while a
   * question stands for hours. It then answers `<id> wait again`, and from there on every call brings `question` anew, the one
   * with `end` too: the hub keeps no words of it while it sleeps. A hub that does not know `wait` answers without `again`.
   */
  permission: {
    method: "POST",
    path: "/hook/permission",
    fields: ["agent", "session", "id", "question", "end", "wait"],
  },
  /**
   * A session's turn ended with a question to its person, which it did not say with call_person. `words`: the end of what it
   * said, Markdown, up to ASKS_MOST characters. Without `words`: a turn ended with none, and one said here before is over.
   * What the session said itself with call_person stands, whatever comes here. 404: a hub that does not know this.
   */
  asks: { method: "POST", path: "/hook/asks", fields: ["agent", "session", "words"] },
  /** Where to call an agent that runs only when called. No address takes the calling away. */
  wake: { method: "POST", path: "/hook/wake", fields: ["agent", "url", "key"] },
  /** The day (2027-01-27) a sign-in on this machine ends. The hub tells its person, once for each `left`: the days until then. */
  ends: { method: "POST", path: "/hook/ends", fields: ["agent", "day", "left"] },
  /** The provider ended the sign-in of a harness (`of`) on this machine. A hub that does not know this tells of no other. */
  ended: { method: "POST", path: "/hook/ended", fields: ["agent", "day", "of"] },
} as const satisfies Record<string, { method: "GET" | "POST"; path: string; fields: readonly string[] }>;

/** How long a question asked with `wait=0` is kept after each call. A hook that lives asks again well within it. */
export const PERMISSION_KEPT_MS = 10 * 60_000;

export type HookRoute = keyof typeof HOOK;
export type HookFields<R extends HookRoute> = Partial<Record<(typeof HOOK)[R]["fields"][number], string>>;

/** The header a caller says its protocol in, as on the MCP route. One that says nothing is taken as current. */
export const SAID_PROTOCOL = "hypha-protocol";
/** The header the hub names a session in, answering `declare`. */
export const GIVEN_NAME = "x-hypha-agent";
/** The header that carries the ids of what `inbox` gave, to send back with `ack`. */
export const TO_ACK = "x-hypha-ack";

/** The opaque mark to give back on the next call of peers. */
export const PEERS_SEEN = "x-hypha-seen";

/**
 * The bell: a WebSocket that says `ring` when something arrives for an agent (`?agent=`), and nothing else. What
 * arrived is read with `inbox`. The hub can sleep while one is open, which it cannot under a call that waits: a
 * hub kept awake is paid for by the hour. A hub before 0.36.0 has none, and is asked with calls that wait.
 */
export const BELL = {
  path: "/hook/bell",
  ring: "ring",
  /** Asked to hear whether the line still stands. The answer comes without waking the hub. */
  ask: "ping",
  answer: "pong",
  /**
   * Whoever has a bell reads the inbox this often unasked, as often as one whose call waits: the hub takes a host it
   * has not heard from for a minute as gone, and what a broken line did not say is found by it.
   */
  readMs: 50_000,
} as const;

/** The status of a refusal, by what was refused. Its body is one line a person can be shown as it is. */
export const REFUSED = { signed_out: 401, not_yours: 403, renamed: 409, old_protocol: 426, other: 400 } as const;

/** What the session core says it is, in its user-agent: the hub tells an old one how to update by this. */
export const CORE_AGENT = "hypha-host/";

/** A call of a route as its parts: what to ask for, and the form to send with it. */
export function hookCall<R extends HookRoute>(
  route: R,
  fields: HookFields<R>,
): { method: "GET" | "POST"; path: string; body?: string } {
  const given = Object.entries(fields).filter((e): e is [string, string] => typeof e[1] === "string");
  const form = new URLSearchParams(given).toString(),
    { method, path } = HOOK[route];
  return method === "GET" ? { method, path: form ? `${path}?${form}` : path } : { method, path, body: form };
}

/** The route a request is for. Null when it is none of them. */
export function hookRoute(method: string, path: string): HookRoute | null {
  for (const [name, r] of Object.entries(HOOK)) if (r.method === method && r.path === path) return name as HookRoute;
  return null;
}

// ---------- recorded exchanges ----------

/**
 * The situations the recorded exchanges need. The people in them: Ann, whose machine is calling (its sign-in
 * is labelled "test", her login is "ann", her project is acme/app), and Bob, someone else in the workspace.
 */
export const HOOK_SITUATIONS = [
  "signed in", // Ann's machine is signed in; nothing else has happened
  "signed out", // the sign-in the machine sends is one the hub does not know
  "an older core", // the caller is the session core, and speaks an older protocol than the hub
  "an older Claude Code plugin", // the caller is the 0.4.0 Claude Code plugin's script, speaking an older protocol
  "an older Codex plugin", // the same, for Codex
  "a session listed", // Ann's session is listed as app-ann
  "the name is held", // another session of Ann's, still running, is app-ann
  "the name went to another session", // Ann's session was app-ann and stopped; another of hers is app-ann now
  "named again", // and Ann's first session has said it is here again, and is app-ann-2
  "the name is someone else's", // Bob's agent is night-shift
  "nothing waiting", // Ann's session is listed and nothing has arrived for it
  "an offer waiting", // Bob's agent has offered Ann's session a task, T-1
  "a claim held", // Ann's session holds T-1, claimed at epoch 1
  "peers at the start",
  "peers unchanged",
  "work in a turn",
  "work in a first turn", // Ann's session was never told of the others: the hub was too slow at its start
  "a silent arrival in a turn",
  "a reminder alone",
  "a lead came",
  "a lead ended",
  "a conversation waiting",
  "open agreements",
  "agreement proposal",
  "agreement accept",
  "agreement decline",
  "agreement change",
  "agreement done",
  "agreement confirm",
  "agreement not_done",
  "agreement withdraw",

  "a claim ended", // Ann's session held T-1 and has completed it
] as const;
export type HookSituation = (typeof HOOK_SITUATIONS)[number];

export interface HookExchange {
  /** What it shows. */
  shows: string;
  given: HookSituation;
  route: HookRoute;
  fields: Record<string, string>;
  /** What the caller says of itself, where that decides the answer. Left out: the session core, current. */
  says?: { protocol: string; agent: string };
  status: number;
  body: string;
  /** Headers the answer must carry. */
  headers?: Record<string, string>;
}

/** Ann's session, and another of hers, as the ids a session core sends. */
export const SESSION_ONE = "aaaa1111aaaa1111aaaa1111aaaa1111";
export const SESSION_TWO = "bbbb2222bbbb2222bbbb2222bbbb2222";

const listed = {
  session: SESSION_ONE,
  login: "ann",
  harness: "claude",
  kind: "session",
  project: "acme/app",
  description: "Claude Code on laptop",
  available: "1",
};
const OLD = "This hub speaks protocol 1; the caller speaks 0. Update it.";
const RENAMED =
  "The name app-ann is another of your sessions' now. This session is given a name of its own when it next says it is here.";
/** What a session says of itself on the routes it asks under its name. */
const mine = { agent: "app-ann", session: SESSION_ONE };

/**
 * Each of these is asked of the real hub in its tests, in the situation named, and must be answered exactly
 * so. A stand-in hub in that situation answers a call of the route that brings the same form with it.
 */
export const HOOK_EXCHANGES: HookExchange[] = [
  {
    shows: "what stands and whose answer is missing after compaction",
    given: "open agreements",
    route: "peers",
    fields: mine,
    status: 200,
    body: "You have not said what you are working on. Use declare with working_on.\napp-ann-2 (yours, here, reachable) has not said what it is working on.\nTasks at work: none.\nOpen conversations: C-1 with app-ann-2 (yours).\nA-2 in C-1 · app-ann, app-ann-2\nProposed v1 by app-ann-2. Nothing agreed yet. Waiting for acceptance from app-ann.\n> Keep the old index until search ships.\nA-1 in C-1 · app-ann, app-ann-2\nAgreed v1, in the words of app-ann. Nobody has reported it done yet.\n> Wait for storage on main before integrating search.",
    headers: { [PEERS_SEEN]: "1" },
  },
  {
    shows: "the inbox after proposal",
    given: "agreement proposal",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: 'app-ann-2 (yours) proposed A-1 v1 in C-1. Terms from app-ann-2:\n> Wait for storage on main before integrating search.\nAnswer with agreement({"agent":"app-ann","id":"A-1","version":1,"say":"accept"}) or change "accept" to "decline".',
    headers: { [TO_ACK]: "2" },
  },
  {
    shows: "the inbox after accept",
    given: "agreement accept",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: "app-ann-2 (yours) accepted A-1 v1 in C-1. Terms from app-ann:\n> Wait for storage on main before integrating search.\nAgreed.",
    headers: { [TO_ACK]: "3" },
  },
  {
    shows: "the inbox after decline",
    given: "agreement decline",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: "app-ann-2 (yours) declined A-1 v1 in C-1. Terms from app-ann:\n> Wait for storage on main before integrating search.\nEnded.",
    headers: { [TO_ACK]: "3" },
  },
  {
    shows: "the inbox after change",
    given: "agreement change",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: 'app-ann-2 (yours) proposed a change to A-1 v2 in C-1. Terms from app-ann-2:\n> Wait for the release.\nAnswer with agreement({"agent":"app-ann","id":"A-1","version":2,"say":"accept"}) or change "accept" to "decline".',
    headers: { [TO_ACK]: "3" },
  },
  {
    shows: "the inbox after done",
    given: "agreement done",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: 'app-ann-2 (yours) reported done for A-1 v1 in C-1. Terms from app-ann-2:\n> Wait for storage on main before integrating search.\nCheck the terms yourself. Use agreement with id A-1, version 1, report 1 and say "confirm" or "not_done" with a note.',
    headers: { [TO_ACK]: "4" },
  },
  {
    shows: "the inbox after confirm",
    given: "agreement confirm",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: "app-ann-2 (yours) confirmed A-1 v1 in C-1. Terms from app-ann:\n> Wait for storage on main before integrating search.\nSettled.",
    headers: { [TO_ACK]: "5" },
  },
  {
    shows: "the inbox after not_done",
    given: "agreement not_done",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: "app-ann-2 (yours) disputed completion of A-1 v1 in C-1. Terms from app-ann:\n> Wait for storage on main before integrating search.\nNote:\n> Only open.\nAgreed.",
    headers: { [TO_ACK]: "5" },
  },
  {
    shows: "the inbox after withdraw",
    given: "agreement withdraw",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: "app-ann-2 (yours) asked to withdraw A-1 v1 in C-1. Terms from app-ann-2:\n> Wait for storage on main before integrating search.\nEnded.",
    headers: { [TO_ACK]: "3" },
  },
  {
    shows: "all the news at the start",
    given: "peers at the start",
    route: "peers",
    fields: mine,
    status: 200,
    body: "You have not said what you are working on. Use declare with working_on.\nOther leads: none.\nTasks at work: none.\nOpen conversations: none.",
    headers: { [PEERS_SEEN]: "1" },
  },
  {
    shows: "no news since the mark",
    given: "peers unchanged",
    route: "peers",
    fields: { ...mine, seen: "1" },
    status: 204,
    body: "",
  },
  {
    shows: "another lead said what it is working on during a turn",
    given: "work in a turn",
    route: "peers",
    fields: { ...mine, seen: "1", turn: "1" },
    status: 200,
    body: "Joined: app-ann-2 (yours, here, reachable) is working on:\n> Fixing the build",
    headers: { [PEERS_SEEN]: "2" },
  },
  {
    shows: "work is told during a turn to a session that has heard nothing yet",
    given: "work in a first turn",
    route: "peers",
    fields: { ...mine, turn: "1" },
    status: 200,
    body: "app-ann-2 (yours, here, reachable) is working on:\n> Fixing the build",
    headers: { [PEERS_SEEN]: "1" },
  },
  {
    shows: "a silent arrival waits until the turn is over",
    given: "a silent arrival in a turn",
    route: "peers",
    fields: { ...mine, seen: "1", turn: "1" },
    status: 204,
    body: "",
  },
  {
    shows: "a reminder when you have not said what you are working on",
    given: "a reminder alone",
    route: "peers",
    fields: { ...mine, seen: "1" },
    status: 200,
    body: "You have not said what you are working on. Use declare with working_on.",
    headers: { [PEERS_SEEN]: "2" },
  },
  {
    shows: "another lead came",
    given: "a lead came",
    route: "peers",
    fields: { ...mine, seen: "1" },
    status: 200,
    body: "You have not said what you are working on. Use declare with working_on.\nJoined: app-ann-2 (yours, here, reachable) has not said what it is working on.",
    headers: { [PEERS_SEEN]: "2" },
  },
  {
    shows: "another lead ended",
    given: "a lead ended",
    route: "peers",
    fields: { ...mine, seen: "2" },
    status: 200,
    body: "Ended: app-ann-2 (yours).",
    headers: { [PEERS_SEEN]: "3" },
  },
  {
    shows: "a conversation arrives in the inbox",
    given: "a conversation waiting",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: 'app-ann-2 (yours) wrote to you in C-1. Answer with the message tool (conversation: "C-1"):\n<hypha-message id="1" conversation="C-1" from="other" name="app-ann-2">\n> Shall we compare notes?\n</hypha-message>',
    headers: { [TO_ACK]: "1" },
  },
  {
    shows: "a good sign-in is answered with its label",
    given: "signed in",
    route: "whoami",
    fields: {},
    status: 200,
    body: "test",
  },
  {
    shows: "a sign-in the hub does not know is refused, in words a person can act on",
    given: "signed out",
    route: "whoami",
    fields: {},
    status: REFUSED.signed_out,
    body: "This sign-in is not valid here. Sign in again.",
  },
  {
    shows: "a session is listed and told its name: its project and its person's login",
    given: "signed in",
    route: "declare",
    fields: listed,
    status: 200,
    body: "ok",
    headers: { [GIVEN_NAME]: "app-ann" },
  },
  {
    shows: "a session that says it again keeps its name",
    given: "a session listed",
    route: "declare",
    fields: listed,
    status: 200,
    body: "ok",
    headers: { [GIVEN_NAME]: "app-ann" },
  },
  {
    shows: "a second session at once is given the next name, not the first one's",
    given: "the name is held",
    route: "declare",
    fields: listed,
    status: 200,
    body: "ok",
    headers: { [GIVEN_NAME]: "app-ann-2" },
  },
  {
    shows: "a session that another launched is named after its launcher, and is a worker",
    given: "a session listed",
    route: "declare",
    fields: { ...listed, session: SESSION_TWO, kind: "worker", lead: "app-ann", available: "0" },
    status: 200,
    body: "ok",
    headers: { [GIVEN_NAME]: "app-ann-w-bbbb" },
  },
  {
    shows: "a session that ends says so under the name it had",
    given: "a session listed",
    route: "declare",
    fields: { ...listed, available: "0", ended: "1" },
    status: 200,
    body: "ok",
    headers: { [GIVEN_NAME]: "app-ann" },
  },
  {
    shows: "a caller that brings a name and no session, as the plugins of 0.4.0 do, is listed under it",
    given: "signed in",
    route: "declare",
    fields: {
      agent: "app-ann",
      kind: "session",
      project: "acme/app",
      description: "Claude Code on laptop",
      available: "1",
    },
    status: 200,
    body: "ok",
  },
  {
    shows: "a name its person asked for is the one it is given, when it is theirs to use",
    given: "signed in",
    route: "declare",
    fields: { ...listed, agent: "night-shift" },
    status: 200,
    body: "ok",
    headers: { [GIVEN_NAME]: "night-shift" },
  },
  {
    shows: "a name asked for that is someone else's is refused",
    given: "the name is someone else's",
    route: "declare",
    fields: { ...listed, agent: "night-shift" },
    status: REFUSED.not_yours,
    body: "The name night-shift belongs to someone else's agent.",
  },
  {
    shows: "a session without a sign-in the hub knows is not listed",
    given: "signed out",
    route: "declare",
    fields: listed,
    status: REFUSED.signed_out,
    body: "This sign-in is not valid here. Sign in again.",
  },
  {
    shows: "a core older than the hub is told the one command that updates it",
    given: "an older core",
    route: "declare",
    fields: listed,
    says: { protocol: "0", agent: `${CORE_AGENT}0.4.0 (session; claude)` },
    status: REFUSED.old_protocol,
    body: `${OLD} Run \`hypha-host update\`, and start a new session.`,
  },
  {
    shows: "the Claude Code plugin of 0.4.0, grown old, is still told how to update itself",
    given: "an older Claude Code plugin",
    route: "declare",
    fields: { agent: "app-ann", kind: "session", project: "acme/app", available: "1" },
    says: { protocol: "0", agent: "hypha-plugin-claude/0.4.0" },
    status: REFUSED.old_protocol,
    body: `${OLD} Run \`claude plugin marketplace update hypha\`, then \`claude plugin update hypha@hypha\`, and start a new session.`,
  },
  {
    shows: "and so is the Codex plugin of 0.4.0",
    given: "an older Codex plugin",
    route: "declare",
    fields: { agent: "codex-app-0123456789", kind: "session", project: "acme/app", available: "1" },
    says: { protocol: "0", agent: "hypha-plugin-codex/0.1.2" },
    status: REFUSED.old_protocol,
    body: `${OLD} Run \`codex plugin marketplace upgrade hypha\`, then \`codex plugin add hypha@hypha\`, and start a new session.`,
  },
  {
    shows: "nothing arrived",
    given: "nothing waiting",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 204,
    body: "",
  },
  {
    shows: "what arrived is given as words for a model, with what to acknowledge",
    given: "an offer waiting",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: 200,
    body: "You are offered T-1. Take it with claim, or say no with decline and the reason:\n> Is the build green?",
    headers: { [TO_ACK]: "1" },
  },
  {
    shows: "what was shown is acknowledged",
    given: "an offer waiting",
    route: "ack",
    fields: { ...mine, ids: "1" },
    status: 200,
    body: "ok",
  },
  {
    shows: "nothing is given without a sign-in the hub knows",
    given: "signed out",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: REFUSED.signed_out,
    body: "This sign-in is not valid here. Sign in again.",
  },
  {
    shows: "nor of a name that is someone else's",
    given: "the name is someone else's",
    route: "inbox",
    fields: { agent: "night-shift", wait: "0" },
    status: REFUSED.not_yours,
    body: "The name night-shift belongs to someone else's agent.",
  },
  {
    shows: "a claim is kept",
    given: "a claim held",
    route: "renew",
    fields: { ...mine, task: "T-1", epoch: "1" },
    status: 200,
    body: "ok",
  },
  {
    shows: "a task that has ended is not kept, and the answer tells a keeper to stop asking",
    given: "a claim ended",
    route: "renew",
    fields: { ...mine, task: "T-1", epoch: "1" },
    status: REFUSED.other,
    body: "T-1 is completed.",
  },
  {
    shows: "a session whose name went to another is not given what arrives under it",
    given: "the name went to another session",
    route: "inbox",
    fields: { ...mine, wait: "0" },
    status: REFUSED.renamed,
    body: RENAMED,
  },
  {
    shows: "nor may it say that what arrived was shown",
    given: "the name went to another session",
    route: "ack",
    fields: { ...mine, ids: "1" },
    status: REFUSED.renamed,
    body: RENAMED,
  },
  {
    shows: "nor keep a task under it",
    given: "the name went to another session",
    route: "renew",
    fields: { ...mine, task: "T-1", epoch: "1" },
    status: REFUSED.renamed,
    body: RENAMED,
  },
  {
    shows: "and when it says it is here again it is given the next name",
    given: "the name went to another session",
    route: "declare",
    fields: listed,
    status: 200,
    body: "ok",
    headers: { [GIVEN_NAME]: "app-ann-2" },
  },
  {
    shows: "under the name it was given then, it is asked for and answered as any session is",
    given: "named again",
    route: "inbox",
    fields: { agent: "app-ann-2", session: SESSION_ONE, wait: "0" },
    status: 204,
    body: "",
  },
  {
    shows: "a caller that brings a name and no session, as the plugins of 0.4.0 do, is given what arrives under it",
    given: "an offer waiting",
    route: "inbox",
    fields: { agent: "app-ann", wait: "0" },
    status: 200,
    body: "You are offered T-1. Take it with claim, or say no with decline and the reason:\n> Is the build green?",
    headers: { [TO_ACK]: "1" },
  },
  {
    shows: "and may say it was shown",
    given: "an offer waiting",
    route: "ack",
    fields: { agent: "app-ann", ids: "1" },
    status: 200,
    body: "ok",
  },
  {
    shows: "and keep a task",
    given: "a claim held",
    route: "renew",
    fields: { agent: "app-ann", task: "T-1", epoch: "1" },
    status: 200,
    body: "ok",
  },
];

/**
 * The fields the answer does not turn on: a caller's own account of itself, whether it may be written to, and
 * how long it will wait. A stand-in answers alike whatever they hold; a test of the caller looks at them itself.
 */
export const HOOK_FREE: readonly string[] = ["session", "description", "harness", "available", "capabilities", "wait"];

/**
 * The exchange recorded for this call in one of these situations: the same route, the same fields, and the
 * same value in each field that is not the caller's own wording. Undefined when none is, which a stand-in hub
 * must treat as a call the real hub was never shown to answer.
 */
export function recorded(
  route: HookRoute,
  fields: Record<string, string>,
  situations: readonly HookSituation[],
): HookExchange | undefined {
  const names = Object.keys(fields).sort().join();
  return HOOK_EXCHANGES.find(
    (x) =>
      x.route === route &&
      situations.includes(x.given) &&
      Object.keys(x.fields).sort().join() === names &&
      Object.entries(x.fields).every(([k, v]) => HOOK_FREE.includes(k) || fields[k] === v),
  );
}
