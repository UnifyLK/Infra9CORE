import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Generated lifecycle scripts must run on Ubuntu, WSL2, and macOS. macOS ships
// Bash 3.2 at /bin/bash and BSD userland tools, so GNU-only flags and Bash 4+
// features are rejected here. Container-only scripts are excluded.
const templates = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../templates/project");
const containerOnly = new Set(["kong-entrypoint.sh"]);

const forbidden = [
  [/\bdeclare\s+-[a-zA-Z]*A/, "associative arrays need Bash 4"],
  [/\blocal\s+-n\b|\bdeclare\s+-n\b/, "namerefs need Bash 4.3"],
  [/\b(mapfile|readarray)\b/, "mapfile/readarray need Bash 4"],
  [/\$\{[A-Za-z_][A-Za-z0-9_]*(,,|\^\^)/, "case modification needs Bash 4"],
  [/\[\[\s+-v\s/, "[[ -v ]] needs Bash 4.2"],
  [/\bdate\s+(--utc|--date|-d\s)/, "GNU date flags; use date -u"],
  [/\bsed\s+(-[a-zA-Z]*i\b|--in-place)/, "sed -i differs between GNU and BSD"],
  [/(^|[^_-])\bsha256sum\b/, "sha256sum is GNU-only; use the sha256 helper in lib.sh"],
  [/\breadlink\s+-f\b/, "readlink -f is GNU-only"],
  [/\bgrep\s+-[a-zA-Z]*P/, "grep -P is GNU-only"],
  [/\bstat\s+-c\b/, "stat -c is GNU-only"],
  [/-printf\b/, "find -printf is GNU-only"],
  [/\bxargs\s+-r\b/, "xargs -r is GNU-only"],
  [/\bbase64\s+-w\b/, "base64 -w is GNU-only"],
];

async function* walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(target);
    else yield target;
  }
}

test("generated shell scripts and Makefiles avoid GNU-only and Bash 4+ constructs", async () => {
  const violations = [];
  let scanned = 0;
  for await (const file of walk(templates)) {
    const name = path.basename(file);
    if (!(name.endsWith(".sh") || name.startsWith("Makefile")) || containerOnly.has(name)) continue;
    scanned += 1;
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, index) => {
      if (/^\s*#/.test(line)) return;
      for (const [pattern, reason] of forbidden) {
        // lib.sh's sha256 helper is the one sanctioned sha256sum call site.
        if (reason.startsWith("sha256sum") && name === "lib.sh" && /sha256sum "\$@"|command -v sha256sum|"sha256sum or shasum/.test(line)) continue;
        if (pattern.test(line)) violations.push(`${path.relative(templates, file)}:${index + 1}: ${reason}\n    ${line.trim()}`);
      }
    });
  }
  assert.ok(scanned >= 10, `expected to scan the template scripts, scanned ${scanned}`);
  assert.deepEqual(violations, []);
});
