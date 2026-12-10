#!/bin/sh
set -eu

# Fly mounts volumes root-owned. When starting as root, hand /app/data to the
# node user before dropping privileges so SQLite can create its database.
if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/data
  chown -R node:node /app/data
  exec gosu node "$@"
fi

exec "$@"
