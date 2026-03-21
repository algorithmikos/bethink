/**
 * state-store.js
 *
 * Persists pending session state to ~/.bethink.state.json.
 * Git history is the primary source of truth for committed changes.
 *
 * This store bridges two specific gaps:
 *   - A version was bumped but not yet tagged (bumpedVersion is retained).
 *   - Changelog entries were collected but the session was interrupted (pendingEntries).
 *
 * Keys are namespaced by projectRoot + branch to prevent cross-branch collisions.
 * One repo, one project — no multi-package scoping.
 */

import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

// ─── Constants ────────────────────────────────────────────────────────────────

export const STATE_FILE_PATH = join(homedir(), '.bethink.state.json');

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Constructs a namespaced key scoped to a project root and branch.
 *
 * @param {string} projectRoot
 * @param {string} branch
 * @returns {string}
 */
function buildKey(projectRoot, branch) {
  return `${projectRoot}::${branch}`;
}

/**
 * Reads the full state file from disk.
 * An empty object is returned when the file is absent or malformed.
 *
 * @returns {Promise<object>}
 */
async function readAll() {
  try {
    return JSON.parse(await readFile(STATE_FILE_PATH, 'utf-8'));
  } catch {
    return {};
  }
}

/**
 * Writes the full state object back to disk.
 *
 * @param {object} data
 */
async function writeAll(data) {
  await writeFile(STATE_FILE_PATH, JSON.stringify(data, null, 2), 'utf-8');
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Loads persisted state for the given project root and branch.
 * Returns null when no state is found.
 *
 * @param {string} projectRoot
 * @param {string} branch
 * @returns {Promise<object|null>}
 */
export async function loadState(projectRoot, branch) {
  const all = await readAll();
  return all[buildKey(projectRoot, branch)] ?? null;
}

/**
 * Saves state for the given project root and branch.
 * New pending entries are merged with previously accumulated ones;
 * duplicates (matched by type + raw text) are discarded.
 *
 * @param {string} projectRoot
 * @param {string} branch
 * @param {object} opts
 * @param {object[]}  [opts.pendingEntries]  - Entries not yet committed to Git.
 * @param {string}    [opts.bumpedVersion]   - Version written to manifest but not yet tagged.
 * @param {string}    opts.status            - 'pending' | 'bumped' | 'committed'
 */
export async function saveState(projectRoot, branch, opts) {
  const all  = await readAll();
  const key  = buildKey(projectRoot, branch);
  const prev = all[key] ?? {};

  // When pendingEntries is explicitly supplied it is the authoritative full list —
  // used as a replacement, not merged. This is correct for saves after reviewEntries
  // edits, where the caller holds the complete corrected array.
  // When pendingEntries is absent (status/hash-only updates) the previous list
  // is preserved unchanged.
  const resolvedEntries = opts.pendingEntries !== undefined
    ? opts.pendingEntries
    : (prev.pendingEntries ?? []);

  // All fields not explicitly supplied in opts are carried forward from the
  // previous saved state so that partial updates (e.g. a status-only write
  // after a failed commit) never silently drop commitHash or bumpedVersion.
  all[key] = {
    status:         opts.status        ?? prev.status        ?? 'pending',
    pendingEntries: resolvedEntries,
    bumpedVersion:  opts.bumpedVersion ?? prev.bumpedVersion ?? null,
    commitHash:     opts.commitHash    ?? prev.commitHash    ?? null,
    savedAt:        new Date().toISOString(),
  };

  await writeAll(all);
}

/**
 * Removes all persisted state for the given project root and branch.
 * Called after a successful tag operation or when the user discards the session.
 *
 * @param {string} projectRoot
 * @param {string} branch
 */
export async function clearState(projectRoot, branch) {
  const all = await readAll();
  delete all[buildKey(projectRoot, branch)];
  await writeAll(all);
}
