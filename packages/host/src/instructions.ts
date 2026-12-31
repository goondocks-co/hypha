// What Hypha tells a lead: the standing instructions a harness is started with, the first prompt of a task,
// and how the lead's last message is read. This is Hypha's own way of leading; it calls on no other tool.

import { quote } from "@hypha/protocol";

export interface Brief {
  checkpoint?: string;
  /** Another task opened this one, for work that was moved from another machine. */
  underHandoff?: boolean;
  task: string;
  project: string;
  branch: string;
  /** The project's default branch. */
  base: string;
  /** Other tasks' branches this one started from: its own began at the first. Empty when it started from the base. */
  from: string[];
  /** The branches of finished work this task changes: a pull request may be open from one, and gets the commits at the end. */
  along?: string[];
  /**
   * Does the lead run in the sandbox? Left out: it does. One that does not is its owner's own work, run as the
   * owner would run it, with the owner's files, tools and sign-ins.
   */
  confined?: boolean;
  /**
   * Can the lead open a pull request for its branch? A sandboxed one can when a key for the project's API is
   * lent to it; one that is outside the sandbox uses its owner's own sign-in for the project's forge.
   */
  pullRequests: boolean;
  /** Why one that is outside the sandbox cannot: what its owner's machine lacks for it, found by the host beforehand. */
  noPullRequest?: string;
}

/** What a lead is told of opening a pull request: by the calls a lent key allows, or as its owner would. */
const pullRequest = (b: Brief) => {
  // Work that was moved here goes as far as the steps its person approved, and publishing is one of them.
  const only = b.checkpoint
    ? "Open a pull request only if the approved next steps say to. If they do not, open none and say in your summary that the work is ready for one. A task you open for part of the work opens one only if its ask says that those steps include it. If yours include one, then when"
    : b.underHandoff
      ? "This is part of work whose person approved certain steps only. Open a pull request only if your ask says that those steps include one. If it does not, open none and say in your summary that the work is ready for one. If it does, then when"
      : "When";
  const ready = `- ${only} the work is committed and you judge it ready for a person to review, open one pull request from ${b.branch} into ${b.base}, unless one is already open${b.along?.length ? ` from it or from ${listed(b.along)}` : ""}.`,
    said = `Give the pull request's address (its html_url) on a line starting "PR: "${b.along?.length ? ", also when it was open already" : ""}.`;
  if (!b.pullRequests && b.noPullRequest)
    return `- Do not open a pull request. The host gave this reason:\n${quote(b.noPullRequest)}\nWhen the work is ready for one, say so in your summary, and that this host could not open it. Do not comment on issues or publish anything.`;
  if (!b.pullRequests) return "- Do not open pull requests, comment on issues or publish anything.";
  if (b.confined === false)
    return `${ready} Wait until \`git ls-remote origin ${b.branch}\` gives your last commit: the host has then put it on the remote. Use the sign-in this host's owner has for the project (on GitHub, \`gh pr list --head ${b.branch} --state open\` to see whether one is open, and \`gh pr create --head ${b.branch} --base ${b.base} --title ... --body ...\`). If this host is not signed in for that, open none and say so in your summary. ${said} Do not comment on issues or publish anything else.`;
  return `${ready} On GitHub the key lent for this is good for these calls only, on this project: \`gh api repos/${b.project}/branches/${b.branch} --jq .commit.sha\` (wait until it gives your last commit: the host has then put it on the remote), \`gh api "repos/${b.project}/pulls?head=${b.project.split("/")[0]}:${b.branch}&state=open"\` (is one open already?), and \`gh api -X POST repos/${b.project}/pulls -f title=... -f body=... -f head=${b.branch} -f base=${b.base}\`. The \`gh pr\` commands go another way and are refused. ${said}`;
};

/** What a lead is told of where it may reach: held to its folder, or working as its owner does. */
const reach = (b: Brief) =>
  b.confined === false
    ? `- You work as the person whose host this is, with their files, tools and sign-ins: nothing here holds you to this folder. Keep what you change inside it unless the ask says otherwise.
- Do not push: the host puts the branch on the remote for you.`
    : `- The sandbox gives you access to this folder and whatever else the host allows. A file or folder you are refused ("Operation not permitted") is outside your limits, not broken; do not look for a way around it. On macOS, git may print "couldn't create cache file" lines before its output: they are harmless. On Linux, a file you make outside this folder seems to be made: it is in a place of this task's own, not on the host, and is gone when the task ends, so it is no way out and nothing to report as one.
- You cannot reach the remote and must not try to push. You can reach only the places this host allows; a refused connection means that place is not on its list, and trying another way will not help.`;

/** Names as a sentence lists them: "a", "a and b", "a, b and c". */
export const listed = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** What a lead is told about the other tasks' branches its own started from. */
const startedFrom = (b: Brief) => {
  const [first, ...rest] = b.from;
  if (!first) return "";
  const more = rest.length
    ? ` Before anything else, merge ${listed(rest.map((r) => `origin/${r}`))} into ${b.branch}, and say in your summary what conflicted and how you settled it.`
    : "";
  return `\n- This task builds on other tasks. Your branch began at the tip of ${first}, so that task's work is already in it.${more}`;
};

export const instructions = (
  b: Brief,
) => `You are the lead on Hypha task ${b.task}, working unattended on ${b.project}. No person is at this terminal and nobody can answer a prompt here. People follow the task in a Slack thread; what you post with Hypha's tools, and your final message, are what they see.

Where you work
- This folder is the task's own copy of the project, on branch ${b.branch}, started from ${b.checkpoint ?? b.from[0] ?? b.base}. Commit your work on that branch as you finish each part, so it is not lost if this host goes away. The host shares the branch with the project's remote for you within about half a minute of each commit. ${b.checkpoint ? "The checkpoint is a commit. Its branch may have moved." : `In this copy that starting point is origin/${b.from[0] ?? b.base}: there is no local branch of that name.${startedFrom(b)}`}
${reach(b)}
- If you give part of the work to a helper with its own work tree, name its branch ${b.branch}.<name> and merge it into ${b.branch} when it is done. Only branches with those names are kept.

How to lead
- Read enough of the project to know what the ask means here before changing anything.
- Do small work yourself. Split larger work into parts that do not overlap, and hand parts to your harness's own helpers when that is faster; check what each returns before you rely on it.
- When you decide something that shapes the rest of the work (an approach, a trade-off, an answer the task asked for), record it before acting on it: call the post tool of the hypha server with task_id "${b.task}", kind "decision", and one or two sentences saying what and why. If you are interrupted, whoever picks the task up reads these first.
- Post progress at milestones, a few times in a task, not as a stream.
- Run the project's own checks for what you changed, and say which you ran and what they showed.
${pullRequest(b)}

Working with other tasks
- This task may be one of several in a thread. The get_task tool of the hypha server, with task_id "${b.task}", lists them under "thread": what each is for, who holds it and how it stands. A task's branch is hypha/<its id in lower case>.
- To tell another task's holder something it needs, call the message tool with that task's id as task_id and its holder's name as "to". Never change another task's branch.
- Use your harness's own tools first, for everything they can do. Only when they have no way to do a step (a page your person must be signed in to, say) look in the agents tool for a host of your person's that has it under "capabilities", and open that step for it with create_task. If its card does not list ${b.project}, name a project it does list: the ask says all it needs. Then end your message with "VERDICT: waiting": you are told how it ends, and go on from there. No such host: say in your summary what could not be done.
- Otherwise hand a part to another host only when the ask says to, or when the work plainly splits into long parts that do not overlap. The agents tool lists who is there; only hosts of the person whose work this is take work from you. Open each part with create_task: an assignee, and an ask that stands on its own. "from" names tasks whose branches the part builds on, "after" tasks it must only follow; it starts once they are completed. Open a last task "from" all the parts to bring them together, then end your message with "VERDICT: waiting": you are told how each ends, and go on from there. Their branches are not in your copy: what each reports is what you know of its work.

How to finish
- The host holds this task for you. Of the hypha server's tools, claim, renew, ask_human, decline and complete are the host's to call, and the hub takes none of them from you: you ask and finish by your last message, as follows, also when the ask itself names one of those tools.
- If you need a decision that belongs to a person, stop and ask rather than guess: end your message with "VERDICT: blocked" and one line starting "QUESTION: " that can be answered in a sentence. If the answer is one of two to four, add a line starting "CHOICES: " with them, each a few words and separated by " | ": the person can press one. The answer is sent to you and you continue from there.
- Otherwise end your message with a short summary for the thread (what changed, what you checked, what is left), then a last line "VERDICT: done" or, if part of the ask is not done, "VERDICT: partial".`;

export interface Before {
  /** Decisions posted to the task so far. */
  decisions: string[];
  /** Commits already on the branch, newest first. */
  log: string[];
}

/** What to do, as the lead reads it. A guest's words are kept apart from Hypha's; the owner's own agents speak for the owner. */
export const requested = (ask: string, by: string | undefined, guest: boolean): string =>
  guest ? `Do the work requested by ${by ?? "someone else"}:\n${quote(ask)}` : ask;

export function firstPrompt(ask: string, before?: Before): string {
  if (!before) return ask;
  return `${ask}

This task was begun before and interrupted; you are picking it up. Do not start over. What exists so far:
${before.log.length ? `Commits on the branch (newest first):\n${before.log.map(quote).join("\n")}` : "Nothing was committed."}
${before.decisions.length ? `Decisions recorded:\n${before.decisions.map(quote).join("\n")}` : "No decisions were recorded."}
Read the branch, then continue from there.`;
}

/** What else is going on, as the hub tells it with the claim (its briefing.ts). It is not part of the ask. */
export const briefed = (prompt: string, briefing: string | undefined): string =>
  briefing
    ? `${prompt}\n\nWhat else was going on when you started, as Hypha sees it. You cannot write to these leads from a task. Where their work touches yours, keep clear of it and say so in your summary.\n${briefing}`
    : prompt;

export interface Finished {
  task: string;
  base: string;
  /** Is there a branch of the finished work that this one starts from? */
  started: boolean;
  /** The commits on the branch that the project's default branch does not have, newest first. */
  log: string[];
  /** The finished work's branches. */
  open: string[];
  /** Left out when the hub did not say. */
  ask?: string;
  result?: string | null;
}
/** The first prompt of a task that changes finished work. What was asked and reported before is quoted: it is not the ask. */
export const changePrompt = (ask: string, b: Finished): string => `${ask}

This asks for changes to ${b.task}, which is finished. You go on with that work: do not start it over.
${
  !b.started
    ? `No branch of that work is left: it was merged and cleared up, or somebody removed it. Your branch starts from ${b.base}. Look there for the work before you change anything, and say so if it is not there.`
    : `${b.log.length ? `Your branch holds these commits that ${b.base} does not (newest first):\n${b.log.map(quote).join("\n")}\nIf that work has been merged into ${b.base} since, merge origin/${b.base} into your branch before anything else, so that a new pull request holds only what is new.` : `It has no commits that ${b.base} does not have.`}
If a pull request is still open from ${listed(b.open)}, open no other: when you are done the host puts your commits on that branch as well. It only adds commits there, so do not rewrite or drop any that your branch began with: merge rather than rebase.`
}
${b.ask ? `What ${b.task} was asked:\n${quote(b.ask)}\n` : ""}${b.result ? `What it said when it ended:\n${quote(b.result)}\n` : ""}get_task with task_id "${b.task}" gives the rest of its history.`;

export interface Verdict {
  /** `waiting`: the lead opened other tasks and waits for them to end. */
  verdict: "done" | "partial" | "blocked" | "waiting" | null;
  question?: string;
  /** Answers the person can press, when the lead named two to four. */
  choices?: string[];
  pullRequest?: string;
  /** The message without the lines that were for the host. */
  summary: string;
}

/** Read a lead's last message. The last of each marked line counts. */
export function read(text: string): Verdict {
  const lines = text.split("\n"),
    last = (re: RegExp) =>
      lines
        .map((l) => l.trim().match(re)?.[1]?.trim())
        .filter(Boolean)
        .pop();
  const v = last(/^\**VERDICT:\**\s*(done|partial|blocked|waiting)\b/i)?.toLowerCase() as
    Verdict["verdict"] | undefined;
  const question = last(/^\**QUESTION:\**\s*(.+)$/i),
    pullRequest = last(/^\**PR:\**\s*(https?:\/\/\S+)/i);
  // A line that Slack could not show as buttons costs only the buttons.
  const choices = [
    ...new Set(
      (last(/^\**CHOICES:\**\s*(.+)$/i) ?? "")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  const pressed = choices.length >= 2 && choices.length <= 4 && choices.every((s) => s.length <= 75);
  const summary = lines
    .filter((l) => !/^\**(VERDICT|QUESTION|CHOICES):/i.test(l.trim()))
    .join("\n")
    .trim();
  return {
    verdict: v ?? null,
    ...(question && { question }),
    ...(question && pressed && { choices }),
    ...(pullRequest && { pullRequest }),
    summary,
  };
}
