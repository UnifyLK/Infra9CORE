# Engineering agent contract

This is a long-lived, production-oriented monorepo. Follow this file before
creating, moving, or deleting any file or directory.

## Repository ownership contract

- `apps/` contains deployable product applications only. Each application owns
  its runtime source, tests, and Dockerfile.
- `packages/` contains reusable, versioned application packages.
- `shared/` contains pure shared domain contracts and utilities. It must not
  depend on Supabase, Docker, HTTP clients, or other infrastructure adapters.
- `infra/` owns Docker Compose, native Caddy configuration, environment
  templates, image manifests, lifecycle scripts, backups, and runtime concerns.
- `supabase/` owns product migrations, rollback files, Edge Functions, and
  database assets. Migrations are append-only and every application table needs
  explicit RLS enablement and reviewed policies.
- `tools/` contains repository automation and validation tooling.
- `docs/` contains ADRs, API contracts, architecture, operating runbooks, and
  durable engineering guidance.
- The root `Makefile` is the stable human and agent operational interface.

Do not add root directories, root scripts, stray Compose files, unowned Docker
files, database migrations, or configuration files for convenience. First use
an existing ownership boundary. An exception requires an ADR and documentation
update before implementation.

## Supabase placement is a strict split

- `supabase/functions/`, `supabase/migrations/`, and `supabase/rollbacks/` are
  product-owned application assets. Put Edge Functions, forward SQL migrations,
  and matching rollback/recovery assets there only.
- `infra/supabase/volumes/` is runtime-owned self-hosted Supabase internals.
  It contains Kong/API configuration, database bootstrap files, and Compose
  volume-mounted runtime assets only.
- Never place product migrations, Edge Functions, domain SQL, or RLS policies
  under `infra/supabase/`. Never place Kong templates, database-init internals,
  or Docker runtime volume assets under root `supabase/`.

## Runtime and operations

- Docker owns server runtime services. Bind published container ports to
  `127.0.0.1`; native Caddy on Ubuntu/WSL is the only public ingress.
- `portAllocation.provider: direct` is the provider-neutral default. When the
  deployment identity explicitly selects `sarvaops`, use only the derived
  host ports in `.infra9core/config.json`; do not substitute a container port
  such as Studio's `3000`, Kong's `8000`, or an application listener port in a
  Caddy upstream or Compose host binding. Container ports remain an internal
  runtime concern.
- `private-bff` gateway mode permits native Caddy to expose only application
  routes; Kong, Supabase services, and Studio stay private. `public-supabase`
  is the explicit exception for reviewed Supabase gateway routes. Validate Caddy
  before any operator-approved reload.
- Use `make infra9core`, `make env`, `make doctor`, `make build`, `make up`,
  `make migrate`, and `make validate` rather than ad-hoc lifecycle commands.
- Coding agents and CI have no terminal: use `make infra9core YES=1` and
  `make env NAME=value ...` (for example `make env DASHBOARD_USERNAME=admin
  SMTP_HOST=localhost SMTP_USER=none SMTP_PASS=none`). Never hand-write
  `infra/env/.env` to bypass `make env`.
- Never commit `.env` files, credentials, JWTs, password hashes, provider tokens,
  or private registry credentials. `infra/env/.env` is local-only.
- Production images come from the approved private registry, are pinned by
  digest, scanned, and signed.

## Application registry

`.infra9core/apps/<id>.json` is the only record of application identity: its
stable id, path under `apps/`, type, capabilities, and package dependencies.
`.infra9core/manifest.json` is generator provenance only; never edit it to add,
rename, or remove an application.

- Add an application that already exists (including a Git submodule):
  `make app-register APP=<id> APP_PATH=apps/<dir> TYPE=<type>`.
- Create a new, empty application boundary: `make app-create APP=<id>`
  (optional `GROUP=<dir>` nests it under `apps/<dir>/`). It refuses an
  existing path.
- Retire an application: `make app-unregister APP=<id>`. This removes only the
  registration file. Delete the directory, Compose service, Caddy route, CI
  jobs, and backend wiring yourself, deliberately and in the same reviewed
  change.
- Rename an application: `git mv` the directory, `make app-unregister` the old
  id, `make app-register` the new id and path, then update every reference
  (Compose service and build paths, Caddy, CI, workspace package names).
- Run `make app-list` and `make app-validate` before build or deployment work.

Registry commands never touch Docker Compose, Caddy, backend configuration,
migrations, CI, or the manifest. Wiring an application into the runtime is an
explicit, reviewed change. Record it in an ADR when it is material. Never edit
registration files by hand when a `make app-*` target exists for the change.

## Supported platforms

Lifecycle scripts run on Ubuntu, macOS, and Windows through WSL2. Keep them
portable: Bash 3.2-compatible syntax (no associative arrays, `mapfile`, or
`${var,,}`), and no GNU-only flags such as `sed -i`, `date --utc`,
`readlink -f`, or a bare `sha256sum` (use the `sha256` helper in
`infra/scripts/lib.sh`). Native PowerShell and CMD are not supported.

## Delivery rules

1. Define the domain model and record material decisions as append-only ADRs.
2. Define API contracts before adapters. Keep domain logic independent of
   infrastructure implementations.
3. Pair every forward migration with a rollback or documented forward recovery.
4. Add structured traceable logging and proportional unit, integration, and e2e
   coverage before calling work complete.
5. Preserve unrelated work. Do not deploy, reload native Caddy, change DNS,
   publish images, or delete volumes/data without explicit operator approval.
