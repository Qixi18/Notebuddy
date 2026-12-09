#!/bin/sh
set -eu

url_name=$1
role=$2
database=$3
shift 3

: "${DATABASE_PASSWORD:?Set DATABASE_PASSWORD}"
# Percent-encode bytes so URI delimiters in the raw password stay in userinfo.
password=$(printf '%s' "$DATABASE_PASSWORD" | od -An -v -tx1 | tr -d ' \n' | sed 's/../%&/g')
export "$url_name=postgresql://$role:$password@postgres:5432/$database"
unset DATABASE_PASSWORD
exec "$@"
