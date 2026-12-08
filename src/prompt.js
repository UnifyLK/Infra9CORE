import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import path from "node:path";
import { APP_DEFAULT_NAMES, APP_TYPES, BACKENDS, CONTAINERIZATIONS, DEFAULTS, FEATURES, PACKAGE_MANAGERS } from "./constants.js";
import { parseApplicationSelections } from "./application-selection.js";
import { isNonEmptyDirectory } from "./files.js";

function list(value) {
  return value.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
}

async function ask(rl, message, fallback) {
  const answer = (await rl.question(`${message} (${fallback}): `)).trim();
  return answer || fallback;
}

export async function collectInteractiveOptions(initial) {
  if (initial.yes) return initial;
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new Error("Interactive input is unavailable; pass --yes or all required options");
  }

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const destination = initial.destination ?? await ask(rl, "Destination directory", "my-product");
    let existing = initial.existing;
    if (!existing && !initial.force && await isNonEmptyDirectory(path.resolve(destination))) {
      const answer = await ask(rl, `${path.resolve(destination)} is not empty. Add Infra9CORE without overwriting existing files? [y/N]`, "N");
      if (!/^y(es)?$/i.test(answer)) throw new Error("Cancelled; no files were written");
      existing = true;
    }
    const projectName = initial.projectName ?? await ask(rl, "Project name", path.basename(path.resolve(destination)));
    let apps = initial.apps ?? list(await ask(
      rl,
      `Applications [${APP_TYPES.join(", ")}] (type or type:name)`,
      DEFAULTS.apps.join(","),
    ));
    if (!initial.apps) {
      // Ask for a name for every selection that did not already give one.
      const named = [];
      for (const selection of apps) {
        const [type, name] = selection.split(":");
        if (name !== undefined) { named.push(selection); continue; }
        parseApplicationSelections([type]);
        const chosen = await ask(rl, `Name for the ${type} application (directory apps/<name>)`, APP_DEFAULT_NAMES[type]);
        named.push(`${type}:${chosen}`);
      }
      parseApplicationSelections(named);
      apps = named;
    }
    const types = apps.map((selection) => selection.split(":")[0]);
    const features = initial.features ?? list(await ask(
      rl,
      `Infrastructure [${FEATURES.join(", ")}]`,
      DEFAULTS.features.join(","),
    ));
    const backend = initial.backend ?? await ask(rl, `Backend [${BACKENDS.join(", ")}]`, DEFAULTS.backend);
    const containerization = initial.containerization ?? await ask(rl, `Containerization [${CONTAINERIZATIONS.join(", ")}]`, backend === "firebase" ? "none" : "docker-compose");
    const packageManager = initial.packageManager ?? await ask(
      rl,
      `Package manager [${PACKAGE_MANAGERS.join(", ")}]`,
      DEFAULTS.packageManager,
    );
    const organizationId = initial.organizationId ?? (
      types.includes("flutter") || types.includes("tauri")
        ? await ask(rl, "Reverse-domain organization ID", "com.example")
        : "com.example"
    );
    const flutterPlatforms = initial.flutterPlatforms ?? (
      types.includes("flutter")
        ? list(await ask(rl, "Flutter platforms", "android,ios,web,linux,macos,windows"))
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
