#!/bin/sh
(
    set -eu

    : "${NOTEBUDDY_BUSINESS_PASSWORD:?Set NOTEBUDDY_BUSINESS_PASSWORD}"
    : "${NOTEBUDDY_AUTH_PASSWORD:?Set NOTEBUDDY_AUTH_PASSWORD}"
    if [ "$NOTEBUDDY_BUSINESS_PASSWORD" = "$NOTEBUDDY_AUTH_PASSWORD" ] ||
       [ "$NOTEBUDDY_BUSINESS_PASSWORD" = "$POSTGRES_PASSWORD" ] ||
       [ "$NOTEBUDDY_AUTH_PASSWORD" = "$POSTGRES_PASSWORD" ]; then
        echo "PostgreSQL roles require three distinct passwords" >&2
        exit 1
    fi

    psql -X --set ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv business_password NOTEBUDDY_BUSINESS_PASSWORD
\getenv auth_password NOTEBUDDY_AUTH_PASSWORD
CREATE ROLE notebuddy_business_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
    PASSWORD :'business_password';
CREATE ROLE notebuddy_auth_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
    PASSWORD :'auth_password';
ALTER DATABASE notebuddy_business OWNER TO notebuddy_business_app;
CREATE DATABASE notebuddy_auth OWNER notebuddy_auth_app;
REVOKE ALL ON DATABASE notebuddy_business, notebuddy_auth FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
SQL
)
