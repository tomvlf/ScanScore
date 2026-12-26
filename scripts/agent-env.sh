#!/bin/sh
# Create a throwaway .env for one agent worktree: its own secrets, its own
# compose project and its own host port. Refuses to overwrite an existing .env.
# Usage: sh scripts/agent-env.sh <name> <port>   (run from the repository root)
set -eu
if [ $# -ne 2 ]; then
  echo "Usage: $0 <name> <port>" >&2
  exit 2
fi
name=$1
port=$2
case $name in
  '' | *[!a-z0-9_-]*)
    echo "Project name must be lowercase letters, digits, '-' or '_', got '$name'" >&2
    exit 2
    ;;
esac
case $port in
  '' | *[!0-9]*)
    echo "Port must be a number, got '$port'" >&2
    exit 2
    ;;
esac
if [ -f .env ]; then
  echo "Refusing to overwrite an existing .env" >&2
  exit 1
fi
sh scripts/generate-secrets.sh
{
  echo "COMPOSE_PROJECT_NAME=$name"
  echo "APP_PORT=$port"
} >>.env
chmod 600 .env
printf '%s\n' "Created .env for project '$name' on 127.0.0.1:$port. Set ALLOWED_ORIGINS to the exact HTTPS origin."
