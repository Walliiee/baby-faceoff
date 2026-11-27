#!/bin/bash
# Double-click to start Baby Face-Off, then open the setup page.
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
(sleep 1.5; open "http://localhost:3000/host") &
# caffeinate keeps the Mac and its screen awake while the game runs: scores live in memory and are lost if the server stops
caffeinate -di node server.js
