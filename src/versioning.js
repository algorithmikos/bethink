import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import semver from 'semver';

// Semver impact per Keep a Changelog type
const TYPE_BUMP = {
  added:      'minor',
  changed:    'minor',
  deprecated: 'minor',
  removed:    'major',
  fixed:      'patch',
  security:   'patch',
};

export async function readPackageJson(pkgDir) {
  const pkgPath = join(pkgDir, 'package.json');
  try {
    const raw = await readFile(pkgPath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    throw new Error(`Could not read package.json at ${pkgPath}`);
  }
}

export function calculateNextVersion(currentVersion, entries, preRelease = null, overrideBump = null) {
  const bumps   = entries.map((e) => TYPE_BUMP[e.type] ?? 'patch');
  const autoBump = bumps.includes('major') ? 'major' : bumps.includes('minor') ? 'minor' : 'patch';
  const baseType = overrideBump ?? autoBump;

  const parsed             = semver.parse(currentVersion);
  const isAlreadyPreRelease = parsed.prerelease.length > 0;
  const currentPreId        = isAlreadyPreRelease ? String(parsed.prerelease[0]) : null;

  let nextVersion;

  if (!preRelease) {
    nextVersion = isAlreadyPreRelease
      ? `${parsed.major}.${parsed.minor}.${parsed.patch}`
      : semver.inc(currentVersion, baseType);
  } else if (isAlreadyPreRelease && currentPreId === preRelease) {
    nextVersion = semver.inc(currentVersion, 'prerelease', preRelease);
  } else if (isAlreadyPreRelease && currentPreId !== preRelease) {
    nextVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}-${preRelease}.0`;
  } else {
    nextVersion = semver.inc(currentVersion, `pre${baseType}`, preRelease);
  }

  return { nextVersion, baseType, preRelease };
}

export async function writeNewVersion(newVersion, pkgDir) {
  const pkgPath = join(pkgDir, 'package.json');
  const pkg     = await readPackageJson(pkgDir);
  pkg.version   = newVersion;
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
}
