import { chmod, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BACKENDS, CONTAINERIZATIONS, DEFAULTS, FEATURES, FLUTTER_PLATFORMS, PACKAGE_MANAGERS,
  PACKAGE_MANAGER_VERSIONS,
} from "./constants.js";
import { createApplications } from "./app-recipes.js";
import { createApplicationRegistration, registrationFileName } from "./application-registry.js";
import { parseApplicationSelections } from "./application-selection.js";
import { copyPath, isNonEmptyDirectory, mergeDirectory, pathExists, replaceInFile, writeText } from "./files.js";
import { runCommand } from "./process.js";

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const projectTemplates = path.join(packageRoot, "templates/project");
const baseFiles = [
  ["editorconfig", ".editorconfig"],
  ["gitattributes", ".gitattributes"],
  ["gitignore", ".gitignore"],
  ["dockerignore", ".dockerignore"],
  ["nvmrc", ".nvmrc"],
  ["LICENSE", "LICENSE"],
  ["AGENTS.md", "AGENTS.md"],
  ["docs", "docs"],
  ["infra", "infra"],
  ["Makefile", "Makefile"],
  ["supabase", "supabase"],
  ["tools", "tools"],
];

export function slugify(value) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function unique(values) { return [...new Set(values)]; }

export function normalizeOptions(options, cwd = process.cwd()) {
  const destinationInput = options.destination ?? "my-product";
  // Use the resolved directory name so `.` (the current repository root) works.
  const projectName = options.projectName ?? path.basename(path.resolve(cwd, destinationInput));
  const slug = slugify(projectName);
  if (!slug) throw new Error("Project name must contain at least one letter or number");
  // Re-normalizing an already-normalized config must keep its named selections;
  // `apps` is then only the de-duplicated recipe list.
  const applications = options.applications
    ? parseApplicationSelections(options.applications.map(({ type, name }) => `${type}:${name}`))
    : parseApplicationSelections(options.apps ?? DEFAULTS.apps);
  const apps = unique(applications.map(({ type }) => type));
  const features = unique(options.features ?? DEFAULTS.features);
  const packageManager = options.packageManager ?? DEFAULTS.packageManager;
  const backend = options.backend ?? DEFAULTS.backend;
  const containerization = options.containerization ?? (backend === "firebase" ? "none" : "docker-compose");
  const unknownFeatures = features.filter((item) => !FEATURES.includes(item));
  if (unknownFeatures.length) throw new Error(`Unknown feature: ${unknownFeatures.join(", ")}`);
  if (!PACKAGE_MANAGERS.includes(packageManager)) throw new Error(`Unknown package manager: ${packageManager}`);
  if (!BACKENDS.includes(backend)) throw new Error(`Unknown backend: ${backend}`);
  if (!CONTAINERIZATIONS.includes(containerization)) throw new Error(`Unknown containerization: ${containerization}`);
  if (backend === "supabase" && containerization === "none") throw new Error("Supabase requires containerization=docker-compose in this release");
  const organizationId = options.organizationId ?? "com.example";
  if (!/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/.test(organizationId)) {
    throw new Error(`Invalid reverse-domain organization ID: ${organizationId}`);
  }
  const flutterPlatforms = options.flutterPlatforms ?? [...FLUTTER_PLATFORMS];
  const unknownPlatforms = flutterPlatforms.filter((item) => !FLUTTER_PLATFORMS.includes(item));
  if (unknownPlatforms.length) throw new Error(`Unknown Flutter platform: ${unknownPlatforms.join(", ")}`);
  return {
    ...options,
    destination: path.resolve(cwd, destinationInput),
    projectName,
    slug,
    apps,
    applications,
    features,
    packageManager,
    backend,
    containerization,
    organizationId,
    flutterPlatforms,
  };
}

export function describePlan(config) {
  return [
    `Project:        ${config.projectName}`,
    `Destination:    ${config.destination}`,
    `Applications:   ${(config.applications ?? parseApplicationSelections(config.apps ?? [])).map(({ type, name }) => `apps/${name} (${type})`).join(", ") || "none"}`,
    `Backend:        ${config.backend}`,
    `Containers:     ${config.containerization}`,
    `Optional overlays: ${config.features.join(", ") || "none"}`,
    `Package manager:${config.packageManager}`,
    `Organization ID:${config.organizationId}`,
    `Initialize Git: ${config.git ? "yes" : "no"}`,
    `Install deps:   ${config.install ? "yes" : "no"}`,
  ].join("\n");
}

async function copyBaseline(root, features, config) {
  const nativeFirebase = config.backend === "firebase" && config.containerization === "none";
  const sources = nativeFirebase ? baseFiles.filter(([source]) => source !== "infra" && source !== "tools") : baseFiles;
  for (const [source, destination] of sources) {
    await copyPath(
      path.join(projectTemplates, "base", source),
      path.join(root, destination),
    );
  }
  if (nativeFirebase) {
    for (const tool of ["ci-verify.mjs", "infra9core-app.mjs"]) await copyPath(path.join(projectTemplates, "base", "tools", tool), path.join(root, "tools", tool));
  }
  if (features.includes("ci")) {
    await copyPath(
      path.join(projectTemplates, "features/github-ci/.github"),
      path.join(root, ".github"),
    );
  }
}

async function applyBackendProfile(root, backend, containerization) {
  if (backend === "supabase") return;
  await rm(path.join(root, "supabase"), { recursive: true, force: true });
  await rm(path.join(root, "infra", "supabase"), { recursive: true, force: true });
  if (containerization === "docker-compose") await rm(path.join(root, "infra", "images"), { recursive: true, force: true });
  for (const script of ["db-backup.sh", "db-migrate.sh", "db-restore.sh", "db-rollback.sh"]) {
    await rm(path.join(root, "infra", "scripts", script), { force: true });
  }
  const firebaseFiles = ["AGENTS.md", "Makefile", "docs/README.md", "docs/adr/0001-product-agnostic-infrastructure-baseline.md", "docs/runbooks/deployment.md", "docs/runbooks/backup-restore.md", "infra/env/.env.example", "infra/scripts/doctor.sh", "infra/scripts/env-init.sh", "tools/validate.sh", "tools/infra9core-configure.mjs"];
  if (containerization === "docker-compose") firebaseFiles.push("infra/docker/docker-compose.yml", "infra/caddy/Caddyfile.example");
  for (const file of firebaseFiles) {
    await copyPath(path.join(projectTemplates, backend, file), path.join(root, file));
  }
  await copyPath(path.join(projectTemplates, backend, "firebase"), path.join(root, "firebase"));
  if (containerization === "docker-compose") await copyPath(path.join(projectTemplates, backend, "infra/images"), path.join(root, "infra/images"));
  if (containerization === "none") {
    await copyPath(path.join(projectTemplates, backend, "Makefile.native"), path.join(root, "Makefile"));
    await copyPath(path.join(projectTemplates, backend, "tools/validate.native.sh"), path.join(root, "tools/validate.sh"));
    await copyPath(path.join(projectTemplates, backend, "tools/infra9core-configure.native.mjs"), path.join(root, "tools/infra9core-configure.mjs"));
    await copyPath(path.join(projectTemplates, backend, "infra/scripts/doctor.native.sh"), path.join(root, "infra/scripts/doctor.sh"));
    await copyPath(path.join(projectTemplates, backend, "infra/env/.env.native.example"), path.join(root, "infra/env/.env.example"));
    await copyPath(path.join(projectTemplates, "base", "infra/scripts/lib.sh"), path.join(root, "infra/scripts/lib.sh"));
    for (const file of ["docs/README.md", "docs/adr/0001-product-agnostic-infrastructure-baseline.md", "docs/runbooks/deployment.md", "docs/runbooks/backup-restore.md", "docs/runbooks/generated-project-readiness-upgrade.md", "docs/runbooks/observability.md"]) {
      await copyPath(path.join(projectTemplates, backend, "native-docs", file), path.join(root, file));
    }
  }
}

function generatedPackage(config, apps) {
  const hasJavaScript = apps.some(({ type }) => ["sveltekit", "tauri"].includes(type));
  const value = {
    name: config.slug,
    version: "0.0.0",
    private: true,
    engines: { node: ">=24 <25" },
    packageManager: `${config.packageManager}@${PACKAGE_MANAGER_VERSIONS[config.packageManager]}`,
    ...(config.packageManager !== "pnpm" ? { workspaces: ["apps/**", "packages/*"] } : {}),
    scripts: hasJavaScript ? {
      build: "turbo run build",
      dev: "turbo run dev",
      lint: "turbo run lint",
      test: "turbo run test",
      typecheck: "turbo run typecheck",
    } : {},
    ...(hasJavaScript ? { devDependencies: { turbo: "^2.5.6" } } : {}),
  };
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function createWorkspaceFiles(root, config, apps) {
  await writeText(path.join(root, "package.json"), generatedPackage(config, apps));
  if (config.packageManager === "pnpm") {
    await writeText(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/**\n  - packages/*\n");
  }
  if (apps.some(({ type }) => ["sveltekit", "tauri"].includes(type))) {
    await writeText(path.join(root, "turbo.json"), JSON.stringify({
      $schema: "https://turbo.build/schema.json",
      globalEnv: ["CARGO_TARGET_DIR"],
      tasks: {
        build: { dependsOn: ["^build"], outputs: ["dist/**", "build/**", ".svelte-kit/**"] },
        dev: { cache: false, persistent: true },
        lint: { dependsOn: ["^lint"], outputs: [] },
        test: { dependsOn: ["^build"], outputs: ["coverage/**"] },
        typecheck: { dependsOn: ["^typecheck"], outputs: [] },
      },
    }, null, 2));
  }
}

const CONTAINER_PORTS = Object.freeze({ sveltekit: 3000, python: 8080, go: 8080, rust: 8080 });

// Host ports are numbered across containerized applications only, so a client
// app (Flutter, Tauri, custom) listed first never shifts the web app's port.
export function hostPortAssignments(applications) {
  return applications.filter((app) => app.type in CONTAINER_PORTS).map((app, index) => ({ ...app, hostPort: 3100 + index, containerPort: CONTAINER_PORTS[app.type] }));
}

// The public application port that Caddy routes to: the first SvelteKit app,
// otherwise the first containerized server.
export function publicApplicationPort(applications) {
  const assigned = hostPortAssignments(applications);
  return (assigned.find((app) => app.type === "sveltekit") ?? assigned[0])?.hostPort ?? 3100;
}

function runtimeService(app, backend, packageManager, slug) {
  const { containerPort, hostPort } = app;
  const dependencies = backend === "supabase" ? ["  depends_on:", "    kong:", "      condition: service_started", "  networks: [backend]"] : [];
  const build = app.type === "sveltekit"
    ? ["  build:", "    context: ../..", `    dockerfile: apps/${app.name}/Dockerfile`, "    args:", `      APP_PATH: apps/${app.name}`, `      PACKAGE_MANAGER: ${packageManager}`, "      NODE_IMAGE: ${NODE_IMAGE:-node:24-alpine}"]
    : ["  build:", `    context: ../../apps/${app.name}`, "    dockerfile: Dockerfile"];
  return [`${app.name}:`, ...build, `  image: ${slug}-${app.name}:local`, "  restart: unless-stopped", "  env_file:", "    # Optional so static validation works before make env; lifecycle scripts", "    # refuse to start services without infra/env/.env.", "    - path: ../env/.env", "      required: false", ...dependencies, "  ports:", `    - \"127.0.0.1:${hostPort}:${containerPort}\"`, "  labels:", `    infra9core.role: \"${app.type}\"`].join("\n");
}

async function createApplicationRuntime(root, apps, backend, packageManager, containerization, slug) {
  if (containerization === "none") return;
  const services = hostPortAssignments(apps).map((app) => runtimeService(app, backend, packageManager, slug));
  const content = services.length
    ? `# Generated by Infra9CORE. Application runtimes are Docker-owned.\nservices:\n${services.map((service) => service.split("\n").map((line) => `  ${line}`).join("\n")).join("\n\n")}\n`
    : "# Generated by Infra9CORE. No containerized server recipes were selected.\nservices: {}\n";
  await writeText(path.join(root, "infra/docker/docker-compose.apps.yml"), content);
}

export const INITIAL_DEVELOPER_HANDOFF = "Read `AGENTS.md`, `docs/infra9core/FIRST_RUN_AGENT_PROMPT.md`, `docs/adr/0001-product-agnostic-infrastructure-baseline.md`, `docs/openapi.yaml`, and all runbooks. Do not implement product features yet. Show me the folder tree, the main tools and what conventions Infra9CORE set up. Then produce a source-backed product domain model, API-contract plan, and the ADRs required before implementation. Preserve the generated Infra9CORE ownership and deployment boundaries.";

async function createProjectReadme(root, config, apps) {
  const appList = apps.map(({ type, name }) => `- \`apps/${name}\`: ${type}`).join("\n") || "- No application recipes selected";
  const overlays = config.features.map((feature) => `\`${feature}\``).join(", ") || "none";
  const developerHandoff = INITIAL_DEVELOPER_HANDOFF;
  const backendDescription = config.backend === "firebase"
    ? (config.containerization === "none" ? "Firebase-managed Auth, Firestore, Storage, Functions, Hosting, and Emulator Suite configuration. Docker and Caddy are intentionally not generated." : "Firebase-managed services plus Docker Compose and native Caddy for explicitly selected product server applications.")
    : "Docker Compose, self-hosted Supabase, native Caddy, migrations, backup/restore, and observability.";
  const javascript = apps.some(({ type }) => ["sveltekit", "tauri"].includes(type));
  // Docker builds use a frozen lockfile, so dependencies are installed (and the
  // lockfile created) before the first build.
  const install = javascript ? `corepack enable # once per machine; provides ${config.packageManager}\n${config.packageManager} install # creates the lockfile; review and commit it\n` : "";
  const start = config.backend === "firebase"
    ? `${install}make infra9core\nmake env # writes non-secret local Firebase project configuration\nmake doctor\nmake firebase-emulators`
    : `${install}make infra9core\nmake env # prompts for every required local secret and setting\nmake doctor\nmake up\nmake migrate`;
  const firstRunOutputs = config.backend === "firebase" && config.containerization === "none"
    ? "`infra/env/.env.example` and `docs/infra9core/FIRST_RUN_AGENT_PROMPT.md`. Docker, Compose, Caddy, image-registry, and container-policy files are intentionally absent."
    : "`infra/env/.env.example`, `infra/caddy/Caddyfile`, and `docs/infra9core/FIRST_RUN_AGENT_PROMPT.md`.";
  await writeText(path.join(root, "README.md"), `# ${config.projectName}\n\nGenerated with [Infra9CORE](https://github.com/UnifyLK/Infra9CORE).\n\n## Applications\n\n${appList}\n\n## Infrastructure\n\nBackend profile: \`${config.backend}\`. Containerization capability: \`${config.containerization}\`. Core capabilities: ${backendDescription}\n\nOptional overlays: ${overlays}.\n\nProject identity, domains, ports, credentials, registry locations, and deployment targets belong in environment configuration. Never commit secrets.\n\n## First-run configuration\n\nRun \`make infra9core\` before starting services. It asks for non-secret deployment identity, previews its managed changes, and renders ${firstRunOutputs} The committed \`.infra9core/config.json\` is the non-secret configuration record; \`infra/env/.env\` remains local-only secret material.\n\n## First developer handoff\n\nBefore asking a coding agent to implement product features, give it this initial prompt:\n\n\`\`\`text\n${developerHandoff}\n\`\`\`\n\nReview that discovery output with the product owner before authorizing implementation. The generated \`AGENTS.md\` and first-run brief remain the agent's durable repository instructions after handoff.\n\n## Dependency bootstrap\n\nThis project pins ${config.packageManager} in \`package.json\`. Install dependencies with:\n\n\`\`\`bash\n${config.packageManager} install\n\`\`\`\n\nCommit the resulting lockfiles after reviewing them.\n\n## Start\n\n\`\`\`bash\n${start}\n\`\`\`\n`);
}

async function createManifest(root, config, apps) {
  const version = await packageVersion();
  await writeText(path.join(root, ".infra9core", "manifest.json"), JSON.stringify({
    schemaVersion: 1,
    templateContractVersion: 1,
    generator: { package: "@unifyit/create-infra9core", version },
    project: {
      slug: config.slug,
      apps: config.apps,
      backend: config.backend,
      containerization: config.containerization,
      applicationRegistry: { directory: ".infra9core/apps", schemaVersion: 1 },
      features: config.features,
      packageManager: config.packageManager,
      organizationId: config.organizationId,
      flutterPlatforms: config.flutterPlatforms,
    },
  }, null, 2));
}

async function createApplicationRegistry(root, apps) {
  await mkdir(path.join(root, ".infra9core", "apps"), { recursive: true });
  for (const app of apps) {
    const registration = createApplicationRegistration({ id: app.name, appPath: `apps/${app.name}`, type: app.type });
    await writeText(path.join(root, ".infra9core", "apps", registrationFileName(app.name)), JSON.stringify(registration, null, 2) + "\n");
  }
}

async function createFirstRunConfiguration(root, config) {
  const publicAppUrl = config.apps.includes("sveltekit") ? `http://${config.slug}.localhost` : "http://localhost:3000";
  const deployment = config.backend === "firebase" ? {
    environment: "development", appDomain: `${config.slug}.localhost`, sarvaOpsImportHosts: [`${config.slug}.localhost`], portAllocation: { provider: "direct" }, tlsEmail: "admin@example.invalid", publicAppUrl, appPort: publicApplicationPort(config.applications), appStaticRoot: "/var/www/app", imageRegistry: "docker.io",
  } : {
    environment: "development", appDomain: `${config.slug}.localhost`, sarvaOpsImportHosts: [`${config.slug}.localhost`], portAllocation: { provider: "direct" }, studioDomain: `studio.${config.slug}.localhost`, tlsEmail: "admin@example.invalid", publicAppUrl, gatewayExposureMode: "public-supabase", supabasePublicUrl: "http://localhost:8000", supabaseInternalUrl: "http://kong:8000", additionalRedirectUrls: "", supabaseBindAddress: "127.0.0.1", supabaseApiPort: 8000, supabaseStudioPort: 3001, postgresPort: 5432, appPort: publicApplicationPort(config.applications), appStaticRoot: "/var/www/app", imageRegistry: "docker.io",
  };
  await writeText(path.join(root, ".infra9core", "config.json"), JSON.stringify({
    schemaVersion: 1,
    project: { name: config.projectName, slug: config.slug, apps: config.apps, backend: config.backend, containerization: config.containerization },
    deployment,
  }, null, 2));
}

export const INCOMING_DIRECTORY = ".infra9core/incoming";

export async function generateProject(rawOptions, cwd = process.cwd()) {
  const config = normalizeOptions(rawOptions, cwd);
  if (config.dryRun) return { config, plan: describePlan(config), created: false };
  const existing = await isNonEmptyDirectory(config.destination);
  if (existing && !config.existing && !config.force) {
    throw new Error(`Destination is not empty: ${config.destination}. Use --existing to add Infra9CORE without overwriting any file, or --force to overwrite conflicting files after reviewing them.`);
  }
  if (existing && !config.force && await pathExists(path.join(config.destination, ".infra9core", "manifest.json"))) {
    throw new Error(`${config.destination} is already an Infra9CORE project. Use 'create-infra9core app ...' or 'make app-register' to manage applications.`);
  }
  // Existing directories are generated into a private staging area first and
  // merged afterwards, so nothing already present is touched mid-generation.
  const staging = existing ? await mkdtemp(path.join(os.tmpdir(), "infra9core-staging-")) : null;
  try {
    return await generateInto(staging ? path.join(staging, "project") : config.destination, config, existing);
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

async function generateInto(root, config, existing) {
  await mkdir(root, { recursive: true });
  for (const directory of [
    "apps", "docs", "infra", "packages", "shared", "tools",
  ]) {
    await mkdir(path.join(root, directory), { recursive: true });
  }
  await copyBaseline(root, config.features, config);
  await applyBackendProfile(root, config.backend, config.containerization);
  const apps = await createApplications(
    root,
    config.applications,
    config.projectName,
    config.slug,
    { ...config, packageManagerVersion: PACKAGE_MANAGER_VERSIONS[config.packageManager] },
  );
  if (config.containerization === "none") for (const app of apps) await rm(path.join(root, "apps", app.name, "Dockerfile"), { force: true });
  await writeText(path.join(root, "apps/.gitkeep"), "");
  await writeText(path.join(root, "infra/.gitkeep"), "");
  await writeText(path.join(root, "packages/.gitkeep"), "");
  await writeText(path.join(root, "shared/.gitkeep"), "");
  if (config.backend === "supabase") await writeText(path.join(root, "supabase/functions/.gitkeep"), "");
  await writeText(path.join(root, "tools/.gitkeep"), "");
  await createWorkspaceFiles(root, config, apps);
  await createApplicationRuntime(root, apps, config.backend, config.packageManager, config.containerization, config.slug);
  await createProjectReadme(root, config, apps);
  await createManifest(root, config, apps);
  await createApplicationRegistry(root, apps);
  await createFirstRunConfiguration(root, config);
  await replaceInFile(path.join(root, "infra/env/.env.example"), [
    ["PROJECT_SLUG=change-me", `PROJECT_SLUG=${config.slug}`],
    ["COMPOSE_PROJECT_NAME=change-me", `COMPOSE_PROJECT_NAME=${config.slug}`],
  ]);
  for (const script of ["tools/validate.sh", "tools/ci-verify.mjs", ...(config.containerization === "docker-compose" ? ["tools/container-policy.sh"] : []), "tools/infra9core-configure.mjs", "tools/infra9core-app.mjs", ...(config.backend === "supabase" ? ["infra/supabase/volumes/api/kong-entrypoint.sh"] : [])]) {
    await chmod(path.join(root, script), 0o755);
  }
  const scripts = await import("node:fs/promises").then(({ readdir }) => readdir(path.join(root, "infra/scripts")));
  for (const script of scripts.filter((name) => name.endsWith(".sh"))) {
    await chmod(path.join(root, "infra/scripts", script), 0o755);
  }

  let merge = null;
  if (existing) {
    const protectedDirectories = [];
    for (const app of apps) if (await pathExists(path.join(config.destination, "apps", app.name))) protectedDirectories.push(`apps/${app.name}`);
    merge = await mergeDirectory(root, config.destination, { overwrite: Boolean(config.force), protectedDirectories, incomingDirectory: INCOMING_DIRECTORY });
  }

  const git = { requested: Boolean(config.git), initialized: false, existing: false };
  if (config.git) {
    if (await pathExists(path.join(config.destination, ".git"))) git.existing = true;
    else {
      await runCommand("git", ["init", "--initial-branch=main"], config.destination);
      git.initialized = true;
    }
  }
  if (config.install && apps.some(({ type }) => ["sveltekit", "tauri"].includes(type))) {
    await runCommand(config.packageManager, ["install"], config.destination);
  }
  return { config, apps, git, merge, created: true };
}

export async function packageVersion() {
  return JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")).version;
}
