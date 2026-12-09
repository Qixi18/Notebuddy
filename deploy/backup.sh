#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# != 3 || $3 != /* ]]; then
    echo "Usage: bash deploy/backup.sh <compose-env-file> <project> <absolute-backup-directory>" >&2
    exit 2
fi

deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
compose=(docker compose --env-file "$1" --project-name "$2" -f "$deploy_dir/docker-compose.yml")
backup_root=$3
mkdir -p -- "$backup_root"
exec 9>"$backup_root/.notebuddy-backup.lock"
if ! flock -n 9; then
    echo "A backup is already running for $backup_root" >&2
    exit 1
fi

timestamp=$(date -u +%Y%m%dT%H%M%SZ)
partial_dir=$(mktemp -d "$backup_root/.partial-$timestamp.XXXXXXXX")
running=()
cleanup() {
    local status=$?
    trap - EXIT
    if (("${#running[@]}")) && ! "${compose[@]}" start "${running[@]}"; then
        echo "Backup could not restart the services it stopped" >&2
        status=1
    fi
    if [[ -n $partial_dir ]]; then
        rm -f -- "$partial_dir"/{business.dump,auth.dump,resources.tar.gz,SHA256SUMS}
        rmdir -- "$partial_dir"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Pause ingress first, then all processes that write to the two databases
# and resource volume. PostgreSQL remains running for logical dumps.
active=$("${compose[@]}" ps --status running --services)
for service in web gateway worker backend; do
    if grep -qxF "$service" <<< "$active"; then
        running+=("$service")
        "${compose[@]}" stop "$service"
    fi
done

"${compose[@]}" exec -T --user postgres postgres pg_dump \
    --format=custom --no-owner --no-privileges --username=postgres --dbname=notebuddy_business > "$partial_dir/business.dump"
"${compose[@]}" exec -T --user postgres postgres pg_dump \
    --format=custom --no-owner --no-privileges --username=postgres --dbname=notebuddy_auth > "$partial_dir/auth.dump"
"${compose[@]}" run --rm --no-deps -T resource-backup tar -C /resources -czf - . > "$partial_dir/resources.tar.gz"
(
    cd -- "$partial_dir"
    sha256sum business.dump auth.dump resources.tar.gz > SHA256SUMS
)

backup_dir="$backup_root/notebuddy-$timestamp-${partial_dir##*.}"
mv -T -- "$partial_dir" "$backup_dir"
partial_dir=
printf 'Backup saved to %s\n' "$backup_dir"
