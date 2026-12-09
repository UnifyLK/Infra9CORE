<p align="center">
  <img src="docs/assets/unify-logo-banner.svg" width="360" alt="Built with Unify IT Solutions">
</p>

# Infra9CORE

Infra9CORE is a public, product-agnostic generator for production-minded,
multi-stack monorepos. It gives developers and AI coding agents the same safe
starting structure, operational rules, and lifecycle commands without copying a
previous product's domain, branding, secrets, or business logic.

```bash
npx @unifyit/create-infra9core@latest my-product
```

It requires Node.js 24 (`>=24 <25`).

Built and maintained by [Unify IT Solutions](https://unify.lk), a product studio
helping teams move from idea to first customers. Infra9CORE is an open
foundation: projects generated from it remain entirely yours.

## What it creates

Every generated project has a stable ownership contract:

```text
apps/       deployable product applications
packages/   reusable application packages
shared/     pure domain contracts and utilities
infra/      Docker Compose, native Caddy, environment templates, scripts, backups
supabase/   product functions, migrations, rollbacks, and database assets (Supabase profile)
firebase/   rules, indexes, Functions, and Emulator Suite config (Firebase profile)
tools/      repository automation and validation
docs/       ADRs, API contracts, architecture, and runbooks
```

The root `Makefile` is the operational interface. The generated root `AGENTS.md`
is the permanent instruction set for humans and coding agents: it defines folder
ownership, Docker/Caddy boundaries, secret handling, RLS, migration, and release
rules.

The Supabase split is deliberate for the default profile: root `supabase/` contains product-owned Edge
Functions, migrations, and rollbacks; `infra/supabase/volumes/` contains only
self-hosted Kong/API and database-bootstrap runtime internals.

## Why this structure exists

Real projects become difficult to operate when application code, database
history, Docker files, Caddy rules, scripts, and temporary agent-generated files
accumulate without ownership boundaries. Infra9CORE makes those boundaries part
of the generated contract so a new service, migration, Dockerfile, or document
has an obvious home.

Its production-shaped local model is:

```text
Internet → native Caddy on Ubuntu/WSL → 127.0.0.1 loopback ports → Docker services
```

Docker owns server runtime services and self-hosted Supabase. Native Caddy owns
public TLS, host routing, security headers, and reverse proxying. Supabase,
Studio, databases, workers, and debug ports are never public by default.

## Supported recipes

Choose any combination of SvelteKit, Flutter, Python, Go, Rust, Tauri, and a
custom empty application boundary. SvelteKit, Python, Go, and Rust receive
Dockerfiles and generated Compose services. Flutter and Tauri are client
applications, so their device, emulator, and desktop packaging work remains
platform-specific rather than a long-running server container.

Name each application at generation time with `type:name`, and select the same
recipe more than once when the names differ:

```bash
npx @unifyit/create-infra9core@latest my-product \
  --apps sveltekit:platform-app,rust:relay-api,custom:tv-app,custom:relay-app
```

Without a name, recipes keep their default directories (`web`, `mobile`,
`api-python`, `api-go`, `api-rust`, `desktop`, `custom`). Interactive
generation asks for each name.

For multi-application ecosystems, generated projects maintain a schema-validated
`.infra9core/apps/` registry. It is the only record of application identity. It supports nested application paths, technology
metadata, capability declarations, and package dependencies without coupling one
application to another. It never assigns provider resources to an application.
Products own their Firebase database topology, Functions codebases, Hosting
targets, authorization policies, and deployment selection in native,
version-controlled Firebase configuration.

## Backend profiles

`supabase` is the default, self-hosted backend profile. It generates the
Supabase/Kong/Studio runtime, migrations, rollback conventions, and RLS
guardrails. `firebase` is an explicit managed-service profile: it generates
Firebase Auth/Firestore/Storage/Functions boundaries, deny-by-default rules,
Emulator Suite configuration, and Firebase deployment guidance. It does not
generate self-hosted Firebase-compatible infrastructure.

## Create a project

Interactive use:

```bash
npx @unifyit/create-infra9core@latest my-product
```

Non-interactive use, suitable for an agent or scripted bootstrap:

```bash
npx @unifyit/create-infra9core@latest my-product \
  --apps sveltekit,flutter,python \
  --backend supabase \
  --features ci \
  --package-manager pnpm \
  --organization-id com.example \
  --yes
```

### Add Infra9CORE to an existing repository

Run the generator in the repository root with `--existing`:

```bash
cd my-existing-repo
npx @unifyit/create-infra9core@latest . --existing --apps none --yes
```

Generation is staged and then merged, and nothing already present is
overwritten. Infra9CORE's version of any conflicting file (for example
`README.md`, `Makefile`, or `.gitignore`) goes to `.infra9core/incoming/` for
you or your coding agent to merge. Existing application directories, including
Git submodules, are never written into. An existing Git repository is kept.
`--force` overwrites conflicting files instead and should be used only after
review.

Use `--dry-run` to preview generation, `--no-git` to skip Git initialization,
and `create-infra9core --help` for all options.

For a Tauri app using Firebase:

```bash
npx @unifyit/create-infra9core@latest my-desktop-app \
  --apps tauri \
  --backend firebase \
  --features ci \
  --yes
```

The Firebase profile expects the official Firebase CLI (`firebase-tools`) to be
installed or available in the project toolchain. `make firebase-emulators` is
for local integration work; production Firebase services remain managed.

## First run: configure, then operate

From the generated project:

```bash
corepack enable  # once per machine, for SvelteKit/Tauri projects
pnpm install     # creates the lockfile Docker builds require; commit it
make infra9core  # configure tracked, non-secret deployment identity
make env         # create local-only secrets; prompts for required values
make doctor      # verify tools, secrets, and Compose safety rules
make config      # render and validate the Compose graph
make build       # build selected Docker application services
make up          # start Docker services
make migrate     # apply product-owned forward migrations
make ps          # inspect service status
```

`make infra9core` previews and then manages `.infra9core/config.json`,
`infra/env/.env.example`, `infra/caddy/Caddyfile`, and
`docs/infra9core/FIRST_RUN_AGENT_PROMPT.md`. It never reads, creates, or
overwrites `infra/env/.env`. `make env` creates that local secret file only when
absent, uses mode `0600`, and never replaces an existing file.

Both commands also run without a terminal, for coding agents and CI:
`make infra9core YES=1` accepts the current values, and `make env` takes values
as arguments (for example `make env DASHBOARD_USERNAME=admin SMTP_HOST=localhost
SMTP_USER=none SMTP_PASS=none`) and generates every secret it can. Without a
terminal and without a required value, both stop with an error that names the
fix.

With placeholder SMTP values, Supabase email sign-up fails because the
confirmation email cannot be sent. For local development, set
`ENABLE_EMAIL_AUTOCONFIRM=true` in `infra/env/.env` or configure real SMTP.
`make doctor` warns about this, and refuses auto-confirm in production.

First-run configuration explicitly selects gateway exposure. `public-supabase`
keeps the reviewed Supabase Caddy routes; `private-bff` exposes only the
application and uses Docker-internal `http://kong:8000` for Supabase access.

Host-port allocation is provider-neutral by default (`direct`). Projects on a
SarvaOps-managed shared host can explicitly select the `sarvaops` profile and
registered project number. Only that profile derives its assigned loopback host
ports and emits a SarvaOps Caddy import artifact. Neither profile permits a
coding agent to use a container listener such as `3000` or `8000` as a host
port by assumption.

## Manage applications

Registry commands write only `.infra9core/apps/<id>.json`. They never delete an
application directory and never edit Docker Compose, Caddy, Supabase, Firebase,
migrations, CI, or `.infra9core/manifest.json`.

```bash
make app-list
make app-register APP=tv-app APP_PATH=apps/tv-app TYPE=custom   # existing dir or submodule
make app-create APP=admin-console GROUP=internal TYPE=sveltekit # new empty boundary
make app-unregister APP=tv-app                                  # keeps apps/tv-app
make app-validate
```

The same operations are available from the package, including for projects
generated by earlier versions:

```bash
npx @unifyit/create-infra9core@latest app register --project . --id tv-app --path apps/tv-app --type custom
npx @unifyit/create-infra9core@latest app list --project .
```

Wiring a registered application into Compose, Caddy, CI, or the backend is a
deliberate, reviewed change. The generated `AGENTS.md` tells coding agents how
to add, rename, and retire applications.

## Supported platforms

Generated lifecycle scripts run on Ubuntu, macOS (including the system Bash 3.2
and BSD tools), and Windows through WSL2. Native PowerShell and CMD are not
supported. Use WSL2 for `make` on Windows.

## Daily operations

```bash
make logs SERVICE=web
make restart
make backup
make restore BACKUP=/absolute/path/file.dump
make rollback MIGRATION=001_example.sql
make validate
```

`make clean` removes stopped containers and local build output but keeps Docker
volumes and data. It is not a database reset command.

## Agent guidance

After generation, an AI coding agent should read `AGENTS.md`,
`docs/infra9core/FIRST_RUN_AGENT_PROMPT.md`, the baseline ADR, OpenAPI contract,
and relevant runbooks before changing structure or operations. Agents must use
existing ownership boundaries, add ADRs for material decisions, keep domain logic
independent of infrastructure adapters, use append-only migrations with
rollback/forward recovery, enforce RLS, and avoid secrets in Git or logs.

## Production expectations

Infra9CORE is a foundation, not a complete product. It does not invent your
domain model, API contract, RLS policies, provider integrations, public routing,
DNS, credentials, or deployment approval. Before production, provide reviewed
domain/ADR decisions, API and test evidence, private-registry images pinned by
digest with scan/sign evidence, real secret management, restore rehearsal,
observability, and an operator-approved Caddy/DNS change.

## Maintainers and releases

The generator itself is tested with Node 24:

```bash
nvm use
npm run validate
bash tools/release-validate.sh
```

The release gate builds and health-checks generated Docker services, validates a
generated native Caddyfile, and runs the all-stack SvelteKit, Tauri, Python, Go,
Rust, Flutter, and Android checks. It does not deploy anything.

For day-to-day GitHub work, use the guarded Makefile workflow:

```bash
make feature NAME=short-description
make save MESSAGE="feat: short description"
make pr TITLE="feat: short description"
make pr-merge PR=123 CONFIRM_MERGE=1 METHOD=squash
```

See the [contribution guide](CONTRIBUTING.md) for all supported GitHub commands
and their safety checks.

For a new version, update `package.json` and `CHANGELOG.md`, merge reviewed work
into `main`, then run:

```bash
make release
```

This command displays the package and version, then requires `publish` as an
interactive confirmation before it validates, tags, creates the GitHub Release,
waits for trusted npm publishing, and confirms the published version. It
refuses dirty, stale, non-`main`, already-tagged, or already-published releases.

Before every release, complete the advisory
[SarvaOps upstream reference review](docs/upstream-reference-review.md). SarvaOps
is an evolving operational reference, never an Infra9CORE dependency.

## Project policies

- [Support policy](docs/support-policy.md)
- [Security policy](SECURITY.md)
- [Contribution guide](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)
- [Long-term stability roadmap](docs/long-term-stability-roadmap.md)
