import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

const DRAFTS_PATH = join(homedir(), '.bethink.drafts.json');

export { DRAFTS_PATH };

function draftKey(projectRoot, branch) {
  return `${projectRoot}::${branch}`;
}

async function readAllDrafts() {
  try {
    const raw = await readFile(DRAFTS_PATH, 'utf-8');
    return JSON.parse(raw);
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
  // Returns null if no draft exists.
  // Draft shape: { status: 'pending' | 'committed', entries: [...], commitHash?: string }
}

export async function saveDraft(projectRoot, branch, entries, status = 'pending', commitHash = null) {
  const all = await readAllDrafts();
  all[draftKey(projectRoot, branch)] = { status, entries, commitHash, savedAt: new Date().toISOString() };
  await writeAllDrafts(all);
}

export async function clearDrafts(projectRoot, branch) {
  const all = await readAllDrafts();
  delete all[draftKey(projectRoot, branch)];
  await writeAllDrafts(all);
}
