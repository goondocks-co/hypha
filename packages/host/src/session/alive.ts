// Is the session that started this hook still there? A hook that runs in the background (the waiter, a
// keeper) must not outlive its session, and nothing tells it when the session goes. What it can see is the
// process that started it. That is not always its parent: a hook line is run by a shell, and a shell may
// stay between the two for as long as the hook runs (PowerShell always does; Git's shell on Windows does
// even after `exec`). So the session is taken to be the first process above this one that is not a shell.
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

const SHELL = /^-?(sh|bash|dash|zsh|ksh|ash|fish|busybox|env|cmd|powershell|pwsh|conhost)(\.exe)?$/i;

type Process = { parent: number; name: string };

/**
 * The line of processes above this one on Windows, nearest first, asked of Windows once: it has no cheaper
 * way to learn a process's parent than its management service, and PowerShell is what every Windows has to
 * ask it with. Only this line is asked for, not every process. `born` tells a parent from a later process
 * that was given the number of one that has gone.
 *
 * It is asked in PowerShell's language alone (`[wmi]`), with none of PowerShell's own commands. A command
 * (`Get-CimInstance` was the one) has PowerShell go through its modules first: twice the time on an ordinary
 * machine, and where there are many modules and it has never listed them, longer than this waits, every time.
 */
async function windows(
  first: number,
  ms = 20_000,
): Promise<{ pid: number; parent: number; born: number; name: string; line: string }[]> {
  const script = `$p=${first}; for($i=0;$i -lt 8;$i++){ try { $x=[wmi]"Win32_Process.Handle='$p'" } catch { break }; '{0} {1} {2} {3}|{4}' -f $x.ProcessId,$x.ParentProcessId,[Management.ManagementDateTimeConverter]::ToDateTime($x.CreationDate).Ticks,$x.Name,$x.CommandLine; $p=$x.ParentProcessId }`;
  const p = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const late = setTimeout(() => p.kill(), ms);
  try {
    return (await new Response(p.stdout).text()).split(/\r?\n/).flatMap((line) => {
      const m = /^(\d+) (\d+) (\d+) ([^|]+)(?:\|(.*))?$/.exec(line.trim());
      return m ? [{ pid: Number(m[1]), parent: Number(m[2]), born: Number(m[3]), name: m[4]!, line: m[5] ?? "" }] : [];
    });
  } finally {
    clearTimeout(late);
  }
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

/** Is there a process with this number? */
export const exists = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM"; // there, and someone else's
  }
};

/**
 * Which file is at a path: another once it is replaced, and null while there is none. Its number is read exactly:
 * Windows gives numbers beyond what a JavaScript number holds, and rounded, two files side by side have the same one.
 */
export function fileAt(path: string, stat: typeof statSync = statSync): string | null {
  try {
    const s = stat(path, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch {
    return null;
  }
}

/**
 * Is the program this hook was started from still the one at its path? `hypha-host update` puts a new file
 * there while hooks of the old one may be running for hours (a waiter, a keeper). Returns a test that is
 * false once the file at the path is another: such a hook ends, and the next one the session starts is the
 * new program. A path that cannot be read just now (an update is between its two steps) says nothing.
 */
export function program(path = process.execPath): () => boolean {
  const first = fileAt(path);
  return () => {
    const now = fileAt(path);
    return first === null || now === null || now === first;
  };
}

/** The processes from the one that started this hook up to the session's own, on a system that says cheaply. */
function chain(first: number): number[] {
  const line = [first];
  for (let p = unix(first), i = 0; p && SHELL.test(p.name) && p.parent > 1 && i < 8; p = unix(p.parent), i++)
    line.push(p.parent);
  return line;
}

/**
 * The number of the session's own process, where learning it costs next to nothing: everywhere but Windows.
 * Kept in the session's record, so that a later session's first hook can tell that this one has gone though
 * it never said so (a closed window runs no hook).
 */
export function sessionProcess(platform = process.platform): number | undefined {
  return platform === "win32" ? undefined : chain(process.ppid).at(-1);
}

/**
 * The command lines of the programs above this one, the nearest first. Null when the system did not say within
 * `ms`, which is one time for all that is asked of it.
 */
export async function above(ms: number): Promise<string[] | null> {
  const all = new Map<number, { parent: number; line: string }>();
  if (process.platform === "win32") {
    for (const p of await windows(process.ppid, ms).catch(() => [])) all.set(p.pid, p);
  } else if (process.platform === "linux") {
    for (let pid = process.ppid, i = 0; pid > 1 && i < 10; i++) {
      const p = unix(pid);
      if (!p) break;
      try {
        all.set(pid, { parent: p.parent, line: readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ") });
      } catch {
        break; // gone, or not ours to read
      }
      pid = p.parent;
    }
  } else {
    // All of them in one question: a question for each on the way up could take its time each time.
    const r = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,args="], { stderr: "ignore", timeout: ms });
    for (const row of r.success ? r.stdout.toString().split("\n") : []) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row);
      if (m) all.set(Number(m[1]), { parent: Number(m[2]), line: m[3]! });
    }
  }
  const lines: string[] = [];
  for (let p = all.get(process.ppid); p && lines.length < 10; p = all.get(p.parent)) lines.push(p.line);
  return lines.length ? lines : null;
}

/**
 * Watch the session that started this hook. Returns a test that is false once it has gone. Where nothing can
 * be learned about what started the hook, the test only ever says true, and the hook's own life is its limit.
 * `found` is told the number of the session's own process once it is known.
 */
export function session(
  found: (pid: number) => void = () => {},
  platform = process.platform,
  again = 5_000,
): () => boolean {
  const first = process.ppid;
  if (platform === "win32") {
    // A process that has gone keeps no trace in its children, whose parent number never changes: so the
    // session's own process is found once, and looked for by its number from then on. Until Windows has
    // answered, and if it never does, what is watched is the process that started this one.
    let there = () => exists(first);
    // A machine that is busy, as one often is while it starts, can take longer over this than it is given.
    const ask = async () => {
      for (let i = 0; ; i++) {
        const line = await windows(first).catch(() => []);
        if (line[0]?.pid === first || i === 2 || !exists(first)) return line;
        await Bun.sleep(again);
      }
    };
    void ask()
      .then((line) => {
        if (line[0]?.pid !== first) return;
        for (const [i, p] of line.entries()) {
          if (!SHELL.test(p.name)) {
            there = () => exists(p.pid);
            return found(p.pid);
          }
          const above = line[i + 1];
          // A shell whose own starter is not there, or is younger than it: the session went before it was found.
          if (above ? above.pid !== p.parent || above.born > p.born : line.length < 8)
            return void (there = () => false);
        }
      })
      .catch(() => {});
    return () => there();
  }
  // Elsewhere a process whose parent has gone is given another parent, so the chain from this process up to
  // the session's is unbroken only while every process in it lives.
  const line = chain(first);
  found(line.at(-1)!);
  return () => {
    if (process.ppid !== first) return false;
    for (let i = 0; i + 1 < line.length; i++) if (unix(line[i]!)?.parent !== line[i + 1]) return false;
    return true;
  };
}
