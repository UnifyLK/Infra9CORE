import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import path from "node:path";
import { APP_DEFAULT_NAMES, APP_TYPES, BACKENDS, CONTAINERIZATIONS, DEFAULTS, FEATURES, FLUTTER_PLATFORMS, PACKAGE_MANAGERS } from "./constants.js";
import { parseApplicationSelections } from "./application-selection.js";
import { isNonEmptyDirectory } from "./files.js";

function list(value) {
  return value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
}

async function ask(rl, message, fallback) {
  const answer = (await rl.question(`${message} (${fallback}): `)).trim();
  return answer || fallback;
}

// Re-asks until the answer is valid, so one typo never discards earlier answers.
async function askValid(rl, message, fallback, validate) {
  for (;;) {
    const answer = await ask(rl, message, fallback);
    try {
      return validate(answer);
    } catch (error) {
      console.error(`  ${error.message}`);
    }
  }
}

function oneOf(allowed, label) {
  return (value) => {
    if (!allowed.includes(value)) throw new Error(`Unknown ${label}: ${value}. Choose one of: ${allowed.join(", ")}`);
    return value;
  };
}

function selections(value) {
  return value.trim().toLowerCase() === "none" ? [] : list(value);
}

export async function collectInteractiveOptions(initial) {
  if (initial.yes) return initial;
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("Interactive input is unavailable; pass --yes or all required options");
  }

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const destination = initial.destination ?? await ask(rl, "Destination directory ('.' for the current directory)", "my-product");
    let existing = initial.existing;
    if (!existing && !initial.force && await isNonEmptyDirectory(path.resolve(destination))) {
      const answer = await ask(rl, `${path.resolve(destination)} is not empty. Add Infra9CORE without overwriting existing files? [y/N]`, "N");
      if (!/^y(es)?$/i.test(answer)) throw new Error("Cancelled; no files were written");
      existing = true;
    }
    const projectName = initial.projectName ?? await ask(rl, "Project name", path.basename(path.resolve(destination)));
    let apps = initial.apps ?? await askValid(rl, `Applications [${APP_TYPES.join(", ")}, none] (type or type:name)`, DEFAULTS.apps.join(","), (value) => {
      const chosen = selections(value);
      parseApplicationSelections(chosen);
      return chosen;
    });
    if (!initial.apps) {
      // Ask for a name for every selection that did not already give one.
      const named = [];
      for (const selection of apps) {
        if (selection.includes(":")) { named.push(selection); continue; }
        named.push(await askValid(rl, `Name for the ${selection} application (directory apps/<name>)`, APP_DEFAULT_NAMES[selection], (name) => {
          const candidate = `${selection}:${name.trim()}`;
          parseApplicationSelections([...named, candidate]);
          return candidate;
        }));
      }
      apps = named;
    }
    const types = apps.map((selection) => selection.split(":")[0]);
    const features = initial.features ?? await askValid(rl, `Optional overlays [${FEATURES.join(", ")}, none]`, DEFAULTS.features.join(","), (value) => {
      const chosen = selections(value);
      for (const feature of chosen) oneOf(FEATURES, "overlay")(feature);
      return chosen;
    });
    const backend = initial.backend ?? await askValid(rl, `Backend [${BACKENDS.join(", ")}]`, DEFAULTS.backend, oneOf(BACKENDS, "backend"));
    // Supabase is self-hosted with Docker Compose in this release; only
    // Firebase offers a choice.
    const containerization = initial.containerization ?? (backend === "firebase"
      ? await askValid(rl, `Containerization [${CONTAINERIZATIONS.join(", ")}]`, "none", oneOf(CONTAINERIZATIONS, "containerization"))
      : "docker-compose");
    const packageManager = initial.packageManager ?? await askValid(rl, `Package manager [${PACKAGE_MANAGERS.join(", ")}]`, DEFAULTS.packageManager, oneOf(PACKAGE_MANAGERS, "package manager"));
    const organizationId = initial.organizationId ?? (
      types.includes("flutter") || types.includes("tauri")
        ? await askValid(rl, "Reverse-domain organization ID", "com.example", (value) => {
          if (!/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*)+$/.test(value)) throw new Error(`Invalid reverse-domain organization ID: ${value} (example: com.example)`);
          return value;
        })
        : "com.example"
    );
    const flutterPlatforms = initial.flutterPlatforms ?? (
      types.includes("flutter")
        ? await askValid(rl, "Flutter platforms", FLUTTER_PLATFORMS.join(","), (value) => {
          const chosen = list(value);
          for (const platform of chosen) oneOf(FLUTTER_PLATFORMS, "Flutter platform")(platform);
          return chosen;
        })
        : undefined
    );
    const installAnswer = initial.install || (await ask(rl, "Install JavaScript dependencies? [y/N]", "N"));
    return {
      ...initial,
      destination,
      existing,
      projectName,
      apps,
      features,
      backend,
      containerization,
      packageManager,
      organizationId,
      flutterPlatforms,
      install: initial.install || /^y(es)?$/i.test(installAnswer),
    };
  } finally {
    rl.close();
  }
}
