#!/bin/zsh
set -e
cd -- "$(dirname -- "$0")"
if ! command -v node >/dev/null || ! command -v python3 >/dev/null; then
  print 'Install Node.js 22 and Python 3 before opening the demo.'
  exit 1
fi
print 'Open http://127.0.0.1:4173 in your browser.'
print 'OC code: XENORA-OC. Observer code: XENORA-HEAD.'
print 'Keep this window open while using the demo. Control-C stops it.'
exec env DEMO_MODE=1 HOST=127.0.0.1 PORT=4173 APP_URL=http://127.0.0.1:4173 DB_PATH=data/demo.sqlite node server.mjs
