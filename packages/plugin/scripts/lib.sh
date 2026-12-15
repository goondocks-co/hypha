# shellcheck shell=bash
# Shared by the Hypha scripts: where this machine keeps its sign-in, which project this is, and whether
# sessions here take part. Sourced, not run. Needs only a shell, curl, sed and awk.
#
# Taking part is a choice a person makes once per project, kept on this machine in <home>/projects
# (one line per project: "<owner/name><TAB><mode>"). Modes:
#   reachable   listed, and people and agents may message it or offer it work
#   listed      listed with what it is; nothing is delivered to it
#   off         nothing leaves this machine
# With no line for the project the mode is "unset", which behaves as off.
#
# The scripts read JSON with sed, not a JSON reader, so that they need nothing else. A reader of a field
# assumes a value with no escaped quote in it, the field named once at the top level, and one line of input.
# That holds for the ids and names the hub chooses. A value a person wrote (a task's text) is never read this
# way; where a field must be told from the same words in such text, the reader is anchored (see keep in hook.sh).
# HYPHA_MODE=<mode> overrides the file for one session. A session launched by one that takes part is listed.

HYPHA_HOME=${HYPHA_HOME:-$HOME/.config/hypha}
HYPHA_URL=${HYPHA_URL:-${CLAUDE_PLUGIN_OPTION_HUB:-$(cat "$HYPHA_HOME/url" 2>/dev/null)}}
HYPHA_URL=${HYPHA_URL%/}
HYPHA_TOKEN=$(cat "$HYPHA_HOME/token" 2>/dev/null)
HYPHA_PROJECTS=$HYPHA_HOME/projects

# What this plugin says of itself on every call, so that a hub it has grown too old for can say how to update
# it. The number is PROTOCOL_VERSION in packages/protocol/src/index.ts: a script cannot read it from there once
# it is installed, so it is written here too, and a test (test/version.test.ts) fails when the two differ.
HYPHA_PROTOCOL=1
hypha_version=$(sed -n 's/.*"version" *: *"\([^"]*\)".*/\1/p' "$(dirname "$0")/../.claude-plugin/plugin.json" 2>/dev/null | head -1)
HYPHA_SAYS="hypha-plugin-claude/${hypha_version:-unknown}"

# owner/name from the git remote, whatever its form; a worktree has its repository's remote.
hypha_remote=$(git remote get-url origin 2>/dev/null | sed -E 's#/+$##; s#\.git$##' | awk -F'[/:]' 'NF>1{print $(NF-1)"/"$NF}')
hypha_project=${hypha_remote:-$(basename "$(pwd)")}

# Who launched this session, if anyone: W3C Baggage, key hypha.agent (set by hook.sh declare).
hypha_baggage() { printf '%s' "${BAGGAGE:-}" | tr ',' '\n' | sed -n "s/^ *hypha\.$1=\([a-z0-9-]*\).*/\1/p" | head -1; }

hypha_saved_mode() { [ -f "$HYPHA_PROJECTS" ] && awk -F'\t' -v p="$hypha_project" '$1==p{m=$2} END{print m}' "$HYPHA_PROJECTS"; }

# $1: this session's short id, so a session's own hooks do not take its own mark for a launcher's.
hypha_parent() { local p; p=$(hypha_baggage agent); [ -n "${1:-}" ] && [ "$(hypha_baggage sid)" = "$1" ] && p=; printf '%s' "$p"; }

hypha_mode() {
  if [ -n "${HYPHA_MODE:-}" ]; then echo "$HYPHA_MODE"; return; fi
  if [ -n "$(hypha_parent "${1:-}")" ]; then echo listed; return; fi
  local m; m=$(hypha_saved_mode); echo "${m:-unset}"
}

# A name that says what and whose: the project and the person, or the launcher's name and this session.
# $1: this session's short id. Sets name and kind.
hypha_clean() { tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '-' | sed -E 's/-+/-/g; s/^[^a-z]+//; s/-$//' | cut -c1-40; }
# shellcheck disable=SC2034 # kind is read by hook.sh
hypha_name() {
  local parent; parent=$(hypha_parent "${1:-}")
  if [ -n "$parent" ]; then kind=worker; name=$(printf '%s' "${HYPHA_AGENT:-$parent-w-${1:-}}" | hypha_clean)
  else kind=session; name=$(printf '%s' "${HYPHA_AGENT:-$(basename "$hypha_project")-${USER:-me}}" | hypha_clean); fi
  [ ${#name} -ge 2 ] || name="session-${1:-}"
}

hypha_set_mode() {  # $1: reachable | listed | off | asked
  umask 077; mkdir -p "$HYPHA_HOME"; touch "$HYPHA_PROJECTS"
  local tmp="$HYPHA_PROJECTS.$$.tmp"  # one per process: two sessions starting together do not share it
  awk -F'\t' -v p="$hypha_project" '$1!=p' "$HYPHA_PROJECTS" > "$tmp"
  printf '%s\t%s\n' "$hypha_project" "$1" >> "$tmp"
  mv "$tmp" "$HYPHA_PROJECTS"
}

# curl to the hub as this machine. The sign-in goes in by a pipe, so it never shows in a list of processes.
hypha_curl() {
  printf 'header = "authorization: Bearer %s"\nheader = "hypha-protocol: %s"\nuser-agent = "%s"\n' "$HYPHA_TOKEN" "$HYPHA_PROTOCOL" "$HYPHA_SAYS" | curl -s --config - "$@"
}
