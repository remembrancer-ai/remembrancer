#!/bin/sh
# Installs a release made by make-release.mjs for real, as someone who runs the one-line
# command, then checks it, updates to it and uninstalls it. For a computer that is thrown away
# afterwards, such as a GitHub runner or a container with systemd: it sets up background
# services, using sudo without a password on Linux.
#
#   sh scripts/check-install.sh <the folder make-release.mjs wrote>
#
# The notes are the tidy sample and the model key is made up, so no paid call can succeed.
set -eu
release="$(cd "$1" && pwd)"
app="$HOME/.remembrancer/app"
data="$HOME/vault-suite-data"
work="$HOME/remembrancer-check"
for path in "$HOME/.remembrancer" "$data" "$work"; do
  [ ! -e "$path" ] || { echo "check-install: $path is already here, and this needs a computer Remembrancer was never installed on" >&2; exit 2; }
done

step() {
  printf '\n▶ %s\n' "$*"
}

mkdir "$work"
cat > "$work/answers.json" <<JSON
{
  "version": 1,
  "vault": { "path": "$work/notes", "sample": "tidy" },
  "providers": { "anthropic": "env:CHECK_INSTALL_KEY" },
  "curator": { "install": true, "daily_budget_cents": 1 }
}
JSON
export CHECK_INSTALL_KEY=sk-ant-made-up-for-check-install

# The services' own words, when a step fails.
show_logs() {
  status=$?
  [ "$status" != 0 ] || return 0
  step "Failed. The services' logs:"
  if [ "$(uname -s)" = Darwin ]; then
    cat "$data"/logs/*.log || true
  else
    sudo journalctl -u 'remembrancer-*' --no-pager || true
  fi | grep -v '\[embedder-worker\] #' | tail -n 120
  exit "$status"
}
trap show_logs EXIT

step "The one-line command"
REMEMBRANCER_DOWNLOADS="file://$release" \
  sh -s -- --answers "$work/answers.json" --yes --skip-network-check < "$release/get-remembrancer.sh"

step "Both services answer"
"$app/remembrancer" status

# A frozen Engine is killed by its own watch (#1100), and only the service manager brings it back.
step "Engine comes back when it is killed"
pkill -KILL -f 'engine/dist/index.js --transport http'
tries=0
sleep 2
until "$app/remembrancer" status > "$work/status" 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 24 ] || { cat "$work/status" >&2; echo "check-install: Engine did not come back" >&2; exit 1; }
  sleep 5
done

# The installed copy is made to call itself an older version, so the release updates it to itself.
step "Update"
version="$("$app/remembrancer" --version)"
sed 's/"version": "[^"]*"/"version": "0.0.1"/' "$app/bundle.json" > "$work/bundle.json"
mv "$work/bundle.json" "$app/bundle.json"
REMEMBRANCER_DOWNLOADS="file://$release" "$app/remembrancer" update --yes
[ "$("$app/remembrancer" --version)" = "$version" ] || { echo "check-install: this is not $version" >&2; exit 1; }

step "Uninstall"
"$app/remembrancer" uninstall --yes
case "$(uname -s)" in
  Darwin) services="$HOME/Library/LaunchAgents" ;;
  *) services=/etc/systemd/system ;;
esac
left="$(find "$services" -name '*remembrancer*')"
[ -z "$left" ] || { echo "check-install: uninstall left $left" >&2; exit 1; }
printf '\nThis release installs, runs, updates and uninstalls.\n'
