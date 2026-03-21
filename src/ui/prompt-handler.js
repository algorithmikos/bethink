/**
 * prompt-handler.js
 *
 * All inquirer-based interactive prompts for the bethink workflow.
 * Each exported function corresponds to a single, named interaction point.
 * No business logic resides here.
 *
 * Note: chalk is imported directly here because prompt messages are inherently
 * presentational — colour is part of the prompt text itself, not a side-effect
 * output. Pure output helpers (printInfo, printSuccess, etc.) remain in
 * display-renderer.js.
 *
 * Size note: This file exceeds 300 lines by design. The 16 prompt functions are
 * each ~20 lines with no shared state or inter-dependencies. Splitting them across
 * multiple files would create arbitrary groupings that obscure the flat, uniform
 * nature of the module. The size limit is intentionally exceeded here.
 */

import inquirer from 'inquirer';
import chalk    from 'chalk';
import { providerLabel }  from '../core/config-manager.js';
import { ENTRY_TYPE_META } from './display-renderer.js';

// ─── Constants ────────────────────────────────────────────────────────────────

/** Standard "go back" choice appended to navigable lists. */
const BACK = { name: '◀  Go back', value: '__back' };

// ─── Action Selection ─────────────────────────────────────────────────────────

/**
 * Prompts the user to toggle which atomic actions to perform.
 * Pre-selects the actions from the global defaultActions config.
 *
 * @param {string[]} defaultActions - From config (e.g. ['bump','commit','tag']).
 * @returns {Promise<{ bump: boolean, commit: boolean, tag: boolean }>}
 */
export async function askActionSelection(defaultActions = ['bump', 'commit', 'tag']) {
  const { actions } = await inquirer.prompt([{
    type:    'checkbox',
    name:    'actions',
    message: 'Select actions to perform (space to toggle, enter to confirm):',
    choices: [
      { name: '📦  Bump    — increment version in manifest',                 value: 'bump',   checked: defaultActions.includes('bump')   },
      { name: '💬  Commit  — stage and commit with LLM-enhanced message',    value: 'commit', checked: defaultActions.includes('commit') },
      { name: '🏷   Tag     — create an annotated Git tag',                  value: 'tag',    checked: defaultActions.includes('tag')    },
    ],
    validate: (v) => v.length > 0 || 'Select at least one action.',
  }]);
  return {
    bump:   actions.includes('bump'),
    commit: actions.includes('commit'),
    tag:    actions.includes('tag'),
  };
}

// ─── Provider Selection ───────────────────────────────────────────────────────

/**
 * Prompts the user to select an LLM provider when multiple are configured.
 * Returns the single provider directly when only one is available.
 *
 * @param {object[]} providers
 * @returns {Promise<object>}
 */
export async function askProvider(providers) {
  if (providers.length === 0) {
    // No providers configured — the user must add one before continuing.
    // This is surfaced here rather than crashing deeper in the stack.
    throw new Error(
      'No LLM providers configured. Run "bethink --config" to add one.',
    );
  }
  if (providers.length === 1) return providers[0];
  const { idx } = await inquirer.prompt([{
    type:    'list',
    name:    'idx',
    message: 'Which AI provider would you like to use?',
    choices: providers.map((p, i) => ({
      name:  i === 0 ? `${providerLabel(p)}  (default)` : providerLabel(p),
      value: i,
    })),
  }]);
  return providers[idx];
}

// ─── Branch Management ────────────────────────────────────────────────────────

/**
 * Prompts the user to manage the current Git branch.
 *
 * @param {string}   currentBranch
 * @param {string[]} localBranches
 * @returns {Promise<{ action: 'stay'|'switch'|'create'|'__back', branch: string }>}
 */
export async function askBranchAction(currentBranch, localBranches) {
  const { action } = await inquirer.prompt([{
    type:    'list',
    name:    'action',
    message: `Current branch: ${chalk.cyan(currentBranch)}. What would you like to do?`,
    choices: [
      { name: `🔵  Stay on ${currentBranch}`,        value: 'stay'   },
      { name: '🔀  Switch to an existing branch',     value: 'switch' },
      { name: '🌿  Create a new branch',             value: 'create' },
      BACK,
    ],
  }]);

  if (action === '__back') return { action: '__back', branch: currentBranch };
  if (action === 'stay')   return { action: 'stay',   branch: currentBranch };

  if (action === 'switch') {
    const others = localBranches.filter((b) => b !== currentBranch);
    if (others.length === 0) {
      return { action: 'stay', branch: currentBranch };
    }
    const { branch } = await inquirer.prompt([{
      type: 'list', name: 'branch', message: 'Switch to:', choices: [...others, BACK],
    }]);
    if (branch === '__back') return { action: '__back', branch: currentBranch };
    return { action: 'switch', branch };
  }

  const { branch } = await inquirer.prompt([{
    type:     'input',
    name:     'branch',
    message:  'New branch name (leave empty to go back):',
    validate: (v) => v.trim() === '' || /^[a-zA-Z0-9._/-]+$/.test(v.trim()) || 'Invalid branch name.',
  }]);
  if (!branch.trim()) return { action: '__back', branch: currentBranch };
  return { action: 'create', branch: branch.trim() };
}

// ─── Session State Handling ───────────────────────────────────────────────────

/**
 * Prompts the user to decide what to do with a previously saved session state.
 *
 * @param {object} savedState
 * @returns {Promise<'resume'|'discard'|'rollback'|'__back'>}
 */
export async function askResumeState(savedState) {
  const count = savedState.pendingEntries?.length ?? 0;
  const label = savedState.status === 'committed'
    ? `committed (hash: ${savedState.commitHash?.slice(0, 7)})`
    : 'pending (not yet committed)';

  const choices = [
    { name: `📂  Resume  ${count} pending entr${count === 1 ? 'y' : 'ies'}  (${label})`, value: 'resume'  },
    { name: '🗑   Discard and start fresh',                                                value: 'discard' },
  ];
  if (savedState.status === 'committed' && savedState.commitHash) {
    choices.push({ name: '↩  Roll back the associated commit', value: 'rollback' });
  }
  choices.push(BACK);

  const { choice } = await inquirer.prompt([{
    type:    'list',
    name:    'choice',
    message: 'A saved session was found for this project on this branch.',
    choices,
  }]);
  return choice;
}

/**
 * Prompts the user to choose a rollback strategy.
 *
 * @returns {Promise<'revert'|'reset'>}
 */
export async function askRollbackStrategy() {
  const { strategy } = await inquirer.prompt([{
    type:    'list',
    name:    'strategy',
    message: 'How would you like to roll back?',
    choices: [
      { name: '🔄  git revert  — safe for shared/pushed branches', value: 'revert' },
      { name: '⏪  git reset --soft  — private branches only',      value: 'reset'  },
    ],
  }]);
  return strategy;
}

// ─── Entry Collection Loop ────────────────────────────────────────────────────

/**
 * Prompts the user to select the next action in the entry collection loop.
 *
 * @param {boolean} hasEntries
 * @returns {Promise<string>} - An entry type key, 'proceed', 'save', or '__back'.
 */
export async function askEntryAction(hasEntries) {
  const choices = Object.entries(ENTRY_TYPE_META).map(([value, { icon, label }]) => ({
    name: `${icon}  ${label}`, value,
  }));
  if (hasEntries) {
    choices.push(
      { name: '📋  Review / edit / delete entries',   value: 'review'  },
      { name: '💾  Save and exit (continue later)',   value: 'save'    },
      { name: '🚀  Proceed with collected entries',   value: 'proceed' },
    );
  }
  choices.push(BACK);

  const { action } = await inquirer.prompt([{
    type:    'list',
    name:    'action',
    message: hasEntries ? 'What would you like to add next?' : 'What would you like to log?',
    choices,
  }]);
  return action;
}

/**
 * Prompts the user to save or discard accumulated entries when navigating
 * back from the entry collection loop.
 *
 * @returns {Promise<'save'|'discard'>}
 */
export async function askSaveBeforeBack() {
  const { choice } = await inquirer.prompt([{
    type:    'list',
    name:    'choice',
    message: 'You have unsaved entries. What would you like to do?',
    choices: [
      { name: '💾  Save and exit (resume later)',     value: 'save'    },
      { name: '🗑   Discard entries and go back',     value: 'discard' },
    ],
  }]);
  return choice;
}

/**
 * Prompts the user to enter a free-text description for a changelog entry.
 *
 * @param {string} type
 * @returns {Promise<string>}
 */
export async function askEntryMessage(type) {
  const promptText = {
    added:      'Describe the new feature or addition',
    changed:    'Describe the change or improvement',
    deprecated: 'Describe what is being deprecated',
    removed:    'Describe what was removed',
    fixed:      'Describe the bug that was fixed',
    security:   'Describe the security issue or improvement',
    build:      'Describe the build or infrastructure change',
  };
  const { message } = await inquirer.prompt([{
    type:     'input',
    name:     'message',
    message:  `${promptText[type] ?? 'Describe the change'}:`,
    validate: (v) => v.trim().length > 0 || 'Message cannot be empty.',
  }]);
  return message.trim();
}

// ─── LLM Review Interactions ──────────────────────────────────────────────────

/**
 * Prompts the user to choose whether to keep or rephrase a raw entry message.
 *
 * @returns {Promise<'keep'|'rephrase'>}
 */
export async function askRephraseChoice() {
  const { choice } = await inquirer.prompt([{
    type:    'list',
    name:    'choice',
    message: 'What would you like to do with this message?',
    choices: [
      { name: '✍️   Keep as-is',        value: 'keep'     },
      { name: '✨  Rephrase with LLM',  value: 'rephrase' },
    ],
  }]);
  return choice;
}

/**
 * Displays an LLM-generated suggestion and prompts the user to keep, edit,
 * retry, or switch providers. The 'edit' decision opens the text in an
 * editor and returns the modified text alongside the decision.
 *
 * @param {string}   suggestionLabel  - The text currently under review (shown as the keep label).
 * @param {object[]} providers
 * @param {object}   currentProvider
 * @param {string}   currentText      - The raw text to pre-fill the editor with on 'edit'.
 * @returns {Promise<{ decision: 'keep'|'edit'|'retry', newProvider: object, editedText: string|null }>}
 */
export async function askLLMReview(suggestionLabel, providers, currentProvider, currentText) {
  const choices = [
    { name: `✔  ${suggestionLabel}`,        value: 'keep'  },
    { name: '✏️   Edit',                     value: 'edit'  },
    { name: '↺  Retry with same provider',  value: 'retry' },
  ];
  if (providers.length > 1) {
    choices.push({ name: '⇄  Retry with different provider', value: 'switch' });
  }
  choices.push(BACK);

  const { decision } = await inquirer.prompt([{
    type: 'list', name: 'decision', message: 'How does this look?', choices,
  }]);

  if (decision === 'edit') {
    const { edited } = await inquirer.prompt([{
      type:    'input',
      name:    'edited',
      message: 'Edit:',
      default: currentText ?? suggestionLabel,
    }]);
    return { decision: 'edit', newProvider: currentProvider, editedText: edited.trim() };
  }

  if (decision === 'switch') {
    const others = providers.filter((p) => providerLabel(p) !== providerLabel(currentProvider));
    const { idx } = await inquirer.prompt([{
      type:    'list',
      name:    'idx',
      message: 'Switch to which provider?',
      choices: others.map((p, i) => ({ name: providerLabel(p), value: i })),
    }]);
    return { decision: 'retry', newProvider: others[idx], editedText: null };
  }

  return { decision, newProvider: currentProvider, editedText: null };
}

/**
 * Prompts the user to edit a pre-filled text string inline.
 *
 * @param {string} currentText
 * @returns {Promise<string>}
 */
export async function askEditMessage(currentText) {
  const { edited } = await inquirer.prompt([{
    type:    'input',
    name:    'edited',
    message: 'Edit:',
    default: currentText,
  }]);
  return edited.trim();
}

/**
 * Presents the collected entries for review. The user may edit the rephrased
 * text of any entry or delete entries before proceeding.
 *
 * @param {object[]} entries
 * @returns {Promise<object[]>} - The (possibly modified) entries array.
 */
export async function reviewEntries(entries) {
  if (entries.length === 0) return entries;

  let reviewing = true;
  while (reviewing) {
    console.log('');
    console.log(chalk.bold('  Collected entries:'));
    entries.forEach((e, i) => {
      console.log(`  ${chalk.gray(`${i + 1}.`)} ${chalk.dim(`[${e.type}]`)} ${e.rephrased ?? e.raw}`);
    });
    console.log('');

    const { action } = await inquirer.prompt([{
      type:    'list',
      name:    'action',
      message: 'What would you like to do?',
      choices: [
        { name: '✏️   Edit an entry',    value: 'edit'   },
        { name: '🗑   Delete an entry',  value: 'delete' },
        { name: '✔  Done reviewing',    value: 'done'   },
      ],
    }]);

    if (action === 'done') {
      reviewing = false;
      break;
    }

    const { idx } = await inquirer.prompt([{
      type:    'list',
      name:    'idx',
      message: action === 'edit' ? 'Which entry would you like to edit?' : 'Which entry would you like to delete?',
      choices: entries.map((e, i) => ({
        name:  `${chalk.gray(`${i + 1}.`)} ${chalk.dim(`[${e.type}]`)} ${e.rephrased ?? e.raw}`,
        value: i,
      })),
    }]);

    if (action === 'delete') {
      entries = entries.filter((_, i) => i !== idx);
      if (entries.length === 0) {
        reviewing = false;
      }
    }

    if (action === 'edit') {
      const entry  = entries[idx];
      const { field } = await inquirer.prompt([{
        type:    'list',
        name:    'field',
        message: 'Edit which field?',
        choices: [
          { name: 'Rephrased text (shown in CHANGELOG.md)',     value: 'rephrased'      },
          { name: 'Raw original message',                       value: 'raw'            },
          ...(entry.includeInPublic
            ? [{ name: 'Public release notes text',             value: 'publicRephrased' }]
            : []),
        ],
      }]);

      const { edited } = await inquirer.prompt([{
        type:    'input',
        name:    'edited',
        message: 'Edit:',
        default: entry[field],
      }]);

      entries = entries.map((e, i) => i === idx ? { ...e, [field]: edited.trim() } : e);
    }
  }

  return entries;
}

// ─── Public Release Notes ─────────────────────────────────────────────────────

/**
 * Asks the user about public Release Notes inclusion for a single entry.
 *
 * When suggestion is non-null, the LLM result is displayed for review.
 * When suggestion is null, the user is asked whether to call the LLM,
 * write the text manually, or exclude.
 *
 * Returns one of:
 *   { action: 'call-llm' }              — caller should call LLM then invoke again with suggestion
 *   { action: 'include', text: string } — include with this text
 *   { action: 'manual' }                — user wants to write text manually
 *   { action: 'exclude' }               — do not include in release notes
 *
 * @param {object|null} suggestion  - Pre-computed LLM suggestion, or null.
 * @returns {Promise<{ action: string, text?: string }>}
 */
export async function askPublicInclusion(suggestion) {
  console.log('');
  console.log(chalk.bold('  Release Notes (public):'));

  // ── Path A: LLM suggestion already available ──────────────────────────────
  if (suggestion) {
    const isInclude = suggestion.recommendation === 'include';
    console.log(`  LLM suggests: ${isInclude ? chalk.green('include') : chalk.yellow('exclude')}  ${chalk.gray('— ' + suggestion.reason)}`);
    if (suggestion.publicRephrased) {
      console.log(`  Public text:  ${chalk.white(suggestion.publicRephrased)}`);
    }
    console.log('');

    const { choice } = await inquirer.prompt([{
      type:    'list',
      name:    'choice',
      message: 'Include in public Release Notes?',
      default: isInclude ? 'use-suggestion' : 'exclude',
      choices: [
        { name: '✅  Yes, use suggested text',   value: 'use-suggestion' },
        { name: '✏️   Yes, but I will rephrase',  value: 'manual'         },
        { name: '🚫  No, dev changelog only',     value: 'exclude'        },
      ],
    }]);

    if (choice === 'use-suggestion') return { action: 'include', text: suggestion.publicRephrased };
    if (choice === 'manual')         return { action: 'manual' };
    return { action: 'exclude' };
  }

  // ── Path B: no suggestion yet, ask what to do ─────────────────────────────
  console.log('');
  const { choice } = await inquirer.prompt([{
    type:    'list',
    name:    'choice',
    message: 'Include in public Release Notes?',
    default: 'exclude',
    choices: [
      { name: '✨  Ask the LLM for a suggestion',  value: 'call-llm' },
      { name: '✏️   Write the text myself',         value: 'manual'   },
      { name: '🚫  No — dev changelog only',        value: 'exclude'  },
    ],
  }]);

  return { action: choice };
}

// ─── Version Bump ─────────────────────────────────────────────────────────────

/**
 * Prompts for a pre-release channel identifier.
 *
 * @returns {Promise<string|null|'__back'>}
 */
export async function askPreReleaseChannel() {
  const { choice } = await inquirer.prompt([{
    type:    'list',
    name:    'choice',
    message: 'Release type:',
    default: null,
    choices: [
      { name: '🏁  Stable',                  value: null         },
      { name: '🔴  Alpha',                   value: 'alpha'      },
      { name: '🟡  Beta',                    value: 'beta'       },
      { name: '🟢  Release Candidate (rc)',  value: 'rc'         },
      { name: '⚙️   Custom tag',              value: '__custom__' },
      BACK,
    ],
  }]);

  if (choice === '__back')     return '__back';
  if (choice !== '__custom__') return choice;

  const { custom } = await inquirer.prompt([{
    type:     'input',
    name:     'custom',
    message:  'Pre-release tag:',
    validate: (v) => /^[a-z0-9-]+$/.test(v.trim()) || 'Lowercase letters, numbers, hyphens only.',
  }]);
  return custom.trim();
}

/**
 * Confirms or overrides the calculated version bump with the user.
 *
 * @param {string}      currentVersion
 * @param {string}      nextVersion
 * @param {string}      baseType
 * @param {string|null} preReleaseId
 * @returns {Promise<'yes'|'override'|'already-bumped'|'__back'>}
 */
export async function confirmVersionBump(currentVersion, nextVersion, baseType, preReleaseId) {
  const label = preReleaseId ? `pre-${baseType} (${preReleaseId})` : baseType;
  if (baseType === 'major') {
    console.log(chalk.gray('  ℹ  Major bump auto-calculated from a Removed entry.'));
  }
  const { confirmed } = await inquirer.prompt([{
    type:    'list',
    name:    'confirmed',
    message: `Bump version: ${chalk.yellow(currentVersion)} → ${chalk.green(nextVersion)}  [${label}]`,
    choices: [
      { name: '✔  Yes, proceed',                                              value: 'yes'            },
      { name: '✏️   Override bump level',                                      value: 'override'       },
      { name: `📌  Already bumped — use current version (${currentVersion})`, value: 'already-bumped' },
      BACK,
    ],
  }]);
  return confirmed;
}

/**
 * Prompts the user to explicitly choose a semver bump level.
 *
 * @returns {Promise<'major'|'minor'|'patch'|'__back'>}
 */
export async function askBumpLevel() {
  const { level } = await inquirer.prompt([{
    type:    'list',
    name:    'level',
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

// ─── LLM Fallback ─────────────────────────────────────────────────────────────

/**
 * Prompts the user to choose how to handle an LLM provider failure.
 *
 * @returns {Promise<'raw'|'clipboard'|'abort'>}
 */
export async function askLLMFallback() {
  const { choice } = await inquirer.prompt([{
    type:    'list',
    name:    'choice',
    message: 'LLM provider is unreachable. How would you like to proceed?',
    choices: [
      { name: '📝  Continue with raw, unpolished messages',                        value: 'raw'       },
      { name: '📋  Smart Copy — copy full context to clipboard for a web LLM',    value: 'clipboard' },
      { name: '✖   Abort this session',                                            value: 'abort'     },
    ],
  }]);
  return choice;
}

/**
 * Prompts the user to paste back a JSON result from a web LLM.
 *
 * @returns {Promise<string>}
 */
export async function askPasteResult() {
  const { result } = await inquirer.prompt([{
    type:    'input',
    name:    'result',
    message: 'Paste JSON result from web LLM:',
  }]);
  return result.trim();
}

// ─── Final Confirmation ───────────────────────────────────────────────────────

/**
 * Displays a pre-execution summary and prompts for final confirmation.
 *
 * @param {string} summary
 * @returns {Promise<boolean|'__back'>}
 */
export async function confirmFinalAction(summary) {
  console.log(summary);
  const { confirmed } = await inquirer.prompt([{
    type:    'list',
    name:    'confirmed',
    message: 'Everything looks good. Proceed?',
    choices: [
      { name: '🚀  Yes, execute', value: true    },
      { name: '✖  Cancel',        value: false   },
      BACK,
    ],
  }]);
  return confirmed;
}
