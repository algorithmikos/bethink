/**
 * manifest-adapter.js
 *
 * Implements the Strategy Pattern for reading and writing project version metadata.
 * Each supported manifest format is encapsulated in its own strategy object.
 * The `detectManifest` function probes the project directory and returns the
 * appropriate strategy instance.
 *
 * Supported manifests:
 *   - package.json       (Node.js)
 *   - pyproject.toml     (Python / PEP 517–621)
 *   - composer.json      (PHP)
 *   - go.mod             (Go — version derived from Git tags when absent)
 */

import { readFile, writeFile, access } from 'fs/promises';
import { join } from 'path';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Returns true if the file at the given path exists and is readable.
 *
 * @param {string} filePath
 * @returns {Promise<boolean>}
 */
async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a TOML scalar version field from a raw string.
 * Extracts values of the form: version = "x.y.z"
 *
 * @param {string} raw
 * @returns {string|null}
 */
function parseTomlVersion(raw) {
  const match = raw.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
  return match ? match[1] : null;
}

/**
 * Replaces a TOML scalar version field in a raw string.
 *
 * @param {string} raw
 * @param {string} newVersion
 * @returns {string}
 */
function replaceTomlVersion(raw, newVersion) {
  return raw.replace(
    /(^\s*version\s*=\s*["'])([^"']+)(["'])/m,
    `$1${newVersion}$3`,
  );
}

// ─── Strategy: package.json ───────────────────────────────────────────────────

const packageJsonStrategy = {
  name: 'package.json',
  fileName: 'package.json',

  async readVersion(projectDir) {
    const raw = await readFile(join(projectDir, 'package.json'), 'utf-8');
    return JSON.parse(raw).version ?? null;
  },

  async writeVersion(projectDir, newVersion) {
    const filePath = join(projectDir, 'package.json');
    const parsed   = JSON.parse(await readFile(filePath, 'utf-8'));
    parsed.version = newVersion;
    await writeFile(filePath, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
  },
};

// ─── Strategy: pyproject.toml ────────────────────────────────────────────────

const pyprojectStrategy = {
  name: 'pyproject.toml',
  fileName: 'pyproject.toml',

  async readVersion(projectDir) {
    const raw = await readFile(join(projectDir, 'pyproject.toml'), 'utf-8');
    return parseTomlVersion(raw);
  },

  async writeVersion(projectDir, newVersion) {
    const filePath = join(projectDir, 'pyproject.toml');
    const raw      = await readFile(filePath, 'utf-8');
    await writeFile(filePath, replaceTomlVersion(raw, newVersion), 'utf-8');
  },
};

// ─── Strategy: composer.json ─────────────────────────────────────────────────

const composerJsonStrategy = {
  name: 'composer.json',
  fileName: 'composer.json',

  async readVersion(projectDir) {
    const raw = await readFile(join(projectDir, 'composer.json'), 'utf-8');
    return JSON.parse(raw).version ?? null;
  },

  async writeVersion(projectDir, newVersion) {
    const filePath = join(projectDir, 'composer.json');
    const parsed   = JSON.parse(await readFile(filePath, 'utf-8'));
    parsed.version = newVersion;
    await writeFile(filePath, JSON.stringify(parsed, null, 2) + '\n', 'utf-8');
  },
};

// ─── Strategy: go.mod ────────────────────────────────────────────────────────

/**
 * The go.mod strategy reads the module path from go.mod but does not write
 * a version field (Go projects version via Git tags exclusively).
 * Version reads are delegated to the latest Git tag.
 */
const goModStrategy = {
  name: 'go.mod',
  fileName: 'go.mod',

  async readVersion(_projectDir, latestTagFallback) {
    // Version is not stored in go.mod; the caller supplies the tag-derived value.
    return latestTagFallback ?? '0.0.0';
  },

  async writeVersion(_projectDir, _newVersion) {
    // Version writes are intentionally no-ops for Go projects.
    // The tag created by the Tag action serves as the canonical version.
  },
};

// ─── Detection ────────────────────────────────────────────────────────────────

/**
 * Ordered list of strategies checked during manifest detection.
 * The first matching file wins.
 *
 * @type {object[]}
 */
const STRATEGIES = [
  packageJsonStrategy,
  pyprojectStrategy,
  composerJsonStrategy,
  goModStrategy,
];

/**
 * Probes the project directory for a supported manifest file and returns
 * the corresponding strategy object.
 * Returns null when no supported manifest is found.
 *
 * @param {string} projectDir
 * @returns {Promise<object|null>}
 */
export async function detectManifest(projectDir) {
  for (const strategy of STRATEGIES) {
    if (await fileExists(join(projectDir, strategy.fileName))) {
      return strategy;
    }
  }
  return null;
}

/**
 * Reads the current version from the detected manifest.
 * The `latestTag` parameter is forwarded to strategies that derive versions
 * from Git tags (e.g., go.mod).
 *
 * @param {string} projectDir
 * @param {string|null} latestTag
 * @returns {Promise<{ version: string, strategy: object }|null>}
 */
export async function readManifestVersion(projectDir, latestTag = null) {
  const strategy = await detectManifest(projectDir);
  if (!strategy) return null;
  const version = await strategy.readVersion(projectDir, latestTag?.replace(/^v/, '') ?? null);
  return { version, strategy };
}

/**
 * Writes a new version to the manifest identified in the project directory.
 *
 * @param {string} projectDir
 * @param {string} newVersion
 * @returns {Promise<object|null>} The strategy used, or null if no manifest was found.
 */
export async function writeManifestVersion(projectDir, newVersion) {
  const strategy = await detectManifest(projectDir);
  if (!strategy) return null;
  await strategy.writeVersion(projectDir, newVersion);
  return strategy;
}
