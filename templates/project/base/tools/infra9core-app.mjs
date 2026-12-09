#!/usr/bin/env node
// Infra9CORE application registry.
//
// `.infra9core/apps/<id>.json` is the only record of application identity.
// Registry commands change registration files only: they never delete an
// application directory and never edit Docker Compose, Caddy, Supabase,
// Firebase, migrations, CI, or `.infra9core/manifest.json`.
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

export const REGISTRY_DIRECTORY = ".infra9core/apps";
export const REGISTRATION_SCHEMA_VERSION = 1;
export const ID_PATTERN = /^[a-z][a-z0-9-]{2,62}$/;
// Every segment starts with a letter or digit, so `.` and `..` are impossible.
export const APP_PATH_PATTERN = /^apps\/(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TYPE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const GROUP_PATTERN = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*$/;

const ID_MESSAGE = "id must be a lowercase kebab-case identifier (3-63 characters, starting with a letter)";
const PATH_MESSAGE = "path must be a relative apps/ path without traversal";

export function registrationFileName(id) { return `${id}.json`; }

export function createApplicationRegistration({ id, appPath, type = "custom", capabilities = [], dependencies = [] }) {
  return { schemaVersion: REGISTRATION_SCHEMA_VERSION, id, path: appPath, type, capabilities, dependencies };
}

export function validateApplicationRegistration(registration) {
  const findings = [];
  if (!registration || typeof registration !== "object" || Array.isArray(registration)) return ["registration must be an object"];
  if (registration.schemaVersion !== REGISTRATION_SCHEMA_VERSION) findings.push(`schemaVersion must be ${REGISTRATION_SCHEMA_VERSION}`);
  if (typeof registration.id !== "string" || !ID_PATTERN.test(registration.id)) findings.push(ID_MESSAGE);
  if (typeof registration.path !== "string" || !APP_PATH_PATTERN.test(registration.path)) findings.push(PATH_MESSAGE);
  if (typeof registration.type !== "string" || !registration.type) findings.push("type is required");
  for (const field of ["capabilities", "dependencies"]) {
    const value = registration[field];
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item) || new Set(value).size !== value.length) {
      findings.push(`${field} must be a unique string array`);
    }
  }
  // Legacy Firebase application-to-resource mappings are tolerated so older
  // projects stay readable. New registrations never create them.
  return findings;
}

function samePathKey(appPath) {
  // macOS and Windows filesystems are case-insensitive by default; two paths
  // that differ only by case are the same directory there.
  return appPath.toLowerCase();
}

function overlaps(left, right) {
  const a = samePathKey(left);
  const b = samePathKey(right);
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

async function directoryState(target) {
  try {
    const entry = await lstat(target);
    if (entry.isSymbolicLink()) return "symlink";
    return entry.isDirectory() ? "directory" : "file";
  } catch (error) {
    if (error.code === "ENOENT") return "missing";
    throw error;
  }
}

async function assertInsideRoot(root, appPath) {
  // The path pattern forbids traversal; this also refuses a parent directory
  // that is a symbolic link pointing outside the repository.
  const realRoot = await realpath(root);
  let probe = path.join(root, appPath);
  while (probe !== root && (await directoryState(probe)) === "missing") probe = path.dirname(probe);
  const realProbe = await realpath(probe);
  if (realProbe !== realRoot && !realProbe.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error(`${appPath} resolves outside the repository`);
  }
}

export async function readApplicationRegistry(root) {
  const directory = path.join(root, REGISTRY_DIRECTORY);
  const entries = await readdir(directory).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (entries === null) return { exists: false, records: [] };
  const records = [];
  for (const file of entries.filter((entry) => entry.endsWith(".json")).sort()) {
    try {
      records.push({ file, value: JSON.parse(await readFile(path.join(directory, file), "utf8")) });
    } catch {
      records.push({ file, parseError: true });
    }
  }
  return { exists: true, records };
}

// Returns findings as `<file>: <message>` strings. An empty array means valid.
export async function validateApplicationRegistry(root, { checkPaths = true } = {}) {
  const findings = [];
  const { records } = await readApplicationRegistry(root);
  const ids = new Set();
  const paths = [];
  for (const record of records) {
    if (record.parseError) { findings.push(`${record.file}: registration is invalid JSON`); continue; }
    const registration = record.value;
    const recordFindings = validateApplicationRegistration(registration);
    for (const finding of recordFindings) findings.push(`${record.file}: ${finding}`);
    if (recordFindings.length) continue;
    if (record.file !== registrationFileName(registration.id)) findings.push(`${record.file}: file name must be ${registrationFileName(registration.id)}`);
    if (ids.has(registration.id)) findings.push(`${record.file}: duplicate application id`);
    ids.add(registration.id);
    const clash = paths.find((other) => overlaps(other.path, registration.path));
    if (clash) {
      findings.push(samePathKey(clash.path) === samePathKey(registration.path)
        ? `${record.file}: duplicate application path`
        : `${record.file}: application path overlaps ${clash.file} (${clash.path})`);
    }
    paths.push({ file: record.file, path: registration.path });
    if (checkPaths) {
      const state = await directoryState(path.join(root, registration.path));
      if (state === "missing") findings.push(`${record.file}: registered application path is missing`);
      else if (state !== "directory") findings.push(`${record.file}: registered application path must be a real directory`);
    }
  }
  return findings;
}

export async function listApplications(root) {
  const findings = await validateApplicationRegistry(root);
  if (findings.length) throw new Error(`application registry is invalid:\n${findings.join("\n")}`);
  return (await readApplicationRegistry(root)).records.map((record) => record.value);
}

function list(value) {
  if (Array.isArray(value)) return value;
  return value ? [...new Set(String(value).split(",").map((item) => item.trim()).filter(Boolean))] : [];
}

function groupedPath(id, group = "") {
  const cleaned = String(group).replace(/^apps\//, "").replace(/^\/+|\/+$/g, "");
  if (cleaned && !GROUP_PATTERN.test(cleaned)) throw new Error("GROUP may contain relative path segments under apps/ only");
  return `apps/${cleaned ? `${cleaned}/` : ""}${id}`;
}

async function prepareRegistration(root, { id, appPath, group, type, capabilities, dependencies }) {
  if (!ID_PATTERN.test(id ?? "")) throw new Error(`APP ${ID_MESSAGE}`);
  const resolvedType = type || "custom";
  if (!TYPE_PATTERN.test(resolvedType)) throw new Error("TYPE must be a short lowercase label such as sveltekit, rust, or custom");
  const resolvedPath = appPath ? String(appPath).replace(/\/+$/, "") : groupedPath(id, group);
  const registration = createApplicationRegistration({ id, appPath: resolvedPath, type: resolvedType, capabilities: list(capabilities), dependencies: list(dependencies) });
  const findings = validateApplicationRegistration(registration);
  if (findings.length) throw new Error(findings.join("; "));
  await assertInsideRoot(root, resolvedPath);
  const existing = await validateApplicationRegistry(root, { checkPaths: false });
  if (existing.length) throw new Error(`fix the existing application registry first (make app-validate):\n${existing.join("\n")}`);
  for (const { value } of (await readApplicationRegistry(root)).records) {
    if (value.id === id) throw new Error(`application is already registered: ${id}`);
    if (overlaps(value.path, resolvedPath)) throw new Error(`${resolvedPath} overlaps registered application ${value.id} (${value.path})`);
  }
  return registration;
}

async function writeRegistration(root, registration) {
  await mkdir(path.join(root, REGISTRY_DIRECTORY), { recursive: true });
  // `wx` refuses to overwrite a registration created concurrently.
  await writeFile(path.join(root, REGISTRY_DIRECTORY, registrationFileName(registration.id)), `${JSON.stringify(registration, null, 2)}\n`, { flag: "wx" });
}

// Records an existing directory (including a Git submodule) as an application.
export async function registerApplication(root, options) {
  const registration = await prepareRegistration(root, options);
  const state = await directoryState(path.join(root, registration.path));
  if (state === "missing") throw new Error(`${registration.path} does not exist; create it first or use app-create for a new empty boundary`);
  if (state !== "directory") throw new Error(`${registration.path} must be a real directory, not a ${state}`);
  await writeRegistration(root, registration);
  return registration;
}

// Creates a new, empty application boundary and registers it.
export async function createApplication(root, options) {
  const registration = await prepareRegistration(root, options);
  const target = path.join(root, registration.path);
  if ((await directoryState(target)) !== "missing") throw new Error(`application path already exists: ${registration.path}; use app-register to record an existing directory`);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "README.md"), `# ${registration.id}\n\nApplication boundary registered in \`${REGISTRY_DIRECTORY}/${registrationFileName(registration.id)}\` (type \`${registration.type}\`).\n\nDocument its domain, ports, health contract, deployment artifact, and test commands before implementation.\n`, { flag: "wx" });
  await writeRegistration(root, registration);
  return registration;
}

// Removes only the registration file. The application directory, repository,
// submodule, and every runtime file stay untouched.
export async function unregisterApplication(root, id) {
  if (!ID_PATTERN.test(id ?? "")) throw new Error(`APP ${ID_MESSAGE}`);
  const file = path.join(root, REGISTRY_DIRECTORY, registrationFileName(id));
  let registration;
  try {
    registration = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`application is not registered: ${id}`);
    registration = { id };
  }
  await rm(file);
  return registration;
}

async function runScript(root, id, script) {
  const app = (await listApplications(root)).find((item) => item.id === id);
  if (!app) throw new Error(`unknown APP: ${id}`);
  const directory = path.join(root, app.path);
  const pkg = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8").catch(() => { throw new Error(`${app.path} has no package.json`); }));
  if (!pkg.scripts?.[script]) throw new Error(`${app.path} does not declare a ${script} script`);
  const manager = (JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).packageManager ?? "npm").split("@", 1)[0];
  const result = spawnSync(manager, ["run", script], { cwd: directory, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

// Accepts Make-style `KEY=value` and CLI-style `--key value` / `--key=value`.
// Empty values are ignored, so unset Make variables behave as omitted.
const ARGUMENT_ALIASES = {
  app: "id", id: "id",
  app_path: "appPath", path: "appPath", dir: "appPath",
  type: "type", group: "group",
  capabilities: "capabilities", dependencies: "dependencies",
  script: "script", project: "project",
};

export function parseApplicationArguments(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    let key;
    let value;
    if (token.startsWith("--")) {
      const body = token.slice(2);
      if (body.includes("=")) [key, value] = [body.slice(0, body.indexOf("=")), body.slice(body.indexOf("=") + 1)];
      else { key = body; value = rest[index + 1]; index += 1; }
    } else if (token.includes("=")) {
      [key, value] = [token.slice(0, token.indexOf("=")), token.slice(token.indexOf("=") + 1)];
    } else {
      throw new Error(`unexpected argument: ${token}`);
    }
    const name = ARGUMENT_ALIASES[key.toLowerCase().replaceAll("-", "_")];
    if (!name) throw new Error(`unknown option: ${key}`);
    if (value === undefined) throw new Error(`missing value for ${key}`);
    if (value !== "") options[name] = value;
  }
  return { command, options };
}

export const APPLICATION_USAGE = `Application registry commands:
  list                                   List registered applications
  validate                               Validate every registration
  register   APP=<id> [APP_PATH=apps/<id>] [TYPE=custom] [CAPABILITIES=a,b] [DEPENDENCIES=x,y]
                                         Record an existing directory or Git submodule
  create     APP=<id> [GROUP=<dir>] [TYPE=custom] [CAPABILITIES=a,b] [DEPENDENCIES=x,y]
                                         Create a new empty boundary; refuses an existing path
  unregister APP=<id>                    Remove only .infra9core/apps/<id>.json
  run        APP=<id> SCRIPT=<name>      Run a package.json script of one registered app

Registry commands never delete application directories and never edit Docker
Compose, Caddy, Supabase, Firebase, migrations, CI, or .infra9core/manifest.json.`;

export async function runApplicationCommand(argv, { root, log = console.log } = {}) {
  const { command, options } = parseApplicationArguments(argv);
  const projectRoot = path.resolve(options.project ?? root ?? process.cwd());
  switch (command) {
    case "list": {
      const apps = await listApplications(projectRoot);
      if (!apps.length) log("No applications are registered.");
      for (const app of apps) log(`${app.id}\t${app.type}\t${app.path}`);
      return 0;
    }
    case "validate": {
      const findings = await validateApplicationRegistry(projectRoot);
      if (findings.length) throw new Error(`application registry is invalid:\n${findings.join("\n")}`);
      log("Application registry validation passed.");
      return 0;
    }
    case "register": {
      const registration = await registerApplication(projectRoot, options);
      log(`Registered ${registration.id} (${registration.type}) at ${registration.path}.`);
      log("Only the registration file was written. Add Compose services, Caddy routes, CI, and backend wiring deliberately, with an ADR where the change is material.");
      return 0;
    }
    case "create": {
      const registration = await createApplication(projectRoot, options);
      log(`Created ${registration.path} and ${REGISTRY_DIRECTORY}/${registrationFileName(registration.id)}.`);
      log("No runtime, Compose, Caddy, or backend resources were created.");
      return 0;
    }
    case "unregister": {
      const registration = await unregisterApplication(projectRoot, options.id);
      log(`Unregistered ${options.id}. Removed only ${REGISTRY_DIRECTORY}/${registrationFileName(options.id)}.`);
      if (registration.path) log(`${registration.path} and any Compose, Caddy, CI, or backend references were left untouched; remove them deliberately if the application is retired.`);
      return 0;
    }
    case "run":
      if (!options.script) throw new Error("SCRIPT is required");
      return runScript(projectRoot, options.id, options.script);
    case undefined:
    case "help":
    case "--help":
      log(APPLICATION_USAGE);
      return 0;
    default:
      throw new Error(`unknown application command: ${command}\n\n${APPLICATION_USAGE}`);
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (invokedDirectly()) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  try {
    process.exitCode = await runApplicationCommand(process.argv.slice(2), { root });
  } catch (error) {
    console.error(`infra9core app: ${error.message}`);
    process.exitCode = 1;
  }
}
