-- Mounted as /docker-entrypoint-initdb.d/init-scripts/99-roles.sql. It runs
-- once, on first database initialisation, after the Supabase image has
-- created its own service roles. It sets their login passwords to
-- POSTGRES_PASSWORD so auth, rest, and storage can connect.
--
-- psql variables are not substituted inside $$ ... $$ blocks, so the
-- statements are generated with format() and executed with \gexec.
\set ON_ERROR_STOP on
\getenv pgpass POSTGRES_PASSWORD

select format('alter role %I with login password %L', rolname, :'pgpass')
from pg_roles
where rolname in ('authenticator', 'pgbouncer', 'supabase_auth_admin', 'supabase_functions_admin', 'supabase_storage_admin')
\gexec
