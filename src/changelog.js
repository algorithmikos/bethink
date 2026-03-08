import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';

const CHANGELOG_PATH = join(process.cwd(), 'CHANGELOG.md');

const HEADER = `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`;

// Canonical Keep a Changelog section order
const SECTION_ORDER = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];

const SECTION_LABELS = {
  added:      'Added',
  changed:    'Changed',
  deprecated: 'Deprecated',
  removed:    'Removed',
  fixed:      'Fixed',
  security:   'Security',
};

export async function readChangelog() {
  try {
    return await readFile(CHANGELOG_PATH, 'utf-8');
  } catch {
    return null;
  }
}

export async function writeChangelog(version, entries) {
  const existing = await readChangelog();
  const date = new Date().toISOString().split('T')[0];

  let block = `## [${version}] - ${date}\n`;

  for (const type of SECTION_ORDER) {
    const group = entries.filter((e) => e.type === type);
    if (group.length === 0) continue;
    block += `\n### ${SECTION_LABELS[type]}\n`;
    group.forEach((e) => (block += `- ${e.rephrased}\n`));
  }

  block += '\n';

  let content;
  if (!existing) {
    content = HEADER + block;
  } else if (existing.includes('## [')) {
    const insertIndex = existing.indexOf('## [');
    content = existing.slice(0, insertIndex) + block + existing.slice(insertIndex);
  } else {
    content = existing.trimEnd() + '\n\n' + block;
  }

  await writeFile(CHANGELOG_PATH, content, 'utf-8');
}
