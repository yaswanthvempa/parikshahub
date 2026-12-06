#!/bin/bash

set -eu

create_database_if_missing() {
  database_name="$1"

  database_exists="$(
    psql --username "$POSTGRES_USER" --dbname postgres --tuples-only --no-align \
      --command "SELECT 1 FROM pg_database WHERE datname = '$database_name'"
  )"

  if [ "$database_exists" = "1" ]; then
    echo "Database $database_name already exists."
  else
    echo "Creating database $database_name."
    createdb --username "$POSTGRES_USER" "$database_name"
  fi
}

create_database_if_missing "allocation_db"
create_database_if_missing "scanning_db"
create_database_if_missing "result_db"
