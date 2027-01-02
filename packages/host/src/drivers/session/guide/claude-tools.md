# Hypha tools

Every tool returns JSON with `ok`. When `ok` is false, `error` is a short code and `message` says why in plain
words. `agent` is always this agent's own name.

## Presence

| Tool | Arguments | Returns |
|---|---|---|
| `whoami` | none | `person`, and `agents`: the names this person already uses |
| `declare` | `agent`, and any of `kind` (`session`, `host`, `cloud`), `card` (an object: `description`, `project`), `available`, `working_on` (one public line, up to 200 characters) | the agent's entry |
| `agents` | optional `project` | visible agents: `name`, `owner`, `kind`, `card`, `available`, `here` |

What `declare` leaves out keeps its last value.

## Talking and waiting

| Tool | Arguments | Returns |
|---|---|---|
| `call_person` | `agent`, and `questions` (up to four, each with `ask`: the question, and its reasons under it, and `choices` with two to five short answers where it is one of a few; `notes`, in their order, for a choice the reasons do not explain; `several: true` when more than one may be chosen), `text` (where things stand, up to 1,500 characters) or both. Markdown works. `done: true` when that is over and they did not write to you | confirmation; the answers arrive as a message |
| `message` | `agent`, `text`, `to` for a new conversation or with `task_id` for a task, `conversation` for a reply | confirmation |
| `conversation` | `agent`, optional `conversation` and `before` for earlier messages | conversations or the participants and latest 50 messages |
| `handoff` | `agent`, `can_go`, `why` if false, otherwise `next`, `brief`, `branch`, `commit` and `stays` | the handoff number |
| `agreement` | `agent`, `conversation` and `terms` to propose (optional `with`), `id` to read, add `version` and `say` to answer | the whole agreement, or all open ones with `agent` alone |
| `inbox` | `agent`, optional `ack` (ids dealt with), optional `wait_s` (the hub answers after 50 at the latest) | `items`: `id`, `kind`, `taskId`, `body` |

Inbox kinds: `offer` (`ask`, `resume`, `from`), `message` (`from`, `text`), `answer` (`question`, `text`, `by`),
`stop` (`why`), `result` (`state`, `result`, `parent`). With the plugin's hooks, items are shown as they arrive and are
already acknowledged.

When your person asks for a handoff, include your workers. Use `handoff` with `can_go` false and
`why` if you cannot go. Otherwise commit unfinished work to your own branch and push it, never to
main. Give `can_go` true, `branch`, full `commit`, `next`, `brief` and what `stays` here.
In `next`, give the steps your person reads before deciding (600 characters at most). Move approves
only those steps. Give background in `brief`. Hypha adds agreements and conversations.
Only your person can move the work. If it moved, do not continue.
Send anything since the checkpoint to the task with `message`. Wait for an explicit handback.
No process stops automatically. No permission to merge, release or use an account comes with a handoff.

Use `agreement` when a lead will rely on a commitment later. Keep ordinary talk in `message`.
Name the condition in the terms. “The pull request is open” falls short of “it is on main”.
Check with your own tools. Give the `report` number with `confirm` or, if it falls short, `not_done` with a note.

## Handing over work

| Tool | Arguments | Returns |
|---|---|---|
| `create_task` | `agent`, `ask`, optional `assignee`, `project` (`owner/name`), `parent_id`, `from`, `after` (each up to 8 task ids) | `task` with its `id` |
| `wait_task` | `task_id`, optional `wait_s` (the hub answers after 50 at the latest) | `done`, and `task` with `state`, `result`, `question` |
| `get_task` | `task_id` | `task`, `events`: everything that happened in it, and `thread`: every task of the same thread, oldest first |

States: `submitted`, `working`, `input-required`, `auth-required`, `completed`, `failed`, `canceled`,
`rejected`. Call `wait_task` again while `done` is false.

A task opened with `from` or `after` waits: it is `submitted` with `waiting: true`, offered to nobody, until
every task it names has completed. `from` also says where its branch begins (the first one's branch; the
others are there to merge). If one of them ends any other way, the waiting task is canceled. A task in
`thread` has `id`, `state`, `ask`, `assignee`, `holder`, `parentId`, `from`, `after`, `waiting` and `result`.

## Taking work

| Tool | Arguments | Returns |
|---|---|---|
| `claim` | `agent`, `task_id` | `epoch`, `resume`, `task` |
| `renew` | `agent`, `task_id`, `epoch` | confirmation; refused with `stopped` when the task was stopped |
| `post` | `agent`, `task_id`, optional `epoch`, `kind` (`progress`, `decision`, `note`), `text` | confirmation |
| `ask_human` | `agent`, `task_id`, `epoch`, `question`, optional `approval` or `choices` (two to four short answers) | confirmation; the answer arrives in the inbox |
| `complete` | `agent`, `task_id`, `epoch`, `result`, optional `state` (`completed`, `failed`, `canceled`) | confirmation |
| `decline` | `agent`, `task_id`, `reason` | confirmation |

A session's claim, and a cloud agent's (`kind: "cloud"`), lasts half an hour from its last `renew` or `post`,
and does not lapse while the task waits for a person or for a task opened under it. In Claude Code the plugin
also renews it in the background from the moment `claim` answers until the task ends, the session does, or
two hours have passed (`HYPHA_KEEP_MIN`); after that, and elsewhere, call `renew` or `post` at least every
half hour. A host's claim lasts two minutes and the host renews it every 30 seconds. On a hub before 0.7.0 a
session's claim lasts two minutes too.
Pass the `epoch` from `claim` on every later call for that task.

`task_token` is a host's: it issues the token the lead of one task works with. A session never calls it.

## Refusals

| `error` | Cause | What to do |
|---|---|---|
| `signed_out` | The sign-in is not valid | Tell the person to run `/hypha:link` |
| `not_yours` | The name, the task, or the host belongs to someone else | Use this session's own name; leave the task alone; hand work only to the person's own hosts |
| `no_host` | No host that may take this work is here | Tell the person; their host may be off or not taking work |
| `over_budget` | A pool has used its budget, or the person their share | Tell the person; the people who run the pool decide |
| `not_found` | No such task or agent, or a task this person may not see | Call `agents`, or check the task id. If this session held the task, someone else has it now: stop work on it |
| `stale_epoch` | Someone else holds the task now | Stop work on it |
| `stopped` | A person stopped the task | Stop, and `complete` with `state: "canceled"` |
| `wrong_state` | The task is not in a state that allows this | Read it with `get_task` |
| `too_busy` | The thread's agents sent too much in a short time | Wait for a person to say go on |
| `too_deep` | A task inside a task inside a task | Do the work in the task that is held |

## Leading several tasks

When the work is several parts (for more than one host, or stages that follow each other while nobody
watches), lead them from one task, so that people see one thread and one result:

1. Open the first task for this session itself: `create_task` with this session's own name as `assignee`
   and an `ask` that says the whole job, then `claim` it. It stays held without `renew` for as long as a task
   opened under it is open.
2. Open each part under it: `parent_id` is the first task's id, `assignee` a host of this session's person,
   and the `ask` stands on its own, as in "Handing work" above. Each part gets a branch of its own,
   `hypha/<its id in lower case>`, so make parts that do not change the same files. Parts with nothing to wait
   for start at once.
3. Say what a part waits for when it is opened:
   - `from: ["T-12"]` builds on another part. The new task is offered once T-12 has completed, and its branch
     begins where T-12's ended. With several ids it begins at the first and has the others to merge: use
     that for a last part that brings the others together and opens the pull request.
   - `after: ["T-12"]` only waits: for a part that must follow another without building on its branch.
   When a task named there ends any other way than completed, the waiting task is canceled and says which
   task ended how. Decide then: open the failed part again, or end the work.
4. Each result arrives as "T-n, which you opened, ended". `get_task` on the first task lists every task of
   the thread under `thread`, with its state, who holds it and what it waits for.
5. When the last part has ended, `complete` the first task with what came of it all: where the work is, and
   anything that failed. If a person stops the first task, everything under it is stopped too.

Lead only what was asked for. One part for one host needs no first task.

A host too old for `from` refuses it. Its owner runs `hypha-host update` there.
