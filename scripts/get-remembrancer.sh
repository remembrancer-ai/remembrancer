#!/bin/sh
# Downloads Remembrancer for this computer and starts its installer:
#
#   curl -fsSL https://github.com/remembrancer-ai/remembrancer/releases/latest/download/get-remembrancer.sh | sh
#
# Options for the installer go after `sh -s --`:
#
#   curl … | sh -s -- --answers answers.json --yes
#
# It downloads one archive, checks it against the SHA-256 below, and unpacks it to
# ~/.remembrancer/app, where the services run from. The installer then asks every question,
# and sets nothing up until you approve its review. Run this as yourself, not with sudo.
#
# Where another version is installed, it unpacks this one beside it, to ~/.remembrancer/next,
# and starts that one's `update`, which asks before it replaces the other.
#
# This file is the source. make-release.mjs fills in the four values in @…@ for a release, so
# each release's copy installs that release and nothing else.

# Everything is in functions and the last line starts them: when the download of this script
# is cut off, nothing runs.

version='@VERSION@'
downloads='@DOWNLOADS@'
sha256_linux_x64='@SHA256_LINUX_X64@'
sha256_darwin_arm64='@SHA256_DARWIN_ARM64@'

fail() {
  echo "get-remembrancer: $*" >&2
  exit 1
}

have() {
  command -v "$1" > /dev/null 2>&1
}

fetch() { # <url> <file>
  if ! have curl; then
    wget -O "$2" "$1"
  elif [ -t 2 ]; then
    curl -fL --progress-bar -o "$2" "$1"
  else
    curl -fsSL -o "$2" "$1"
  fi
}

sha256() { # <file>
  if have sha256sum; then sha256sum < "$1"; else shasum -a 256 < "$1"; fi | cut -d ' ' -f 1
}

# Sets target and expected, or says why there is no download for this computer.
choose_download() {
  system="$(uname -s)"
  machine="$(uname -m)"
  # A shell running under Rosetta calls an Apple Silicon Mac an Intel one.
  if [ "$system $machine" = 'Darwin x86_64' ] && [ "$(sysctl -n sysctl.proc_translated 2> /dev/null)" = 1 ]; then
    machine=arm64
  fi
  case "$system $machine" in
    'Linux x86_64') target=linux-x64 expected="$sha256_linux_x64" ;;
    'Darwin arm64') target=darwin-arm64 expected="$sha256_darwin_arm64" ;;
    'Darwin '*) fail "Remembrancer needs an Apple Silicon Mac. Its local search model has no version for Intel Macs." ;;
    'Linux '*) fail "there is a download for 64-bit Intel and AMD computers on Linux, and none yet for this one ($machine)." ;;
    *) fail "Remembrancer runs on Linux and on Apple Silicon Macs, and this is $system." ;;
  esac
  if [ "$system" = Linux ]; then
    { have systemctl && [ "$(systemctl is-system-running 2> /dev/null)" != offline ]; } \
      || fail "Remembrancer runs in the background as systemd services, and this system is not running systemd."
  fi
}

# Downloads, checks and unpacks into a scratch folder beside the final one, then moves the
# result into place in one step, so the final folder is never half there.
unpack() { # <folder>
  have curl || have wget || fail "curl or wget is needed to download Remembrancer."
  have tar || fail "tar is needed to unpack Remembrancer."
  have sha256sum || have shasum || fail "sha256sum or shasum is needed to check the download."
  mkdir -p "$home"
  scratch="$(mktemp -d "$home/download.XXXXXX")"
  # This runs only when something went wrong: it is taken off again below. The bash macOS has
  # as sh can arrive here with status 0 after an error.
  trap 'status=$?; rm -rf "$scratch"; [ "$status" != 0 ] || status=1; exit "$status"' EXIT
  trap 'exit 130' HUP INT TERM

  name="remembrancer-$version-$target"
  # REMEMBRANCER_DOWNLOADS: another folder to take the archive from, to try a release before
  # it is published. The archive still has to match the SHA-256 above.
  from="${REMEMBRANCER_DOWNLOADS:-$downloads}"
  echo "Downloading Remembrancer ${version}…" >&2
  fetch "$from/$name.tar.gz" "$scratch/$name.tar.gz" \
    || fail "could not download $from/$name.tar.gz. Nothing was installed."
  [ "$(sha256 "$scratch/$name.tar.gz")" = "$expected" ] \
    || fail "the download does not match its published SHA-256, so it is damaged or not the one that was published. Nothing was installed. Run this again."
  echo "Unpacking it to ${1}…" >&2
  tar -xzf "$scratch/$name.tar.gz" -C "$scratch" \
    || fail "could not unpack the download, which needs about 600 MB free in $home. Nothing was installed."
  "$scratch/$name/runtime/node" --version > /dev/null 2>&1 \
    || fail "the Node.js that comes with Remembrancer does not start here. On Linux it needs glibc 2.31 or newer (Debian 11, Ubuntu 20.04). Nothing was installed."
  mv "$scratch/$name" "$1"
  rm -rf "$scratch"
  trap - EXIT HUP INT TERM
}

version_in() { # <folder>
  sed -n 's/.*"version": "\([^"]*\)".*/\1/p' "$1/bundle.json" 2> /dev/null || true
}

main() {
  set -eu
  case "$version" in @*) fail "this is the source of the script. Each release has a copy that is ready to run." ;; esac
  # A user's own files would end up belonging to root, or in root's home folder.
  [ "$(id -u)" != 0 ] || [ -z "${SUDO_USER:-}" ] \
    || fail "run this without sudo, as the user who has the notes. The installer asks for sudo itself when it needs it."
  choose_download
  home="$HOME/.remembrancer"
  app="$home/app"
  next="$home/next"
  # An update, or going back from one, that was cut off between its two renames.
  for older in "$home/replaced" "$home/returning"; do
    if [ ! -e "$app" ] && [ -e "$older" ]; then mv "$older" "$app"; fi
  done

  if [ ! -e "$app" ]; then
    unpack "$app"
  elif [ "$(version_in "$app")" != "$version" ]; then
    ready="$(version_in "$next")"
    if [ "$ready" != "$version" ]; then
      # Anything but an earlier download is not this script's to delete.
      [ -n "$ready" ] || [ ! -e "$next" ] || fail "$next is in the way, and it is not a download of Remembrancer. Move it somewhere else and run this again. Nothing was changed."
      rm -rf "$next"
      unpack "$next"
    fi
    set -- update "$@"
    app="$next"
  elif [ -e "$home/replaced" ] || [ -e "$home/returning" ] || [ -e "$home/discarded" ]; then
    # This version is there because an update to it, or back to it, was cut off: finish that.
    set -- update "$@"
  fi
  # Otherwise the same version is there: carry on with it, as after an install that was interrupted.

  # In `curl … | sh` this script is the standard input, so the installer gets the terminal the
  # output goes to. It is named by its own path: macOS cannot wait for input on /dev/tty.
  if [ ! -t 0 ] && [ -t 1 ]; then
    # Inside $(…) the output is no longer the terminal, so it is kept as 3.
    exec 3<&1
    terminal="$(tty <&3)"
    exec 3<&-
    exec "$app/remembrancer" "$@" < "$terminal"
  fi
  exec "$app/remembrancer" "$@"
}

main "$@"
