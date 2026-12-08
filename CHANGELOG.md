# Changelog

## Unreleased

- Name applications at generation time with `--apps type:name`, and select a
  recipe more than once when names differ. Interactive generation asks for
  each name. Template package names derive from the application name; default
  names produce the same output as before.
- Add application registry lifecycle commands for every backend profile:
  `make app-register`, `app-create`, `app-unregister`, `app-list`, and
  `app-validate`, plus `create-infra9core app <command> --project <path>`.
  `unregister` removes only the registration file.
- `.infra9core/apps/` is the only record of application identity. New
  manifests no longer write `appDirectories`. The doctor no longer enforces
  default application names or reports removed generated applications as drift.
- Add `--existing` to add Infra9CORE to a non-empty directory, such as a
  repository root (`create-infra9core . --existing`), without overwriting
  files. Conflicting files are written to `.infra9core/incoming/` for review.
- Make generated lifecycle scripts portable to macOS: replace `date --utc`,
  `sed -i`, `sha256sum`, and Bash 4 associative arrays. Windows is supported
  through WSL2. `make env` now writes secrets containing `&` verbatim.
- Generator CI covers Ubuntu and macOS, including the macOS system Bash 3.2
  and Make 3.81.

## 0.2.0

- Realign Firebase application registration as technology-neutral metadata;
  consumer projects now own Firebase resource topology through native files.
- Deprecate legacy application-to-resource mappings with read-only diagnostics.
- Preserve native Firebase Functions as an inactive configuration boundary until
  a consuming project supplies a valid runtime and explicit configuration.
- Separate Firebase backend selection from optional Docker Compose capability.
- Default Firebase projects to native Emulator Suite development and managed deployment.
- Add Node 24, reproducible package-manager, CI, workspace Docker, and container supply-chain readiness controls.
- Preserve Supabase self-hosted Docker, Kong, Caddy, migration, RLS, backup, and restore defaults.
