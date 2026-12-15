// Is the session that started this hook still there? A hook that runs in the background (the waiter, a
// keeper) must not outlive its session, and nothing tells it when the session goes. What it can see is the
// process that started it. That is not always its parent: a hook line is run by a shell, and a shell may
// stay between the two for as long as the hook runs (PowerShell always does; Git's shell on Windows does
// even after `exec`). So the session is taken to be the first process above this one that is not a shell.
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const SHELL = /^-?(sh|bash|dash|zsh|ksh|ash|fish|busybox|env|cmd|powershell|pwsh|conhost)(\.exe)?$/i;

type Process = { parent: number; name: string };

/** Every process on a Windows machine, asked once: Windows has no cheaper way to learn one process's parent. */
function windows(): Map<number, Process> {
  const all = new Map<number, Process>();
  try {
    const r = Bun.spawnSync(
      [
        "powershell",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.Name }",
      ],
      { stderr: "ignore", timeout: 20_000 },
    );
    for (const line of r.stdout.toString().split(/\r?\n/)) {
      const m = /^(\d+) (\d+) (.+)$/.exec(line.trim());
      if (m) all.set(Number(m[1]), { parent: Number(m[2]), name: m[3]! });
    }
  } catch {
    // no answer: nothing is known, and the session is not watched this way
  }
  return all;
}

function unix(pid: number): Process | null {
  try {
    if (process.platform === "linux") {
      // "<pid> (<name>) <state> <parent> ...": the name may itself hold spaces and brackets.
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8"),
        close = stat.lastIndexOf(")");
      return { name: stat.slice(stat.indexOf("(") + 1, close), parent: Number(stat.slice(close + 2).split(" ")[1]) };
    }
    const r = Bun.spawnSync(["ps", "-o", "ppid=,comm=", "-p", String(pid)], { stderr: "ignore", timeout: 5000 });
    const m = /^\s*(\d+)\s+(.+)$/.exec(r.stdout.toString().trim());
    return m ? { parent: Number(m[1]), name: basename(m[2]!) } : null;
  } catch {
    return null;
  }
}

const exists = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM"; // there, and someone else's
  }
};

/**
 * Watch the session that started this hook. Returns a test that is false once it has gone. Where nothing can
 * be learned about what started the hook, the test only ever says true, and the hook's own life is its limit.
 */
export function session(platform = process.platform): () => boolean {
  const first = process.ppid;
  if (platform === "win32") {
    // A process that has gone keeps no trace in its children, whose parent number never changes: so the
    // session's own process is found once, and looked for by its number from then on.
    const all = windows();
    let pid = first,
      p = all.get(pid);
    for (let i = 0; p && SHELL.test(p.name) && i < 8; i++) p = all.get((pid = p.parent));
    return p ? () => exists(pid) : () => true;
  }
  // Elsewhere a process whose parent has gone is given another parent, so the chain from this process up to
  // the session's is unbroken only while every process in it lives.
  const chain = [first];
  for (let p = unix(first), i = 0; p && SHELL.test(p.name) && p.parent > 1 && i < 8; p = unix(p.parent), i++)
    chain.push(p.parent);
  return () => {
    if (process.ppid !== first) return false;
    for (let i = 0; i + 1 < chain.length; i++) if (unix(chain[i]!)?.parent !== chain[i + 1]) return false;
    return true;
  };
}
