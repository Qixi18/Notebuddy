#!/usr/bin/env bash
set -euo pipefail
umask 077

deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
scratch=$(mktemp -d)
test_id="$(date -u +%s)-$$"
project="notebuddy-smoke-$test_id"
restore_project="notebuddy-restore-smoke-$test_id"
env_file="$scratch/compose.env"
compose=(docker compose --env-file "$env_file" -f "$deploy_dir/docker-compose.yml")

# Compose gives exported values precedence over its env file. Use only fixtures.
unset PUBLIC_ORIGIN HTTP_BIND_ADDRESS HTTP_PORT POSTGRES_SUPERUSER_PASSWORD
unset NOTEBUDDY_BUSINESS_PASSWORD NOTEBUDDY_AUTH_PASSWORD GATEWAY_INTERNAL_SECRET GATEWAY_AUTH_SECRET
unset ALIBABA_CLOUD_ACCESS_KEY_ID ALIBABA_CLOUD_ACCESS_KEY_SECRET AUTH_EMAIL_FROM DEEPSEEK_API_KEY
unset NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1 NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION
cat > "$env_file" <<'ENV'
PUBLIC_ORIGIN=https://notes.invalid
HTTP_BIND_ADDRESS=127.0.0.1
HTTP_PORT=0
POSTGRES_SUPERUSER_PASSWORD=synthetic-superuser-test-only
NOTEBUDDY_BUSINESS_PASSWORD='synthetic-biz:%@/?#&$'
NOTEBUDDY_AUTH_PASSWORD='synthetic-auth:%@/?#&$'
GATEWAY_INTERNAL_SECRET=synthetic-internal-hmac-secret-test-only
GATEWAY_AUTH_SECRET=synthetic-gateway-auth-secret-test-only
ALIBABA_CLOUD_ACCESS_KEY_ID=synthetic-directmail-id
ALIBABA_CLOUD_ACCESS_KEY_SECRET=synthetic-directmail-secret
AUTH_EMAIL_FROM=no-reply@notes.invalid
NOTEBUDDY_USER_CREDENTIAL_ENCRYPTION_KEY_1=MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=
NOTEBUDDY_USER_CREDENTIAL_ACTIVE_KEY_VERSION=v1
ENV

cleanup() {
    local status=$?
    trap - EXIT
    if ((status)); then
        "${compose[@]}" -p "$project" ps -a || true
        "${compose[@]}" -p "$project" logs --tail=75 || true
    fi
    "${compose[@]}" -p "$restore_project" down -v --remove-orphans || status=1
    "${compose[@]}" -p "$project" down -v --remove-orphans || status=1
    printf 'Smoke artifacts are in %s\n' "$scratch"
    exit "$status"
}
trap cleanup EXIT

stack=("${compose[@]}" -p "$project")
"${stack[@]}" config --quiet
"${stack[@]}" up -d --build --wait --wait-timeout 180
"${stack[@]}" exec -T web nginx -t
"${stack[@]}" exec -T worker sh /app/database-url.sh DATABASE_URL notebuddy_business_app notebuddy_business \
    python -c 'from app.generation.katex_check import invalid_formulas; assert invalid_formulas([{"latex": "x^2", "displayMode": True}]) == []'
printf 'Worker formula rendering passed.\n'
credential_probe='import hashlib; from app.services.credential_encryption import active_key_version, _key_for_version; version = active_key_version(); print(version, hashlib.sha256(_key_for_version(version)).hexdigest())'
backend_credential=$("${stack[@]}" exec -T backend python -c "$credential_probe")
worker_credential=$("${stack[@]}" exec -T worker python -c "$credential_probe")
test "$backend_credential" = "$worker_credential"
case "$backend_credential" in
    "v1 "*) ;;
    *) echo "Backend and Worker credential key version mismatch: $backend_credential" >&2; exit 1 ;;
esac
printf 'Backend and Worker credential encryption key versions match.\n'
base_url="http://$("${stack[@]}" port web 80)"
http=(curl --noproxy '*' --connect-timeout 5 --max-time 30)
"${http[@]}" -fsS "$base_url/courses/smoke/notebooks/smoke" -o "$scratch/index.html"
entry=$(sed -n 's/.*src="\(\/assets\/[^"]*\.js\)".*/\1/p' "$scratch/index.html")
test -n "$entry"
"${http[@]}" -fsS "$base_url$entry" -o /dev/null
status=$("${http[@]}" -sS -o /dev/null -w '%{http_code}' "$base_url/api/v1/courses")
if [[ $status != 401 ]]; then echo "Unauthenticated course list: expected HTTP 401, got $status" >&2; exit 1; fi

origin='Origin: https://notes.invalid'
status=$("${http[@]}" -sS -H "$origin" -H 'Content-Type: application/json' -d '{}' \
    -o /dev/null -w '%{http_code}' "$base_url/api/auth/sign-in/anonymous")
if [[ $status != 403 ]]; then echo "Default guest policy: expected HTTP 403, got $status" >&2; exit 1; fi
"${stack[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U notebuddy_business_app -d notebuddy_business \
    -c 'UPDATE user_system_policies SET allow_anonymous = true WHERE id = 1'
# The fixture stack has no TLS. Relay only the synthetic test session cookie
# back to the same loopback endpoint to exercise strict internal signatures.
"${http[@]}" -fsS -H "$origin" -H 'Content-Type: application/json' -d '{}' \
    -D "$scratch/sign-in.headers" -o /dev/null "$base_url/api/auth/sign-in/anonymous"
session_cookie=$(awk -F ';' '
    tolower($0) ~ /^set-cookie:/ && $1 ~ /session_token=/ {
        sub(/^[^:]+:[[:space:]]*/, "", $1)
        sub(/\r$/, "", $1)
        print $1
        exit
    }
' "$scratch/sign-in.headers")
rm -f -- "$scratch/sign-in.headers"
test -n "$session_cookie"
authenticated=("${http[@]}" -H "$origin" -H "Cookie: $session_cookie")
"${authenticated[@]}" -fsS -o /dev/null "$base_url/api/v1/courses"
status=$("${authenticated[@]}" --path-as-is -sS -o /dev/null -w '%{http_code}' \
    "$base_url/api/v1/courses/%73moke/overview?validation=%2F")
if [[ $status != 404 ]]; then echo "Signed encoded course path: expected HTTP 404, got $status" >&2; exit 1; fi
status=$("${authenticated[@]}" -sS -X POST -o /dev/null -w '%{http_code}' "$base_url/api/v1/identity/deletion")
if [[ $status != 202 ]]; then echo "Signed account deletion: expected HTTP 202, got $status" >&2; exit 1; fi

"${stack[@]}" exec -T postgres sh -eu -c '
    export PGPASSWORD="$NOTEBUDDY_BUSINESS_PASSWORD"
    psql -X -h 127.0.0.1 -U notebuddy_business_app -d notebuddy_business -Atqc "SELECT version_num FROM alembic_version"
    if psql -X -h 127.0.0.1 -U notebuddy_business_app -d notebuddy_auth -Atqc "SELECT 1"; then exit 1; fi
    export PGPASSWORD="$NOTEBUDDY_AUTH_PASSWORD"
    psql -X -h 127.0.0.1 -U notebuddy_auth_app -d notebuddy_auth -Atqc "SELECT COUNT(*) FROM notebuddy_auth_schema"
    if psql -X -h 127.0.0.1 -U notebuddy_auth_app -d notebuddy_business -Atqc "SELECT 1"; then exit 1; fi
'
"${stack[@]}" run --rm --no-deps -T resource-restore sh -c 'printf fixture > /resources/smoke.txt'
bash "$deploy_dir/backup.sh" "$env_file" "$project" "$scratch"
backups=("$scratch"/notebuddy-*)
bash "$deploy_dir/restore.sh" "$env_file" "$restore_project" "${backups[0]}"
restored=("${compose[@]}" -p "$restore_project")
"${restored[@]}" exec -T postgres psql -X -U notebuddy_business_app -d notebuddy_business -Atqc 'SELECT version_num FROM alembic_version'
"${restored[@]}" exec -T postgres psql -X -U notebuddy_auth_app -d notebuddy_auth -Atqc 'SELECT COUNT(*) FROM notebuddy_auth_schema'
test "$("${restored[@]}" run --rm --no-deps -T resource-backup cat /resources/smoke.txt)" = fixture
printf 'Compose startup, nested routes, signed account flows, database isolation and backup restore passed.\n'
