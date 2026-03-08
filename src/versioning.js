import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import semver from 'semver';

const PKG_PATH = join(process.cwd(), 'package.json');

export async function readPackageJson() {
  try {
    const raw = await readFile(PKG_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch {
    throw new Error(`Could not read package.json at ${PKG_PATH}\nMake sure you run bethink from your project root.`);
  }
}

export function calculateNextVersion(currentVersion, entries, preRelease = null) {
  const hasMajor = entries.some((e) => e.type === 'major');
  const hasFeature = entries.some((e) => e.type === 'feature');
  const baseType = hasMajor ? 'major' : hasFeature ? 'minor' : 'patch';

  const parsed = semver.parse(currentVersion);
  const isAlreadyPreRelease = parsed.prerelease.length > 0;
  const currentPreId = isAlreadyPreRelease ? String(parsed.prerelease[0]) : null;

  let nextVersion;

  if (!preRelease) {
    // Targeting stable
    if (isAlreadyPreRelease) {
      // Promote pre-release to stable: strip the pre-release tag
      // e.g. 1.3.0-beta.2 → 1.3.0
      nextVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
    } else {
      nextVersion = semver.inc(currentVersion, baseType);
    }
  } else if (isAlreadyPreRelease && currentPreId === preRelease) {
    // Same pre-release identifier → just bump the pre-release number
    // e.g. 1.3.0-beta.0 → 1.3.0-beta.1
    nextVersion = semver.inc(currentVersion, 'prerelease', preRelease);
  } else if (isAlreadyPreRelease && currentPreId !== preRelease) {
    // Different pre-release identifier → switch tag, keep base version
    // e.g. 1.3.0-beta.1 → 1.3.0-rc.0
    nextVersion = `${parsed.major}.${parsed.minor}.${parsed.patch}-${preRelease}.0`;
  } else {
    // Fresh pre-release from a stable version
    // e.g. 1.2.3 → 1.3.0-beta.0
    nextVersion = semver.inc(currentVersion, `pre${baseType}`, preRelease);
  }

  return { nextVersion, baseType, preRelease };
}

export async function writeNewVersion(newVersion) {
  const pkg = await readPackageJson();
  pkg.version = newVersion;
  await writeFile(PKG_PATH, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
}
