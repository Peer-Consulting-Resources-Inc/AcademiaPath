#!/usr/bin/env bash
# AcademiaPath browser regression suite (EN/ES localization, five roles, navigation feedback, request budgets).
#
# Runs against the PRODUCTION BUILD on a DISPOSABLE local PostgreSQL database with synthetic demo data only:
#   1. creates a fresh database on the server in E2E_PG_ADMIN_URL, migrates it and runs the local demo seed
#      with a random one-time password (never printed);
#   2. starts the built API (dist/server.js) and `next start` on localhost;
#   3. runs `node --test` over e2e/*.test.ts, or the benchmark with `e2e/run.sh bench <label>`;
#   4. stops both servers and drops the database.
#
# Prerequisites: `pnpm install && pnpm build` (the web build must target API_ORIGIN=http://127.0.0.1:$E2E_API_PORT,
# the default 4000), a local PostgreSQL 16 superuser URL, and Playwright 1.63.0 with Chromium. Playwright is not a
# workspace dependency (it would add ~18 MB to the deployable images): it is taken from $PLAYWRIGHT_NODE_MODULES or,
# failing that, installed once into e2e/.tools (git-ignored).
#
# Usage:
#   E2E_PG_ADMIN_URL=postgresql://postgres@127.0.0.1:5432/postgres e2e/run.sh            # all tests
#   E2E_PG_ADMIN_URL=... e2e/run.sh test e2e/l10n.test.ts                                  # one file
#   E2E_PG_ADMIN_URL=... e2e/run.sh bench after                                            # e2e/results/bench-after.json
# Never point E2E_PG_ADMIN_URL at a shared, cloud or production server.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
E2E="$ROOT/e2e"
MODE="${1:-test}"
ADMIN_URL="${E2E_PG_ADMIN_URL:?Set E2E_PG_ADMIN_URL to a disposable local PostgreSQL server (superuser URL)}"
case "$ADMIN_URL" in
  *localhost*|*127.0.0.1*|*/tmp*) ;;
  *) echo "Refusing to run: E2E_PG_ADMIN_URL must point at a local disposable server." >&2; exit 2 ;;
esac
API_PORT="${E2E_API_PORT:-4000}"
WEB_PORT="${E2E_WEB_PORT:-3000}"
FAKE_GOOGLE_PORT="${E2E_FAKE_GOOGLE_PORT:-4555}"
FAKE_MS_PORT="${E2E_FAKE_MICROSOFT_PORT:-4556}"
DB="ap_e2e_$(date +%s)_$$"
DB_URL="${ADMIN_URL%/*}/$DB"
WORK="$(mktemp -d)"

# Playwright: the caller's copy, else a pinned copy in e2e/.tools (no browsers are downloaded if already present).
if [ -z "${PLAYWRIGHT_NODE_MODULES:-}" ]; then
  PLAYWRIGHT_NODE_MODULES="$E2E/.tools/node_modules"
  if [ ! -d "$PLAYWRIGHT_NODE_MODULES/playwright" ]; then
    npm install --silent --no-save --no-package-lock --prefix "$E2E/.tools" playwright@1.63.0
    "$PLAYWRIGHT_NODE_MODULES/.bin/playwright" install chromium
  fi
fi
export PLAYWRIGHT_NODE_MODULES

psql_admin() { node -e '
  const [url, sql] = process.argv.slice(1);
  import(process.env.PG_MODULE).then(async ({ default: pg }) => { const c = new pg.Client({ connectionString: url }); await c.connect(); await c.query(sql); await c.end(); });
' "$ADMIN_URL" "$1"; }
export PG_MODULE="$ROOT/apps/api/node_modules/pg/lib/index.js"

API_PID=""; WEB_PID=""; FAKE_PID=""; FAKE_MS_PID=""
cleanup() {
  if [ -n "$WEB_PID" ]; then kill "$WEB_PID" 2>/dev/null || true; fi
  if [ -n "$API_PID" ]; then kill "$API_PID" 2>/dev/null || true; fi
  if [ -n "$FAKE_PID" ]; then kill "$FAKE_PID" 2>/dev/null || true; fi
  if [ -n "$FAKE_MS_PID" ]; then kill "$FAKE_MS_PID" 2>/dev/null || true; fi
  wait 2>/dev/null || true
  psql_admin "DROP DATABASE IF EXISTS $DB WITH (FORCE)" || true
  rm -rf "$WORK"
}
trap cleanup EXIT

psql_admin "CREATE DATABASE $DB"
export DATABASE_URL="$DB_URL"
DEV_SEED_PASSWORD="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(18).toString("base64url"))')"
export DEV_SEED_PASSWORD
# AP-SEC-06: the web app forwards its callers' addresses to the API with this shared token (random per run, never
# printed). Both servers and the tests read it from the environment.
API_PROXY_TOKEN="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
export API_PROXY_TOKEN
export DOCUMENT_STORAGE_DIR="$WORK/documents" DEMO_FILES_DIR="$WORK/demo-files"
(cd "$ROOT" && pnpm -s db:migrate > "$WORK/migrate.log" 2>&1) || { tail -20 "$WORK/migrate.log"; exit 1; }
(cd "$ROOT" && pnpm -s db:seed:demo > "$WORK/seed.log" 2>&1) || { tail -20 "$WORK/seed.log"; exit 1; }

BASE="http://localhost:$WEB_PORT"
# Every test file signs the demo accounts in on its own, so the disposable API allows more sign-ins per account than
# the production default (5 per 15 minutes) and than the suite has files (52 of its 65 sign the administrator in, and a
# whole run can take less than 15 minutes); rate limiting itself is covered by the API tests (and, per client address
# through the web proxy, by e2e/client-ip-limits.test.ts, which reads E2E_LOGIN_RATE_LIMIT_MAX).
export E2E_LOGIN_RATE_LIMIT_MAX=100
# AP-MEET-02: Google Meet runs against a FAKE Google on 127.0.0.1 (apps/api/test/helpers/fake-google-server.ts); no real
# Google endpoint is ever called. The client secret and token key are random per run and never printed.
GOOGLE_OAUTH_CLIENT_ID="123456789012-e2efakeclient.apps.googleusercontent.com"
GOOGLE_OAUTH_CLIENT_SECRET="GOCSPX-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(21).toString("base64url"))')"
MEET_TOKEN_KEY="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
export E2E_FAKE_GOOGLE="http://127.0.0.1:$FAKE_GOOGLE_PORT"
(cd "$ROOT/apps/api" && FAKE_GOOGLE_PORT="$FAKE_GOOGLE_PORT" FAKE_GOOGLE_CLIENT_ID="$GOOGLE_OAUTH_CLIENT_ID" FAKE_GOOGLE_CLIENT_SECRET="$GOOGLE_OAUTH_CLIENT_SECRET" \
  FAKE_GOOGLE_REDIRECT_URIS="$BASE/api/v1/integrations/google-meet/callback" exec node --import tsx test/helpers/fake-google-server.ts > "$WORK/fake-google.log" 2>&1) &
FAKE_PID=$!
# AP-MEET-03: Microsoft Teams runs against a FAKE Microsoft on 127.0.0.1 (apps/api/test/helpers/fake-microsoft-server.ts);
# no real Microsoft endpoint is ever called. The ids and client secret are random per run and never printed.
MICROSOFT_OAUTH_CLIENT_ID="$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')"
MICROSOFT_TENANT_ID="$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')"
MICROSOFT_OAUTH_CLIENT_SECRET="e2e~$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
export E2E_FAKE_MICROSOFT="http://127.0.0.1:$FAKE_MS_PORT"
(cd "$ROOT/apps/api" && FAKE_MS_PORT="$FAKE_MS_PORT" FAKE_MS_CLIENT_ID="$MICROSOFT_OAUTH_CLIENT_ID" FAKE_MS_CLIENT_SECRET="$MICROSOFT_OAUTH_CLIENT_SECRET" FAKE_MS_TENANT_ID="$MICROSOFT_TENANT_ID" \
  FAKE_MS_REDIRECT_URIS="$BASE/api/v1/integrations/microsoft-teams/callback" exec node --import tsx test/helpers/fake-microsoft-server.ts > "$WORK/fake-microsoft.log" 2>&1) &
FAKE_MS_PID=$!
# ARCHIVE_IMPORT_ENABLED=true: the archive import (AP-038C2E/F) is tested here, on this disposable local server only. It is
# off by default and refused in production.
(cd "$ROOT/apps/api" && NODE_ENV=development API_PORT="$API_PORT" APP_ORIGINS="$BASE" LOG_LEVEL=warn LOGIN_RATE_LIMIT_MAX="$E2E_LOGIN_RATE_LIMIT_MAX" ARCHIVE_IMPORT_ENABLED=true \
  GOOGLE_OAUTH_CLIENT_ID="$GOOGLE_OAUTH_CLIENT_ID" GOOGLE_OAUTH_CLIENT_SECRET="$GOOGLE_OAUTH_CLIENT_SECRET" MEET_TOKEN_KEY="$MEET_TOKEN_KEY" GOOGLE_FAKE_BASE_URL="$E2E_FAKE_GOOGLE" \
  MICROSOFT_OAUTH_CLIENT_ID="$MICROSOFT_OAUTH_CLIENT_ID" MICROSOFT_OAUTH_CLIENT_SECRET="$MICROSOFT_OAUTH_CLIENT_SECRET" MICROSOFT_TENANT_ID="$MICROSOFT_TENANT_ID" MICROSOFT_FAKE_BASE_URL="$E2E_FAKE_MICROSOFT" \
  exec node dist/server.js > "$WORK/api.log" 2>&1) &
API_PID=$!
# The web server passes on the API's "Keep-Alive: timeout=72" but by itself closes an idle connection after 5 seconds: a
# test that reuses one at that very moment fails with "fetch failed". It keeps connections as long as it says.
(cd "$ROOT/apps/web" && API_ORIGIN="http://127.0.0.1:$API_PORT" exec node node_modules/next/dist/bin/next start --port "$WEB_PORT" --keepAliveTimeout 75000 > "$WORK/web.log" 2>&1) &
WEB_PID=$!
for _ in $(seq 60); do curl -sf "http://127.0.0.1:$API_PORT/api/v1/health" > /dev/null 2>&1 && break; sleep 1; done
for _ in $(seq 60); do curl -sf -o /dev/null "$BASE/login" 2>/dev/null && break; sleep 1; done
for _ in $(seq 30); do curl -s -o /dev/null "$E2E_FAKE_GOOGLE/__fake/spaces" 2>/dev/null && break; sleep 1; done
for _ in $(seq 30); do curl -s -o /dev/null "$E2E_FAKE_MICROSOFT/__fake/meetings" 2>/dev/null && break; sleep 1; done

export E2E_BASE="$BASE" E2E_PASSWORD="$DEV_SEED_PASSWORD"
FILES=()
if [ "$MODE" = "test" ]; then
  shift || true
  for f in "$@"; do FILES+=("$(cd "$(dirname "$f")" && pwd)/$(basename "$f")"); done
  [ ${#FILES[@]} -eq 0 ] && FILES=("$E2E"/*.test.ts)
fi
cd "$ROOT/apps/api" # tsx is resolved from the API workspace
STATUS=0
if [ "$MODE" = "bench" ]; then
  node --import tsx "$E2E/bench.ts" "${2:-local}" || STATUS=$?
else
  node --import tsx --test --test-concurrency=1 "${FILES[@]}" || STATUS=$?
fi
if grep -qF "$DEV_SEED_PASSWORD" "$WORK/api.log" "$WORK/web.log" "$WORK/seed.log"; then echo "Seed password found in a log." >&2; STATUS=1; fi
if grep -qF "$API_PROXY_TOKEN" "$WORK/api.log" "$WORK/web.log" "$WORK/seed.log"; then echo "API proxy token found in a log." >&2; STATUS=1; fi
for secret in "$GOOGLE_OAUTH_CLIENT_SECRET" "$MEET_TOKEN_KEY"; do
  if grep -qF "$secret" "$WORK/api.log" "$WORK/web.log" "$WORK/seed.log"; then echo "A Google Meet setting was found in a log." >&2; STATUS=1; fi
done
if grep -F 'google-meet/callback' "$WORK/api.log" | grep -qE '[?&](code|state)=[^[&"]'; then echo "A Google authorization code or state was found in the API log." >&2; STATUS=1; fi
if grep -qF "$MICROSOFT_OAUTH_CLIENT_SECRET" "$WORK/api.log" "$WORK/web.log" "$WORK/seed.log"; then echo "The Microsoft client secret was found in a log." >&2; STATUS=1; fi
if grep -F 'microsoft-teams/callback' "$WORK/api.log" | grep -qE '[?&](code|state)=[^[&"]'; then echo "A Microsoft authorization code or state was found in the API log." >&2; STATUS=1; fi
exit $STATUS
