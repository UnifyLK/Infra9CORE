import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { generateProject, INCOMING_DIRECTORY, normalizeOptions } from "../src/generator.js";

async function existingRepository() {
  const parent = await mkdtemp(path.join(os.tmpdir(), "infra9core-existing-"));
  const root = path.join(parent, "oneverse");
  await mkdir(path.join(root, ".git"), { recursive: true });
  await writeFile(path.join(root, "README.md"), "# Mine\n");
  await writeFile(path.join(root, "Makefile"), "mine:\n\t@echo mine\n");
  await writeFile(path.join(root, ".gitignore"), "node_modules/\n.idea/\n");
  await mkdir(path.join(root, "apps", "tv-app"), { recursive: true });
  await writeFile(path.join(root, "apps", "tv-app", ".git"), "gitdir: ../../.git/modules/tv-app\n");
  return { parent, root };
}

test("the current directory can be used as the destination", () => {
  const config = normalizeOptions({ destination: "." }, "/work/oneverse");
  assert.equal(config.projectName, "oneverse");
  assert.equal(config.slug, "oneverse");
  assert.equal(config.destination, "/work/oneverse");
});

test("non-empty destinations require an explicit opt-in", async () => {
  const { parent, root } = await existingRepository();
  try {
    await assert.rejects(generateProject({ destination: root, apps: [], features: [], packageManager: "npm", git: false }), /--existing/);
    assert.deepEqual((await readdir(root)).sort(), [".git", ".gitignore", "Makefile", "README.md", "apps"]);
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test("--existing adds Infra9CORE to a repository root without overwriting anything", async () => {
  const { parent, root } = await existingRepository();
  try {
    const result = await generateProject({ destination: root, existing: true, apps: ["custom:tv-app", "sveltekit:platform-app"], features: [], packageManager: "npm", git: true });
    assert.equal(await readFile(path.join(root, "README.md"), "utf8"), "# Mine\n");
    assert.equal(await readFile(path.join(root, "Makefile"), "utf8"), "mine:\n\t@echo mine\n");
    assert.match(await readFile(path.join(root, INCOMING_DIRECTORY, "Makefile"), "utf8"), /^app-register:/m);
    assert.deepEqual(result.merge.conflicts.sort(), ["Makefile", "README.md"]);
    // Secret-protecting ignore entries are appended, never set aside.
    const gitignore = await readFile(path.join(root, ".gitignore"), "utf8");
    assert.match(gitignore, /^node_modules\/\n\.idea\/\n/);
    assert.match(gitignore, /# Added by Infra9CORE\n[\s\S]*^\.env$/m);
    assert.equal(gitignore.match(/^node_modules\/$/gm).length, 1);
    assert.deepEqual(result.merge.appended, [".gitignore"]);
    const { inspectProject } = await import("../src/project-doctor.js");
    assert.ok((await inspectProject(root)).findings.some((finding) => finding.includes("unmerged Infra9CORE files")));
    // The pre-existing application directory (a submodule here) is never written into.
    assert.deepEqual(await readdir(path.join(root, "apps", "tv-app")), [".git"]);
    assert.deepEqual(result.merge.skippedDirectories, ["apps/tv-app"]);
    assert.ok((await readdir(path.join(root, "apps", "platform-app"))).includes("package.json"));
    assert.match(await readFile(path.join(root, ".infra9core/apps/tv-app.json"), "utf8"), /"path": "apps\/tv-app"/);
    assert.ok((await readFile(path.join(root, "AGENTS.md"), "utf8")).length > 0);
    assert.deepEqual(result.git, { requested: true, initialized: false, existing: true });
    await assert.rejects(generateProject({ destination: root, existing: true, apps: [], features: [], packageManager: "npm", git: false }), /already an Infra9CORE project/);
  } finally { await rm(parent, { recursive: true, force: true }); }
});
