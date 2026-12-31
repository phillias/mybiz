#!/usr/bin/env bash
# Render the mybiz Convex compose env file from BWS (project philliasfederal).
#
# The rendered docker-compose.env lives at the repo root next to
# docker-compose.yml and is gitignored — the secrets come from Bitwarden
# Secrets Manager, never from this repository.
#
# Usage: deploy/render-env.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT="$REPO_ROOT/docker-compose.env"

command -v chezmoi >/dev/null 2>&1 || { echo "error: chezmoi is required to render BWS secrets" >&2; exit 1; }

umask 077
chezmoi execute-template --source "$SCRIPT_DIR/chezmoi" < "$SCRIPT_DIR/chezmoi/docker-compose.env.tmpl" > "$OUT"
echo "rendered $OUT"
