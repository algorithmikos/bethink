/**
 * changelog-writer.js
 *
 * Writes structured changelog blocks to CHANGELOG.md (developer-facing)
 * and RELEASE-NOTES.md (public-facing). The "Keep a Changelog" format
 * is applied for the developer document; plain prose sections are used
 * for the public document.
 */

import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';

// ─── Constants ────────────────────────────────────────────────────────────────

const SECTION_ORDER = [
  'added', 'changed', 'deprecated', 'removed', 'fixed', 'security', 'build',
];

const DEV_HEADER = `# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

`;

const DEV_SECTION_LABELS = {
  added:      'Added',
  changed:    'Changed',
  deprecated: 'Deprecated',
  removed:    'Removed',
  fixed:      'Fixed',
  security:   'Security',
  build:      'Build',
};

const PUBLIC_HEADER = `# Release Notes

`;

const PUBLIC_SECTION_LABELS = {
  added:      "What's New",
  changed:    'Improvements',
  deprecated: 'Heads Up',
  removed:    'Removed',
  fixed:      'No Longer Broken',
  security:   'Security Fix',
  build:      'Under the Hood',
};

// ─── Internal Writers ─────────────────────────────────────────────────────────

/**
 * Builds and prepends a version block to the specified changelog file.
 * Creates the file with a header if it does not already exist.
 *
 * @param {object} params
 * @param {string}   params.filePath
 * @param {string}   params.fileHeader
 * @param {object}   params.sectionLabels
 * @param {string}   params.version
 * @param {object[]} params.entries
 * @param {function} params.getEntryText   - Extracts the display text from an entry object.
 */
async function writeVersionBlock({ filePath, fileHeader, sectionLabels, version, entries, getEntryText }) {
  let existing = null;
  try {
    existing = await readFile(filePath, 'utf-8');
  } catch {
    // File is absent; a new one is created below.
  }

  const date     = new Date().toISOString().split('T')[0];
  let   block    = `## [${version}] - ${date}\n`;
  let   hasLines = false;

  for (const type of SECTION_ORDER) {
    const group = entries.filter((e) => e.type === type);
    if (group.length === 0) continue;
    const texts = group.map(getEntryText).filter((t) => typeof t === 'string' && t.trim().length > 0);
    if (texts.length === 0) continue;
    block    += `\n### ${sectionLabels[type]}\n`;
    texts.forEach((t) => (block += `- ${t.trim()}\n`));
    hasLines  = true;
  }
  block += '\n';

  // A version block with no content lines is not written — it would corrupt
  // the changelog with a dangling heading and no entries beneath it.
  if (!hasLines) return;

  let content;
  if (!existing) {
    content = fileHeader + block;
  } else if (existing.includes('## [')) {
    const insertionPoint = existing.indexOf('## [');
    content = existing.slice(0, insertionPoint) + block + existing.slice(insertionPoint);
  } else {
    content = existing.trimEnd() + '\n\n' + block;
  }

  await writeFile(filePath, content, 'utf-8');
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Writes a developer-facing changelog block to CHANGELOG.md.
 * The `rephrased` field of each entry is used as the display text.
 *
 * @param {string}   version
 * @param {object[]} entries
 * @param {string}   projectDir
 */
export async function writeChangelog(version, entries, projectDir) {
  await writeVersionBlock({
    filePath:      join(projectDir, 'CHANGELOG.md'),
    fileHeader:    DEV_HEADER,
    sectionLabels: DEV_SECTION_LABELS,
    version,
    entries,
    // Fall back to the raw message when rephrased is absent (e.g. clipboard-restored entries).
    getEntryText:  (e) => e.rephrased?.trim() || e.raw?.trim(),
  });
}

/**
 * Writes a public-facing release notes block to RELEASE-NOTES.md.
 * Only entries flagged with `includeInPublic` are written.
 * The `publicRephrased` field is used as the display text.
 *
 * @param {string}   version
 * @param {object[]} entries
 * @param {string}   projectDir
 */
export async function writeReleaseNotes(version, entries, projectDir) {
  const publicEntries = entries.filter((e) => e.includeInPublic);
  if (publicEntries.length === 0) return;

  await writeVersionBlock({
    filePath:      join(projectDir, 'RELEASE-NOTES.md'),
    fileHeader:    PUBLIC_HEADER,
    sectionLabels: PUBLIC_SECTION_LABELS,
    version,
    entries:       publicEntries,
    // Fall back to the rephrased dev text, then to the raw message,
    // so public entries with an empty publicRephrased still produce output.
    getEntryText:  (e) => e.publicRephrased?.trim() || e.rephrased?.trim() || e.raw?.trim(),
  });
}
