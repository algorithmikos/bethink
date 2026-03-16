import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

export const DRAFTS_PATH = join(homedir(), '.bethink.drafts.json');

function draftKey(projectRoot, branch) {
  return `${projectRoot}::${branch}`;
}

async function readAllDrafts() {
  try {
    return JSON.parse(await readFile(DRAFTS_PATH, 'utf-8'));
  } catch {
    return {};
  }
}

async function writeAllDrafts(data) {
  await writeFile(DRAFTS_PATH, JSON.stringify(data, null, 2), 'utf-8');
}

export async function loadDrafts(projectRoot, branch) {
  const all = await readAllDrafts();
  return all[draftKey(projectRoot, branch)] ?? null;
}

/**
 * Save a draft.
 *
 * @param {string}   projectRoot
 * @param {string}   branch
 * @param {object}   opts
 * @param {array}    opts.entries          - entries from THIS session only
 * @param {array}    opts.allEntries       - ALL entries since last tag (accumulated across sessions)
 * @param {string}   opts.status           - 'pending' | 'committed'
 * @param {string}   [opts.commitHash]
 * @param {object}   [opts.nextVersion]    - { packageName: '1.3.0', ... } — set after bump
 * @param {string[]} [opts.selectedPackages]
 */
export async function saveDraft(projectRoot, branch, opts) {
  const all = await readAllDrafts();
  const key = draftKey(projectRoot, branch);

  // Accumulate allEntries: merge previous allEntries with new entries
  const prev         = all[key];
  const prevAll      = prev?.allEntries ?? [];
  const newEntries   = opts.entries ?? [];

  // Avoid duplicating entries already in allEntries (by reference identity on raw+type)
  const existingKeys = new Set(prevAll.map((e) => `${e.type}::${e.raw}`));
  const fresh        = newEntries.filter((e) => !existingKeys.has(`${e.type}::${e.raw}`));

  all[key] = {
    status:           opts.status ?? 'pending',
    entries:          newEntries,
    allEntries:       [...prevAll, ...fresh],
    nextVersion:      opts.nextVersion      ?? prev?.nextVersion      ?? {},
    selectedPackages: opts.selectedPackages ?? prev?.selectedPackages ?? [],
    commitHash:       opts.commitHash       ?? prev?.commitHash       ?? null,
    savedAt:          new Date().toISOString(),
  };

  await writeAllDrafts(all);
}

export async function clearDrafts(projectRoot, branch) {
  const all = await readAllDrafts();
  delete all[draftKey(projectRoot, branch)];
  await writeAllDrafts(all);
}
