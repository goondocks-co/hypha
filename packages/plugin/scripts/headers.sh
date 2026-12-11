#!/bin/bash
# Gives the Hypha connector this machine's sign-in, but only for a project that takes part. Elsewhere it gives
# nothing, so the connector stays signed out and the session hears nothing of Hypha. $1: the project's folder.
cd "${1:-.}" 2>/dev/null || { echo '{}'; exit 0; }
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
case "$(hypha_mode)" in
  reachable|listed) [ -n "$HYPHA_TOKEN" ] && printf '{"Authorization":"Bearer %s"}\n' "$HYPHA_TOKEN" && exit 0 ;;
esac
echo '{}'
