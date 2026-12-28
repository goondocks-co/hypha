// The command lines shared by the session hooks and the connection's headers helper.

/**
 * What a session is told when the program its hooks call is not on the machine. One line, and in letters that
 * mean nothing to a shell: it stands inside quotes in the hook's line.
 */
export const NOT_INSTALLED =
  "The Hypha plugin is here but its program, hypha-host, is not, so this session is not in Hypha. Tell the person once: install it (https://hypha.build), then start a new session.";
/** And when the one that is there has no `session` command: a host of 0.4.0 or before, which ends such a call with 2. */
export const TOO_OLD =
  "The hypha-host here is older than the Hypha plugin, so this session is not in Hypha. Tell the person once: run hypha-host update, then start a new session.";

/**
 * The code the program ends with when it has shown an idle session what arrived. A harness that is woken by
 * a hook's code has its hook line turn this into the code it wants (`rewake`). It is not that code itself:
 * the code that wakes Claude Code is 2, and 2 is also what an earlier hypha-host ends any `session` call
 * with, which must wake nothing. For the same reason every hook line ends with 0 whatever the program did: a
 * hook's 2 stops a prompt in both harnesses.
 */
export const WOKE = 3;

const call = (event: string, harness: string) => `hypha-host session ${event} --harness ${harness}`;

/**
 * The hook line for a POSIX shell (`sh -c`: macOS, Linux, and Git's shell on Windows). The program is looked
 * for on PATH and then in the folder its installer puts it in. Only the session's first hook says that the
 * program is missing or too old; the others are silent. `rewake`: the code that wakes this harness.
 */
export function sh(event: string, harness: string, rewake?: number): string {
  const found = "command -v hypha-host >/dev/null 2>&1",
    run = call(event, harness);
  // Forward a terminal answer even when Claude Code signals only the shell. Keep the shell to
  // swallow an old program's exit code, and give the child the original stdin even in the background.
  if (event === "permission")
    return `PATH="$PATH:$HOME/.local/bin"; ${found} || exit 0; exec 3<&0 2>/dev/null; ${run} <&3 & child=$!; trap 'kill -TERM "$child"' TERM INT HUP PIPE; wait "$child"; exit 0`;
  const does =
    event === "declare"
      ? `${found} || { echo '${NOT_INSTALLED}'; exit 0; }; ${run} || echo '${TOO_OLD}'`
      : `${found} && ${run}${rewake === undefined ? "" : `; [ $? = ${WOKE} ] && exit ${rewake}`}`;
  const guard =
    event === "rearm" || event === "news"
      ? '[ -n "$CLAUDE_CODE_SESSION_ID" ] && [ -f "${HYPHA_STATE:-$HOME/.local/state/hypha}/sessions/' +
        event +
        '-$CLAUDE_CODE_SESSION_ID" ] || exit 0; '
      : "";
  return `${guard}PATH="$PATH:$HOME/.local/bin"; ${does}; exit 0`;
}

/**
 * The same for PowerShell on Windows, in what both Windows PowerShell 5.1 and PowerShell 7 read. The program
 * is looked for with Windows's own `where`: PowerShell, asked whether a command exists, goes through every
 * module the machine has before it says no, which is a second or more of every prompt where the program is
 * not installed.
 */
export function powershell(event: string, harness: string, rewake?: number): string {
  const found = "where.exe /q hypha-host; if (-not $LASTEXITCODE)",
    run = call(event, harness) + (event === "permission" ? " 2>$null" : "");
  const does =
    event === "declare"
      ? `${found} { ${run}; if ($LASTEXITCODE) { '${TOO_OLD}' } } else { '${NOT_INSTALLED}' }`
      : `${found} { ${run}${rewake === undefined ? "" : `; if ($LASTEXITCODE -eq ${WOKE}) { exit ${rewake} }`} }`;
  const guard =
    event === "rearm" || event === "news"
      ? '$dir=$env:HYPHA_STATE; if (!$dir) { $dir="$HOME/.local/state/hypha" }; if (!$env:CLAUDE_CODE_SESSION_ID -or ![IO.File]::Exists("$dir/sessions/' +
        event +
        '-$env:CLAUDE_CODE_SESSION_ID")) { exit 0 }; '
      : "";
  return `${guard}$env:PATH += ";$HOME\\.local\\bin"; ${does}; exit 0`;
}

/**
 * The line a harness runs to be given the headers of its connection to the hub's tools. `arg` is the project's
 * folder as the harness writes it. Claude Code runs this line in a POSIX shell, and on Windows in `cmd`,
 * whatever its hooks run in: so it is written in the little those two share. Each place the program may be is
 * tried in turn (PATH, then where its installer puts it on each system), and the first that answers is the
 * answer. Where none does, because the program is missing or too old, the answer is `{}`: a connection with
 * no sign-in, which is what the machine then has.
 */
export function headers(harness: string, arg: string): string {
  const run = (program: string) => `${program} session headers --harness ${harness} ${arg}`;
  return [
    run("hypha-host"),
    run('"$HOME/.local/bin/hypha-host"'),
    run('"%USERPROFILE%\\.local\\bin\\hypha-host.exe"'),
    "echo {}",
  ].join(" || ");
}

/**
 * One line for a harness that has a single command string and runs it in whichever of the two shells the
 * machine has (Claude Code: `sh`, Git's shell on Windows, or PowerShell where Git for Windows is absent).
 * Each shell reads its own half and takes the other for a comment, and the opening that makes it so runs
 * nothing in either. To a POSIX shell `${none+"} <# "}` is what to put there if a variable named `none` were
 * set, which is nothing; its half follows and ends in `exit`, and what is after the `#` behind that is a
 * comment. To PowerShell `${none+"}` is a variable with an odd name, which is nothing, and `<#` to `#>` is a
 * comment that holds the whole POSIX half.
 *
 * It opened with `echo` once. That is a command to PowerShell, which then goes through its modules for it:
 * some tenths of a second on every hook, and most of a minute where a machine has many modules and Windows
 * PowerShell has not listed them yet.
 */
export const either = (event: string, harness: string, rewake?: number) =>
  `\${none+"} <# "}; ${sh(event, harness, rewake)} #>; ${powershell(event, harness, rewake)}`;
