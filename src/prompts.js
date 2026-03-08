import inquirer from 'inquirer';
import chalk from 'chalk';

function dim(s) { return `(${s})`; }

const BACK = { name: '◀  Go back', value: '__back' };

// ─── Model selection ──────────────────────────────────────────────────────────

export async function askModel(models) {
  if (models.length === 1) return models[0];

  const { model } = await inquirer.prompt([{
    type: 'list', name: 'model',
    message: 'Which model would you like to use?',
    choices: models.map((m, i) => ({
      name: i === 0 ? `${m}  ${dim('default')}` : m,
      value: m,
    })),
    default: models[0],
  }]);
  return model;
}

// ─── Release mode ─────────────────────────────────────────────────────────────

export async function askReleaseMode() {
  const { mode } = await inquirer.prompt([{
    type: 'list', name: 'mode',
    message: 'What would you like to do?',
    choices: [
      { name: '📝  Commit only  — save work, log notes, no version yet', value: 'commit' },
      { name: '🏷   Tag only    — cut a version from existing commits',   value: 'tag' },
      { name: '🚀  Commit + Tag — full release in one shot',              value: 'both' },
      BACK,
    ],
  }]);
  return mode;
}

// ─── Branch management ────────────────────────────────────────────────────────

export async function askBranch(currentBranch, existingBranches) {
  const { action } = await inquirer.prompt([{
    type: 'list', name: 'action',
    message: `Current branch: ${currentBranch}. What would you like to do?`,
    choices: [
      { name: `🔵  Stay on ${currentBranch}`, value: 'stay' },
      { name: '🔀  Switch to an existing branch', value: 'switch' },
      { name: '🌿  Create a new branch', value: 'create' },
      BACK,
    ],
  }]);

  if (action === '__back') return { action: '__back', branch: currentBranch };
  if (action === 'stay')   return { action: 'stay',   branch: currentBranch };

  if (action === 'switch') {
    const others = existingBranches.filter((b) => b !== currentBranch);
    if (others.length === 0) {
      console.log('  ⚠  No other local branches found. Staying on current branch.');
      return { action: 'stay', branch: currentBranch };
    }
    const { branch } = await inquirer.prompt([{
      type: 'list', name: 'branch',
      message: 'Switch to:',
      choices: [...others, BACK],
    }]);
    if (branch === '__back') return { action: '__back', branch: currentBranch };
    return { action: 'switch', branch };
  }

  // create
  const { branch } = await inquirer.prompt([{
    type: 'input', name: 'branch',
    message: 'New branch name (leave empty to go back):',
    validate: (v) => v.trim() === '' || /^[a-zA-Z0-9._/-]+$/.test(v.trim()) || 'Invalid branch name.',
  }]);
  if (!branch.trim()) return { action: '__back', branch: currentBranch };
  return { action: 'create', branch: branch.trim() };
}

// ─── Draft handling ───────────────────────────────────────────────────────────

export async function askResumeDraft(draft) {
  const count = draft.entries.length;
  const statusLabel = draft.status === 'committed'
    ? `committed (hash: ${draft.commitHash?.slice(0, 7)})`
    : 'pending (not yet committed)';

  const choices = [
    { name: `📂  Resume ${count} saved entr${count === 1 ? 'y' : 'ies'}  ${dim(statusLabel)}`, value: 'resume' },
    { name: '🗑   Discard and start fresh', value: 'discard' },
  ];

  if (draft.status === 'committed' && draft.commitHash) {
    choices.push({ name: '↩  Roll back the associated commit', value: 'rollback' });
  }

  choices.push(BACK);

  const { choice } = await inquirer.prompt([{
    type: 'list', name: 'choice',
    message: 'You have a saved draft for this project. What would you like to do?',
    choices,
  }]);
  return choice;
}

export async function askRollbackStrategy() {
  const { strategy } = await inquirer.prompt([{
    type: 'list', name: 'strategy',
    message: 'How would you like to roll back?',
    choices: [
      { name: '🔄  git revert  — create a new undo-commit  (safe for shared/pushed branches)', value: 'revert' },
      { name: '⏪  git reset --soft  — erase the commit, keep changes staged  (private branches only)', value: 'reset' },
    ],
  }]);
  return strategy;
}

// ─── Entry loop ───────────────────────────────────────────────────────────────

export const ENTRY_TYPES = {
  added:      { icon: '✨', label: 'Added       — new feature or capability' },
  changed:    { icon: '🔄', label: 'Changed     — improvement, refactor, integration' },
  deprecated: { icon: '⚠️ ', label: 'Deprecated  — functionality marked for removal' },
  removed:    { icon: '🗑 ', label: 'Removed     — deleted feature or code' },
  fixed:      { icon: '🐛', label: 'Fixed       — bug fix' },
  security:   { icon: '🔒', label: 'Security    — vulnerability or security improvement' },
};

export async function askEntryAction(hasEntries) {
  const choices = Object.entries(ENTRY_TYPES).map(([value, { icon, label }]) => ({
    name: `${icon}  ${label}`, value,
  }));

  if (hasEntries) {
    choices.push(
      { name: '💾  Save drafts and exit', value: 'save' },
      { name: '🚀  Proceed', value: 'proceed' },
    );
  }

  choices.push(BACK);

  const { action } = await inquirer.prompt([{
    type: 'list', name: 'action',
    message: hasEntries ? 'What would you like to add next?' : 'What would you like to log?',
    choices,
  }]);
  return action;
}

export async function askMessage(type) {
  const prompts = {
    added:      'Describe the new feature or addition',
    changed:    'Describe the change or improvement',
    deprecated: 'Describe what is being deprecated',
    removed:    'Describe what was removed',
    fixed:      'Describe the bug that was fixed',
    security:   'Describe the security issue or improvement',
  };

  const { message } = await inquirer.prompt([{
    type: 'input', name: 'message',
    message: `${prompts[type]}:`,
    validate: (input) => input.trim().length > 0 || 'Message cannot be empty.',
  }]);
  return message.trim();
}

// ─── Optional rephrase ────────────────────────────────────────────────────────

export async function askRephraseChoice() {
  const { choice } = await inquirer.prompt([{
    type: 'list', name: 'choice',
    message: 'What would you like to do with this message?',
    choices: [
      { name: '✍️   Keep as-is', value: 'keep' },
      { name: '✨  Rephrase with LLM', value: 'rephrase' },
    ],
  }]);
  return choice;
}

// ─── LLM output review (per-entry) ───────────────────────────────────────────

export async function askRephrasedReview(models, currentModel) {
  const choices = [
    { name: '✔  Keep it', value: 'keep' },
    { name: '↺  Retry with same model', value: 'retry' },
  ];
  if (models.length > 1) choices.push({ name: '⇄  Retry with a different model', value: 'switch' });
  choices.push(BACK);

  const { decision } = await inquirer.prompt([{
    type: 'list', name: 'decision',
    message: 'How does this look?',
    choices,
  }]);

  if (decision === 'switch') {
    const otherModels = models.filter((m) => m !== currentModel);
    const { model } = await inquirer.prompt([{
      type: 'list', name: 'model',
      message: 'Switch to which model?',
      choices: otherModels,
    }]);
    return { decision: 'retry', newModel: model };
  }

  return { decision, newModel: currentModel };
}

// ─── LLM output review (commit + tag) ────────────────────────────────────────

export async function askCommitTagReview(models, currentModel) {
  const choices = [
    { name: '✔  Keep them', value: 'keep' },
    { name: '↺  Retry with same model', value: 'retry' },
  ];
  if (models.length > 1) choices.push({ name: '⇄  Retry with a different model', value: 'switch' });
  choices.push(BACK);

  const { decision } = await inquirer.prompt([{
    type: 'list', name: 'decision',
    message: 'How do these look?',
    choices,
  }]);

  if (decision === 'switch') {
    const otherModels = models.filter((m) => m !== currentModel);
    const { model } = await inquirer.prompt([{
      type: 'list', name: 'model',
      message: 'Switch to which model?',
      choices: otherModels,
    }]);
    return { decision: 'retry', newModel: model };
  }

  return { decision, newModel: currentModel };
}

// ─── Version bump ─────────────────────────────────────────────────────────────

export async function askPreRelease() {
  const { choice } = await inquirer.prompt([{
    type: 'list', name: 'choice',
    message: 'Release type:',
    choices: [
      { name: '🏁  Stable',                        value: null },
      { name: '🔴  Alpha',                          value: 'alpha' },
      { name: '🟡  Beta',                           value: 'beta' },
      { name: '🟢  Release Candidate (rc)',          value: 'rc' },
      { name: '⚙️   Custom pre-release tag',         value: '__custom__' },
      BACK,
    ],
    default: null,
  }]);

  if (choice === '__back') return '__back';

  if (choice === '__custom__') {
    const { custom } = await inquirer.prompt([{
      type: 'input', name: 'custom',
      message: 'Pre-release tag (e.g. "next", "canary"):',
      validate: (v) => /^[a-z0-9-]+$/.test(v.trim()) || 'Use lowercase letters, numbers, and hyphens only.',
    }]);
    return custom.trim();
  }

  return choice;
}

export async function confirmVersionBump(currentVersion, nextVersion, baseType, preRelease) {
  const label = preRelease ? `pre-${baseType} (${preRelease})` : baseType;
  if (baseType === 'major') {
    console.log(chalk.gray('  ℹ  Major bump auto-calculated: you logged a Removed entry.'));
  }
  const { confirmed } = await inquirer.prompt([{
    type: 'list', name: 'confirmed',
    message: `Bump version: ${currentVersion} → ${nextVersion}  [${label}]`,
    choices: [
      { name: '✔  Yes, proceed',         value: 'yes' },
      { name: '✏️   Override bump level',  value: 'override' },
      BACK,
    ],
  }]);
  return confirmed; // 'yes' | 'override' | '__back'
}

export async function askBumpLevel() {
  const { level } = await inquirer.prompt([{
    type: 'list', name: 'level',
    message: 'Choose bump level:',
    choices: [
      { name: '🔴  major  — breaking changes',           value: 'major' },
      { name: '🟡  minor  — new features, non-breaking', value: 'minor' },
      { name: '🟢  patch  — bug fixes, small changes',   value: 'patch' },
      BACK,
    ],
  }]);
  return level; // 'major' | 'minor' | 'patch' | '__back'
}

// ─── Ollama fallback ──────────────────────────────────────────────────────────

export async function askOllamaFallback() {
  const { proceed } = await inquirer.prompt([{
    type: 'confirm', name: 'proceed',
    message: 'Proceed with your raw messages instead (no LLM polish)?',
    default: false,
  }]);
  return proceed;
}

// ─── Final confirm ────────────────────────────────────────────────────────────

export async function confirmFinalAction(summary) {
  console.log(summary);
  const { confirmed } = await inquirer.prompt([{
    type: 'list', name: 'confirmed',
    message: 'Everything looks good. Proceed?',
    choices: [
      { name: '🚀  Yes, execute', value: true },
      { name: '✖  Cancel',        value: false },
      BACK,
    ],
  }]);
  return confirmed;
}
