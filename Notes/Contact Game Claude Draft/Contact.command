#!/bin/sh
# Starts Contact and opens it in the browser.
# macOS: double-click this file. macOS or Linux: sh Contact.command

cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Contact needs Node.js 20 or newer. Install it from https://nodejs.org and open this again."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "First run: installing what the game needs..."
  npm install || exit 1
fi

CONTACT_OPEN="${CONTACT_OPEN:-1}" exec node server/index.js
