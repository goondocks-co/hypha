#!/bin/bash
# Says why a session here is or is not in Hypha: one line for each thing that has to be right. It asks the hub
# two things (is it there, and is this machine's sign-in good) and tells it nothing about the project, so it
# may be run where sessions do not take part. The sign-in itself is never printed.
#   status.sh [hub address] [session id]
# The address is the plugin's setting, which a hook is given and a command is not. The id lets a session's own
# name be told from the name of the session that launched it.
for a in "$@"; do
  case "$a" in
    http://*|https://*) CLAUDE_PLUGIN_OPTION_HUB=${CLAUDE_PLUGIN_OPTION_HUB:-$a} ;;
    *) session=$a ;;
  esac
done
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
sid=$(printf '%s' "${session:-}" | tr -cd 'a-z0-9' | cut -c1-4)

found=bash; missing=
for t in curl git sed awk ps mktemp; do
  if command -v "$t" >/dev/null 2>&1; then found="$found, $t"; else missing="${missing:+$missing, }$t"; fi
done
if [ -z "$missing" ]; then echo "Tools: $found (all found)"
else echo "Tools: missing $missing, which the plugin needs; found $found"; fi

health=
if [ -z "$HYPHA_URL" ]; then echo "Hub: no address is set. Give the plugin its Hub address setting, or run /hypha:link."
else
  health=$(curl -s -m 5 -A "$HYPHA_SAYS" -o /dev/null -w '%{http_code}' "$HYPHA_URL/health" 2>/dev/null)
  case "$health" in
    200) echo "Hub: $HYPHA_URL (answers)" ;;
    000|"") echo "Hub: $HYPHA_URL (does not answer: check the address and the network)" ;;
    *) echo "Hub: $HYPHA_URL (answers $health where a hub says 200: is this a Hypha hub's address?)" ;;
  esac
fi

saved=$(cat "$HYPHA_HOME/url" 2>/dev/null); saved=${saved%/}
if [ -z "$HYPHA_TOKEN" ]; then echo "Sign-in: none on this machine. Run /hypha:link."
elif [ -n "$saved" ] && [ "$saved" != "$HYPHA_URL" ]; then
  echo "Sign-in: this machine is signed in to $saved, which is not the hub above. /hypha:link --replace signs in to the hub above instead."
elif [ "$health" != 200 ]; then echo "Sign-in: not checked, because the hub did not answer."
else
  out=$(mktemp "${TMPDIR:-/tmp}/hypha.XXXXXX") || exit 0; trap 'rm -f "$out"' EXIT
  words() { tr '\r\n' '  ' < "$out" | cut -c1-400; }
  code=$(hypha_curl -m 8 -o "$out" -w '%{http_code}' "$HYPHA_URL/hook/whoami")
  case "$code" in
    200) echo "Sign-in: accepted (it is the one labelled $(words))" ;;
    401) echo "Sign-in: refused. The hub said: $(words) Run /hypha:link." ;;
    404) echo "Sign-in: not checked: this hub is older than the plugin and does not answer the question." ;;
    4*) echo "Sign-in: refused. The hub said: $(words)" ;;
    *) echo "Sign-in: not checked: the hub answered $code." ;;
  esac
fi

if [ -n "$hypha_remote" ]; then echo "Project: $hypha_project"
else echo "Project: $hypha_project (this folder has no git remote named origin, so it goes by its own name, and its sessions are never asked to choose)"; fi

chosen=$(hypha_saved_mode); case "$chosen" in reachable|listed|off) ;; *) chosen="not chosen yet" ;; esac
launcher=$(hypha_parent "$sid")
if [ -n "${HYPHA_MODE:-}" ]; then echo "Mode: $HYPHA_MODE (from HYPHA_MODE, for this session; the project's choice is: $chosen)"
elif [ -n "$launcher" ] && [ -n "$sid" ]; then echo "Mode: listed (launched by $launcher, so listed whatever the project chose, which is: $chosen)"
elif [ "$chosen" = "not chosen yet" ]; then echo "Mode: not chosen yet, so nothing is shared. /hypha:join chooses."
else echo "Mode: $chosen (a choice takes effect in sessions started after it)"; fi

mark=$(hypha_baggage agent)
if [ -z "$sid" ] && [ -n "$mark" ] && [ -z "${HYPHA_AGENT:-}" ]; then
  # Without its id, a session listed as $mark cannot be told from a session that $mark launched.
  echo "Name: $mark if this is the session listed under that name; a session it launched is $mark-w-<id>"
else
  hypha_name "$sid"; echo "Name: $name${HYPHA_AGENT:+ (from HYPHA_AGENT)}"
fi

echo "Plugin: ${hypha_version:-unknown}, protocol $HYPHA_PROTOCOL"
