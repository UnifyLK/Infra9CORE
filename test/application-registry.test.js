import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseCliArguments } from "../src/arguments.js";
import { generateProject } from "../src/generator.js";
import { inspectProject } from "../src/project-doctor.js";

const execute = promisify(execFile);
const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/create-infra9core.js");
const nodeFindings = (result) => result.findings.filter((finding) => !finding.startsWith("generated project requires Node.js 24.x"));

async function withProject(options, run) {
  const parent = await mkdtemp(path.join(os.tmpdir(), "infra9core-registry-"));
  const destination = path.join(parent, "project");
  try {
    await generateProject({ destination, projectName: "Registry Project", features: [], packageManager: "npm", git: false, ...options });
    await run(destination);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

const tool = (destination, ...args) => execute(process.execPath, ["tools/infra9core-app.mjs", ...args], { cwd: destination });

test("applications can be named at generation time and a recipe can repeat", async () => {
  await withProject({ apps: ["sveltekit:platform-app", "rust:relay-api", "custom:tv-app", "custom:relay-app"] }, async (destination) => {
    assert.deepEqual((await readdir(path.join(destination, "apps"))).filter((entry) => entry !== ".gitkeep").sort(), ["platform-app", "relay-api", "relay-app", "tv-app"]);
    assert.deepEqual((await readdir(path.join(destination, ".infra9core/apps"))).sort(), ["platform-app.json", "relay-api.json", "relay-app.json", "tv-app.json"]);
    const manifest = JSON.parse(await readFile(path.join(destination, ".infra9core/manifest.json"), "utf8"));
    assert.deepEqual(manifest.project.apps, ["sveltekit", "rust", "custom"]);
    assert.equal("appDirectories" in manifest.project, false, "application identity belongs only in .infra9core/apps");
    const compose = await readFile(path.join(destination, "infra/docker/docker-compose.apps.yml"), "utf8");
    assert.match(compose, /^ {2}platform-app:$/m);
    assert.match(compose, /dockerfile: apps\/platform-app\/Dockerfile/);
    assert.match(compose, /^ {2}relay-api:$/m);
    assert.match(compose, /image: registry-project-platform-app:local/, "local images are namespaced by project");
    const kong = await readFile(path.join(destination, "infra/supabase/volumes/api/kong.yml"), "utf8");
    assert.match(kong, /paths: \[\/graphql\/v1\]/);
    assert.match(kong, /Content-Profile:graphql_public/);
    assert.match(await readFile(path.join(destination, "apps/platform-app/package.json"), "utf8"), /"@workspace\/platform-app"/);
    assert.match(await readFile(path.join(destination, "apps/relay-api/Cargo.toml"), "utf8"), /name = "registry-project-relay-api"/);
    assert.match(await readFile(path.join(destination, "apps/relay-api/Dockerfile"), "utf8"), /release\/registry-project-relay-api /);
    assert.deepEqual(nodeFindings(await inspectProject(destination)), []);
  });
});

test("default application names are unchanged", async () => {
  await withProject({ apps: ["sveltekit", "rust", "go", "python", "tauri"] }, async (destination) => {
    assert.match(await readFile(path.join(destination, "apps/web/package.json"), "utf8"), /"@workspace\/web"/);
    assert.match(await readFile(path.join(destination, "apps/api-rust/Cargo.toml"), "utf8"), /name = "registry-project-api-rust"/);
    assert.match(await readFile(path.join(destination, "apps/api-go/go.mod"), "utf8"), /registry-project-api-go/);
    assert.match(await readFile(path.join(destination, "apps/api-python/pyproject.toml"), "utf8"), /registry-project-api-python/);
    assert.match(await readFile(path.join(destination, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"), /com\.example\.registryprojectdesktop/);
  });
});

test("application selections are validated", () => {
  assert.deepEqual(parseCliArguments(["x", "--apps", "sveltekit:platform-app,custom"]).apps, ["sveltekit:platform-app", "custom"]);
  assert.throws(() => parseCliArguments(["x", "--apps", "custom:tv-app,custom:tv-app"]), /used more than once/);
  assert.throws(() => parseCliArguments(["x", "--apps", "custom,custom"]), /give each custom selection its own name/);
  assert.throws(() => parseCliArguments(["x", "--apps", "sveltekit:../web"]), /Invalid application name/);
  assert.throws(() => parseCliArguments(["x", "--apps", "rails:api"]), /Unknown application type/);
});

test("every backend profile generates the registry tool and Make targets", async () => {
  for (const options of [{ backend: "supabase" }, { backend: "firebase" }, { backend: "firebase", containerization: "docker-compose" }]) {
    await withProject({ apps: [], ...options }, async (destination) => {
      const makefile = await readFile(path.join(destination, "Makefile"), "utf8");
      for (const target of ["app-list", "app-validate", "app-register", "app-create", "app-unregister"]) {
        assert.match(makefile, new RegExp(`^${target}:`, "m"), `${options.backend}/${options.containerization}: ${target}`);
      }
      assert.doesNotMatch(makefile, /\bPATH="\$\(PATH\)"/, "PATH must never be used as a Make variable");
      await tool(destination, "validate");
    });
  }
});

test("register records an existing directory and unregister never deletes it", async () => {
  await withProject({ apps: [] }, async (destination) => {
    await mkdir(path.join(destination, "apps/clients/tv-app"), { recursive: true });
    await writeFile(path.join(destination, "apps/clients/tv-app/.git"), "gitdir: ../../../.git/modules/tv-app\n");
    await tool(destination, "register", "APP=tv-app", "APP_PATH=apps/clients/tv-app", "TYPE=custom", "CAPABILITIES=offline,kiosk");
    const registration = JSON.parse(await readFile(path.join(destination, ".infra9core/apps/tv-app.json"), "utf8"));
    assert.deepEqual(registration, { schemaVersion: 1, id: "tv-app", path: "apps/clients/tv-app", type: "custom", capabilities: ["offline", "kiosk"], dependencies: [] });
    const composeBefore = await readFile(path.join(destination, "infra/docker/docker-compose.apps.yml"), "utf8");
    const manifestBefore = await readFile(path.join(destination, ".infra9core/manifest.json"), "utf8");

    await tool(destination, "unregister", "APP=tv-app");
    await assert.rejects(readFile(path.join(destination, ".infra9core/apps/tv-app.json")), { code: "ENOENT" });
    assert.match(await readFile(path.join(destination, "apps/clients/tv-app/.git"), "utf8"), /gitdir/);
    assert.equal(await readFile(path.join(destination, "infra/docker/docker-compose.apps.yml"), "utf8"), composeBefore);
    assert.equal(await readFile(path.join(destination, ".infra9core/manifest.json"), "utf8"), manifestBefore);
    await assert.rejects(tool(destination, "unregister", "APP=tv-app"), /not registered/);
  });
});

test("register and create refuse unsafe or conflicting requests", async () => {
  await withProject({ apps: ["custom:relay-app"] }, async (destination) => {
    await assert.rejects(tool(destination, "register", "APP=ghost-app"), /does not exist/);
    await assert.rejects(tool(destination, "register", "APP=escape-app", "APP_PATH=apps/../etc"), /without traversal/);
    await assert.rejects(tool(destination, "register", "APP=Bad_Name"), /kebab-case/);
    await assert.rejects(tool(destination, "register", "APP=relay-two", "APP_PATH=apps/relay-app"), /overlaps registered application relay-app/);
    await mkdir(path.join(destination, "apps/relay-app/inner"), { recursive: true });
    await assert.rejects(tool(destination, "register", "APP=inner-app", "APP_PATH=apps/relay-app/inner"), /overlaps/);
    await assert.rejects(tool(destination, "register", "APP=relay-upper", "APP_PATH=apps/Relay-App"), /overlaps/, "case-insensitive filesystems treat these as one directory");
    await assert.rejects(tool(destination, "create", "APP=relay-app"), /already registered/);
    await mkdir(path.join(destination, "apps/existing-dir"));
    await assert.rejects(tool(destination, "create", "APP=existing-dir"), /already exists/);
    await tool(destination, "create", "APP=admin-console", "GROUP=internal", "TYPE=sveltekit");
    assert.match(await readFile(path.join(destination, "apps/internal/admin-console/README.md"), "utf8"), /admin-console/);
    await tool(destination, "validate");
  });
});

test("the registry flags renamed files and missing paths", async () => {
  await withProject({ apps: ["custom:tv-app"] }, async (destination) => {
    await writeFile(path.join(destination, ".infra9core/apps/other-name.json"), JSON.stringify({ schemaVersion: 1, id: "second-app", path: "apps/second-app", type: "custom", capabilities: [], dependencies: [] }));
    const findings = nodeFindings(await inspectProject(destination));
    assert.ok(findings.some((finding) => finding.includes("file name must be second-app.json")));
    assert.ok(findings.some((finding) => finding.includes("registered application path is missing")));
    await assert.rejects(tool(destination, "validate"), /file name must be/);
  });
});

test("removing a generated application is not doctor drift", async () => {
  await withProject({ apps: ["sveltekit", "go"] }, async (destination) => {
    await tool(destination, "unregister", "APP=web");
    await rm(path.join(destination, "apps/web"), { recursive: true });
    assert.deepEqual(nodeFindings(await inspectProject(destination)), []);
  });
});

test("package CLI manages the registry of an existing project", async () => {
  await withProject({ apps: [] }, async (destination) => {
    await mkdir(path.join(destination, "apps/platform-app"));
    await execute(process.execPath, [cli, "app", "register", "--project", destination, "--id", "platform-app", "--path", "apps/platform-app", "--type", "custom"]);
    const { stdout } = await execute(process.execPath, [cli, "app", "list", "--project", destination]);
    assert.match(stdout, /platform-app\tcustom\tapps\/platform-app/);
    await execute(process.execPath, [cli, "app", "unregister", "--project", destination, "--id=platform-app"]);
    assert.ok((await readdir(path.join(destination, "apps"))).includes("platform-app"));
    await assert.rejects(execute(process.execPath, [cli, "app", "list", "--project", path.dirname(destination)]), /not an Infra9CORE project/);
  });
});
