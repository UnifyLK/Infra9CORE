import { APP_DEFAULT_NAMES, APP_TYPES } from "./constants.js";
import { ID_PATTERN } from "./application-registry.js";

// Parses `type` or `type:name` selections, for example
// `sveltekit:platform-app,rust:relay-api,custom:tv-app`. The name becomes the
// application id and its directory `apps/<name>`. A recipe may be selected
// more than once when each selection has a distinct name.
export function parseApplicationSelections(values) {
  const applications = values.map((value) => {
    const [rawType, rawName, ...extra] = String(value).split(":");
    const type = rawType.trim().toLowerCase();
    if (!APP_TYPES.includes(type)) throw new Error(`Unknown application type: ${type}. Allowed: ${APP_TYPES.join(", ")}`);
    if (extra.length) throw new Error(`Invalid application selection: ${value}. Use type or type:name`);
    const name = rawName === undefined ? APP_DEFAULT_NAMES[type] : rawName.trim();
    if (!ID_PATTERN.test(name)) {
      throw new Error(`Invalid application name for ${type}: "${name}". Use lowercase kebab-case, 3-63 characters, starting with a letter`);
    }
    return { type, name };
  });
  const seen = new Set();
  for (const { type, name } of applications) {
    if (seen.has(name)) {
      throw new Error(`Application name "${name}" is used more than once${applications.filter((app) => app.name === name).every((app) => app.type === type) ? `; give each ${type} selection its own name, for example ${type}:${name}-admin` : ""}`);
    }
    seen.add(name);
  }
  return applications;
}

export function formatApplicationSelections(applications) {
  return applications.map(({ type, name }) => (name === APP_DEFAULT_NAMES[type] ? type : `${type}:${name}`));
}
