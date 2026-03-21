/**
 * git-engine.js
 *
 * Encapsulates all Git subprocess interactions. Each exported function maps
 * to a single, well-scoped Git operation. Errors are propagated to the caller
 * without swallowing context.
 */

import { execSync, spawnSync } from 'child_process';

// ─── Internal Helpers ─────────────────────────────────────────────────────────

/**
 * Executes a shell command synchronously and returns trimmed stdout.
 * Throws on non-zero exit codes.
 * Used only for commands that require shell features (e.g. pipes).
 *
 * @param {string} cmd
 * @returns {string}
 */
function run(cmd) {
  return execSync(cmd, { encoding: 'utf-8', stdio: 'pipe' }).trim();
}

/**
 * Executes a Git command by passing arguments as an array to spawnSync,
 * bypassing shell interpretation entirely. This prevents shell injection
 * through user-supplied strings (commit messages, tag annotations, etc.).
 * Throws on non-zero exit codes.
 *
 * @param {string[]} args  - Arguments passed directly to the git binary.
 * @returns {string}
 */
function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf-8', stdio: 'pipe' });
  if (result.status !== 0) {
    const msg = (result.stderr ?? result.stdout ?? '').trim();
    throw new Error(msg || `git ${args[0]} failed with status ${result.status}`);
  }
  return (result.stdout ?? '').trim();
}

/**
 * Executes a command and returns null on failure instead of throwing.
 *
 * @param {string} cmd
 * @returns {string|null}
 */
function runSafe(cmd) {
  try {
    return run(cmd);
  } catch {
    return null;
  }
}

/**
 * Executes a Git command via spawnSync and returns null on failure.
 * The safe, non-throwing counterpart to git().
 *
 * @param {string[]} args
 * @returns {string|null}
 */
function gitSafe(...args) {
  try {
    return git(...args);
  } catch {
    return null;
  }
}

// ─── Repository Inspection ────────────────────────────────────────────────────

/**
 * Returns true if the current working directory is inside a Git repository.
 *
 * @returns {boolean}
 */
export function isGitRepo() {
  return runSafe('git rev-parse --is-inside-work-tree') === 'true';
}

/**
 * Returns the absolute path to the repository root.
 *
 * @returns {string}
 */
export function getRepoRoot() {
  return run('git rev-parse --show-toplevel');
}

/**
 * Returns the name of the currently checked-out branch.
 *
 * @returns {string}
 */
export function getCurrentBranch() {
  return runSafe('git rev-parse --abbrev-ref HEAD') ?? 'unknown';
}

/**
 * Returns all local branch names, excluding the current branch marker.
 *
 * @returns {string[]}
 */
export function getLocalBranches() {
  const raw = runSafe('git branch');
  if (!raw) return [];
  return raw
    .split('\n')
    .map((b) => b.replace(/^\*?\s+/, '').trim())
    .filter(Boolean);
}

/**
 * Returns the full commit hash of HEAD.
 *
 * @returns {string}
 */
export function getHeadHash() {
  return run('git rev-parse HEAD');
}

/**
 * Returns true if the repository has at least one configured remote.
 * Used to decide whether to show the push reminder after a commit or tag.
 *
 * @returns {boolean}
 */
export function hasRemote() {
  const raw = runSafe('git remote');
  return raw !== null && raw.trim().length > 0;
}

// ─── Tag Operations ───────────────────────────────────────────────────────────

/**
 * Returns the name of the most recent annotated or lightweight tag,
 * or null if no tags exist.
 *
 * @returns {string|null}
 */
export function getLatestTag() {
  return runSafe('git describe --tags --abbrev=0');
}

/**
 * Returns true if a tag with the given name (with or without leading 'v') exists.
 *
 * @param {string} version
 * @returns {boolean}
 */
export function tagExists(version) {
  const withV    = gitSafe('rev-parse', '--verify', `refs/tags/v${version}`);
  const withoutV = gitSafe('rev-parse', '--verify', `refs/tags/${version}`);
  return withV !== null || withoutV !== null;
}

/**
 * Creates an annotated Git tag at HEAD.
 * Throws if a tag for the given version already exists.
 *
 * @param {string} version   - The version string (without leading 'v').
 * @param {string} message   - The annotation message.
 */
export function createTag(version, message) {
  if (tagExists(version)) {
    throw new Error(`Tag v${version} already exists. Delete it first or choose a different version.`);
  }
  git('tag', '-a', `v${version}`, '-m', message);
}

// ─── Commit History ───────────────────────────────────────────────────────────

/**
 * Returns all commits since the specified tag reference.
 * Each entry contains the short hash and the full subject line.
 *
 * @param {string|null} sinceRef  - A tag name or commit ref; null returns all commits.
 * @returns {{ hash: string, subject: string }[]}
 */
export function getCommitsSinceRef(sinceRef) {
  const range = sinceRef ? `${sinceRef}..HEAD` : 'HEAD';
  const raw   = runSafe(`git log ${range} --pretty=format:"%h|||%s" --no-merges`);
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, ...rest] = line.split('|||');
      return { hash: hash.trim(), subject: rest.join('|||').trim() };
    });
}

/**
 * Returns a summary of staged and unstaged file changes (git diff --stat).
 *
 * @returns {string}
 */
export function getDiffStat() {
  return runSafe('git diff --stat HEAD') ?? 'No diff available.';
}

// ─── Staging and Committing ───────────────────────────────────────────────────

/**
 * Stages all changes in the working tree.
 */
export function stageAll() {
  git('add', '.');
}

/**
 * Creates a commit with the given message.
 * The message is passed as a direct argument — no shell escaping required.
 *
 * @param {string} message
 */
export function commit(message) {
  git('commit', '-m', message);
}

// ─── Undo Operations ─────────────────────────────────────────────────────────

/**
 * Creates a new revert commit that undoes the specified commit.
 * Safe for shared/pushed branches.
 *
 * @param {string} hash
 */
export function revertCommit(hash) {
  git('revert', '--no-edit', hash);
}

/**
 * Resets HEAD by one commit while preserving all changes as staged.
 * Intended for private/local branches only.
 */
export function resetSoft() {
  git('reset', '--soft', 'HEAD~1');
}

// ─── Branch Operations ────────────────────────────────────────────────────────

/**
 * Checks out an existing branch.
 *
 * @param {string} branch
 */
export function checkoutBranch(branch) {
  git('checkout', branch);
}

/**
 * Creates and checks out a new branch.
 *
 * @param {string} branch
 */
export function createAndCheckoutBranch(branch) {
  git('checkout', '-b', branch);
}
