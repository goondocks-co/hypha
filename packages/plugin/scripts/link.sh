#!/bin/bash
# Sign this machine in to Hypha without a browser. Shows a short code; a person approves it in Slack, and the
# sign-in that comes back is kept in <home>/token, readable only by them. It is never printed.
#   link.sh [hub address]     the address defaults to the plugin's setting
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
case "${1:-}" in http://*|https://*) HYPHA_URL=${1%/} ;; esac
[ -n "$HYPHA_URL" ] || { echo "No hub address is set. Give one: link.sh https://…" >&2; exit 1; }
# One folder holds one sign-in. Signing in to a second hub here would cut this machine off from the first.
other=$(cat "$HYPHA_HOME/url" 2>/dev/null); other=${other%/}
if [ -s "$HYPHA_HOME/token" ] && [ -n "$other" ] && [ "$other" != "$HYPHA_URL" ] && [ "${2:-}" != "--replace" ]; then
  echo "This machine is signed in to $other, and the plugin is set to $HYPHA_URL. Nothing was changed. To replace that sign-in, type /hypha:link --replace; to keep both, set HYPHA_HOME to another folder." >&2; exit 1
fi
label=$(printf '%s@%s' "${USER:-me}" "$(hostname -s 2>/dev/null)" | tr -cd 'A-Za-z0-9@._-' | cut -c1-60)
value() { sed -n "s/.*\"$1\" *: *\"\([^\"]*\)\".*/\1/p" | head -1; }
# Not hypha_curl: there is no sign-in to send yet.
ask() { curl -s -m 10 -A "$HYPHA_SAYS" -H "hypha-protocol: $HYPHA_PROTOCOL" -H 'content-type: application/json' -X POST "$@"; }
start=$(ask "$HYPHA_URL/link/start" -d "{\"label\":\"$label\"}")
device=$(printf '%s' "$start" | value device); say=$(printf '%s' "$start" | value say)
[ -n "$device" ] && [ -n "$say" ] || { echo "Hypha did not answer at $HYPHA_URL." >&2; exit 1; }
echo "$say"
echo "Type that in Slack. Waiting (10 minutes)…"
umask 077; mkdir -p "$HYPHA_HOME"
for _ in $(seq 200); do
  sleep 3
  got=$(ask "$HYPHA_URL/link/poll" -d "{\"device\":\"$device\"}")
  token=$(printf '%s' "$got" | value token)
  if [ -n "$token" ]; then
    printf '%s\n' "$token" > "$HYPHA_HOME/token"; printf '%s\n' "$HYPHA_URL" > "$HYPHA_HOME/url"
    echo "Signed in."; exit 0
  fi
  case "$got" in *'"ok":false'*) echo "The code ran out before it was typed in Slack. Run this again for a new one." >&2; exit 1 ;; esac
done
echo "Timed out." >&2; exit 1
