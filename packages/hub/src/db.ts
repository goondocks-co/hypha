// The hub's tables. A migration is never edited once released: add a new one.

const MIGRATIONS: string[] = [
  `
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    context_id TEXT NOT NULL,
    state TEXT NOT NULL,
    ask TEXT NOT NULL,
    created_by TEXT NOT NULL,
    assignee TEXT,
    holder TEXT,
    epoch INTEGER NOT NULL DEFAULT 0,
    lease_expires INTEGER,
    parent_id TEXT,
    depth INTEGER NOT NULL DEFAULT 0,
    project TEXT,
    question TEXT,
    result TEXT,
    stop_by INTEGER,
    reoffers INTEGER NOT NULL DEFAULT 0,
    traceparent TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX tasks_state ON tasks (state);
  CREATE INDEX tasks_context ON tasks (context_id);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    task_id TEXT,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    data TEXT NOT NULL,
    traceparent TEXT
  );
  CREATE INDEX events_task ON events (task_id, id);
  CREATE TABLE inbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL,
    kind TEXT NOT NULL,
    task_id TEXT,
    body TEXT NOT NULL,
    at INTEGER NOT NULL,
    acked INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX inbox_agent ON inbox (agent, acked, id);
  CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `,
  // People, what they have signed in, and the agents that act for them.
  `
  CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT, seen_at INTEGER NOT NULL);
  -- A token is kept only as its SHA-256. One bound to a task is good for that task alone and goes when it ends.
  CREATE TABLE tokens (
    hash TEXT PRIMARY KEY,
    person TEXT NOT NULL,
    label TEXT NOT NULL,
    task_id TEXT,
    agent TEXT,
    created_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE INDEX tokens_person ON tokens (person);
  CREATE INDEX tokens_task ON tokens (task_id);
  CREATE TABLE agents (
    name TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'session',
    card TEXT NOT NULL DEFAULT '{}',
    available INTEGER NOT NULL DEFAULT 0,
    seen_at INTEGER NOT NULL
  );
  CREATE INDEX agents_owner ON agents (owner);
  `,
  // Where each thread of work shows in Slack, and which Slack deliveries have been handled already.
  `
  CREATE TABLE slack_threads (context_id TEXT PRIMARY KEY, channel TEXT NOT NULL, thread_ts TEXT, opened_by TEXT);
  CREATE INDEX slack_threads_where ON slack_threads (channel, thread_ts);
  CREATE TABLE slack_seen (event_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  `,
  // Who has opened Hypha's Home tab, and whose Home no longer shows what is true.
  `
  CREATE TABLE slack_home (person TEXT PRIMARY KEY, stale INTEGER NOT NULL DEFAULT 1);
  `,
  // A sign-in made through a browser belongs to an OAuth grant, and goes when its grant does.
  `
  ALTER TABLE tokens ADD COLUMN browser INTEGER NOT NULL DEFAULT 0;
  `,
  // Sharing. Where a person opened a task, what is attached to a channel, pools, prices, and what was used.
  `
  -- channel: the Slack channel a person opened it in. pool: the pool whose host it runs on.
  -- gate: the host whose owner is being asked. approved: the host whose owner said yes. routed: the hub chose who.
  ALTER TABLE tasks ADD COLUMN channel TEXT;
  ALTER TABLE tasks ADD COLUMN pool TEXT;
  ALTER TABLE tasks ADD COLUMN gate TEXT;
  ALTER TABLE tasks ADD COLUMN approved TEXT;
  ALTER TABLE tasks ADD COLUMN routed INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX tasks_pool ON tasks (pool);
  CREATE INDEX tasks_channel ON tasks (channel);
  CREATE TABLE channel_projects (channel TEXT NOT NULL, project TEXT NOT NULL, added_by TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, project));
  -- A host its owner lets the people of a channel ask. guests, outside: also guests of the workspace, also people from outside it.
  CREATE TABLE channel_hosts (channel TEXT NOT NULL, host TEXT NOT NULL, added_by TEXT NOT NULL, at INTEGER NOT NULL, guests INTEGER NOT NULL DEFAULT 0, outside INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (channel, host));
  -- budget, share: dollars in 30 days, for the pool and for each person. NULL: no limit.
  CREATE TABLE pools (name TEXT PRIMARY KEY, added_by TEXT NOT NULL, at INTEGER NOT NULL, budget REAL, share REAL);
  -- Who may use a pool. runs = 1: also one of the people who run it.
  CREATE TABLE pool_people (pool TEXT NOT NULL, person TEXT NOT NULL, runs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pool, person));
  CREATE TABLE pool_hosts (host TEXT PRIMARY KEY, pool TEXT NOT NULL, added_by TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE channel_pools (channel TEXT NOT NULL, pool TEXT NOT NULL, added_by TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, pool));
  -- Dollars per million tokens. Writing to a cache is charged from the input price (usage.ts).
  CREATE TABLE prices (model TEXT PRIMARY KEY, input REAL NOT NULL, cached REAL NOT NULL, output REAL NOT NULL, added_by TEXT NOT NULL, at INTEGER NOT NULL);
  -- What one run of a task used, as totals: the latest report for a run replaces the one before.
  -- person: whose work it was. pool: the pool whose host ran it. The harness's own figure is kept on the run;
  -- usage_counted is what the host's proxy read from model replies that rode on a key it holds.
  CREATE TABLE usage_runs (
    task_id TEXT NOT NULL, run INTEGER NOT NULL, agent TEXT NOT NULL, person TEXT, pool TEXT, harness TEXT,
    input INTEGER NOT NULL DEFAULT 0, cached INTEGER NOT NULL DEFAULT 0, written INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cost_usd REAL, at INTEGER NOT NULL,
    PRIMARY KEY (task_id, run)
  );
  CREATE INDEX usage_runs_at ON usage_runs (at);
  CREATE TABLE usage_counted (
    task_id TEXT NOT NULL, run INTEGER NOT NULL, secret TEXT NOT NULL, host TEXT NOT NULL, model TEXT NOT NULL,
    input INTEGER NOT NULL, cached INTEGER NOT NULL, written INTEGER NOT NULL, output INTEGER NOT NULL, calls INTEGER NOT NULL,
    PRIMARY KEY (task_id, run, secret, host, model)
  );
  -- What Slack last said about who is in a channel and what kind of person someone is. Kept briefly.
  CREATE TABLE slack_channels (channel TEXT PRIMARY KEY, read_at INTEGER NOT NULL, whole INTEGER NOT NULL);
  CREATE TABLE slack_members (channel TEXT NOT NULL, person TEXT NOT NULL, PRIMARY KEY (channel, person));
  CREATE TABLE slack_users (person TEXT PRIMARY KEY, kind TEXT NOT NULL, read_at INTEGER NOT NULL);
  `,
  // A browser signed in to read the pipeline page. It reads and does nothing else; only the hash is kept.
  `
  CREATE TABLE web_sessions (hash TEXT PRIMARY KEY, person TEXT NOT NULL, expires INTEGER NOT NULL);
  `,
  // An agent that runs elsewhere and only when called (a cloud agent's routine): where to call, the key that
  // call carries, when it was last called, the newest inbox item it has been called about, and how the last
  // call went (an HTTP status; 0 when the address could not be reached).
  `
  ALTER TABLE agents ADD COLUMN wake_url TEXT;
  ALTER TABLE agents ADD COLUMN wake_key TEXT;
  ALTER TABLE agents ADD COLUMN woken_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN woken_item INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN wake_status INTEGER;
  `,
  // Calls in a row that the agent's address took and the agent did not come for.
  `
  ALTER TABLE agents ADD COLUMN wake_calls INTEGER NOT NULL DEFAULT 0;
  `,
  // A wake that is still owed keeps its due time even when a call fails temporarily.
  `ALTER TABLE agents ADD COLUMN wake_due INTEGER;`,
  // A lead's sign-in belongs to the run whose holder made it.
  `ALTER TABLE tokens ADD COLUMN lease_epoch INTEGER;`,
  // Slack can be answered once this delivery and the alarm that will work it are stored.
  `
  CREATE TABLE slack_inbox (
    id TEXT NOT NULL UNIQUE,
    input TEXT,
    at INTEGER NOT NULL,
    retry_at INTEGER NOT NULL
  );
  CREATE INDEX slack_inbox_due ON slack_inbox (retry_at) WHERE input IS NOT NULL;
  CREATE INDEX slack_inbox_done ON slack_inbox (at) WHERE input IS NULL;
  `,
  // Keep the old cursor as the point from which events are copied into each thread's queue.
  `
  CREATE TABLE slack_outbox (
    event_id INTEGER PRIMARY KEY,
    context_id TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0,
    failure_deadline INTEGER,
    rate_limited_at INTEGER
  );
  CREATE INDEX slack_outbox_thread ON slack_outbox (context_id, event_id);
  ALTER TABLE slack_threads ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE slack_home ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE slack_home ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE slack_home ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE slack_home ADD COLUMN failure_deadline INTEGER;
  ALTER TABLE slack_home ADD COLUMN rate_limited_at INTEGER;
  CREATE INDEX slack_home_due ON slack_home (retry_at) WHERE stale = 1;
  `,
  // A timed-out post may already be in Slack, even if the hub stopped before seeing a result.
  `
  CREATE TABLE slack_posts (id TEXT PRIMARY KEY, delivery TEXT NOT NULL, at INTEGER NOT NULL, ts TEXT, channel TEXT);
  CREATE TABLE slack_dms (person TEXT PRIMARY KEY, channel TEXT NOT NULL);
  `,
  // Usage can outlive the task that reported it. Preserve both its channel and the fact that it used a key.
  `
  ALTER TABLE usage_runs ADD COLUMN channel TEXT;
  UPDATE usage_runs SET channel = (SELECT channel FROM tasks WHERE tasks.id = usage_runs.task_id);
  CREATE TABLE usage_keyed_runs (task_id TEXT NOT NULL, run INTEGER NOT NULL, PRIMARY KEY (task_id, run));
  INSERT INTO usage_keyed_runs SELECT DISTINCT task_id, run FROM usage_counted;
  CREATE INDEX tasks_retention ON tasks (state, updated_at);
  CREATE INDEX tasks_parent ON tasks (parent_id);
  CREATE INDEX inbox_task ON inbox (task_id);
  CREATE INDEX slack_seen_at ON slack_seen (at);
  CREATE INDEX slack_posts_at ON slack_posts (at);
  CREATE INDEX web_sessions_expires ON web_sessions (expires);
  CREATE INDEX slack_channels_read ON slack_channels (read_at);
  CREATE INDEX slack_users_read ON slack_users (read_at);
  `,
  // Which session of its person's an agent's name is in use by, as that session's own hooks say it: the
  // session that says the id again is the one given the name again. Null for every agent no session's hook
  // named (a host, a lead, a name a model or an earlier plugin brought).
  `ALTER TABLE agents ADD COLUMN session TEXT;`,
  // Work in several tasks, led by one of them. starts_from: the tasks whose branches this one starts from.
  // waits_for: every task that must be completed before this one is offered, those of starts_from among them.
  // Both are JSON lists of task ids. waiting = 1 while it is held back for them: offered to nobody yet.
  `
  ALTER TABLE tasks ADD COLUMN starts_from TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE tasks ADD COLUMN waits_for TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE tasks ADD COLUMN waiting INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX tasks_waiting ON tasks (waiting) WHERE waiting = 1;
  `,
  // The harness session a task's holder says its lead works in: {harness, id, host, home?} as JSON.
  `ALTER TABLE tasks ADD COLUMN session TEXT;`,
  // A name may change hands. Keep conversation addresses distinct from names, even in an old hub's inbox.
  `
  ALTER TABLE agents ADD COLUMN working_on TEXT;
  ALTER TABLE agents ADD COLUMN said_at INTEGER;
  CREATE VIEW directory AS SELECT *, json_array(owner, session, CASE WHEN session IS NULL THEN name END) AS address FROM agents;
  CREATE TABLE conversations (id TEXT PRIMARY KEY, project TEXT, last_at INTEGER NOT NULL, closing INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX conversations_age ON conversations(last_at);
  CREATE TABLE participants (member INTEGER PRIMARY KEY, conversation TEXT NOT NULL, address TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL,
    UNIQUE(conversation, address));
  CREATE INDEX participating ON participants(address, conversation);
  ALTER TABLE events ADD COLUMN conversation TEXT;
  CREATE INDEX conversation_events ON events(conversation, id);
  ALTER TABLE inbox ADD COLUMN conversation TEXT;
  CREATE INDEX conversation_inbox ON inbox(conversation);
  CREATE TABLE peer_marks (id INTEGER PRIMARY KEY AUTOINCREMENT, reader TEXT NOT NULL, roster TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX peer_age ON peer_marks(at);
  CREATE INDEX peer_reader ON peer_marks(reader, id);
  `,
  // A quiet day takes a lead out of peer news without a new mark. Remember its return even if nobody polled.
  `ALTER TABLE agents ADD COLUMN returned_at INTEGER;`,
  // Party seats point to conversation members. The words and the speakers stay in the event log.
  `
  CREATE TABLE agreements (number INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL, members TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX by_conversation ON agreements(conversation, closed);
  CREATE INDEX agreement_events ON events(json_extract(data,'$.agreement'), id) WHERE type='agreement';
  `,
  // The directory can lose a session before its conversations go away.
  `
  ALTER TABLE participants ADD COLUMN last_seen INTEGER;
  ALTER TABLE participants ADD COLUMN last_project TEXT;
  ALTER TABLE participants ADD COLUMN ended INTEGER NOT NULL DEFAULT 0;
  `,
  // Find a page of agreements before reading the statements of those on it.
  `
  ALTER TABLE agreements ADD COLUMN status TEXT NOT NULL DEFAULT 'waiting';
  ALTER TABLE agreements ADD COLUMN since INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX open_agreements ON agreements(closed,conversation);
  `,
  // The address follows a session across changes of name. A card groups one person's requests.
  `
  ALTER TABLE tasks ADD COLUMN checkpoint TEXT;
  ALTER TABLE tasks ADD COLUMN handoff TEXT;
  CREATE TABLE handoffs (
    number INTEGER PRIMARY KEY AUTOINCREMENT, card TEXT, owner TEXT NOT NULL, address TEXT NOT NULL,
    name TEXT NOT NULL, project TEXT NOT NULL, work TEXT, asked INTEGER NOT NULL, prepared INTEGER, answer TEXT,
    revision INTEGER NOT NULL DEFAULT 0, task TEXT UNIQUE, agreements TEXT, moved INTEGER, finishing INTEGER, closed INTEGER, notice TEXT
  );
  CREATE UNIQUE INDEX outstanding ON handoffs(address) WHERE closed IS NULL;
  CREATE INDEX by_card ON handoffs(card);
  CREATE TABLE handoff_news (id INTEGER PRIMARY KEY AUTOINCREMENT, address TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX news_for ON handoff_news(address,id);
  `,
  // The host a person picked when they asked. It is only what the card offers first: Move still decides.
  `ALTER TABLE handoffs ADD COLUMN host TEXT;
  -- What people typed was kept as Slack encodes it. It is kept as typed now, and encoded where Slack shows it.
  -- Work that was moved has its words from an agent, which were never encoded. An offer holds a copy of the words.
  UPDATE inbox SET body = json_set(body, '$.ask',
    replace(replace(replace(json_extract(body, '$.ask'), '&lt;', '<'), '&gt;', '>'), '&amp;', '&'))
    WHERE kind = 'offer' AND json_extract(body, '$.ask') IS NOT NULL
    AND task_id IN (SELECT id FROM tasks WHERE created_by LIKE 'person:%' AND checkpoint IS NULL);
  UPDATE tasks SET ask = replace(replace(replace(ask, '&lt;', '<'), '&gt;', '>'), '&amp;', '&')
    WHERE created_by LIKE 'person:%' AND checkpoint IS NULL;`,
  // follows: the finished tasks of the work a person asked to change, the latest first: ids as JSON.
  // claimed_by: the address of whoever took it last. A session's name can be another session's by the time it is asked again.
  // source: the message in Slack that work was started from: its channel and the time that names it there.
  `
  ALTER TABLE tasks ADD COLUMN follows TEXT;
  ALTER TABLE tasks ADD COLUMN claimed_by TEXT;
  CREATE INDEX tasks_following ON tasks (context_id) WHERE follows IS NOT NULL;
  ALTER TABLE slack_threads ADD COLUMN source TEXT;
  `,
  `ALTER TABLE slack_home ADD COLUMN routines TEXT;
   ALTER TABLE slack_home ADD COLUMN routine_page INTEGER NOT NULL DEFAULT 0;`,
  // No command or other tool input. The Slack delivery receipt outlives the wait, for retries.
  `CREATE TABLE permissions (
    id TEXT PRIMARY KEY, person TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL,
    buttons INTEGER NOT NULL, choice TEXT, outcome TEXT, due INTEGER NOT NULL
  );
  CREATE INDEX permission_due ON permissions(due);`,
  // What Hypha's own agent keeps in mind, as Home shows it, and how far the hub has told it what ended (own.ts).
  `ALTER TABLE slack_home ADD COLUMN notes TEXT;
   ALTER TABLE slack_home ADD COLUMN note_page INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE slack_home ADD COLUMN told_event INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE slack_home ADD COLUMN told_at INTEGER NOT NULL DEFAULT 0;`,
  // What a person said of a bot of theirs (bots.ts), and the last test it was sent. added_at: 0 when it was there before.
  `CREATE TABLE bots (
    name TEXT PRIMARY KEY, maker TEXT, projects TEXT, every INTEGER, added_at INTEGER NOT NULL DEFAULT 0, test TEXT
  );
  ALTER TABLE slack_home ADD COLUMN bot_page INTEGER NOT NULL DEFAULT 0;`,
  // What the upkeep of that memory changed lately, as Home shows it (upkeep.ts).
  `ALTER TABLE slack_home ADD COLUMN changes TEXT;`,
  // The clock that agent goes by, for the pages of the hub (mine.ts).
  `ALTER TABLE slack_home ADD COLUMN zone TEXT;`,
  // Asked on every call: when a task is next due, whom to call, and what ended. Without these each went through all there ever was.
  `CREATE INDEX tasks_stopping ON tasks (stop_by) WHERE stop_by IS NOT NULL;
  CREATE INDEX tasks_held ON tasks (lease_expires) WHERE holder IS NOT NULL;
  CREATE INDEX agents_called ON agents (name) WHERE wake_url IS NOT NULL;
  CREATE INDEX events_ended ON events (id) WHERE type IN ('completed', 'failed', 'canceled', 'rejected');`,
  // The tasks that are not over, in the words of OPEN_SQL (tasks.ts): of all that are kept, they are few.
  // And a person's agents as their Home last showed them, to know when it no longer does.
  `CREATE INDEX tasks_open ON tasks (updated_at) WHERE state NOT IN ('completed', 'failed', 'canceled', 'rejected');
   ALTER TABLE slack_home ADD COLUMN roster TEXT;`,
  // A session that waits for its person (waiting.ts). due: when to write to them about it, or to close what was written.
  // over: how it ended, for that message.
  `CREATE TABLE waits (
    id TEXT PRIMARY KEY, person TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL,
    words TEXT NOT NULL, at INTEGER NOT NULL, due INTEGER, over TEXT
  );
  CREATE INDEX waits_due ON waits(due);
  CREATE INDEX waits_person ON waits(person);`,
  // What it asks, each with its choices and what was given so far (JSON). said: the person's own words that ended it.
  // guessed: it did not say that it waits, its turn ended with a question. hook: a harness's own question, which takes its
  // answer through the hook that brought it (permissions.ts) and not as a message.
  `ALTER TABLE waits ADD COLUMN asks TEXT;
   ALTER TABLE waits ADD COLUMN said TEXT;
   ALTER TABLE waits ADD COLUMN guessed INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE waits ADD COLUMN hook TEXT;`,
  // A task's name that no other hub has and nobody can guess (tasks.named).
  `ALTER TABLE tasks ADD COLUMN uid TEXT;`,
];

export type Row = Record<string, SqlStorageValue>;

export function migrate(storage: DurableObjectStorage): void {
  const sql = storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, at INTEGER NOT NULL)");
  const done = Number(sql.exec("SELECT COALESCE(MAX(version), 0) AS v FROM _migrations").one().v);
  for (let v = done; v < MIGRATIONS.length; v++) {
    storage.transactionSync(() => {
      sql.exec(MIGRATIONS[v]!);
      sql.exec("INSERT INTO _migrations (version, at) VALUES (?, ?)", v + 1, Date.now());
    });
  }
}

/** What every module is given: the tables, the time, and a way to record what happened. */
export interface Ctx {
  sql: SqlStorage;
  now: () => number;
  /** Told when something changed that a waiting call may be waiting for: `agent:<name>` or `task:<id>`. */
  notify?: (key: string) => void;
  /** The model of Hypha's own agent (own.ts), where this hub can run one. */
  own?: string;
}

export const rows = (c: Ctx, q: string, ...args: SqlStorageValue[]): Row[] => c.sql.exec(q, ...args).toArray() as Row[];
export const first = (c: Ctx, q: string, ...args: SqlStorageValue[]): Row | undefined => rows(c, q, ...args)[0];
