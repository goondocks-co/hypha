#!/bin/sh
# Put the Hypha host on this machine from a release: one file, which needs no Bun and no checkout.
#   curl -fsSL https://raw.githubusercontent.com/goondocks-co/hypha/main/install.sh | sh
# It checks what a host needs, downloads the release's file for this machine, checks it against the release's
# checksums, and makes it the command `hypha-host`. It writes that one file (in $HYPHA_BIN, or ~/.local/bin)
# and nothing else. Running it again installs the newest release over the one that is there.
#   HYPHA_VERSION   a release by its version (0.2.0-beta.1), for a beta or an older one; default: the newest release
#   HYPHA_BIN       the folder the command goes in; default: ~/.local/bin
set -eu
repo=goondocks-co/hypha
missing=0
need() { printf 'Missing: %s\n    %s\n' "$1" "$2" >&2; missing=1; }
have() { command -v "$1" >/dev/null 2>&1; }

# What this script itself uses. A shell with a short PATH may lack one, and then nothing below can be trusted.
for tool in uname mkdir mktemp chmod mv rm grep cut cat; do
  have "$tool" || need "$tool, a basic tool of the system" "Add the folder it is in (usually /usr/bin and /bin) to PATH, then run this again."
done
[ "$missing" = 0 ] || exit 1

bin=${HYPHA_BIN:-$HOME/.local/bin}
case $(uname -s) in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *)
    echo "This script installs Hypha's host on macOS and Linux, and this is $(uname -s). On Windows use install.ps1." >&2
    exit 1
    ;;
esac
case $(uname -m) in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *)
    echo "No release of Hypha's host is built for a $(uname -m) processor." >&2
    exit 1
    ;;
esac

have curl || need "curl, to download the release" "Install curl, then run this again."
if have sha256sum; then
  sum() { sha256sum "$1" | cut -d' ' -f1; }
elif have shasum; then
  sum() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  need "sha256sum or shasum, to check the download" "Install coreutils, then run this again."
fi
have git || need "git, which every task works in" "Install git, then run this again."
[ "$missing" = 0 ] || exit 1
# Your own tasks run as you do. A task runs in the sandbox when it is someone else's, when this is a pool's host,
# or when you choose it, and only then is the system's sandbox needed: on macOS one small helper is built on
# this machine the first time, with Apple's developer tools; on Linux it is bubblewrap. A machine without it
# takes the rest of its work all the same, so this is said and stops nothing.
confines=
case $os in
  darwin)
    if ! /usr/bin/xcode-select -p >/dev/null 2>&1; then
      confines="Apple's command line tools (xcode-select --install)"
      # Without them the git that macOS itself has only offers to install them: it is not a git to work in.
      if [ "$(command -v git)" = /usr/bin/git ]; then
        need "a git that runs: the one macOS has is part of Apple's command line tools" "Run: xcode-select --install, or install git another way, then run this again."
        exit 1
      fi
    fi
    ;;
  linux)
    have bwrap || confines="bubblewrap (Debian or Ubuntu: sudo apt install bubblewrap. Fedora: sudo dnf install bubblewrap)"
    ;;
esac

asset=hypha-host-$os-$arch
if [ -n "${HYPHA_VERSION:-}" ]; then
  base=https://github.com/$repo/releases/download/v${HYPHA_VERSION#v}
else
  base=https://github.com/$repo/releases/latest/download
fi
base=${HYPHA_DOWNLOAD_BASE:-$base} # for trying this script against files served somewhere else

# The command is replaced whole or not at all: downloaded beside the old one, checked, then moved over it.
mkdir -p "$bin" || { echo "Could not make $bin." >&2; exit 1; }
tmp=$(mktemp -d "$bin/.hypha-host.XXXXXX") || { echo "Could not write in $bin." >&2; exit 1; }
trap 'rm -rf "$tmp"' EXIT
echo "Downloading $asset from $base"
curl -fsSL "$base/$asset" -o "$tmp/$asset" || { echo "Could not download $base/$asset. Nothing was installed." >&2; exit 1; }
curl -fsSL "$base/SHA256SUMS" -o "$tmp/SHA256SUMS" || { echo "Could not download $base/SHA256SUMS. Nothing was installed." >&2; exit 1; }
want=$(grep " $asset\$" "$tmp/SHA256SUMS" | cut -d' ' -f1)
got=$(sum "$tmp/$asset")
if [ -z "$want" ] || [ "$want" != "$got" ]; then
  echo "$asset is not the file the release lists in its checksums. Nothing was installed." >&2
  exit 1
fi
chmod 755 "$tmp/$asset"
# A file a browser downloaded is marked as such on a Mac; curl leaves no mark, and this clears one if there is.
[ "$os" != darwin ] || xattr -d com.apple.quarantine "$tmp/$asset" 2>/dev/null || true
version=$("$tmp/$asset" --version) || { echo "The downloaded host does not run on this machine. Nothing was installed." >&2; exit 1; }
mv -f "$tmp/$asset" "$bin/hypha-host" || { echo "Could not install $bin/hypha-host. Any earlier one is unchanged." >&2; exit 1; }

[ -z "$confines" ] || echo "Note: this machine cannot sandbox a task yet, so it runs your own tasks and no one else's. To enable the sandbox, install $confines."
# bubblewrap can be installed and still not allowed to make a sandbox: the host then takes no task that needs
# one. The same check the host makes when it starts; it is said here, and stops nothing.
if [ "$os" = linux ] && have bwrap && ! bwrap --unshare-pid --unshare-net --ro-bind / / /bin/true >/dev/null 2>&1; then
  echo "Note: bubblewrap is installed but could not make a sandbox on this machine, so the host cannot sandbox a task yet."
  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true)" = 1 ]; then
    cat <<'NOTE'
    This system (Ubuntu 24.04 or later, or one set up like it) lets only programs AppArmor has a profile for
    make the namespaces a sandbox needs. To lift that limit, as Ubuntu's 24.04 release notes give it:
        echo 'kernel.apparmor_restrict_unprivileged_userns=0' | sudo tee /etc/sysctl.d/60-apparmor-namespace.conf
    then restart the machine. The setup guide (docs/setup.md, "On macOS and Linux") gives a narrower way.
NOTE
  else
    echo "    Run this to see why: bwrap --unshare-pid --unshare-net --ro-bind / / /bin/true"
  fi
fi
have claude || have codex || echo "Note: neither Claude Code nor Codex was found. A host needs one of them, signed in, to lead a task."
have openssl || echo "Note: openssl was not found. A host needs it to lend a secret (a model key, a token for pull requests) to a task; without it such a task fails."
cmd=hypha-host
case ":$PATH:" in
  *":$bin:"*) ;;
  *)
    cmd="$bin/hypha-host"
    echo "Note: $bin is not on your PATH. Add it, or call $cmd."
    ;;
esac
cat <<NEXT
hypha-host $version is installed.

    $cmd link <your hub's address>    sign this machine in as you (it tells you what to type in Slack)
    $cmd install                      keep it running, now and whenever you sign in to this machine

Then open the page it names to say what this machine takes. If a host was already running here, it is still
the earlier one until \`$cmd install\` restarts it; that interrupts a task running at that moment. Later
releases: $cmd update.
NEXT
