#!/bin/zsh
set -eu
cd "$(dirname "$0")"
if [[ -x ./runtime/bin/node ]]; then
  exec ./runtime/bin/node server.cjs "$@"
fi
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
exec node server.cjs "$@"
