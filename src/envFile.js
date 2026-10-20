import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Reading and writing values in a .env file.
 *
 * A .env is a list of KEY=value lines, and the only tricky part is replacing
 * one without disturbing the rest. A value is replaced in place when its key
 * is already there, and appended otherwise - so running the same write twice
 * doesn't leave two lines behind, which is the failure that makes
 * dotenv read the old value and quietly keep using it.
 */

/** Escapes a key so it can go into a regular expression safely. */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The .env beside the project root, given the path of a file inside src/.
 *
 * @param {string} fromFile a path like .../src/getToken.js
 */
export function envFilePath(fromFile) {
  const here = path.dirname(path.resolve(fromFile));
  return path.join(here, "..", ".env");
}

/**
 * The value of a key, or null if the file or the key isn't there.
 */
export function readEnvValue(file, key) {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  const match = new RegExp(`^${escapeRe(key)}=(.*)$`, "m").exec(text);
  return match ? match[1].trim() : null;
}

/**
 * Sets a key, replacing the existing line or adding a new one.
 *
 * The value is written as it is given - no quoting, no escaping - because
 * that is what dotenv expects, and because a refresh token is base64url and
 * needs no quoting.
 */
export function setEnvValue(file, key, value) {
  const line = `${key}=${value}`;
  let text = existsSync(file) ? readFileSync(file, "utf8") : "";

  const pattern = new RegExp(`^${escapeRe(key)}=.*$`, "m");
  if (pattern.test(text)) {
    text = text.replace(pattern, line);
  } else {
    if (text.length && !text.endsWith("\n")) text += "\n";
    text += `${line}\n`;
  }

  writeFileSync(file, text, "utf8");
  return file;
}

/**
 * Sets several keys in one go, so the file is read and written once.
 */
export function setEnvValues(file, values) {
  let text = existsSync(file) ? readFileSync(file, "utf8") : "";

  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${value}`;
    const pattern = new RegExp(`^${escapeRe(key)}=.*$`, "m");
    if (pattern.test(text)) {
      text = text.replace(pattern, line);
    } else {
      if (text.length && !text.endsWith("\n")) text += "\n";
      text += `${line}\n`;
    }
  }

  writeFileSync(file, text, "utf8");
  return file;
}
