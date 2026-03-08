import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import semver from 'semver';

const PKG_PATH = join(process.cwd(), 'package.json');

// Semver impact per Keep a Changelog type
const TYPE_BUMP = {
  added:      'minor',
  changed:    'minor',
  deprecated: 'minor',
  removed:    'major',  // breaking — always major
  fixed:      'patch',
  security:   'patch',
};

export async function readPackageJson() {
  try {
    const raw = await readFile(PKG_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch {
    throw new Error(`Could not read package.json at ${PKG_PATH}\nMake sure you run bethink from your project root.`);
  }
}

export function calculateNextVersion(currentVersion, entries, preRelease = null, overrideBump = null) {
  // Highest-priority bump wins: major > minor > patch
  const bumps = entries.map((e) => TYPE_BUMP[e.type] ?? 'patch');
  const autoBump = bumps.includes('major') ? 'major'
    : bumps.includes('minor') ? 'minor'
    : 'patch';

  const baseType = overrideBump ?? autoBump;

  const parsed = semver.parse(currentVersion);
  const isAlreadyPreRelease = parsed.prerelease.length > 0;
  const currentPreId = isAlreadyPreRelease ? String(parsed.prerelease[0]) : null;

  let nextVersion;

  if (!preRelease) {
    if (isAlreadyPreRelease) {
      nextVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
    } else {
      nextVersion = semver.inc(currentVersion, baseType);
    }
  } else if (isAlreadyPreRelease && currentPreId === preRelease) {
    nextVersion = semver.inc(currentVersion, 'prerelease', preRelease);
  } else if (isAlreadyPreRelease && currentPreId !== preRelease) {
    nextVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}-${preRelease}.0`;
  } else {
    nextVersion = semver.inc(currentVersion, `pre${baseType}`, preRelease);
  }

  return { nextVersion, baseType, preRelease };
}

export async function writeNewVersion(newVersion) {
  const pkg = await readPackageJson();
  pkg.version = newVersion;
  await writeFile(PKG_PATH, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
}
