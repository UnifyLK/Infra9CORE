# Engineering agent contract

This is a long-lived, production-oriented monorepo using the managed Firebase
backend profile. Read this file before changing structure or operations.

## Repository ownership

- `apps/` contains deployable product applications.
- `.infra9core/apps/*.json` is the source-controlled, technology-neutral
  application registry. It records each application's stable identity, path,
  capabilities, and dependencies. It must not own Firebase resources, tenants,
  or business-domain configuration.
- `packages/` contains reusable application packages; `shared/` contains pure
  domain contracts with no Firebase SDK, HTTP, or Docker dependency.
- `firebase/` contains Firebase Functions, Firestore rules/indexes, Storage
  rules, and Emulator Suite configuration. Firebase is managed by Google; do
  not create a self-hosted Firebase-compatible runtime.
- `infra/` contains only capabilities selected at generation time. Native
  Firebase projects use the Emulator Suite and must not add Docker, Compose,
  Caddy, registry, or container-policy requirements without an explicit
  containerization decision.
- `docs/` contains ADRs, OpenAPI contracts, security-rule decisions, and
  runbooks. The root Makefile is the operational interface.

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

## Firebase guardrails

- Coding agents and CI have no terminal: use `make infra9core YES=1` and
  `make env FIREBASE_PROJECT_ID=<id>`.

- Treat Firestore and Storage rules as production authorization code: version,
  test, and deploy them deliberately. Do not rely solely on client checks.
- Keep Firebase Admin credentials and service-account JSON out of the repo.
  Use Application Default Credentials or a managed secret provider in CI.
- Use the Emulator Suite for local integration tests. `firebase.json` and
  `.firebaserc.example` are configuration templates, not production identity.
- Define API contracts before Functions/Cloud Run adapters. Record material
  Firebase data-model or security-rule decisions in append-only ADRs.
- An application may depend on packages and shared contracts, never another
  application. Use `make app-validate` before build or deployment work. A
  consuming project owns named database definitions, Functions codebases,
  Hosting targets, and deployment selection through native Firebase files.
  Named Firestore database triggers require 2nd-generation Functions.
- When `project.containerization` is `docker-compose`, Docker images for product
  server services must use the approved private registry, digest pinning,
  scanning, and signing in production. These controls never apply to
  Firebase-managed services.
