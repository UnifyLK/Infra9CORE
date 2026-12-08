import { parseCliArguments } from "./arguments.js";
import { collectInteractiveOptions } from "./prompt.js";
import { describePlan, generateProject, INCOMING_DIRECTORY, INITIAL_DEVELOPER_HANDOFF, normalizeOptions, packageVersion } from "./generator.js";
import { inspectProject } from "./project-doctor.js";
import { assertSupportedNode } from "./runtime.js";
import { inspectReadinessUpgrade } from "./upgrade-diagnostics.js";
import { emitSarvaOpsPortAllocation } from './operational-contracts.js';
import { APPLICATION_USAGE, parseApplicationArguments, runApplicationCommand } from "./application-registry.js";
import { access } from "node:fs/promises";
import path from "node:path";

const HELP = `Infra9CORE - production-minded multi-stack repository generator

Usage:
  create-infra9core [destination] [options]
  create-infra9core doctor [project-path]
  create-infra9core update [project-path] --check
  create-infra9core app <list|validate|register|create|unregister> [--project <path>] [options]
  create-infra9core contract sarvaops-ports --project-number <n> --environment <production|uat|development> --output <file>

Options:
  -n, --name <name>               Project display name
  -a, --apps <list>               sveltekit,flutter,python,go,rust,tauri,custom,none
                                  Name an app with type:name, e.g. sveltekit:platform-app
  -f, --features <list>           Optional overlays: ci or none
      --backend <name>             supabase (default) or firebase
      --containerization <mode>    none or docker-compose (defaults by backend)
  -p, --package-manager <name>    pnpm, npm, yarn, or bun
      --organization-id <id>      Reverse-domain app ID (default: com.example)
      --flutter-platforms <list>  android,ios,web,linux,macos,windows
  -y, --yes                       Accept defaults; disable prompts
      --install                   Install JavaScript dependencies
      --no-git                    Do not initialize a Git repository
      --dry-run                   Print the generation plan without writing
      --existing                  Add Infra9CORE to a non-empty directory (e.g. an existing
                                  repository root, '.') without overwriting any file
      --force                     Overwrite conflicting files in a non-empty directory
  -v, --version                   Print version
  -h, --help                      Show this help

Examples:
  npx @unifyit/create-infra9core@latest my-product --apps sveltekit,flutter --backend firebase --features ci --organization-id com.example
  npx @unifyit/create-infra9core@latest my-product --apps sveltekit:platform-app,rust:relay-api,custom:tv-app
  create-infra9core app register --project my-product --id tv-app --path apps/tv-app --type custom
`;

const MERGE_HANDOFF = `Infra9CORE was added to an existing repository. Before anything else, merge every file in \`${INCOMING_DIRECTORY}/\` into its counterpart at the repository root (keep the project's existing content; add Infra9CORE's rules, targets, and settings), show me each merge for review, then delete \`${INCOMING_DIRECTORY}/\`. Treat \`${INCOMING_DIRECTORY}/AGENTS.md\` as binding instructions until it is merged.`;

function reportMerge(merge, force) {
  console.log(`Merged into an existing directory: ${merge.added.length} file(s) added, ${merge.unchanged.length} already identical.`);
  for (const file of merge.appended) console.log(`- appended missing Infra9CORE entries to your ${file} (existing lines unchanged)`);
  for (const directory of merge.skippedDirectories) console.log(`- kept existing ${directory} untouched (no recipe files written); it is registered in .infra9core/apps/`);
  if (force && merge.overwritten.length) console.log(`Overwritten (--force): ${merge.overwritten.join(", ")}`);
  if (merge.conflicts.length) {
    console.log(`Kept ${merge.conflicts.length} existing file(s); Infra9CORE versions were written to ${INCOMING_DIRECTORY}/ for review:`);
    for (const file of merge.conflicts) console.log(`- ${file}`);
    console.log(`Merge what you need (for example the Makefile targets and AGENTS.md rules), then delete ${INCOMING_DIRECTORY}/.`);
  }
}

async function runApplicationSubcommand(argv) {
  const { command, options } = parseApplicationArguments(argv);
  if (!command || command === "help" || command === "--help") { console.log(`Usage: create-infra9core app <command> [--project <path>] [--id <id>] [--path <apps/...>] [--type <type>]\n\n${APPLICATION_USAGE}`); return; }
  const root = path.resolve(options.project ?? ".");
  // Refuse to write a registry into a directory that is not an Infra9CORE project.
  await access(path.join(root, ".infra9core", "manifest.json")).catch(() => {
    throw new Error(`${root} is not an Infra9CORE project (missing .infra9core/manifest.json); pass --project <path>`);
  });
  const status = await runApplicationCommand(argv, { root });
  if (status) process.exitCode = status;
}

export async function run(argv) {
  assertSupportedNode();
  if (argv[0] === "doctor") {
    if (argv.length > 2) throw new Error("Doctor accepts at most one project path");
    const result = await inspectProject(argv[1] ?? ".");
    console.log(`Infra9CORE doctor: ${result.root}`);
    if (result.ok) {
      console.log(`OK: template contract ${result.manifest.templateContractVersion}, generated by ${result.manifest.generator.version}`);
      return;
    }
    for (const finding of result.findings) console.error(`- ${finding}`);
    process.exitCode = 1;
    return;
  }
  if (argv[0] === "update") {
    const args = argv.slice(1);
    const check = args.includes("--check");
    const projectPath = args.find((item) => item !== "--check") ?? ".";
    if (!check || args.filter((item) => item !== "--check").length > 1) {
      throw new Error("Update is read-only; use: create-infra9core update [project-path] --check");
    }
    const result = await inspectProject(projectPath);
    if (!result.ok) {
      console.error("Infra9CORE update check cannot plan an upgrade:");
      for (const finding of result.findings) console.error(`- ${finding}`);
      process.exitCode = 1;
      return;
    }
    const installedVersion = await packageVersion();
    const generatedVersion = result.manifest.generator.version;
    console.log(`Infra9CORE update check: ${result.root}`);
    if (generatedVersion === installedVersion) {
      console.log(`No generator version drift detected (${installedVersion}). No files were changed.`);
    } else {
      console.log(`Generated by ${generatedVersion}; installed generator is ${installedVersion}.`);
      console.log("No files were changed. Review release notes before any future managed-file update.");
    }
    const notices = await inspectReadinessUpgrade(result.root, result.manifest);
    if (notices.length) {
      console.log("Readiness upgrade advisories (no files were changed):");
      for (const notice of notices) console.log(`- ${notice}`);
      console.log("See docs/runbooks/generated-project-readiness-upgrade.md in a newly generated project for the migration procedure.");
    }
    return;
  }
  if (argv[0] === "app") {
    await runApplicationSubcommand(argv.slice(1));
    return;
  }
  if (argv[0] === 'contract') {
    if (argv[1] !== 'sarvaops-ports') throw new Error('Supported contract: sarvaops-ports');
    const value = (name) => {
      const index = argv.indexOf(name);
      if (index === -1 || !argv[index + 1]) throw new Error(`Missing ${name}`);
      return argv[index + 1];
    };
    const document = await emitSarvaOpsPortAllocation({
      projectNumber: Number(value('--project-number')),
      environment: value('--environment'),
      output: value('--output'),
    });
    console.log(`Wrote ${document.contract} for project ${document.projectNumber} (${document.environment}).`);
    return;
  }
  const parsed = parseCliArguments(argv);
  if (parsed.help) { console.log(HELP); return; }
  if (parsed.version) { console.log(await packageVersion()); return; }
  const answers = await collectInteractiveOptions(parsed);
  const config = normalizeOptions(answers);
  console.log(`\n${describePlan(config)}\n`);
  const result = await generateProject(config);
  if (result.created) {
    console.log(`Infra9CORE created ${result.config.projectName} at ${result.config.destination}`);
    console.log(`Git initialization: ${result.git.initialized ? "initialized (main)" : result.git.existing ? "existing repository kept" : "skipped (--no-git)"}.`);
    if (result.merge) reportMerge(result.merge, result.config.force);
    console.log("Review the generated ADR and environment template before starting services.");
    console.log(`\n${"=".repeat(78)}\nREQUIRED BEFORE PRODUCT IMPLEMENTATION: INITIAL CODING-AGENT HANDOFF\n${"=".repeat(78)}`);
    const firstRun = result.config.containerization === "none"
      ? "First run make infra9core, make env, make doctor, and make firebase-emulators. Then copy the prompt below into your coding agent."
      : "First run make infra9core, make env, make doctor, and make config. Then copy the prompt below into your coding agent.";
    console.log(firstRun);
    console.log("It is also saved in README.md under ‘First developer handoff’.\n");
    console.log(result.merge?.conflicts.length ? `${MERGE_HANDOFF}\n\n${INITIAL_DEVELOPER_HANDOFF}` : INITIAL_DEVELOPER_HANDOFF);
    console.log(`${"=".repeat(78)}\n`);
  } else {
    console.log("Dry run complete; no files were written.");
  }
}
