-- Mounted as /docker-entrypoint-initdb.d/migrations/99-realtime.sql. Realtime
-- keeps its own tenant metadata in the _realtime schema.
\set ON_ERROR_STOP on
create schema if not exists _realtime;
alter schema _realtime owner to supabase_admin;
