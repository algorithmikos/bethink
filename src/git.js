import { execSync } from 'child_process';

function run(cmd) {
  return execSync(cmd, { encoding: 'utf-8', stdio: 'pipe' }).trim();
}

export function gitAddAll() {
  run('git add .');
}

export function gitCommit(message) {
  const safe = message.replace(/"/g, '\\"');
  run(`git commit -m "${safe}"`);
}

export function gitTag(version, tagMessage) {
  const safe = tagMessage.replace(/"/g, '\\"');
  run(`git tag -a "v${version}" -m "${safe}"`);
}

export function getLastCommitHash() {
  return run('git rev-parse HEAD');
}

// Revert: creates a new undo-commit, preserves history — safe on shared branches
export function gitRevert(hash) {
  run(`git revert --no-edit ${hash}`);
}

// Reset soft: erases the commit entirely, keeps changes staged — clean on private branches
export function gitResetSoft() {
  run('git reset --soft HEAD~1');
}

export function getCurrentBranch() {
  try {
    return run('git rev-parse --abbrev-ref HEAD');
  } catch {
    return 'unknown';
  }
}

export function getLocalBranches() {
  try {
    return run('git branch')
      .split('\n')
      .map((b) => b.replace(/^\*?\s+/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function gitCheckout(branch) {
  run(`git checkout "${branch}"`);
}

export function gitCheckoutNew(branch) {
  run(`git checkout -b "${branch}"`);
}

export function isGitRepo() {
  try {
    run('git rev-parse --is-inside-work-tree');
    return true;
  } catch {
    return false;
  }
}
