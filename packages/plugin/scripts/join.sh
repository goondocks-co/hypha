#!/bin/bash
# Choose whether sessions in this project take part in Hypha. The choice is kept on this machine only.
#   join.sh                 show the current choice
#   join.sh reachable       listed, and people and agents may message these sessions or offer them work
#   join.sh listed          listed with what they are; nothing is delivered
#   join.sh off             nothing leaves this machine
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"
case "${1:-}" in
  reachable|listed|off) hypha_set_mode "$1"; echo "Hypha for $hypha_project: $1. Applies to sessions started from now on." ;;
  "") m=$(hypha_saved_mode); [ "$m" = asked ] && m=; echo "Hypha for $hypha_project: ${m:-not chosen yet}" ;;
  *) echo "usage: join.sh [reachable|listed|off]" >&2; exit 1 ;;
esac
[ -n "$HYPHA_TOKEN" ] || echo "This machine is not signed in to Hypha yet: run /hypha:link."
