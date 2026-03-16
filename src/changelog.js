import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';

// ─── Dev changelog (CHANGELOG.md) ────────────────────────────────────────────

const DEV_HEADER = `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`;

const SECTION_ORDER  = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];

const DEV_LABELS = {
  added: 'Added', changed: 'Changed', deprecated: 'Deprecated',
  removed: 'Removed', fixed: 'Fixed', security: 'Security',
};

// ─── Public release notes (RELEASE-NOTES.md) ─────────────────────────────────

const PUBLIC_HEADER = `# Release Notes

`;

const PUBLIC_LABELS = {
  added:      "What's New",
  changed:    'Improvements',
  deprecated: 'Heads Up',
  removed:    'Removed',
  fixed:      'No Longer Broken',
  security:   'Security Fix',
};

// ─── Shared writer ────────────────────────────────────────────────────────────

async function writeChangeFile({ filePath, header, labels, version, entries, getText }) {
  let existing;
  try { existing = await readFile(filePath, 'utf-8'); } catch { existing = null; }

  const date  = new Date().toISOString().split('T')[0];
  let   block = `## [${version}] - ${date}\n`;

  for (const type of SECTION_ORDER) {
    const group = entries.filter((e) => e.type === type);
    if (group.length === 0) continue;
    const texts = group.map(getText).filter(Boolean);
    if (texts.length === 0) continue;
    block += `\n### ${labels[type]}\n`;
    texts.forEach((t) => (block += `- ${t}\n`));
  }
  block += '\n';

  let content;
  if (!existing) {
    content = header + block;
  } else if (existing.includes('## [')) {
    const idx = existing.indexOf('## [');
    content   = existing.slice(0, idx) + block + existing.slice(idx);
  } else {
    content = existing.trimEnd() + '\n\n' + block;
  }

  await writeFile(filePath, content, 'utf-8');
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function writeChangelog(version, entries, pkgDir) {
  await writeChangeFile({
    filePath: join(pkgDir, 'CHANGELOG.md'),
    header:   DEV_HEADER,
    labels:   DEV_LABELS,
    version,
    entries,
    getText:  (e) => e.rephrased,
  });
}

export async function writeReleaseNotes(version, entries, pkgDir) {
  const publicEntries = entries.filter((e) => e.includeInPublic);
  if (publicEntries.length === 0) return; // nothing public to write

  await writeChangeFile({
    filePath: join(pkgDir, 'RELEASE-NOTES.md'),
    header:   PUBLIC_HEADER,
    labels:   PUBLIC_LABELS,
    version,
    entries:  publicEntries,
    getText:  (e) => e.publicRephrased,
  });
}
