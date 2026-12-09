import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { APP_TYPES, BACKENDS, CONTAINERIZATIONS, FEATURES, PACKAGE_MANAGERS } from "./constants.js";
import { deriveSarvaOpsPorts } from "./sarvaops-ports.js";
import { ID_PATTERN, validateApplicationRegistry } from "./application-registry.js";

const requiredDirectories = ["apps", "docs", "infra", "packages", "shared", "tools"];
const requiredSupabaseDirectories = [
  "supabase/functions",
  "supabase/migrations",
  "supabase/rollbacks",
  "infra/supabase/volumes/api",
  "infra/supabase/volumes/db/init",
];

async function isDirectory(target) {
  try {
    const entry = await lstat(target);
    return entry.isDirectory() && !entry.isSymbolicLink();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function isStringArray(value, allowed) {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && allowed.includes(item)) && new Set(value).size === value.length;
}

function validateManifest(manifest, findings) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return findings.push("manifest root must be an object");
  if (manifest.schemaVersion !== 1) findings.push(`unsupported manifest schema: ${manifest.schemaVersion}`);
  if (manifest.templateContractVersion !== 1) findings.push(`unsupported template contract: ${manifest.templateContractVersion}`);
  if (manifest.generator?.package !== "@unifyit/create-infra9core") findings.push("manifest generator package is invalid");
  if (typeof manifest.generator?.version !== "string" || !manifest.generator.version) findings.push("manifest generator version is invalid");
  const project = manifest.project;
  if (!project || typeof project !== "object" || Array.isArray(project)) return findings.push("manifest project metadata is invalid");
  if (!isStringArray(project.apps, APP_TYPES)) findings.push("manifest application recipes are invalid");
  if (!BACKENDS.includes(project.backend ?? "supabase")) findings.push("manifest backend profile is invalid");
  const containerization = project.containerization ?? (project.backend === "firebase" ? "docker-compose" : "docker-compose");
  if (!CONTAINERIZATIONS.includes(containerization)) findings.push("manifest containerization capability is invalid");
  if (project.backend === "supabase" && containerization !== "docker-compose") findings.push("Supabase requires docker-compose containerization");
  if (!isStringArray(project.features, FEATURES)) findings.push("manifest features are invalid");
  if (!PACKAGE_MANAGERS.includes(project.packageManager)) findings.push("manifest package manager is invalid");
  // `appDirectories` is legacy provenance written by 0.2.x generators.
  // Application identity now lives only in `.infra9core/apps/`, so names are
  // not enforced; values are still checked so they cannot point outside apps/.
  if (project.appDirectories === undefined) return;
  if (!project.appDirectories || typeof project.appDirectories !== "object" || Array.isArray(project.appDirectories)) {
    findings.push("manifest application directories are invalid");
    return;
  }
  for (const [app, directory] of Object.entries(project.appDirectories)) {
    if (typeof directory !== "string" || !ID_PATTERN.test(directory)) findings.push(`manifest application directory is invalid: ${app}`);
  }
}

async function inspectApplicationRegistry(root, findings) {
  if (!(await isDirectory(path.join(root, ".infra9core", "apps")))) return false;
  for (const finding of await validateApplicationRegistry(root)) findings.push(finding);
  return true;
}

function validateFirstRunConfig(config, findings, backend) {
  if (!config || typeof config !== "object" || Array.isArray(config)) return findings.push("first-run configuration must be an object");
  if (config.schemaVersion !== 1) findings.push(`unsupported first-run configuration schema: ${config.schemaVersion}`);
  if (typeof config.project?.slug !== "string" || !config.project.slug) findings.push("first-run project slug is invalid");
  const deployment = config.deployment;
  if (!deployment || typeof deployment !== "object" || Array.isArray(deployment)) return findings.push("first-run deployment metadata is invalid");
  for (const key of ["environment", "appDomain", "tlsEmail", "publicAppUrl", "imageRegistry"]) {
    if (typeof deployment[key] !== "string" || !deployment[key]) findings.push(`first-run deployment field is invalid: ${key}`);
  }
  if (!Number.isInteger(deployment.appPort) || deployment.appPort < 1024 || deployment.appPort > 65535) {
    findings.push("first-run deployment field is invalid: appPort");
  }
  if (backend === "firebase") return;
  for (const key of ["studioDomain", "supabaseInternalUrl"]) if (typeof deployment[key] !== "string" || !deployment[key]) findings.push(`first-run deployment field is invalid: ${key}`);
  if (!["private-bff", "public-supabase"].includes(deployment.gatewayExposureMode)) {
    findings.push("first-run deployment gateway exposure mode is invalid");
  }
  if (deployment.gatewayExposureMode === "public-supabase" && (typeof deployment.supabasePublicUrl !== "string" || !deployment.supabasePublicUrl)) {
    findings.push("first-run deployment field is invalid: supabasePublicUrl");
  }
  if (deployment.portAllocation?.provider === "sarvaops") {
    try {
      const ports = deriveSarvaOpsPorts(deployment.portAllocation.projectNumber, deployment.environment);
      for (const [field, expected] of Object.entries({
        appPort: ports.web,
        postgresPort: ports.db,
        supabaseStudioPort: ports.studio,
        supabaseApiPort: ports.kong,
      })) {
        if (deployment[field] !== expected) findings.push(`SarvaOps port allocation is inconsistent: ${field}`);
      }
    } catch (error) {
      findings.push(`SarvaOps port allocation is invalid: ${error.message}`);
    }
  } else if (deployment.portAllocation && deployment.portAllocation.provider !== "direct") {
    findings.push("first-run deployment port allocation provider is invalid");
  }
}

export async function inspectProject(projectPath) {
  const root = path.resolve(projectPath);
  const findings = [];
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(root, ".infra9core", "manifest.json"), "utf8"));
  } catch (error) {
    findings.push(`manifest unavailable: ${error.code === "ENOENT" ? "missing" : "invalid JSON"}`);
    return { root, manifest: null, findings, ok: false };
  }
  validateManifest(manifest, findings);
  const hasRegistry = await inspectApplicationRegistry(root, findings);
  let firstRunConfig;
  try {
    firstRunConfig = JSON.parse(await readFile(path.join(root, ".infra9core", "config.json"), "utf8"));
    validateFirstRunConfig(firstRunConfig, findings, manifest?.project?.backend ?? "supabase");
  } catch (error) {
    findings.push(`first-run configuration unavailable: ${error.code === "ENOENT" ? "missing" : "invalid JSON"}`);
  }
  for (const directory of requiredDirectories) {
    if (!(await isDirectory(path.join(root, directory)))) findings.push(`required directory missing or invalid: ${directory}`);
  }
  const backend = manifest?.project?.backend ?? "supabase";
  if (backend === "supabase") {
    for (const directory of ["supabase", ...requiredSupabaseDirectories]) {
      if (!(await isDirectory(path.join(root, directory)))) findings.push(`required Supabase boundary missing or invalid: ${directory}`);
    }
    if (await isDirectory(path.join(root, "supabase/runtime"))) findings.push("prohibited Supabase runtime location: supabase/runtime; use infra/supabase/volumes");
  } else if (backend === "firebase") {
    for (const directory of ["firebase", "firebase/functions"]) if (!(await isDirectory(path.join(root, directory)))) findings.push(`required Firebase boundary missing or invalid: ${directory}`);
    if (await isDirectory(path.join(root, "supabase"))) findings.push("Firebase profile must not include a Supabase runtime");
  }
  if (backend === "supabase" && firstRunConfig?.deployment?.gatewayExposureMode === "private-bff") {
    const caddy = await readFile(path.join(root, "infra", "caddy", "Caddyfile"), "utf8").catch((error) => error.code === "ENOENT" ? null : Promise.reject(error));
    if (caddy && /(?:auth|rest|graphql|realtime|storage|functions)\/v1|127\.0\.0\.1:(?:8000|3001)/.test(caddy)) {
      findings.push("private-bff Caddyfile exposes a prohibited Supabase or Studio route");
    }
  }
  // Legacy projects without a registry are checked against generation-time
  // provenance. With a registry, registrations are authoritative: removing or
  // renaming a generated application is a product decision, not drift.
  if (!hasRegistry) {
    for (const [app, directory] of Object.entries(manifest.project?.appDirectories ?? {})) {
      if (typeof directory === "string" && ID_PATTERN.test(directory) && !(await isDirectory(path.join(root, "apps", directory)))) {
        findings.push(`selected app directory missing: ${app}`);
      }
    }
  }
  // Files set aside by `create-infra9core --existing` are not in effect until
  // merged; an unmerged AGENTS.md means agents are missing the rules.
  if (await isDirectory(path.join(root, ".infra9core", "incoming"))) {
    findings.push("unmerged Infra9CORE files in .infra9core/incoming/: merge each into its counterpart at the repository root, then delete the directory");
  }
  const major = Number(process.versions.node.split(".", 1)[0]);
  if (major !== 24) findings.push(`generated project requires Node.js 24.x; found ${process.versions.node}`);
  return { root, manifest, findings, ok: findings.length === 0 };
}
