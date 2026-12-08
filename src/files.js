import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export async function pathExists(target) {
  try { await stat(target); return true; } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function assertDestination(target, force) {
  if (!(await pathExists(target))) return;
  const entries = await readdir(target);
  if (entries.length && !force) {
    throw new Error(`Destination is not empty: ${target}. Use --force only after reviewing it.`);
  }
}

export async function copyPath(source, destination) {
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { recursive: true, preserveTimestamps: true });
}

export async function writeText(target, content, mode) {
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content.endsWith("\n") ? content : `${content}\n`, { mode });
}

export async function replaceInFile(target, replacements) {
  let content = await readFile(target, "utf8");
  for (const [from, to] of replacements) content = content.replaceAll(from, to);
  await writeFile(target, content);
}

export async function isNonEmptyDirectory(target) {
  if (!(await pathExists(target))) return false;
  return (await readdir(target)).length > 0;
}

async function* walkFiles(root, relative = "") {
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const child = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) yield* walkFiles(root, child);
    else yield child;
  }
}

// Merges a freshly generated project into an existing directory.
// - New files are copied.
// - Identical files are left alone.
// - A different existing file is kept; the generated version is written to
//   `incomingDirectory/<path>` for review, unless `overwrite` is set.
// - Paths under `protectedDirectories` (existing application directories,
//   which may be Git submodules) are never written into.
export async function mergeDirectory(source, destination, { overwrite = false, protectedDirectories = [], incomingDirectory }) {
  const result = { added: [], unchanged: [], conflicts: [], overwritten: [], skippedDirectories: [...protectedDirectories] };
  const isProtected = (file) => protectedDirectories.some((directory) => file === directory || file.startsWith(`${directory}/`));
  for await (const file of walkFiles(source)) {
    if (isProtected(file)) continue;
    const from = path.join(source, file);
    const to = path.join(destination, file);
    if (!(await pathExists(to))) {
      await copyPath(from, to);
      result.added.push(file);
      continue;
    }
    const [generated, current] = await Promise.all([readFile(from), readFile(to).catch(() => null)]);
    if (current && generated.equals(current)) { result.unchanged.push(file); continue; }
    if (overwrite) {
      await copyPath(from, to);
      result.overwritten.push(file);
    } else {
      await copyPath(from, path.join(destination, incomingDirectory, file));
      result.conflicts.push(file);
    }
  }
  return result;
}
