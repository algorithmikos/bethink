#!/usr/bin/env node

import chalk from 'chalk';
import { resolve } from 'path';
import {
  askModel,
  askReleaseMode,
  askBranch,
  askResumeDraft,
  askRollbackStrategy,
  askEntryAction,
  askMessage,
  askRephrasedReview,
  askCommitTagReview,
  askPreRelease,
  confirmVersionBump,
  askOllamaFallback,
  confirmFinalAction,
} from '../src/prompts.js';
import { readPackageJson, calculateNextVersion, writeNewVersion } from '../src/versioning.js';
import { writeChangelog } from '../src/changelog.js';
import { checkOllamaHealth, rephraseMessage, generateCommitAndTag } from '../src/ollama.js';
import {
  gitAddAll,
  gitCommit,
  gitTag,
  gitRevert,
  gitResetSoft,
  getLastCommitHash,
  gitCheckout,
  gitCheckoutNew,
  getCurrentBranch,
  getLocalBranches,
  isGitRepo,
} from '../src/git.js';
import { loadConfig } from '../src/config.js';
import { loadDrafts, saveDraft, clearDrafts, DRAFTS_PATH } from '../src/drafts.js';

const typeIcon = { feature: '✨', fix: '🐛', major: '💥' };

// ─── Helpers ──────────────────────────────────────────────────────────────────

function printBanner() {
  console.log('');
  console.log(chalk.bold.cyan('  bethink') + chalk.gray('  — release assistant'));
  console.log(chalk.gray('  ─────────────────────────────────'));
  console.log('');
}

function printEntries(entries) {
  if (entries.length === 0) return;
  console.log(chalk.bold('  Logged so far:'));
  entries.forEach((e, i) => {
    console.log(
      `  ${chalk.gray(`${i + 1}.`)} ${typeIcon[e.type]} ${chalk.dim(`[${e.type}]`)} ${e.rephrased}`
    );
  });
  console.log('');
}

function buildSummary({ mode, nextVersion, branch, entries, commitMessage, tagMessage }) {
  const lines = [
    '',
    chalk.bold('  ── Summary ──────────────────────────────────────'),
    '',
    `  ${chalk.bold('Mode')}            ${
      mode === 'commit' ? chalk.blue('Commit only')
      : mode === 'tag'  ? chalk.magenta('Tag only')
      :                   chalk.cyan('Commit + Tag')
    }`,
  ];

  if (branch)      lines.push(`  ${chalk.bold('Branch')}          ${chalk.cyan(branch)}`);
  if (nextVersion) lines.push(`  ${chalk.bold('Version')}         ${chalk.cyan(`v${nextVersion}`)}`);

  lines.push('', chalk.bold('  Entries:'));
  entries.forEach((e) =>
    lines.push(`    ${typeIcon[e.type]} ${chalk.dim(`[${e.type}]`)} ${e.rephrased}`)
  );

  if (commitMessage) {
    lines.push('', chalk.bold('  Commit message:'), `    ${chalk.yellow(commitMessage)}`);
  }
  if (tagMessage) {
    lines.push('', chalk.bold('  Tag message:'), `    ${chalk.yellow(tagMessage)}`);
  }

  lines.push('', chalk.gray('  ─────────────────────────────────────────────────'));
  return lines.join('\n');
}

// ─── LLM retry helpers ────────────────────────────────────────────────────────

async function rephraseWithRetry(raw, type, models, activeModel) {
  let model = activeModel;

  while (true) {
    process.stdout.write(chalk.gray(`  Polishing with ${chalk.cyan(model)}...`));
    let rephrased;
    try {
      rephrased = await rephraseMessage(raw, type, model);
      process.stdout.write(chalk.green(' ✔\n'));
    } catch (err) {
      process.stdout.write(chalk.red(' ✖\n'));
      console.log(chalk.yellow(`  LLM error: ${err.message}. Keeping raw message.`));
      return { rephrased: raw, model };
    }

    console.log('');
    const { decision, newModel } = await askRephrasedReview(rephrased, models, model);
    model = newModel;
    if (decision === 'keep') return { rephrased, model };
  }
}

async function generateCommitTagWithRetry(entries, models, activeModel, includeTag) {
  let model = activeModel;
  const fallback = {
    commitMessage: entries.map((e) => `${e.type}: ${e.rephrased}`).join('; '),
    tagMessage: includeTag ? entries.map((e) => e.rephrased).join(' ') : null,
  };

  while (true) {
    process.stdout.write(chalk.gray(`  Generating messages with ${chalk.cyan(model)}...`));
    let result;
    try {
      result = await generateCommitAndTag(entries, model, includeTag);
      process.stdout.write(chalk.green(' ✔\n'));
    } catch (err) {
      process.stdout.write(chalk.red(' ✖\n'));
      console.log(chalk.yellow(`  LLM error: ${err.message}. Using fallback messages.`));
      return fallback;
    }

    const { decision, newModel } = await askCommitTagReview(
      result.commitMessage,
      includeTag ? result.tagMessage : null,
      models,
      model,
    );
    model = newModel;
    if (decision === 'keep') return result;
  }
}

// ─── Shared: collect entries ──────────────────────────────────────────────────

async function collectEntries(existingEntries, ollamaOk, models, activeModel, projectRoot, activeBranch) {
  let entries = [...existingEntries];

  while (true) {
    printEntries(entries);
    const action = await askEntryAction(entries.length > 0);

    if (action === 'proceed') break;

    if (action === 'save') {
      await saveDraft(projectRoot, activeBranch, entries, 'pending');
      console.log('');
      console.log(chalk.green(`  ✔  ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} saved to drafts.`));
      console.log(chalk.gray(`  Stored in: ${DRAFTS_PATH}`));
      console.log(chalk.gray("  Run bethink again when you're ready to continue."));
      console.log(chalk.gray('  Run bethink --drafts to view saved entries.'));
      console.log('');
      process.exit(0);
    }

    const raw = await askMessage(action);
    console.log('');

    let rephrased = raw;
    if (ollamaOk) {
      const result = await rephraseWithRetry(raw, action, models, activeModel);
      rephrased = result.rephrased;
    }

    entries.push({ type: action, raw, rephrased });
    console.log('');
  }

  return entries;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  printBanner();

  const projectRoot = resolve(process.cwd());
  const currentBranch = getCurrentBranch();

  // ── --drafts flag ──
  if (process.argv.includes('--drafts')) {
    const draft = await loadDrafts(projectRoot, currentBranch);

    if (!draft) {
      console.log(chalk.gray(`  No saved drafts for this project on branch ${chalk.cyan(currentBranch)}.`));
      console.log(chalk.gray(`  File: ${DRAFTS_PATH}`));
    } else {
      const shortHash1 = draft.commitHash?.slice(0, 7) ?? '';
      const statusLabel = draft.status === 'committed'
        ? chalk.green('committed  ') + chalk.gray('(' + shortHash1 + ')')
        : chalk.yellow('pending');
      console.log(chalk.bold('  Saved draft for this project  ') + chalk.gray(`(${DRAFTS_PATH})`));
      console.log(`  Status: ${statusLabel}`);
      if (draft.savedAt) console.log(`  Saved:  ${chalk.gray(new Date(draft.savedAt).toLocaleString())}`);
      console.log('');
      draft.entries.forEach((e, i) => {
        console.log(`  ${chalk.gray(`${i + 1}.`)} ${typeIcon[e.type]} ${chalk.dim(`[${e.type}]`)}`);
        console.log(`     ${chalk.white(e.rephrased)}`);
        console.log(`     ${chalk.gray('raw: ' + e.raw)}`);
        console.log('');
      });
    }
    console.log('');
    process.exit(0);
  }

  // ── Guards ──
  if (!isGitRepo()) {
    console.error(chalk.red('  ✖  Not a git repository. Run bethink from your project root.'));
    process.exit(1);
  }

  let pkg;
  try {
    pkg = await readPackageJson();
  } catch (err) {
    console.error(chalk.red(`  ✖  ${err.message}`));
    process.exit(1);
  }

  const currentVersion = pkg.version;

  console.log(`  ${chalk.bold('Project:')}  ${chalk.cyan(pkg.name ?? 'unknown')}`);
  console.log(`  ${chalk.bold('Version:')}  ${chalk.cyan(currentVersion)}`);
  console.log('');

  // ── Model selection ──
  const config = await loadConfig();
  const models = config.models;
  const activeModel = await askModel(models);
  console.log('');

  // ── Release mode ──
  const mode = await askReleaseMode();
  console.log('');

  // ── Branch management ──
  const allBranches = getLocalBranches();
  const { action: branchAction, branch: targetBranch } = await askBranch(currentBranch, allBranches);

  if (branchAction === 'switch') {
    try {
      gitCheckout(targetBranch);
      console.log(chalk.green(`  ✔  Switched to branch ${chalk.cyan(targetBranch)}`));
    } catch (err) {
      console.error(chalk.red(`  ✖  Failed to switch branch: ${err.message}`));
      process.exit(1);
    }
  } else if (branchAction === 'create') {
    try {
      gitCheckoutNew(targetBranch);
      console.log(chalk.green(`  ✔  Created and switched to branch ${chalk.cyan(targetBranch)}`));
    } catch (err) {
      console.error(chalk.red(`  ✖  Failed to create branch: ${err.message}`));
      process.exit(1);
    }
  }

  const activeBranch = branchAction === 'stay' ? currentBranch : targetBranch;
  console.log(chalk.gray(`  Active branch: ${chalk.cyan(activeBranch)}`));
  console.log('');

  // ── Ollama health check ──
  const ollamaOk = await checkOllamaHealth();
  console.log(ollamaOk
    ? chalk.green('  ✔  Ollama is running.')
    : chalk.yellow('  ⚠  Ollama is not reachable at localhost:11434.')
  );
  console.log('');

  // ── Draft handling ──
  let entries = [];
  const savedDraft = await loadDrafts(projectRoot, activeBranch);

  if (savedDraft) {
    const draftChoice = await askResumeDraft(savedDraft);

    if (draftChoice === 'rollback') {
      const strategy = await askRollbackStrategy();
      console.log('');
      try {
        if (strategy === 'revert') {
          process.stdout.write(chalk.gray(`  Reverting commit ${savedDraft.commitHash.slice(0, 7)}...`));
          gitRevert(savedDraft.commitHash);
          console.log(chalk.green(' ✔'));
        } else {
          process.stdout.write(chalk.gray('  Resetting last commit (soft)...'));
          gitResetSoft();
          console.log(chalk.green(' ✔'));
        }
        await clearDrafts(projectRoot, activeBranch);
        console.log(chalk.green('  ✔  Draft cleared.'));
        console.log('');
        console.log(chalk.bold.green('  Rollback complete.'));
      } catch (err) {
        console.log('');
        console.error(chalk.red(`  ✖  Rollback failed: ${err.message}`));
      }
      console.log('');
      process.exit(0);
    }

    if (draftChoice === 'resume') {
      entries = savedDraft.entries;
      const label = savedDraft.status === 'committed'
        ? chalk.green('resumed  ') + chalk.gray('(previously committed at ' + (savedDraft.commitHash?.slice(0, 7) ?? '') + ')')
        : chalk.yellow('resumed (pending)');
      console.log(`  ✔  ${label}\n`);
    } else {
      // discard
      await clearDrafts(projectRoot, activeBranch);
      console.log(chalk.gray('  Drafts discarded. Starting fresh.\n'));
    }
  }

  // ── Collect entries ──
  entries = await collectEntries(entries, ollamaOk, models, activeModel, projectRoot, activeBranch);

  if (entries.length === 0) {
    console.log(chalk.yellow('  No entries logged. Exiting.'));
    process.exit(0);
  }

  // ── Generate LLM messages ──
  const includeTag = mode === 'tag' || mode === 'both';
  const includeCommit = mode === 'commit' || mode === 'both';

  let commitMessage = entries.map((e) => `${e.type}: ${e.rephrased}`).join('; ');
  let tagMessage = includeTag ? entries.map((e) => e.rephrased).join(' ') : null;

  if (ollamaOk) {
    console.log('');
    const result = await generateCommitTagWithRetry(entries, models, activeModel, includeTag);
    if (includeCommit) commitMessage = result.commitMessage;
    if (includeTag)    tagMessage    = result.tagMessage;
  } else {
    const useFallback = await askOllamaFallback();
    if (!useFallback) {
      console.log(chalk.yellow('  Exiting. Start Ollama and try again.'));
      process.exit(0);
    }
  }

  // ── Version bump (tag modes only) ──
  let nextVersion = null;

  if (includeTag) {
    const preRelease = await askPreRelease();
    console.log('');
    const versionResult = calculateNextVersion(currentVersion, entries, preRelease);
    nextVersion = versionResult.nextVersion;
    const confirmed = await confirmVersionBump(
      currentVersion, nextVersion, versionResult.baseType, preRelease
    );
    if (!confirmed) {
      console.log(chalk.yellow('  Version bump cancelled. Exiting.'));
      process.exit(0);
    }
  }

  // ── Final summary + confirm ──
  const summary = buildSummary({
    mode,
    nextVersion,
    branch: activeBranch,
    entries,
    commitMessage: includeCommit ? commitMessage : null,
    tagMessage,
  });
  const proceed = await confirmFinalAction(summary);

  if (!proceed) {
    console.log(chalk.yellow('  Cancelled. Nothing was written.'));
    process.exit(0);
  }

  // ── Execute ──
  console.log('');

  try {
    if (includeTag) {
      process.stdout.write(chalk.gray('  Writing changelog...'));
      await writeChangelog(nextVersion, entries);
      console.log(chalk.green(' ✔'));

      process.stdout.write(chalk.gray('  Bumping package.json...'));
      await writeNewVersion(nextVersion);
      console.log(chalk.green(' ✔'));
    }

    if (includeCommit) {
      process.stdout.write(chalk.gray('  Running git add ...'));
      gitAddAll();
      console.log(chalk.green(' ✔'));

      process.stdout.write(chalk.gray('  Committing...'));
      gitCommit(commitMessage);
      console.log(chalk.green(' ✔'));

      const hash = getLastCommitHash();

      if (mode === 'commit') {
        // Save entries as a committed draft so they feed into changelog + tag later
        await saveDraft(projectRoot, activeBranch, entries, 'committed', hash);
        console.log('');
        console.log(chalk.bold.green('  ✔  Committed successfully!'));
        console.log(chalk.gray(`  Hash: ${hash.slice(0, 7)}`));
        console.log(chalk.gray(`  Entries saved to drafts for when you're ready to tag.`));
        console.log(chalk.gray(`  File: ${DRAFTS_PATH}`));
        console.log('');
        process.exit(0);
      }
    }

    if (includeTag) {
      // tag-only: git add + commit the version bump files first
      if (mode === 'tag') {
        process.stdout.write(chalk.gray('  Staging version files...'));
        gitAddAll();
        console.log(chalk.green(' ✔'));

        process.stdout.write(chalk.gray('  Committing version bump...'));
        gitCommit(`chore: bump version to ${nextVersion}`);
        console.log(chalk.green(' ✔'));
      }

      process.stdout.write(chalk.gray(`  Tagging v${nextVersion}...`));
      gitTag(nextVersion, tagMessage);
      console.log(chalk.green(' ✔'));
    }

    await clearDrafts(projectRoot, activeBranch);

    console.log('');
    if (mode === 'both') {
      console.log(chalk.bold.green(`  🎉  Released v${nextVersion} successfully!`));
    } else if (mode === 'tag') {
      console.log(chalk.bold.green(`  🏷   Tagged v${nextVersion} successfully!`));
    }
    console.log(chalk.gray(`  Branch: ${activeBranch}`));
    console.log(chalk.gray("  Don't forget to push: git push && git push --tags"));
    console.log('');
  } catch (err) {
    console.log('');
    console.error(chalk.red(`  ✖  ${err.message}`));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(chalk.red(`\n  Unexpected error: ${err.message}`));
  process.exit(1);
});
