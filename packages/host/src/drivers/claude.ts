// Claude Code as a lead: `claude -p` with streamed JSON, continued with --resume.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { real } from "../sandbox/shared";
import type { Driver, Setup, Turn, Step } from "./index";

const files = (s: Setup) => ({ instructions: join(s.dir, "instructions.md"), mcp: join(s.dir, "mcp.json") });

/**
 * What Claude Code keeps in its own folder of the sessions run on a machine, beside their transcripts: the
 * names known in Claude Code 2.1. A task held to its own part of the folder reads none of them. One that is
 * not on a machine is no matter, and a folder a later release adds is read until it is named here. Settings,
 * plugins, skills, hooks, commands, agents, rules, policy files and the sign-in file are not in the list.
 */
const KEPT = [
  "history.jsonl", // what was typed at every prompt
  "file-history", // copies of the files sessions edited
  "paste-cache", // what was pasted into prompts
  "image-cache",
  "debug", // sessions' logs
  "plans",
  "tasks", // sessions' task lists
  "todos",
  "teams",
  "jobs", // work sessions left running
  "sessions", // the sessions running now, and a key to each
  "session-env",
  "shell-snapshots", // the owner's shell as each session found it
  "transcripts",
  "backups", // earlier copies of `.claude.json`
  "telemetry", // events that were not sent
  "daemon", // the key to sessions kept running in the background
];

export const claude: Driver = {
  name: "claude",
  bin: "claude",
  reports: { cost: true, running: true },

  // Its sign-in is in the keychain on macOS and in its own folder elsewhere; it rewrites `.claude.json` as it runs.
  folders: (home) => ({
    read: process.platform === "darwin" ? [join(home, "Library/Keychains")] : [],
    write: [join(home, ".claude"), join(home, ".claude.json")],
  }),

  // One task's part of those folders, on macOS only. Tried there with Claude Code 2.1: a run answers, uses its
  // tools, starts a helper of its own and takes up its session again with no more than this. On Linux the
  // sign-in is a file in this folder and the sandbox cannot yet open part of a folder, and Windows has no
  // sandbox, so both are given all of `folders` as before. So is every task with Codex.
  narrow(home, work) {
    if (process.platform !== "darwin") return null;
    let at: string;
    try {
      at = real(work);
    } catch {
      return null;
    }
    // Claude Code's own rule: the work folder's path, each character that is not a letter or a digit made a
    // dash. A long name it cuts short and ends with letters of its own, and other alphabets were not tried:
    // a task in such a folder is not narrowed.
    const name = at.replace(/[^A-Za-z0-9]/g, "-");
    if (name.length >= 200 || /[^\x20-\x7e]/.test(at)) return null;
    const own = join(home, ".claude"),
      sessions = join(own, "projects", name);
    return {
      // Its settings, and the owner's plugins, skills and hooks, as before; the sign-in in the keychain.
      read: [join(home, "Library/Keychains"), own, join(home, ".claude.json")],
      // Its own sessions: without this folder a run answers and cannot be taken up again.
      write: [sessions],
      // Every other project's sessions, and what else Claude Code keeps of sessions rather than of settings.
      hide: [join(own, "projects"), ...KEPT.map((name) => join(own, name))],
      // The sign-in. A confined run cannot write the keychain, and keeps a renewed sign-in in this file
      // instead, written beside itself and renamed, under a lock; without it a sign-in renewed during a task
      // would be kept nowhere. The second lock was read in the program and not seen written.
      files: [".credentials.json", ".storage-write.lock", ".oauth_refresh.lock"].map((f) => join(own, f)),
      sessions,
    };
  },
  // Its first act in a new session is to begin the session's file, before anything is sent to a model.
  probe: {
    command: ["claude", "-p", "Say OK.", "--strict-mcp-config"],
    env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
  },

  reach: ["api.anthropic.com", "platform.claude.com"],
  key: { secret: "ANTHROPIC_API_KEY", host: "api.anthropic.com", env: "ANTHROPIC_API_KEY" },
  tmpEnv: ["CLAUDE_CODE_TMPDIR"],

  prepare(s: Setup) {
    const f = files(s);
    writeFileSync(f.instructions, s.instructions);
    // The token is named, not written: the harness reads it from its environment when it connects.
    writeFileSync(
      f.mcp,
      JSON.stringify({
        mcpServers: {
          hypha: { type: "http", url: s.hub.url, headers: { Authorization: `Bearer \${${s.hub.tokenEnv}}` } },
        },
      }),
    );
    // Only what the work needs leaves the machine: no telemetry, update checks or feature flags.
    return { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  },

  turn(s: Setup, prompt: string, session?: string) {
    const f = files(s);
    return [
      "claude",
      "-p",
      prompt,
      "--output-format",
      "stream-json",
      "--verbose",
      // The sandbox is the boundary, so inside it the lead is not asked for permission.
      "--permission-mode",
      "bypassPermissions",
      "--append-system-prompt-file",
      f.instructions,
      // Only Hypha's tools: whatever other servers the machine's owner has set up are theirs, not a task's.
      "--mcp-config",
      f.mcp,
      "--strict-mcp-config",
      ...(s.model ? ["--model", s.model] : []),
      ...(s.budgetUsd ? ["--max-budget-usd", String(s.budgetUsd)] : []),
      ...(session ? ["--resume", session] : []),
    ];
  },

  read(line: string, turn: Turn): Step[] {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      return [];
    }
    if (typeof ev?.session_id === "string") turn.session = ev.session_id;
    const steps: Step[] = [];
    if (ev.type === "system" && ev.subtype === "init") {
      const missing = (ev.mcp_servers ?? [])
        .filter((m: any) => m.status !== "connected")
        .map((m: any) => `${m.name} (${m.status})`);
      if (missing.length) steps.push({ kind: "tools", missing });
    }
    // A notice can follow a result and start another turn, so the last result is the one that counts.
    if (ev.type === "result") {
      turn.text = typeof ev.result === "string" ? ev.result : "";
      turn.status = ev.is_error || ev.subtype !== "success" ? "error" : "ok";
      if (turn.status === "error") turn.error = String(ev.subtype === "success" ? ev.result : ev.subtype).slice(0, 500);
      else delete turn.error;
      // Totals for the session so far, helpers included; `usage` on the result leaves helpers out.
      const all = Object.values(ev.modelUsage ?? {}) as any[];
      if (all.length)
        turn.usage = all.reduce(
          (u, m) => ({
            input: u.input + (m.inputTokens ?? 0),
            cached: u.cached + (m.cacheReadInputTokens ?? 0),
            written: u.written + (m.cacheCreationInputTokens ?? 0),
            output: u.output + (m.outputTokens ?? 0),
          }),
          { input: 0, cached: 0, written: 0, output: 0 },
        );
      else if (ev.usage)
        turn.usage = {
          input: ev.usage.input_tokens ?? 0,
          cached: ev.usage.cache_read_input_tokens ?? 0,
          written: ev.usage.cache_creation_input_tokens ?? 0,
          output: ev.usage.output_tokens ?? 0,
        };
      if (typeof ev.total_cost_usd === "number") turn.costUsd = ev.total_cost_usd;
    }
    return steps;
  },
};
