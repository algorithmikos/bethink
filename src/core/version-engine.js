/**
 * version-engine.js
 *
 * Provides semver calculation utilities. Version bumps are derived
 * from changelog entry types according to the Keep a Changelog / Semver
 * convention. All logic is pure and stateless.
 */

import semver from 'semver';

// ─── Type → Bump Mapping ──────────────────────────────────────────────────────

/**
 * Maps each changelog entry type to a semver release level.
 * The most severe level across all entries determines the auto-bump.
 *
 * @type {Record<string, 'major'|'minor'|'patch'>}
 */
export const TYPE_BUMP_MAP = {
  added:      'minor',
  changed:    'minor',
  deprecated: 'minor',
  removed:    'major',
  fixed:      'patch',
  security:   'patch',
  build:      'patch',
};

// ─── Calculations ─────────────────────────────────────────────────────────────

/**
 * Derives the automatic bump level from a set of changelog entries.
 * Returns 'patch' when no entries are present.
 *
 * @param {object[]} entries
 * @returns {'major'|'minor'|'patch'}
 */
export function deriveBumpLevel(entries) {
  const levels = entries.map((e) => TYPE_BUMP_MAP[e.type] ?? 'patch');
  if (levels.includes('major')) return 'major';
  if (levels.includes('minor')) return 'minor';
  return 'patch';
}

/**
 * Calculates the next semver version string.
 *
 * @param {string}      currentVersion
 * @param {object[]}    entries
 * @param {string|null} preReleaseId    - Pre-release identifier (e.g., 'alpha', 'beta', 'rc') or null.
 * @param {string|null} overrideBump    - Explicit bump level override, bypasses auto-detection.
 * @returns {{ nextVersion: string, baseType: string, preReleaseId: string|null }}
 */
export function calculateNextVersion(currentVersion, entries, preReleaseId = null, overrideBump = null) {
  const autoLevel  = deriveBumpLevel(entries);
  const baseType   = overrideBump ?? autoLevel;
  const parsed     = semver.parse(currentVersion);

  const isPreRelease      = parsed.prerelease.length > 0;
  const currentPreId      = isPreRelease ? String(parsed.prerelease[0]) : null;

  let nextVersion;

  if (!preReleaseId) {
    // Promotion from pre-release to stable, or a standard stable bump.
    nextVersion = isPreRelease
      ? `${parsed.major}.${parsed.minor}.${parsed.patch}`
      : semver.inc(currentVersion, baseType);
  } else if (isPreRelease && currentPreId === preReleaseId) {
    // Increment within the same pre-release channel.
    nextVersion = semver.inc(currentVersion, 'prerelease', preReleaseId);
  } else if (isPreRelease && currentPreId !== preReleaseId) {
    // Transition between pre-release channels (e.g., alpha → beta).
    nextVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}-${preReleaseId}.0`;
  } else {
    // First pre-release from a stable version.
    nextVersion = semver.inc(currentVersion, `pre${baseType}`, preReleaseId);
  }

  return { nextVersion, baseType, preReleaseId };
}
