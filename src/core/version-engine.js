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
  const autoLevel = deriveBumpLevel(entries);
  const baseType  = overrideBump ?? autoLevel;

  // semver.parse returns null for invalid or non-semver version strings.
  // Strip a leading 'v' (common in manifest files and Git tags) before parsing.
  // If the string is still unparseable, fall back to treating it as '0.0.0'
  // so the tool never crashes — the user will see a bump from 0.0.0 instead.
  const cleaned = typeof currentVersion === 'string'
    ? currentVersion.replace(/^v/, '')
    : '0.0.0';
  const parsed  = semver.parse(cleaned) ?? semver.parse('0.0.0');

  const isPreRelease = parsed.prerelease.length > 0;
  const currentPreId = isPreRelease ? String(parsed.prerelease[0]) : null;

  let nextVersion;

  // All semver.inc calls use `cleaned` (the v-stripped, validated string) so
  // that a manifest version like 'v1.2.3' never produces null from semver.inc.
  if (!preReleaseId) {
    // Promotion from pre-release to stable, or a standard stable bump.
    nextVersion = isPreRelease
      ? `${parsed.major}.${parsed.minor}.${parsed.patch}`
      : semver.inc(cleaned, baseType);
  } else if (isPreRelease && currentPreId === preReleaseId) {
    // Increment within the same pre-release channel.
    nextVersion = semver.inc(cleaned, 'prerelease', preReleaseId);
  } else if (isPreRelease && currentPreId !== preReleaseId) {
    // Transition between pre-release channels (e.g., alpha → beta).
    nextVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}-${preReleaseId}.0`;
  } else {
    // First pre-release from a stable version.
    nextVersion = semver.inc(cleaned, `pre${baseType}`, preReleaseId);
  }

  return { nextVersion, baseType, preReleaseId };
}
