-- Mounted as /docker-entrypoint-initdb.d/init-scripts/99-jwt.sql. Exposes the
-- JWT settings that Supabase database functions read on first initialisation.
\set ON_ERROR_STOP on
\getenv jwt_secret JWT_SECRET
\getenv jwt_exp JWT_EXP

select format('alter database %I set %I to %L', current_database(), 'app.settings.jwt_secret', :'jwt_secret')
\gexec
select format('alter database %I set %I to %L', current_database(), 'app.settings.jwt_exp', :'jwt_exp')
\gexec
