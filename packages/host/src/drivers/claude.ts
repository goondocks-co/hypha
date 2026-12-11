// Claude Code as a lead: `claude -p` with streamed JSON, continued with --resume.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Driver, Setup, Turn, Step } from "./index";

const files = (s: Setup) => ({ instructions: join(s.dir, "instructions.md"), mcp: join(s.dir, "mcp.json") });

export const claude: Driver = {
  name: "claude",
  bin: "claude",
  reports: { cost: true, running: true },

  // Its sign-in is in the keychain on macOS and in its own folder elsewhere; it rewrites `.claude.json` as it runs.
  folders: (home) => ({
    read: process.platform === "darwin" ? [join(home, "Library/Keychains")] : [],
    write: [join(home, ".claude"), join(home, ".claude.json")],
  }),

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
