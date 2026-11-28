#!/usr/bin/env bash
# One-time server setup for `git push` deploys of SEE.
# Run on the Ubuntu server as your deploy user (not root):  bash server-setup.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/see}"
# Folder inside the repository that holds docker-compose.yml ("landing" in See-Hackathon; "." if it's at the root)
APP_SUBDIR="${APP_SUBDIR:-landing}"
COMPOSE_DIR="$APP_DIR/$APP_SUBDIR"
REPO_DIR="${REPO_DIR:-$HOME/see.git}"
BRANCH="${BRANCH:-main}"

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mError: %s\033[0m\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] && die "run as your deploy user, not root (sudo is used where needed)"
command -v sudo >/dev/null || die "sudo is required"

say "Installing packages (git, curl, openssl)"
sudo apt-get update -qq
sudo apt-get install -y -qq git curl openssl >/dev/null

if ! command -v docker >/dev/null; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
fi
if ! id -nG "$USER" | grep -qw docker; then
  sudo usermod -aG docker "$USER"
  NEED_RELOGIN=1
fi

say "Creating app folder $APP_DIR"
sudo mkdir -p "$APP_DIR"
sudo chown "$USER:$USER" "$APP_DIR"
chmod 750 "$APP_DIR"

say "Creating bare repository $REPO_DIR"
if [[ ! -d "$REPO_DIR" ]]; then
  git init --bare --initial-branch="$BRANCH" "$REPO_DIR" >/dev/null
fi

say "Installing post-receive hook"
cat > "$REPO_DIR/hooks/post-receive" <<HOOK
#!/usr/bin/env bash
# Deploys pushes to $BRANCH into $APP_DIR and rebuilds the Docker stack.
set -uo pipefail
export APP_DIR="$APP_DIR" COMPOSE_DIR="$COMPOSE_DIR" GIT_DIR="$REPO_DIR" BRANCH="$BRANCH"
exec "$REPO_DIR/hooks/deploy.sh"
HOOK
chmod +x "$REPO_DIR/hooks/post-receive"

cat > "$REPO_DIR/hooks/deploy.sh" <<'DEPLOY'
#!/usr/bin/env bash
set -uo pipefail
LOG="$GIT_DIR/deploy.log"
log() { printf '[deploy] %s\n' "$*"; printf '%s %s\n' "$(date -Is)" "$*" >> "$LOG" 2>/dev/null || true; }
fail() { printf '\033[1;31m[deploy] FAILED: %s\033[0m\n' "$*"; printf '%s FAILED: %s\n' "$(date -Is)" "$*" >> "$LOG" 2>/dev/null || true; exit 1; }

target=""
while read -r _old new ref; do
  [[ "$ref" == "refs/heads/$BRANCH" ]] && target="$new"
done
if [[ -z "$target" ]]; then
  log "push did not touch $BRANCH, nothing to deploy"
  exit 0
fi
[[ "$target" =~ ^0+$ ]] && { log "$BRANCH was deleted, nothing to deploy"; exit 0; }

# one deploy at a time
exec 9>"$GIT_DIR/deploy.lock"
flock -n 9 || fail "another deploy is running"

[[ -f "$COMPOSE_DIR/.env" ]] || fail "$COMPOSE_DIR/.env is missing. Create it from .env.example (see deploy/DEPLOY.md)"

previous="$(cat "$APP_DIR/.deployed" 2>/dev/null || true)"
log "deploying $BRANCH ${target:0:8} (previous: ${previous:0:8})"

checkout() { git --work-tree="$APP_DIR" checkout -f -q "$1" -- . && git --work-tree="$APP_DIR" clean -fdq -e .env -e .deployed -e certs; }
build()    { (cd "$COMPOSE_DIR" && docker compose up -d --build --remove-orphans); }
healthy()  {
  for _ in $(seq 1 30); do
    if curl -fsS http://127.0.0.1:8787/api/health >/dev/null 2>&1 && curl -fsS -o /dev/null http://127.0.0.1:3000/; then return 0; fi
    sleep 2
  done
  return 1
}
# checkout into the work tree without moving HEAD of the bare repo
git read-tree "$target" || fail "cannot read commit $target"
checkout "$target" || fail "checkout failed"

if build && healthy; then
  echo "$target" > "$APP_DIR/.deployed"
  docker image prune -f >/dev/null 2>&1 || true
  printf '\033[1;32m[deploy] OK: %s is live\033[0m\n' "${target:0:8}"
  log "OK ${target:0:8}"
  exit 0
fi

if [[ -n "$previous" ]]; then
  printf '\033[1;33m[deploy] new version failed, rolling back to %s\033[0m\n' "${previous:0:8}"
  git read-tree "$previous" && checkout "$previous" && build && healthy \
    && fail "build or health check failed for ${target:0:8}; rolled back to ${previous:0:8}" \
    || fail "build failed AND rollback failed. Check: cd $APP_DIR && docker compose logs"
fi
fail "build or health check failed. Check: cd $APP_DIR && docker compose logs --tail=100"
DEPLOY
chmod +x "$REPO_DIR/hooks/deploy.sh"

if [[ ! -f "$COMPOSE_DIR/.env" ]]; then
  say "Creating $COMPOSE_DIR/.env"
  mkdir -p "$COMPOSE_DIR"
  read -rp "Site URL (e.g. https://app.getseeapp.com): " app_url
  app_url="${app_url%/}"
  [[ "$app_url" =~ ^https?:// ]] || die "URL must start with https:// (or http:// for testing)"
  read -rp "Google OAuth client ID (Enter to skip, email sign-in still works): " gid
  gsecret=""
  [[ -n "$gid" ]] && { read -rsp "Google OAuth client secret (hidden): " gsecret; echo; }
  read -rsp "Resend API key (Enter to skip, emails then go to the API log): " resend_key; echo
  umask 077
  cat > "$COMPOSE_DIR/.env" <<ENV
APP_URL=$app_url
ENCRYPTION_KEYS=1:$(openssl rand -base64 32)
ENCRYPTION_KEY_ID=1
GOOGLE_CLIENT_ID=$gid
GOOGLE_CLIENT_SECRET=$gsecret
RESEND_API_KEY=$resend_key
EMAIL_FROM=SEE <no-reply@getseeapp.com>
# Database in Docker on this server. To use a separate DB server instead,
# remove COMPOSE_PROFILES and set DATABASE_URL (see deploy/DEPLOY.md).
COMPOSE_PROFILES=db
POSTGRES_PASSWORD=$(openssl rand -hex 24)
SEE_OWNER_PASSWORD=$(openssl rand -hex 24)
SEE_APP_PASSWORD=$(openssl rand -hex 24)
ENV
  echo "Saved (permissions 600). Database passwords and the encryption key were generated."
  echo "Back up ENCRYPTION_KEYS somewhere safe: without it, chat messages and intros can't be read."
fi

say "Done"
cat <<MSG
Push target for your computer:
    $USER@$(hostname -I | awk '{print $1}'):$REPO_DIR

Next: run deploy/git/deploy.ps1 on Windows (or: git remote add prod <target> && git push prod $BRANCH).
Deploy log: $REPO_DIR/deploy.log
Settings:   $COMPOSE_DIR/.env
MSG
[[ "${NEED_RELOGIN:-0}" == 1 ]] && echo "IMPORTANT: you were added to the docker group. Log out and back in before the first push."
exit 0
