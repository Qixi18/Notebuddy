#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "postgres" <<-EOSQL
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${NOTEBUDDY_APP_USER}') THEN
      EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE', '${NOTEBUDDY_APP_USER}', '${NOTEBUDDY_APP_PASSWORD}');
    END IF;
  END
  \$\$;
  SELECT 'CREATE DATABASE notebuddy_auth OWNER ' || quote_ident('${NOTEBUDDY_APP_USER}')
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'notebuddy_auth')\gexec
  ALTER DATABASE notebuddy_business OWNER TO "${NOTEBUDDY_APP_USER}";
EOSQL
