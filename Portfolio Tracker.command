#!/bin/zsh
# Double-click to open Portfolio Tracker. Starts the local server if it is not
# running yet and opens the app in your browser. The server stops by itself a few
# seconds after the last Portfolio Tracker tab is closed; closing this window stops it too.

cd "$(dirname "$0")" || exit 1
PORT=7979
URL="http://127.0.0.1:$PORT/start"

if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/api/settings"; then
  open "$URL"
  exit 0
fi

NODE="$(command -v node)"
for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
  [ -z "$NODE" ] && [ -x "$candidate" ] && NODE="$candidate"
done
if [ -z "$NODE" ]; then
  echo "Node.js was not found. Install it from https://nodejs.org and open this again."
  read -k1 "?Press any key to close."
  exit 1
fi

( sleep 1; open "$URL" ) &
AUTO_STOP=1 exec "$NODE" server.mjs
