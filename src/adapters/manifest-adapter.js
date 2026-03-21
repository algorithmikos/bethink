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
 *   - pyproject.toml     (Python / PEP 517-621)
 *   - Cargo.toml         (Rust)
 *   - composer.json      (PHP)
 *   - pom.xml            (Java / Maven)
 *   - build.gradle       (Java / Kotlin / Gradle - Groovy DSL)
 *   - build.gradle.kts   (Kotlin DSL / Gradle)
 *   - Package.swift      (Swift - version via Git tags, write is no-op)
 *   - *.csproj           (C# / .NET - first .csproj found at project root)
 *   - Gemfile            (Ruby - version in VERSION or lib/x/version.rb)
 *   - go.mod             (Go - version via Git tags, write is no-op)
 */

import { readFile, writeFile, access, readdir } from 'fs/promises';
import { join, extname, basename } from 'path';

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function fileExists(filePath) {
  try { await access(filePath); return true; } catch { return false; }
}

function parseTomlVersion(raw) {
  const match = raw.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
  return match ? match[1] : null;
}

function replaceTomlVersion(raw, newVersion) {
  return raw.replace(/(^\s*version\s*=\s*["'])([^"']+)(["'])/m, `$1${newVersion}$3`);
}

function parseXmlVersion(raw) {
  const match = raw.match(/<version>([^<]+)<\/version>/i);
  return match ? match[1].trim() : null;
}

function replaceXmlVersion(raw, newVersion) {
  return raw.replace(/<version>[^<]+<\/version>/i, `<version>${newVersion}</version>`);
}

async function findCsproj(projectDir) {
  try {
    const entries = await readdir(projectDir);
    return entries.find((f) => extname(f) === '.csproj') ?? null;
  } catch { return null; }
}

async function findVersionRb(projectDir) {
  const libDir = join(projectDir, 'lib');
  if (!(await fileExists(libDir))) return null;
  async function search(dir) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return null; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { const found = await search(full); if (found) return found; }
      else if (entry.name === 'version.rb') return full;
    }
    return null;
  }
  return search(libDir);
}

// ─── Strategies ───────────────────────────────────────────────────────────────

const packageJsonStrategy = {
  name: 'package.json', fileName: 'package.json',
  async readVersion(d) { return JSON.parse(await readFile(join(d, 'package.json'), 'utf-8')).version ?? null; },
  async writeVersion(d, v) {
    const p = join(d, 'package.json');
    const j = JSON.parse(await readFile(p, 'utf-8'));
    j.version = v;
    await writeFile(p, JSON.stringify(j, null, 2) + '\n', 'utf-8');
  },
};

const pyprojectStrategy = {
  name: 'pyproject.toml', fileName: 'pyproject.toml',
  async readVersion(d) { return parseTomlVersion(await readFile(join(d, 'pyproject.toml'), 'utf-8')); },
  async writeVersion(d, v) {
    const p = join(d, 'pyproject.toml');
    await writeFile(p, replaceTomlVersion(await readFile(p, 'utf-8'), v), 'utf-8');
  },
};

const cargoTomlStrategy = {
  name: 'Cargo.toml', fileName: 'Cargo.toml',

  async readVersion(d, latestTagFallback) {
    const raw = await readFile(join(d, 'Cargo.toml'), 'utf-8');
    // Prefer the [package] version (single-crate project).
    const pkgVersion = parseCargoSection(raw, 'package');
    if (pkgVersion) return pkgVersion;
    // Fall back to [workspace.package] version (workspace root).
    const wsVersion = parseCargoSection(raw, 'workspace.package');
    if (wsVersion) return wsVersion;
    // Pure virtual workspace with no root version — use the latest Git tag.
    return latestTagFallback ?? '0.0.0';
  },

  async writeVersion(d, v) {
    const p   = join(d, 'Cargo.toml');
    const raw = await readFile(p, 'utf-8');
    const updated = writeCargoVersion(raw, v);
    if (updated !== null) {
      await writeFile(p, updated, 'utf-8');
    }
    // If null is returned, the workspace has no writable version field —
    // versioning is handled exclusively via Git tags.
  },
};

/**
 * Parses the version field within a named TOML section header.
 * Matches the first `version = "..."` line that appears after `[sectionName]`
 * and before the next `[` header.
 *
 * @param {string} raw
 * @param {string} sectionName  - e.g. 'package' or 'workspace.package'
 * @returns {string|null}
 */
function parseCargoSection(raw, sectionName) {
  // Build a regex that finds [sectionName] then captures the first version line.
  const escaped = sectionName.replace('.', '\\.');
  const pattern = new RegExp(
    `\\[${escaped}\\][^\\[]*?^\\s*version\\s*=\\s*["']([^"']+)["']`,
    'ms',
  );
  const match = raw.match(pattern);
  return match ? match[1] : null;
}

/**
 * Replaces the version field in the appropriate section of a Cargo.toml string.
 * Returns the updated string, or null if no writable version field was found.
 *
 * @param {string} raw
 * @param {string} newVersion
 * @returns {string|null}
 */
function writeCargoVersion(raw, newVersion) {
  // Try [package] first, then [workspace.package].
  for (const section of ['package', 'workspace.package']) {
    if (parseCargoSection(raw, section) !== null) {
      const escaped = section.replace('.', '\\.');
      // Replace only the first version line after the matching section header.
      const updated = raw.replace(
        new RegExp(
          `(\\[${escaped}\\][^\\[]*?^\\s*version\\s*=\\s*["'])([^"']+)(["'])`,
          'ms',
        ),
        `$1${newVersion}$3`,
      );
      return updated;
    }
  }
  return null;
}

const composerJsonStrategy = {
  name: 'composer.json', fileName: 'composer.json',
  async readVersion(d) { return JSON.parse(await readFile(join(d, 'composer.json'), 'utf-8')).version ?? null; },
  async writeVersion(d, v) {
    const p = join(d, 'composer.json');
    const j = JSON.parse(await readFile(p, 'utf-8'));
    j.version = v;
    await writeFile(p, JSON.stringify(j, null, 2) + '\n', 'utf-8');
  },
};

const pomXmlStrategy = {
  name: 'pom.xml', fileName: 'pom.xml',
  async readVersion(d) { return parseXmlVersion(await readFile(join(d, 'pom.xml'), 'utf-8')); },
  async writeVersion(d, v) {
    const p = join(d, 'pom.xml');
    await writeFile(p, replaceXmlVersion(await readFile(p, 'utf-8'), v), 'utf-8');
  },
};

const gradleStrategy = {
  name: 'build.gradle', fileName: 'build.gradle',
  fileNames: ['build.gradle.kts', 'build.gradle'],
  async _file(d) { return (await fileExists(join(d, 'build.gradle.kts'))) ? 'build.gradle.kts' : 'build.gradle'; },
  async readVersion(d) {
    const raw   = await readFile(join(d, await this._file(d)), 'utf-8');
    const match = raw.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
    return match ? match[1] : null;
  },
  async writeVersion(d, v) {
    const p   = join(d, await this._file(d));
    const raw = await readFile(p, 'utf-8');
    await writeFile(p, raw.replace(/(^\s*version\s*=\s*["'])([^"']+)(["'])/m, `$1${v}$3`), 'utf-8');
  },
};

const packageSwiftStrategy = {
  name: 'Package.swift', fileName: 'Package.swift',
  async readVersion(_d, fallback) { return fallback ?? '0.0.0'; },
  async writeVersion() { /* version managed via Git tags */ },
};

const csprojStrategy = {
  name: '.csproj', fileName: null,
  async readVersion(d) {
    const f = await findCsproj(d);
    if (!f) return null;
    const match = (await readFile(join(d, f), 'utf-8')).match(/<Version>([^<]+)<\/Version>/i);
    return match ? match[1].trim() : null;
  },
  async writeVersion(d, v) {
    const f = await findCsproj(d);
    if (!f) return;
    const p = join(d, f);
    await writeFile(p, (await readFile(p, 'utf-8')).replace(/<Version>[^<]+<\/Version>/i, `<Version>${v}</Version>`), 'utf-8');
  },
};

const gemfileStrategy = {
  name: 'Gemfile', fileName: 'Gemfile',
  async readVersion(d, fallback) {
    const vf = join(d, 'VERSION');
    if (await fileExists(vf)) { const v = (await readFile(vf, 'utf-8')).trim(); if (v) return v; }
    const rb = await findVersionRb(d);
    if (rb) { const m = (await readFile(rb, 'utf-8')).match(/VERSION\s*=\s*["']([^"']+)["']/); if (m) return m[1]; }
    return fallback ?? '0.0.0';
  },
  async writeVersion(d, v) {
    const vf = join(d, 'VERSION');
    if (await fileExists(vf)) { await writeFile(vf, v + '\n', 'utf-8'); return; }
    const rb = await findVersionRb(d);
    if (rb) {
      await writeFile(rb, (await readFile(rb, 'utf-8')).replace(/(VERSION\s*=\s*["'])([^"']+)(["'])/, `$1${v}$3`), 'utf-8');
    }
  },
};

const goModStrategy = {
  name: 'go.mod', fileName: 'go.mod',
  async readVersion(_d, fallback) { return fallback ?? '0.0.0'; },
  async writeVersion() { /* version managed via Git tags */ },
};

// ─── Detection ────────────────────────────────────────────────────────────────

// ─── Strategy: bethink.version.json (universal fallback) ─────────────────────

/**
 * A bethink-owned version file used when no recognised package-manager manifest
 * is detected. Makes the tool usable for any codebase — C, Bash, docs repos,
 * monorepos without a root manifest, etc.
 *
 * Format: { "version": "0.1.0", "name": "project-name" }
 *
 * The file is created on first use with version "0.1.0" and the directory
 * basename as the project name. It is intentionally excluded from the STRATEGIES
 * probe list so it never shadows a real manifest.
 */
export const BETHINK_VERSION_FILE = 'bethink.version.json';

const bethinkVersionStrategy = {
  name: BETHINK_VERSION_FILE,
  fileName: BETHINK_VERSION_FILE,

  async readVersion(projectDir) {
    const raw = await readFile(join(projectDir, BETHINK_VERSION_FILE), 'utf-8');
    return JSON.parse(raw).version ?? '0.1.0';
  },

  async writeVersion(projectDir, newVersion) {
    const filePath = join(projectDir, BETHINK_VERSION_FILE);
    let data = { name: basename(projectDir), version: newVersion };
    try {
      const existing = JSON.parse(await readFile(filePath, 'utf-8'));
      data = { ...existing, version: newVersion };
    } catch { /* file does not yet exist — use defaults */ }
    await writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  },
};

const STRATEGIES = [
  packageJsonStrategy,
  pyprojectStrategy,
  cargoTomlStrategy,
  composerJsonStrategy,
  pomXmlStrategy,
  gradleStrategy,
  packageSwiftStrategy,
  csprojStrategy,
  gemfileStrategy,
  goModStrategy,
];

/**
 * Returns true if the given filename exists within the project directory.
 * Exported so callers can check for a file's existence before writing it.
 *
 * @param {string} projectDir
 * @param {string} fileName
 * @returns {Promise<boolean>}
 */
export async function fileExistsAt(projectDir, fileName) {
  return fileExists(join(projectDir, fileName));
}

/**
 * Probes the project directory for a supported manifest file.
 * Returns the matching strategy object, or null when none is found.
 *
 * @param {string} projectDir
 * @returns {Promise<object|null>}
 */
export async function detectManifest(projectDir) {
  for (const strategy of STRATEGIES) {
    if (strategy === gradleStrategy) {
      for (const name of strategy.fileNames) {
        if (await fileExists(join(projectDir, name))) return strategy;
      }
      continue;
    }
    if (strategy === csprojStrategy) {
      if (await findCsproj(projectDir)) return strategy;
      continue;
    }
    if (await fileExists(join(projectDir, strategy.fileName))) return strategy;
  }
  return null;
}

/**
 * Reads the current version from the detected manifest.
 *
 * @param {string}      projectDir
 * @param {string|null} latestTag
 * @returns {Promise<{ version: string, strategy: object }|null>}
 */
export async function readManifestVersion(projectDir, latestTag = null) {
  // detectManifest never returns bethinkVersionStrategy — it is the explicit fallback.
  const strategy = (await detectManifest(projectDir)) ?? bethinkVersionStrategy;
  const version  = await strategy.readVersion(projectDir, latestTag?.replace(/^v/, '') ?? null);
  return { version, strategy };
}

/**
 * Writes a new version to the manifest identified in the project directory.
 *
 * @param {string} projectDir
 * @param {string} newVersion
 * @returns {Promise<object|null>}
 */
export async function writeManifestVersion(projectDir, newVersion) {
  const strategy = (await detectManifest(projectDir)) ?? bethinkVersionStrategy;
  await strategy.writeVersion(projectDir, newVersion);
  return strategy;
}
