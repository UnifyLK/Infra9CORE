#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { applySarvaOpsPortAllocation } from "./sarvaops-ports.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configPath = path.join(root, ".infra9core", "config.json");
const yes = process.argv.includes("--yes");
// Without a terminal, readline would stop silently at end of input and leave
// the caller believing configuration succeeded.
if (!yes && !process.stdin.isTTY) {
  console.error("Infra9CORE configuration needs an interactive terminal. To accept the current values non-interactively, run: make infra9core YES=1");
  process.exit(1);
}
const force = process.argv.includes("--force-managed-files");
const gatewayExposureModes = ["private-bff", "public-supabase"];

function setEnv(source, key, value) {
  const expression = new RegExp(`^${key}=.*$`, "m");
  return expression.test(source) ? source.replace(expression, `${key}=${value}`) : `${source.trimEnd()}\n${key}=${value}\n`;
}

function renderCaddy(source, config) {
  const publicSupabase = config.deployment.gatewayExposureMode === "public-supabase";
  const gatewayRoute = publicSupabase ? [
    "\t@supabase path /auth/v1/* /rest/v1/* /graphql/v1 /graphql/v1/* /realtime/v1/* /storage/v1/* /functions/v1/*",
    "\thandle @supabase {",
    `\t\treverse_proxy 127.0.0.1:${config.deployment.supabaseApiPort}`,
    "\t}",
  ].join("\n") : "";
  const studioSite = publicSupabase ? [
    `${config.deployment.studioDomain} {`,
    "\tbasic_auth {",
    "\t\t{$STUDIO_HTTP_USER} {$STUDIO_HTTP_PASSWORD_HASH}",
    "\t}",
    `\treverse_proxy 127.0.0.1:${config.deployment.supabaseStudioPort}`,
    "}",
  ].join("\n") : "";
  return `# Managed by Infra9CORE. Re-run make infra9core to update this file.\n${source
    .replaceAll("{$TLS_EMAIL}", config.deployment.tlsEmail)
    .replaceAll("{$APP_DOMAIN}", config.deployment.appDomain)
    .replaceAll("{$SUPABASE_GATEWAY_ROUTE}", gatewayRoute)
    .replaceAll("{$SUPABASE_STUDIO_SITE}", studioSite)
    .replaceAll("{$APP_PORT}", String(config.deployment.appPort))
    .replaceAll("{$APP_STATIC_ROOT}", config.deployment.appStaticRoot)
    .trimEnd()}\n`;
}

function renderSarvaOpsImport(config) {
  const hosts = config.deployment.sarvaOpsImportHosts ?? [config.deployment.appDomain];
  if (!Array.isArray(hosts) || hosts.length === 0) {
    throw new Error("sarvaOpsImportHosts must contain at least one explicit hostname");
  }
  const normalizedHosts = [...new Set(hosts.map((host) => String(host).trim().toLowerCase()))];
  for (const host of normalizedHosts) {
    if (!/^(?=.{1,253}$)(?!-)[a-z0-9-]+(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
      throw new Error(`sarvaOpsImportHosts contains an invalid explicit hostname: ${host}`);
    }
  }
  const port = config.deployment.appPort;
  return `# Managed by Infra9CORE. Import this file through SarvaOps; do not use it as /etc/caddy/Caddyfile.\n# Each site is deliberately an explicit single-host proxy because the SarvaOps importer rejects multi-host and wildcard blocks.\n# Wildcard tenancy needs a separately reviewed SarvaOps capability; it is intentionally not represented here.\n\n${normalizedHosts.map((host) => `www.${host} {\n\tredir https://${host}{uri} permanent\n}\n\n${host} {\n\treverse_proxy 127.0.0.1:${port}\n}\n`).join("\n")}`;
}

// Application boundaries come from the registry, the single source of
// application identity, rather than from generation-time recipe choices.
function registeredApplications() {
  const directory = path.join(root, ".infra9core", "apps");
  let files = [];
  try { files = readdirSync(directory).filter((file) => file.endsWith(".json")).sort(); } catch { return "- No application is registered."; }
  if (!files.length) return "- No application is registered.";
  return files.map((file) => {
    try {
      const app = JSON.parse(readFileSync(path.join(directory, file), "utf8"));
      return `- \`${app.path}\` (type \`${app.type}\`, id \`${app.id}\`)`;
    } catch { return `- \`${file}\` is invalid; run \`make app-validate\``; }
  }).join("\n");
}

function renderPrompt(config) {
  const apps = registeredApplications();
  const gatewayContract = config.deployment.gatewayExposureMode === "private-bff"
    ? "- Gateway exposure: `private-bff`; native Caddy exposes only the application. Kong and Studio remain Docker-private at `http://kong:8000`."
    : `- Gateway exposure: \`public-supabase\`; native Caddy exposes reviewed Supabase gateway routes and protected Studio at \`${config.deployment.studioDomain}\`.`;
  const portContract = config.deployment.portAllocation?.provider === "sarvaops"
    ? `- Host-port profile: \`sarvaops\` for project \`${config.deployment.portAllocation.projectNumber}\`. The generated values are assigned host ports; never replace them with container ports such as \`3000\` or \`8000\`. Use \`infra/caddy/SarvaOps.import.caddy\` only through the SarvaOps import review.`
    : "- Host-port profile: `direct`. Select and document host ports deliberately; container ports are not host-port defaults.";
  return `# First-run coding-agent brief\n\nThis repository was generated by Infra9CORE. Treat \`.infra9core/config.json\` as the non-secret deployment identity and \`infra/env/.env\` as local secret material. Never commit \`.env\` files, credentials, JWTs, password hashes, provider tokens, or private registry credentials.\n\n## Selected application boundaries\n\n${apps}\n\n## Deployment contract\n\n- Environment: \`${config.deployment.environment}\`\n- Application domain: \`${config.deployment.appDomain}\`\n${gatewayContract}\n${portContract}\n- Docker Compose runs private infrastructure; production images must be mirrored to the configured private registry and pinned by digest.\n\n## Required first-run work\n\n1. Read \`AGENTS.md\`, \`docs/adr/0001-product-agnostic-infrastructure-baseline.md\`, \`docs/openapi.yaml\`, and all runbooks before changing infrastructure. Show me the folder tree, the main tools and what conventions Infra9CORE set up.\n2. Model the domain and record decisions in new ADRs before application implementation.\n3. Define API contracts before adapters; keep domain logic independent of Supabase and provider SDKs.\n4. Add idempotent forward migrations and matching rollback files. Every application table requires RLS and reviewed policies.\n5. Configure \`infra/env/.env\` locally with real secrets, then run \`make doctor\`.\n6. Add application image build definitions and deliberate Caddy routes only after their ports and health checks are specified.\n7. Add structured request tracing, tests, and operational runbook updates before deployment.\n\n## Guardrails\n\nDo not replace the generated Supabase runtime, weaken loopback bindings, expose Kong or Studio in \`private-bff\` mode, use public production images, or overwrite managed infrastructure files by hand. Use \`make infra9core\` to update managed configuration and review the plan before accepting it.\n`;
}

function renderEnv(source, config) {
  const publicSupabase = config.deployment.gatewayExposureMode === "public-supabase";
  const externalUrl = publicSupabase ? config.deployment.supabasePublicUrl : config.deployment.publicAppUrl;
  const values = {
    PROJECT_SLUG: config.project.slug,
    COMPOSE_PROJECT_NAME: config.project.slug,
    DEPLOY_ENV: config.deployment.environment,
    PUBLIC_APP_URL: config.deployment.publicAppUrl,
    GATEWAY_EXPOSURE_MODE: config.deployment.gatewayExposureMode,
    SUPABASE_PUBLIC_URL: externalUrl,
    SUPABASE_INTERNAL_URL: config.deployment.supabaseInternalUrl,
    API_EXTERNAL_URL: externalUrl,
    SITE_URL: config.deployment.publicAppUrl,
    ADDITIONAL_REDIRECT_URLS: config.deployment.additionalRedirectUrls,
    SUPABASE_BIND_ADDRESS: config.deployment.supabaseBindAddress,
    SUPABASE_API_PORT: config.deployment.supabaseApiPort,
    SUPABASE_STUDIO_PORT: config.deployment.supabaseStudioPort,
    POSTGRES_PORT: config.deployment.postgresPort,
    IMAGE_REGISTRY: config.deployment.imageRegistry,
  };
  return Object.entries(values).reduce((result, [key, value]) => setEnv(result, key, String(value)), source);
}

async function ask(question, current, rl) {
  if (yes) return current;
  const answer = (await rl.question(`${question} [${current}]: `)).trim();
  return answer || current;
}

// Interactive answers are re-asked on invalid input instead of discarding
// every earlier answer; with --yes an invalid stored value is an error.
async function askValid(question, current, rl, isValid, message) {
  for (;;) {
    const value = await ask(question, current, rl);
    if (isValid(value)) return value;
    if (yes) throw new Error(message);
    console.error(message);
  }
}

async function askGatewayExposureMode(current, rl) {
  return askValid("Gateway exposure mode (private-bff or public-supabase)", current, rl, (value) => gatewayExposureModes.includes(value), "Gateway exposure mode must be private-bff or public-supabase");
}

async function askPortAllocation(current, rl) {
  const provider = await askValid("Host port allocation (direct or sarvaops)", current?.provider ?? "direct", rl, (value) => ["direct", "sarvaops"].includes(value), "Host port allocation must be direct or sarvaops");
  if (provider === "direct") return { provider };
  const rawProjectNumber = await askValid("SarvaOps project number (1-64)", String(current?.projectNumber ?? ""), rl, (value) => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 64, "SarvaOps project number must be an integer from 1 through 64");
  return { provider, projectNumber: Number(rawProjectNumber) };
}

async function main() {
  const config = JSON.parse(await readFile(configPath, "utf8"));
  // Configurations generated before gateway modes default to their original public behavior.
  config.deployment.gatewayExposureMode ??= "public-supabase";
  config.deployment.supabaseInternalUrl ??= "http://kong:8000";
  config.deployment.sarvaOpsImportHosts ??= [config.deployment.appDomain];
  config.deployment.postgresPort ??= 5432;
  const rl = yes ? null : createInterface({ input: process.stdin, output: process.stdout });
  try {
    config.deployment.environment = await ask("Deployment environment", config.deployment.environment, rl);
    config.deployment.portAllocation = await askPortAllocation(config.deployment.portAllocation, rl);
    config.deployment.appDomain = await ask("Application domain", config.deployment.appDomain, rl);
    config.deployment.studioDomain = await ask("Supabase Studio domain", config.deployment.studioDomain, rl);
    config.deployment.tlsEmail = await ask("TLS contact email", config.deployment.tlsEmail, rl);
    config.deployment.publicAppUrl = await ask("Public application URL", config.deployment.publicAppUrl, rl);
    config.deployment.gatewayExposureMode = await askGatewayExposureMode(config.deployment.gatewayExposureMode, rl);
    if (config.deployment.gatewayExposureMode === "public-supabase") {
      config.deployment.supabasePublicUrl = await ask("Public Supabase URL", config.deployment.supabasePublicUrl, rl);
    } else {
      delete config.deployment.supabasePublicUrl;
    }
    config.deployment.imageRegistry = await ask("Private production image registry", config.deployment.imageRegistry, rl);
  } finally { rl?.close(); }

  config.deployment = applySarvaOpsPortAllocation(config.deployment);

  const envPath = path.join(root, "infra/env/.env.example");
  const caddyExamplePath = path.join(root, "infra/caddy/Caddyfile.example");
  const caddyPath = path.join(root, "infra/caddy/Caddyfile");
  const sarvaOpsImportPath = path.join(root, "infra/caddy/SarvaOps.import.caddy");
  const promptPath = path.join(root, "docs/infra9core/FIRST_RUN_AGENT_PROMPT.md");
  const existingCaddy = await readFile(caddyPath, "utf8").catch((error) => error.code === "ENOENT" ? null : Promise.reject(error));
  if (existingCaddy && !existingCaddy.startsWith("# Managed by Infra9CORE") && !force) {
    throw new Error("Refusing to replace unmanaged infra/caddy/Caddyfile. Use --force-managed-files only after reviewing it.");
  }
  const outputs = [
    [configPath, `${JSON.stringify(config, null, 2)}\n`],
    [envPath, renderEnv(await readFile(envPath, "utf8"), config)],
    [caddyPath, renderCaddy(await readFile(caddyExamplePath, "utf8"), config)],
    [promptPath, renderPrompt(config)],
  ];
  if (config.deployment.portAllocation?.provider === "sarvaops") {
    outputs.splice(3, 0, [sarvaOpsImportPath, renderSarvaOpsImport(config)]);
  }
  const changed = [];
  for (const [target, content] of outputs) {
    const current = await readFile(target, "utf8").catch((error) => error.code === "ENOENT" ? "" : Promise.reject(error));
    if (current !== content) changed.push(path.relative(root, target));
  }
  console.log("Infra9CORE first-run configuration plan:");
  console.log(`- environment: ${config.deployment.environment}`);
  console.log(`- application domain: ${config.deployment.appDomain}`);
  console.log(`- gateway exposure mode: ${config.deployment.gatewayExposureMode}`);
  console.log(`- private image registry: ${config.deployment.imageRegistry}`);
  console.log(changed.length ? `- files to update: ${changed.join(", ")}` : "- no tracked files require changes");
  if (!yes && changed.length) {
    const confirmationReader = createInterface({ input: process.stdin, output: process.stdout });
    const confirmation = (await confirmationReader.question("Apply this plan? [y/N] ")).trim().toLowerCase();
    confirmationReader.close();
    if (confirmation !== "y" && confirmation !== "yes") { console.log("No files changed."); return; }
  }
  await mkdir(path.dirname(promptPath), { recursive: true });
  for (const [target, content] of outputs) await writeFile(target, content);
  console.log("Configuration complete. Before product work, use the initial handoff prompt in README.md under ‘First developer handoff’.");
  console.log("Set secrets in infra/env/.env, then run make doctor.");
}

main().catch((error) => { console.error(`Infra9CORE configuration failed: ${error.message}`); process.exitCode = 1; });
