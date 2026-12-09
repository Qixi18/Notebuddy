#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 3 || ! $2 =~ ^notebuddy-restore-[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
    echo "Usage: bash deploy/restore.sh <isolated-compose-env-file> <notebuddy-restore-ID> <backup-directory>" >&2
    exit 2
fi

deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
compose=(docker compose --env-file "$1" --project-name "$2" -f "$deploy_dir/docker-compose.yml")
project=$2
backup_dir=$3

(
    cd -- "$backup_dir"
    sha256sum business.dump auth.dump resources.tar.gz | diff - SHA256SUMS
)

project_label="label=com.docker.compose.project=$project"
existing_containers=$(docker ps -aq --filter "$project_label")
existing_volumes=$(docker volume ls -q --filter "$project_label")
if [[ -n $existing_containers || -n $existing_volumes ]]; then
    echo "Restore requires a new Compose project. Project $project already has containers or volumes." >&2
    exit 1
fi

# Keep the restored data inaccessible from the public network and never run an
# application or a migration during restore. A failed restore stays isolated.
"${compose[@]}" up -d --wait --wait-timeout 120 postgres
"${compose[@]}" exec -T --user postgres postgres pg_restore \
    --single-transaction --exit-on-error --no-owner --no-privileges \
    --username=notebuddy_business_app --dbname=notebuddy_business < "$backup_dir/business.dump"
"${compose[@]}" exec -T --user postgres postgres pg_restore \
    --single-transaction --exit-on-error --no-owner --no-privileges \
    --username=notebuddy_auth_app --dbname=notebuddy_auth < "$backup_dir/auth.dump"
"${compose[@]}" run --rm --no-deps -T resource-restore tar -C /resources -xzf - < "$backup_dir/resources.tar.gz"

printf 'Backup restored in isolated Compose project %s\n' "$project"
