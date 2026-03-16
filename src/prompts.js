import inquirer from 'inquirer';
import chalk from 'chalk';
import { providerLabel } from './providers.js';

const BACK = { name: '◀  Go back', value: '__back' };

// ─── Provider selection ───────────────────────────────────────────────────────

export async function askProvider(providers) {
  if (providers.length === 1) return providers[0];
  const { idx } = await inquirer.prompt([{
    type: 'list', name: 'idx',
    message: 'Which AI provider would you like to use?',
    choices: providers.map((p, i) => ({
      name: i === 0 ? `${providerLabel(p)}  (default)` : providerLabel(p),
      value: i,
    })),
  }]);
  return providers[idx];
}

// ─── Package selection ────────────────────────────────────────────────────────

export async function askPackages(packages, defaultNames) {
  if (packages.length === 0) return [];
  if (packages.length === 1) return [packages[0].name];

  const { selected } = await inquirer.prompt([{
    type: 'checkbox', name: 'selected',
    message: 'Which packages does this release touch?',
    choices: packages.map((p) => ({
      name: p.name,
      value: p.name,
      checked: defaultNames.includes(p.name),
    })),
    validate: (v) => v.length > 0 || 'Select at least one package.',
  }]);
  return selected;
}

// ─── Release mode ─────────────────────────────────────────────────────────────

export async function askReleaseMode() {
  const { mode } = await inquirer.prompt([{
    type: 'list', name: 'mode',
    message: 'What would you like to do?',
    choices: [
      { name: '📦  Commit + Bump  — bump version, write changelog, commit (build later)', value: 'commit-bump' },
      { name: '🏷   Tag only      — cut a tag from a prior commit+bump session',          value: 'tag' },
      { name: '🚀  Commit + Tag   — full release in one shot (no build step needed)',      value: 'both' },
      { name: '📝  Commit only    — commit without any version changes',                  value: 'commit' },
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
  const count       = draft.allEntries?.length ?? draft.entries.length;
  const statusLabel = draft.status === 'committed'
    ? `committed (hash: ${draft.commitHash?.slice(0, 7)})`
    : 'pending (not yet committed)';

  const versionInfo = draft.nextVersion && Object.keys(draft.nextVersion).length > 0
    ? '  Version already bumped: ' + Object.entries(draft.nextVersion).map(([k, v]) => `${k}@${v}`).join(', ')
    : '';

  if (versionInfo) console.log(chalk.cyan(versionInfo));

  const choices = [
    { name: `📂  Resume  ${count} accumulated entr${count === 1 ? 'y' : 'ies'}  (${statusLabel})`, value: 'resume' },
    { name: '🗑   Discard and start fresh', value: 'discard' },
  ];
  if (draft.status === 'committed' && draft.commitHash) {
    choices.push({ name: '↩  Roll back the associated commit', value: 'rollback' });
  }
  choices.push(BACK);

  const { choice } = await inquirer.prompt([{
    type: 'list', name: 'choice',
    message: 'You have a saved draft for this project on this branch.',
    choices,
  }]);
  return choice;
}

export async function askRollbackStrategy() {
  const { strategy } = await inquirer.prompt([{
    type: 'list', name: 'strategy',
    message: 'How would you like to roll back?',
    choices: [
      { name: '🔄  git revert  — safe for shared/pushed branches', value: 'revert' },
      { name: '⏪  git reset --soft  — private branches only',      value: 'reset' },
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
    added: 'Describe the new feature or addition', changed: 'Describe the change or improvement',
    deprecated: 'Describe what is being deprecated', removed: 'Describe what was removed',
    fixed: 'Describe the bug that was fixed', security: 'Describe the security issue or improvement',
  };
  const { message } = await inquirer.prompt([{
    type: 'input', name: 'message',
    message: `${prompts[type]}:`,
    validate: (v) => v.trim().length > 0 || 'Message cannot be empty.',
  }]);
  return message.trim();
}

export async function askRephraseChoice() {
  const { choice } = await inquirer.prompt([{
    type: 'list', name: 'choice',
    message: 'What would you like to do with this message?',
    choices: [
      { name: '✍️   Keep as-is',         value: 'keep' },
      { name: '✨  Rephrase with LLM',   value: 'rephrase' },
    ],
  }]);
  return choice;
}

// ─── Public inclusion decision ────────────────────────────────────────────────

export async function askPublicInclusion(suggestion) {
  // suggestion: { recommendation, reason, publicRephrased }
  const isInclude = suggestion.recommendation === 'include';

  console.log('');
  console.log(chalk.bold('  Release Notes (public):'));
  console.log(`  LLM suggests: ${isInclude ? chalk.green('include') : chalk.yellow('exclude')}  ${chalk.gray('— ' + suggestion.reason)}`);
  if (suggestion.publicRephrased) {
    console.log(`  Public text:  ${chalk.white(suggestion.publicRephrased)}`);
  }
  console.log('');

  const { choice } = await inquirer.prompt([{
    type: 'list', name: 'choice',
    message: 'Include in public Release Notes?',
    choices: [
      { name: '✅  Yes, use suggested public text',        value: 'include-suggested' },
      { name: '✏️   Yes, but let me rephrase it',           value: 'include-rephrase' },
      { name: '🚫  No, dev changelog only',                value: 'exclude' },
    ],
    default: isInclude ? 'include-suggested' : 'exclude',
  }]);

  return choice;
  // 'include-suggested' | 'include-rephrase' | 'exclude'
}

// ─── LLM review prompts ───────────────────────────────────────────────────────

async function askLLMReview(message, providers, currentProvider) {
  const choices = [
    { name: `✔  ${message}`,              value: 'keep' },
    { name: '↺  Retry with same provider', value: 'retry' },
  ];
  if (providers.length > 1) choices.push({ name: '⇄  Retry with different provider', value: 'switch' });
  choices.push(BACK);

  const { decision } = await inquirer.prompt([{
    type: 'list', name: 'decision',
    message: 'How does this look?',
    choices,
  }]);

  if (decision === 'switch') {
    const others = providers.filter((p) => providerLabel(p) !== providerLabel(currentProvider));
    const { idx } = await inquirer.prompt([{
      type: 'list', name: 'idx',
      message: 'Switch to which provider?',
      choices: others.map((p, i) => ({ name: providerLabel(p), value: i })),
    }]);
    return { decision: 'retry', newProvider: others[idx] };
  }

  return { decision, newProvider: currentProvider };
}

export async function askRephrasedReview(providers, currentProvider) {
  return askLLMReview('Keep it', providers, currentProvider);
}

export async function askCommitTagReview(providers, currentProvider) {
  return askLLMReview('Keep them', providers, currentProvider);
}

// ─── Version bump ─────────────────────────────────────────────────────────────

export async function askPreRelease() {
  const { choice } = await inquirer.prompt([{
    type: 'list', name: 'choice',
    message: 'Release type:',
    choices: [
      { name: '🏁  Stable',                 value: null },
      { name: '🔴  Alpha',                  value: 'alpha' },
      { name: '🟡  Beta',                   value: 'beta' },
      { name: '🟢  Release Candidate (rc)', value: 'rc' },
      { name: '⚙️   Custom tag',             value: '__custom__' },
      BACK,
    ],
    default: null,
  }]);

  if (choice === '__back') return '__back';
  if (choice === '__custom__') {
    const { custom } = await inquirer.prompt([{
      type: 'input', name: 'custom',
      message: 'Pre-release tag:',
      validate: (v) => /^[a-z0-9-]+$/.test(v.trim()) || 'Lowercase letters, numbers, hyphens only.',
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
      { name: '✔  Yes, proceed',        value: 'yes' },
      { name: '✏️   Override bump level', value: 'override' },
      BACK,
    ],
  }]);
  return confirmed;
}

export async function askBumpLevel() {
  const { level } = await inquirer.prompt([{
    type: 'list', name: 'level',
    message: 'Choose bump level:',
    choices: [
      { name: '🔴  major', value: 'major' },
      { name: '🟡  minor', value: 'minor' },
      { name: '🟢  patch', value: 'patch' },
      BACK,
    ],
  }]);
  return level;
}

// ─── Ollama-down fallback ─────────────────────────────────────────────────────

export async function askProviderFallback() {
  const { proceed } = await inquirer.prompt([{
    type: 'confirm', name: 'proceed',
    message: 'Proceed with raw messages (no LLM polish)?',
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
