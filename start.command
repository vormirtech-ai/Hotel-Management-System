#!/bin/sh
# Runs Saba in this browser only. For the restaurant till run: npm start
cd "$(dirname "$0")"
(sleep 1; open http://localhost:8000/) &
node serve.js 8000
