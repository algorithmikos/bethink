import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';

const CHANGELOG_PATH = join(process.cwd(), 'CHANGELOG.md');

const HEADER = `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`;

export async function readChangelog() {
  try {
    return await readFile(CHANGELOG_PATH, 'utf-8');
  } catch {
    return null; // File doesn't exist yet
  }
}

export async function writeChangelog(version, entries) {
  const existing = await readChangelog();
  const date = new Date().toISOString().split('T')[0];

  // Group entries by type
  const features = entries.filter((e) => e.type === 'feature');
  const fixes = entries.filter((e) => e.type === 'fix');
  const majors = entries.filter((e) => e.type === 'major');

  let block = `## [${version}] - ${date}\n`;

  if (majors.length > 0) {
    block += `\n### Changed\n`;
    majors.forEach((e) => (block += `- ${e.rephrased}\n`));
  }
  if (features.length > 0) {
    block += `\n### Added\n`;
    features.forEach((e) => (block += `- ${e.rephrased}\n`));
  }
  if (fixes.length > 0) {
    block += `\n### Fixed\n`;
    fixes.forEach((e) => (block += `- ${e.rephrased}\n`));
  }

  block += '\n';

  let content;
  if (!existing) {
    // Create fresh changelog
    content = HEADER + block;
  } else if (existing.includes('## [')) {
    // Insert after the header, before the first version block
    const insertIndex = existing.indexOf('## [');
    content = existing.slice(0, insertIndex) + block + existing.slice(insertIndex);
  } else {
    // Append to whatever exists
    content = existing.trimEnd() + '\n\n' + block;
  }

  await writeFile(CHANGELOG_PATH, content, 'utf-8');
}
