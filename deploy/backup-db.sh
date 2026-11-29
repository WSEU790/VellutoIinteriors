#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Velluto Growth Engine: database and uploads backup
#
# Writes a compressed PostgreSQL dump (pg_dump custom format), checks that it
# can be read back, archives uploaded files from STORAGE_DIR, and prunes old
# copies. Run by velluto-backup.timer nightly and by setup-vps.sh before
# every migration.
#
# Usage (as root):
#   bash deploy/backup-db.sh [--label nightly|predeploy|manual] [--env FILE] [--dir DIR]
#
# Defaults: --label manual, --env /srv/velluto/app/.env, --dir /var/backups/velluto
# Retention (newest kept per label; override via environment):
#   KEEP_NIGHTLY=14  KEEP_WEEKLY=8  KEEP_PREDEPLOY=10  KEEP_MANUAL=10
# Each Sunday's nightly backup is also kept as a weekly copy.
#
# Restore: see docs/DEPLOYMENT.md, "Backups".
# -----------------------------------------------------------------------------
set -euo pipefail
umask 077

ENV_FILE=/srv/velluto/app/.env
BACKUP_ROOT=/var/backups/velluto
LABEL=manual

log() { printf '[backup] %s\n' "$*"; }
die() { printf '[backup] ERROR: %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --label) LABEL="${2:-}"; shift 2 ;;
    --env) ENV_FILE="${2:-}"; shift 2 ;;
    --dir) BACKUP_ROOT="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
done
[[ "$LABEL" =~ ^(nightly|predeploy|manual)$ ]] || die "--label must be nightly, predeploy or manual"
[[ -r "$ENV_FILE" ]] || die "Cannot read $ENV_FILE"
command -v pg_dump >/dev/null || die "pg_dump not found (install the postgresql-client package)"
command -v node >/dev/null || die "node not found"

# Read single values from the .env file without executing it as shell code.
read_env() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -E "s/^\"(.*)\"$/\1/; s/^'(.*)'$/\1/"; }
DATABASE_URL="$(read_env DATABASE_URL)"
STORAGE_DIR="$(read_env STORAGE_DIR)"
[[ -n "$DATABASE_URL" ]] || die "DATABASE_URL is not set in $ENV_FILE"

# Hand credentials to pg_dump through libpq environment variables, never as
# command-line arguments (which other users could read from the process list).
while IFS='=' read -r key value; do
  [[ -n "$key" ]] && export "$key=$value"
done < <(DB_URL="$DATABASE_URL" node -e '
  const u = new URL(process.env.DB_URL);
  const out = {
    PGHOST: u.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    PGSSLMODE: u.searchParams.get("sslmode") || "",
  };
  for (const [k, v] of Object.entries(out)) if (v) process.stdout.write(`${k}=${v}\n`);
')
unset DATABASE_URL

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$BACKUP_ROOT/$LABEL"
install -d -m 700 "$BACKUP_ROOT" "$DEST"

# --- Database ------------------------------------------------------------------
DUMP="$DEST/velluto-db-$STAMP.dump"
log "Dumping database '$PGDATABASE' to $DUMP"
pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$DUMP.partial"
pg_restore --list "$DUMP.partial" >/dev/null || { rm -f "$DUMP.partial"; die "The dump could not be read back; backup discarded"; }
mv "$DUMP.partial" "$DUMP"
log "Database dump OK ($(du -h "$DUMP" | cut -f1))"

# --- Uploaded files ------------------------------------------------------------------
if [[ -n "$STORAGE_DIR" ]]; then
  [[ "$STORAGE_DIR" = /* ]] || STORAGE_DIR="$(cd "$(dirname "$ENV_FILE")" && pwd)/$STORAGE_DIR"
  if [[ -d "$STORAGE_DIR" ]]; then
    FILES="$DEST/velluto-files-$STAMP.tar.gz"
    tar -C "$STORAGE_DIR" -czf "$FILES.partial" .
    mv "$FILES.partial" "$FILES"
    log "Uploads archived from $STORAGE_DIR ($(du -h "$FILES" | cut -f1))"
  else
    log "STORAGE_DIR $STORAGE_DIR does not exist yet; no uploads to archive"
  fi
fi

# --- Weekly copy and retention -----------------------------------------------------------
if [[ "$LABEL" == nightly && "$(date -u +%u)" == 7 ]]; then
  install -d -m 700 "$BACKUP_ROOT/weekly"
  cp -l "$DEST"/velluto-*-"$STAMP".* "$BACKUP_ROOT/weekly/" 2>/dev/null || cp "$DEST"/velluto-*-"$STAMP".* "$BACKUP_ROOT/weekly/"
  log "Kept a weekly copy"
fi

prune() { # dir keep
  local dir="$1" keep="$2" kind
  [[ -d "$dir" ]] || return 0
  for kind in db files; do
    # Filenames are timestamped and contain no spaces, so ls/xargs are safe here.
    # `|| true`: ls exits non-zero when a label has no files of this kind yet.
    # shellcheck disable=SC2012
    { ls -1t "$dir"/velluto-"$kind"-*.* 2>/dev/null || true; } | tail -n +"$((keep + 1))" | xargs -r rm -f --
  done
}
prune "$BACKUP_ROOT/nightly" "${KEEP_NIGHTLY:-14}"
prune "$BACKUP_ROOT/weekly" "${KEEP_WEEKLY:-8}"
prune "$BACKUP_ROOT/predeploy" "${KEEP_PREDEPLOY:-10}"
prune "$BACKUP_ROOT/manual" "${KEEP_MANUAL:-10}"
log "Done"
