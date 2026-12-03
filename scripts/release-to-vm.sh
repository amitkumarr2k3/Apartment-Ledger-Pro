#!/usr/bin/env bash
# Copyright (C) Siemens AG 2026. All rights reserved. Confidential.
set -euo pipefail

# End-to-end image deployment to a VM with one command.
# Builds images locally, creates tarball, copies runtime files, loads images,
# and starts the stack remotely using docker compose.
#
# Example (HTTP/staging):
#   ./scripts/release-to-vm.sh --host azureuser@1.2.3.4 --key ~/.ssh/apf_vm --tag 2026.09.08 --mode local
#
# Example (HTTPS/production):
#   ./scripts/release-to-vm.sh --host azureuser@1.2.3.4 --key ~/.ssh/apf_vm --tag 2026.09.08 --mode prod

usage() {
  cat <<'EOF'
Usage:
  ./scripts/release-to-vm.sh --host <user@vm> --key <ssh-key-path> [options]

Required:
  --host <user@vm>          SSH target, e.g. azureuser@20.244.x.x
  --key <ssh-key-path>      SSH private key path

Optional:
  --tag <tag>               Image tag (default: YYYYmmdd-HHMMSS)
  --mode <local|prod>       local=HTTP base compose, prod=prod+https overlays (default: local)
  --env-file <path>         Env file to copy as .env on VM (default: .env)
  --project-name <name>     Docker Compose project name on VM (default: detect existing; rfp_nxtgen for first deploy)
  --remote-dir <dir>        Remote deploy directory under HOME (default: deploy)
  --skip-build              Reuse existing release-<tag>.tar, skip local build

Notes:
  - In prod mode, DOMAIN must be set inside the env file.
  - Recommended for prod: keep a separate untracked file (for example, .env.prod)
    and pass it via --env-file .env.prod.
  - This script does not copy source code; only images + compose/env runtime files.
  - Services are replaced in dependency order while the existing web proxy stays online.
  - Database volumes are preserved, and stale archives/images are pruned only after health checks pass.
EOF
}

HOST=""
KEY=""
TAG="$(date +%Y%m%d-%H%M%S)"
MODE="local"
ENV_FILE=".env"
PROJECT_NAME=""
REMOTE_DIR="deploy"
SKIP_BUILD="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      HOST="${2:-}"; shift 2 ;;
    --key)
      KEY="${2:-}"; shift 2 ;;
    --tag)
      TAG="${2:-}"; shift 2 ;;
    --mode)
      MODE="${2:-}"; shift 2 ;;
    --env-file)
      ENV_FILE="${2:-}"; shift 2 ;;
    --project-name)
      PROJECT_NAME="${2:-}"; shift 2 ;;
    --remote-dir)
      REMOTE_DIR="${2:-}"; shift 2 ;;
    --skip-build)
      SKIP_BUILD="true"; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1 ;;
  esac
done

if [[ -z "$HOST" || -z "$KEY" ]]; then
  echo "--host and --key are required." >&2
  usage
  exit 1
fi

if [[ "$MODE" != "local" && "$MODE" != "prod" ]]; then
  echo "--mode must be either local or prod." >&2
  exit 1
fi

if [[ -n "$PROJECT_NAME" && ! "$PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]]; then
  echo "Invalid --project-name '$PROJECT_NAME'." >&2
  echo "Use only lowercase letters, digits, hyphens, and underscores; start with a letter or digit." >&2
  exit 1
fi

# WSL convenience: if key path is missing, try matching by filename under
# /mnt/c/Users/*/.ssh/ (common when users pass ~/.ssh but key is in Windows home).
if [[ ! -f "$KEY" ]]; then
  KEY_NAME="$(basename "$KEY")"
  if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
    shopt -s nullglob
    key_candidates=(/mnt/c/Users/*/.ssh/"$KEY_NAME")
    shopt -u nullglob
    if [[ ${#key_candidates[@]} -eq 1 ]]; then
      echo "Key not found at $KEY; using detected WSL/Windows key: ${key_candidates[0]}"
      KEY="${key_candidates[0]}"
    fi
  fi
fi

if [[ ! -f "$KEY" ]]; then
  echo "SSH key not found: $KEY" >&2
  echo "Tip: on WSL, use --key /mnt/c/Users/<windows-user>/.ssh/<key-file>" >&2
  exit 1
fi

KEY_CLEANUP=""
# OpenSSH on Linux/WSL rejects private keys from Windows mounts when perms look
# too open (for example 0777). Create a secure temp copy and use that.
if [[ -n "${WSL_DISTRO_NAME:-}" && "$KEY" == /mnt/* ]]; then
  KEY_TMP="$(mktemp "${TMPDIR:-/tmp}/release-key.XXXXXX")"
  cp "$KEY" "$KEY_TMP"
  chmod 600 "$KEY_TMP"
  KEY="$KEY_TMP"
  KEY_CLEANUP="$KEY_TMP"
  trap 'if [[ -n "${KEY_CLEANUP:-}" && -f "$KEY_CLEANUP" ]]; then rm -f "$KEY_CLEANUP"; fi' EXIT
  echo "Using secure temporary key copy for SSH auth (WSL mounted key detected)."
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# Resolve env file path after switching to repo root so relative paths are stable.
if [[ "$MODE" == "prod" && "$ENV_FILE" == ".env" && -f ".env.prod" ]]; then
  echo "Prod mode detected .env.prod. Using .env.prod (override with --env-file)."
  ENV_FILE=".env.prod"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Env file not found: $ENV_FILE" >&2
  if [[ "$MODE" == "prod" ]]; then
    echo "Tip: create an untracked .env.prod and run with --env-file .env.prod" >&2
  fi
  exit 1
fi

if [[ ! -f "docker-compose.yml" || ! -f "docker-compose.images.yml" ]]; then
  echo "Run this script from repository root (or keep scripts/ under repo)." >&2
  exit 1
fi

if [[ "$MODE" == "prod" ]]; then
  if ! grep -Eq '^DOMAIN=.+' "$ENV_FILE"; then
    echo "Prod mode requires DOMAIN in $ENV_FILE." >&2
    echo "Tip: keep local values in .env and prod values in .env.prod, then use --env-file .env.prod" >&2
    exit 1
  fi
fi

RELEASE_TAR="release-${TAG}.tar"
SSH_OPTS=(-i "$KEY" -o StrictHostKeyChecking=accept-new)
RSYNC_SSH_CMD=$(printf 'ssh -i %q -o StrictHostKeyChecking=accept-new' "$KEY")

if [[ -z "$PROJECT_NAME" ]]; then
  echo "Resolving existing Docker Compose database project on VM..."
  existing_db_projects="$(ssh "${SSH_OPTS[@]}" "$HOST" "docker ps -a --filter label=com.docker.compose.service=db --format '{{.Label \"com.docker.compose.project\"}}' | sed '/^$/d' | sort -u")"
  project_count="$(printf '%s\n' "$existing_db_projects" | sed '/^$/d' | wc -l | tr -d ' ')"
  if [[ "$project_count" == "1" ]]; then
    PROJECT_NAME="$existing_db_projects"
    echo "Reusing existing Compose project '$PROJECT_NAME' and its pgdata volume."
  elif [[ "$project_count" == "0" ]]; then
    orphan_pgdata="$(ssh "${SSH_OPTS[@]}" "$HOST" "docker volume ls -q --filter label=com.docker.compose.volume=pgdata")"
    if [[ -n "$orphan_pgdata" ]]; then
      echo "Refusing automatic first deployment because existing pgdata volumes have no active database container:" >&2
      printf '%s\n' "$orphan_pgdata" >&2
      echo "Identify the production volume and pass the matching --project-name; no volume was changed." >&2
      exit 1
    fi
    PROJECT_NAME="rfp_nxtgen"
    echo "No existing database project found; using '$PROJECT_NAME' for first deployment."
  else
    echo "Multiple existing Docker Compose database projects were found:" >&2
    printf '%s\n' "$existing_db_projects" >&2
    echo "Pass the production --project-name explicitly. Refusing to choose a database volume." >&2
    exit 1
  fi
fi

COMPOSE_ARGS="-f docker-compose.yml -f docker-compose.images.yml"
if [[ "$MODE" == "prod" ]]; then
  COMPOSE_ARGS+=" -f docker-compose.prod.yml -f docker-compose.https.yml"
fi

if [[ "$SKIP_BUILD" != "true" ]]; then
  echo "[1/7] Building + packaging images locally..."
  ./scripts/build-release-images.sh "$TAG" "$RELEASE_TAR"
else
  if [[ ! -f "$RELEASE_TAR" ]]; then
    echo "--skip-build set, but tarball not found: $RELEASE_TAR" >&2
    exit 1
  fi
fi

echo "[2/7] Preparing remote directory..."
ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p \"\$HOME/$REMOTE_DIR\""
ssh "${SSH_OPTS[@]}" "$HOST" "sudo mkdir -p \"\$HOME/$REMOTE_DIR/web/templates-https\" \"\$HOME/$REMOTE_DIR/ETL/config\" \"\$HOME/$REMOTE_DIR/ETL/input\" \"\$HOME/$REMOTE_DIR/ETL/output\" \"\$HOME/$REMOTE_DIR/web\" \"\$HOME/$REMOTE_DIR/hk_scripts\""
ssh "${SSH_OPTS[@]}" "$HOST" "sudo chown -R azureuser:azureuser \"\$HOME/$REMOTE_DIR\""

echo "[3/7] Copying image bundle + runtime files..."
scp "${SSH_OPTS[@]}" "$RELEASE_TAR" "$HOST:~/$REMOTE_DIR/$RELEASE_TAR"
if [[ -f "${RELEASE_TAR}.sha256" ]]; then
  scp "${SSH_OPTS[@]}" "${RELEASE_TAR}.sha256" "$HOST:~/$REMOTE_DIR/${RELEASE_TAR}.sha256"
fi
scp "${SSH_OPTS[@]}" \
  docker-compose.yml \
  docker-compose.images.yml \
  docker-compose.prod.yml \
  docker-compose.https.yml \
  "$HOST:~/$REMOTE_DIR/"
rsync -a --checksum --no-owner --no-group -e "$RSYNC_SSH_CMD" \
  "ETL/transform.py" \
  "ETL/README.md" \
  "ETL/requirements.txt" \
  "$HOST:~/$REMOTE_DIR/ETL/"
rsync -a --checksum --no-owner --no-group -e "$RSYNC_SSH_CMD" \
  "ETL/config/mapping.yaml" \
  "$HOST:~/$REMOTE_DIR/ETL/config/"
ssh "${SSH_OPTS[@]}" "$HOST" "rm -f \"\$HOME/$REMOTE_DIR/ETL/mapping.yaml\""
ssh "${SSH_OPTS[@]}" "$HOST" "test -f \"\$HOME/$REMOTE_DIR/ETL/transform.py\" && test -f \"\$HOME/$REMOTE_DIR/ETL/config/mapping.yaml\""
rsync -a --delete --checksum --no-owner --no-group -e "$RSYNC_SSH_CMD" "web/" "$HOST:~/$REMOTE_DIR/web/"
rsync -a --checksum --no-owner --no-group -e "$RSYNC_SSH_CMD" "scripts/db-cleanup.sh" "$HOST:~/$REMOTE_DIR/hk_scripts/"
rsync -a --checksum --no-owner --no-group -e "$RSYNC_SSH_CMD" "scripts/vm_housekeeping.sh" "$HOST:~/$REMOTE_DIR/hk_scripts/"
scp "${SSH_OPTS[@]}" "$ENV_FILE" "$HOST:~/$REMOTE_DIR/.env"

echo "[4/7] Loading images on VM..."
ssh "${SSH_OPTS[@]}" "$HOST" "cd \"\$HOME/$REMOTE_DIR\" && docker load -i \"$RELEASE_TAR\""

echo "[5/7] Activating the maintenance page and preparing the in-place release..."
ssh "${SSH_OPTS[@]}" "$HOST" bash -s -- "$PROJECT_NAME" "$TAG" "$REMOTE_DIR" "$MODE" <<'REMOTE'
set -euo pipefail
PROJECT_NAME="$1"
TAG="$2"
REMOTE_DIR="$3"
MODE="$4"

cd "$HOME/$REMOTE_DIR"
export APP_IMAGE_TAG="$TAG"
compose_args=(-p "$PROJECT_NAME" -f docker-compose.yml -f docker-compose.images.yml)
if [[ "$MODE" == "prod" ]]; then
  compose_args+=(-f docker-compose.prod.yml -f docker-compose.https.yml)
fi

active_app_projects="$(docker ps -a --filter label=com.docker.compose.service=db --format '{{.Label "com.docker.compose.project"}}' | sed '/^$/d' | sort -u | tr '\n' ' ')"
if [[ -n "$active_app_projects" ]]; then
  for existing_project in $active_app_projects; do
    if [[ "$existing_project" != "$PROJECT_NAME" ]]; then
      echo "Refusing to switch Compose projects during a production release." >&2
      echo "Requested project: $PROJECT_NAME" >&2
      echo "Existing database project(s): $active_app_projects" >&2
      echo "Reuse the existing --project-name so the original database volume remains attached." >&2
      exit 1
    fi
  done
fi

target_db_id="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT_NAME" --filter "label=com.docker.compose.service=db")"
if [[ -z "$target_db_id" ]]; then
  orphan_pgdata="$(docker volume ls -q --filter label=com.docker.compose.volume=pgdata)"
  if [[ -n "$orphan_pgdata" ]]; then
    echo "Refusing deployment: database volumes exist, but no database container belongs to project '$PROJECT_NAME'." >&2
    printf 'Existing pgdata volumes:\n%s\n' "$orphan_pgdata" >&2
    exit 1
  fi
fi

# Mark the currently running proxy for maintenance before replacing any app
# service. The marker is local to the old container, so it disappears when the
# healthy replacement web container starts. On a first deployment there is no
# web container to mark; the nginx image already contains the fallback page.
web_id="$(docker compose "${compose_args[@]}" ps --status running -q web)"
if [[ -n "$web_id" ]]; then
  docker exec "$web_id" sh -c 'touch /usr/share/nginx/html/maintenance.enabled' || true
fi

# Never remove containers from another Compose project. Its pgdata volume may contain production data.


# MailHog is a retired development-only service and is removed without taking
# down the live application stack.
mailhog_ids="$(docker ps -aq --filter 'name=mailhog')"
if [[ -n "$mailhog_ids" ]]; then
  docker rm -f $mailhog_ids >/dev/null 2>&1 || true
fi
mailhog_images="$(docker images -q 'mailhog/mailhog')"
if [[ -n "$mailhog_images" ]]; then
  docker rmi -f $mailhog_images >/dev/null 2>&1 || true
fi
REMOTE

echo "[6/7] Starting and validating stack on VM (mode=$MODE)..."
ssh "${SSH_OPTS[@]}" "$HOST" bash -s -- "$PROJECT_NAME" "$TAG" "$REMOTE_DIR" "$MODE" <<'REMOTE'
set -euo pipefail
PROJECT_NAME="$1"
TAG="$2"
REMOTE_DIR="$3"
MODE="$4"

cd "$HOME/$REMOTE_DIR"
export APP_IMAGE_TAG="$TAG"

compose_args=(-p "$PROJECT_NAME" -f docker-compose.yml -f docker-compose.images.yml)
if [[ "$MODE" == "prod" ]]; then
  compose_args+=(-f docker-compose.prod.yml -f docker-compose.https.yml)
fi

# Replace the stack in safe stages. The existing web proxy remains available
# to serve the maintenance page while migrations and the new application
# containers are prepared; transient upstream 5xx responses use the same page.
echo "Ensuring the database is available..."
docker compose "${compose_args[@]}" up -d --no-deps db

for attempt in $(seq 1 60); do
  db_id="$(docker compose "${compose_args[@]}" ps --status running -q db)"
  if [[ -n "$db_id" ]] && docker exec "$db_id" pg_isready -U apf -d apartment_finance >/dev/null 2>&1; then
    break
  fi
  if [[ "$attempt" == "60" ]]; then
    echo "Database failed to become ready" >&2
    docker compose "${compose_args[@]}" logs db --tail=100 >&2 || true
    exit 1
  fi
  sleep 2
done

echo "Checking that the selected database is not a fresh seed beside older volumes..."
db_volume="$(docker inspect "$db_id" --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}')"
alternate_pgdata="$(docker volume ls -q --filter label=com.docker.compose.volume=pgdata | grep -vFx "$db_volume" || true)"
if [[ -n "$alternate_pgdata" ]]; then
  database_fingerprint="$(docker compose "${compose_args[@]}" exec -T db psql -X -U apf -d apartment_finance -At -F '|' -c "SELECT (SELECT count(*) FROM allowed_emails), (SELECT count(*) FROM users), (SELECT count(*) FROM transactions);" | tr -d '\r')"
  IFS='|' read -r email_count user_count transaction_count <<< "$database_fingerprint"
  if [[ "$email_count" =~ ^[0-9]+$ && "$user_count" =~ ^[0-9]+$ && "$email_count" -le 3 && "$user_count" -le 1 ]]; then
    echo "Refusing release: attached volume '$db_volume' appears to contain only the original demo accounts, while older pgdata volumes exist:" >&2
    printf '%s\n' "$alternate_pgdata" >&2
    echo "Identify and restore the production volume before deploying. No database changes were made." >&2
    exit 1
  fi
fi

echo "Creating pre-migration database backup..."
backup_dir="$HOME/$REMOTE_DIR/backups/releases/$TAG"
mkdir -p "$backup_dir"
chmod 700 "$backup_dir"
backup_file="$backup_dir/database.sql.gz"
if [[ -e "$backup_file" ]]; then
  echo "Refusing to overwrite existing release database backup: $backup_file" >&2
  exit 1
fi
umask 077
docker compose "${compose_args[@]}" exec -T db pg_dump -U apf -d apartment_finance --clean --if-exists --no-owner | gzip -9 > "$backup_file"
gzip -t "$backup_file"
[[ -s "$backup_file" ]] || { echo "Database backup is empty; refusing migration" >&2; exit 1; }
echo "Database backup created: $backup_file"

echo "Running database migrations and idempotent seed..."
docker compose "${compose_args[@]}" run --rm --no-deps migrate
docker compose "${compose_args[@]}" run --rm --no-deps seed

echo "Starting the new API and SSR release..."
for service in api ssr; do
  old_ids="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT_NAME" --filter "label=com.docker.compose.service=$service")"
  if [[ -n "$old_ids" ]]; then
    docker rm -f $old_ids >/dev/null
  fi
done
if ! docker compose "${compose_args[@]}" up -d --force-recreate --no-deps --remove-orphans api ssr; then
  echo "Application services failed to start" >&2
  docker compose "${compose_args[@]}" ps -a >&2 || true
  docker compose "${compose_args[@]}" logs api ssr --tail=200 >&2 || true
  exit 1
fi

for attempt in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:4010/ready >/dev/null 2>&1 && \
     docker compose "${compose_args[@]}" exec -T ssr node -e "fetch('http://localhost:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
    echo "New API and SSR services are healthy"
    break
  fi
  if [[ "$attempt" == "60" ]]; then
    echo "Application services failed health checks" >&2
    docker compose "${compose_args[@]}" ps >&2 || true
    docker compose "${compose_args[@]}" logs api ssr --tail=100 >&2 || true
    exit 1
  fi
  sleep 2
done

# Verify Compose resolved the exact images loaded from this release before
# switching the public edge proxy. Reusing an old tag must not silently serve
# an old frontend bundle.
for service in api ssr; do
  container_id="$(docker compose "${compose_args[@]}" ps -q "$service")"
  repository="apf-${service}"
  [[ "$service" == "api" ]] && repository="apf-backend"
  expected_image="$(docker image inspect "${repository}:${TAG}" --format '{{.Id}}')"
  running_image="$(docker inspect "$container_id" --format '{{.Image}}')"
  if [[ "$expected_image" != "$running_image" ]]; then
    echo "Refusing frontend switch: $service is not running ${repository}:${TAG}" >&2
    exit 1
  fi
done

# Replace the edge proxy only after the new upstream services are healthy.
echo "Switching the web proxy to the new release..."
old_web_ids="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT_NAME" --filter "label=com.docker.compose.service=web")"
if [[ -n "$old_web_ids" ]]; then
  docker rm -f $old_web_ids >/dev/null
fi
docker compose "${compose_args[@]}" up -d --force-recreate --no-deps web
web_id="$(docker compose "${compose_args[@]}" ps --status running -q web)"
expected_web_image="$(docker image inspect "apf-web:${TAG}" --format '{{.Id}}')"
running_web_image="$(docker inspect "$web_id" --format '{{.Image}}')"
if [[ "$expected_web_image" != "$running_web_image" ]]; then
  echo "Refusing release success: web is not running apf-web:${TAG}" >&2
  exit 1
fi
expected_frontend_build="$(docker inspect "$web_id" --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}')"
served_frontend_build="$(curl -fsS http://127.0.0.1/frontend-build-id.txt)"
if [[ "$served_frontend_build" != "$expected_frontend_build" ]]; then
  echo "Refusing release success: frontend build mismatch ($served_frontend_build != $expected_frontend_build)" >&2
  exit 1
fi
if [[ -n "$web_id" ]]; then
  docker exec "$web_id" rm -f /usr/share/nginx/html/maintenance.enabled >/dev/null 2>&1 || true
fi

for attempt in $(seq 1 60); do
  if curl -fsS http://127.0.0.1/health >/dev/null 2>&1 && \
     curl -fsS http://127.0.0.1/ >/dev/null 2>&1 && \
     curl -fsS http://127.0.0.1:4010/ready >/dev/null 2>&1; then
    echo "Stack health checks passed"
    docker compose "${compose_args[@]}" ps
    docker compose "${compose_args[@]}" images
    break
  fi
  if [[ "$attempt" == "60" ]]; then
    echo "Stack failed end-to-end health checks" >&2
    docker compose "${compose_args[@]}" ps >&2 || true
    docker compose "${compose_args[@]}" logs api web ssr db --tail=100 >&2 || true
    echo "Proxy root response:" >&2
    curl -si http://127.0.0.1/ | head -30 >&2 || true
    exit 1
  fi
  sleep 2
done
REMOTE

echo "[7/7] Deployment succeeded — removing superseded releases and images..."
ssh "${SSH_OPTS[@]}" "$HOST" bash -s -- "$PROJECT_NAME" "$TAG" "$REMOTE_DIR" "$MODE" <<'REMOTE'
set -euo pipefail
PROJECT_NAME="$1"
TAG="$2"
REMOTE_DIR="$3"
MODE="$4"

cd "$HOME/$REMOTE_DIR"
export APP_IMAGE_TAG="$TAG"

compose_args=(-p "$PROJECT_NAME" -f docker-compose.yml -f docker-compose.images.yml)
if [[ "$MODE" == "prod" ]]; then
  compose_args+=(-f docker-compose.prod.yml -f docker-compose.https.yml)
fi

# Re-check the complete stack before deleting any recovery artifacts.  Using
# the same compose files is important: a bare `docker compose ps` can silently
# omit overlay-defined services or resolve a different image tag.
for service in db api ssr web; do
  container_id="$(docker compose "${compose_args[@]}" ps --status running -q "$service")"
  if [[ -z "$container_id" ]]; then
    echo "Refusing cleanup: required service is not running: $service" >&2
    docker compose "${compose_args[@]}" ps >&2 || true
    docker compose "${compose_args[@]}" logs "$service" --tail=100 >&2 || true
    exit 1
  fi
done

# Keep only the just-installed release archive and checksum.
find . -maxdepth 1 -type f -name 'release-*.tar' ! -name "release-$TAG.tar" -delete
find . -maxdepth 1 -type f -name 'release-*.tar.sha256' ! -name "release-$TAG.tar.sha256" -delete

# Remove superseded tags only when no container references them. Never force
# image removal: old and new tags can point to the same image ID, and a forced
# removal can make diagnosis/recovery impossible.
for repository in apf-backend apf-ssr apf-web; do
  while read -r old_tag; do
    [[ -z "$old_tag" || "$old_tag" == "$TAG" ]] && continue
    image_ref="${repository}:${old_tag}"
    if [[ -n "$(docker ps -aq --filter "ancestor=$image_ref")" ]]; then
      echo "Retaining in-use image: $image_ref"
      continue
    fi
    docker rmi "$image_ref" >/dev/null 2>&1 || true
  done < <(docker images "$repository" --format '{{.Tag}}')
done

# Only remove genuinely dangling images. Do not sweep all unused tagged images:
# those tags are needed for a safe rollback after a failed deployment.

# Remove only the legacy deploy network if Docker reports it unused.
docker network rm "deploy_default" >/dev/null 2>&1 || true

# Confirm cleanup did not disturb any required service and print status using
# the exact compose model used for this release.
for service in db api ssr web; do
  if [[ -z "$(docker compose "${compose_args[@]}" ps --status running -q "$service")" ]]; then
    echo "Required service stopped after cleanup: $service" >&2
    exit 1
  fi
done

if ! curl -fsS http://127.0.0.1/ >/dev/null; then
  echo "Refusing release success: public proxy is not serving the application" >&2
  curl -si http://127.0.0.1/ | head -30 >&2 || true
  exit 1
fi
web_id="$(docker compose "${compose_args[@]}" ps --status running -q web)"
if [[ -n "$web_id" ]]; then
  docker exec "$web_id" rm -f /usr/share/nginx/html/maintenance.enabled >/dev/null 2>&1 || true
fi

echo "Release retained: release-$TAG.tar"
docker compose "${compose_args[@]}" ps
REMOTE

echo
echo "Release complete."
echo "Host: $HOST"
echo "Tag : $TAG"
echo "Mode: $MODE"
echo "Proj: $PROJECT_NAME"
