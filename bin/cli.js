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
  askRephraseChoice,
  askRephrasedReview,
  askCommitTagReview,
  askPreRelease,
  confirmVersionBump,
  askBumpLevel,
  askOllamaFallback,
  confirmFinalAction,
  ENTRY_TYPES,
} from '../src/prompts.js';
import { readPackageJson, calculateNextVersion, writeNewVersion } from '../src/versioning.js';
import { writeChangelog } from '../src/changelog.js';
import { checkOllamaHealth, rephraseMessage, generateCommitAndTag, startSpinner } from '../src/ollama.js';
import {
  gitAddAll, gitCommit, gitTag, gitRevert, gitResetSoft,
  getLastCommitHash, gitCheckout, gitCheckoutNew,
  getCurrentBranch, getLocalBranches, isGitRepo,
} from '../src/git.js';
import { loadConfig } from '../src/config.js';
import { loadDrafts, saveDraft, clearDrafts, DRAFTS_PATH } from '../src/drafts.js';

const typeIcon = Object.fromEntries(Object.entries(ENTRY_TYPES).map(([k, v]) => [k, v.icon]));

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
    console.log(`  ${chalk.gray(`${i + 1}.`)} ${typeIcon[e.type]} ${chalk.dim(`[${e.type}]`)} ${e.rephrased}`);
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
  entries.forEach((e) => lines.push(`    ${typeIcon[e.type]} ${chalk.dim(`[${e.type}]`)} ${e.rephrased}`));
  if (commitMessage) lines.push('', chalk.bold('  Commit message:'), `    ${chalk.yellow(commitMessage)}`);
  if (tagMessage)    lines.push('', chalk.bold('  Tag message:'),    `    ${chalk.yellow(tagMessage)}`);
  lines.push('', chalk.gray('  ─────────────────────────────────────────────────'));
  return lines.join('\n');
}

// ─── States ───────────────────────────────────────────────────────────────────

const S = {
  MODEL:          'MODEL',
  MODE:           'MODE',
  BRANCH:         'BRANCH',
  DRAFT:          'DRAFT',
  ENTRIES:        'ENTRIES',
  MESSAGES:       'MESSAGES',
  RELEASE_TYPE:   'RELEASE_TYPE',
  VERSION:        'VERSION',
  FINAL:          'FINAL',
  EXECUTE:        'EXECUTE',
  DONE:           'DONE',
};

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
      const shortHash = draft.commitHash?.slice(0, 7) ?? '';
      const statusLabel = draft.status === 'committed'
        ? chalk.green('committed  ') + chalk.gray('(' + shortHash + ')')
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
  try { pkg = await readPackageJson(); }
  catch (err) {
    console.error(chalk.red(`  ✖  ${err.message}`));
    process.exit(1);
  }

  const currentVersion = pkg.version;
  console.log(`  ${chalk.bold('Project:')}  ${chalk.cyan(pkg.name ?? 'unknown')}`);
  console.log(`  ${chalk.bold('Version:')}  ${chalk.cyan(currentVersion)}`);
  console.log('');

  // ── Ollama health check (once, up front) ──
  const ollamaOk = await checkOllamaHealth();
  console.log(ollamaOk
    ? chalk.green('  ✔  Ollama is running.')
    : chalk.yellow('  ⚠  Ollama is not reachable at localhost:11434.')
  );
  console.log('');

  // ── State machine context ──
  const ctx = {
    models: [],
    activeModel: null,
    mode: null,
    activeBranch: null,
    entries: [],
    commitMessage: null,
    tagMessage: null,
    nextVersion: null,
    preRelease: null,
    baseType: null,
    overrideBump: null,
  };

  // ─── State machine loop ───────────────────────────────────────────────────

  let state = S.MODEL;

  while (state !== S.DONE) {
    switch (state) {

      // ── Model selection ──────────────────────────────────────────────────
      case S.MODEL: {
        const config = await loadConfig();
        ctx.models = config.models;
        ctx.activeModel = await askModel(ctx.models);
        console.log('');
        state = S.MODE;
        break;
      }

      // ── Release mode ─────────────────────────────────────────────────────
      case S.MODE: {
        const result = await askReleaseMode(/* goBack = */ false);
        if (result === '__back') { state = S.MODEL; break; }
        ctx.mode = result;
        console.log('');
        state = S.BRANCH;
        break;
      }

      // ── Branch management ────────────────────────────────────────────────
      case S.BRANCH: {
        const allBranches = getLocalBranches();
        const result = await askBranch(currentBranch, allBranches);
        if (result.action === '__back') { state = S.MODE; break; }

        if (result.action === 'switch') {
          try {
            gitCheckout(result.branch);
            console.log(chalk.green(`  ✔  Switched to branch ${chalk.cyan(result.branch)}`));
          } catch (err) {
            console.error(chalk.red(`  ✖  Failed to switch branch: ${err.message}`));
            break; // stay on BRANCH state
          }
        } else if (result.action === 'create') {
          try {
            gitCheckoutNew(result.branch);
            console.log(chalk.green(`  ✔  Created and switched to branch ${chalk.cyan(result.branch)}`));
          } catch (err) {
            console.error(chalk.red(`  ✖  Failed to create branch: ${err.message}`));
            break; // stay on BRANCH state
          }
        }

        ctx.activeBranch = result.action === 'stay' ? currentBranch : result.branch;
        console.log(chalk.gray(`  Active branch: ${chalk.cyan(ctx.activeBranch)}`));
        console.log('');
        state = S.DRAFT;
        break;
      }

      // ── Draft handling ───────────────────────────────────────────────────
      case S.DRAFT: {
        ctx.entries = [];
        const savedDraft = await loadDrafts(projectRoot, ctx.activeBranch);

        if (!savedDraft) { state = S.ENTRIES; break; }

        const draftChoice = await askResumeDraft(savedDraft);

        if (draftChoice === '__back') { state = S.BRANCH; break; }

        if (draftChoice === 'rollback') {
          const strategy = await askRollbackStrategy();
          console.log('');
          try {
            if (strategy === 'revert') {
              const spinner = startSpinner(`Reverting commit ${savedDraft.commitHash.slice(0, 7)}...`);
              gitRevert(savedDraft.commitHash);
              spinner.stop(true);
            } else {
              const spinner = startSpinner('Resetting last commit (soft)...');
              gitResetSoft();
              spinner.stop(true);
            }
            await clearDrafts(projectRoot, ctx.activeBranch);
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
          ctx.entries = savedDraft.entries;
          const label = savedDraft.status === 'committed'
            ? chalk.green('resumed  ') + chalk.gray('(previously committed at ' + (savedDraft.commitHash?.slice(0, 7) ?? '') + ')')
            : chalk.yellow('resumed (pending)');
          console.log(`  ✔  ${label}\n`);
        } else {
          await clearDrafts(projectRoot, ctx.activeBranch);
          console.log(chalk.gray('  Drafts discarded. Starting fresh.\n'));
        }

        state = S.ENTRIES;
        break;
      }

      // ── Entry collection loop ────────────────────────────────────────────
      case S.ENTRIES: {
        printEntries(ctx.entries);
        const action = await askEntryAction(ctx.entries.length > 0);

        if (action === '__back') {
          ctx.entries = []; // discard session entries, not saved drafts
          state = S.BRANCH;
          break;
        }

        if (action === 'proceed') {
          if (ctx.entries.length === 0) {
            console.log(chalk.yellow('  No entries logged. Add at least one before proceeding.\n'));
            break; // stay on ENTRIES
          }
          state = S.MESSAGES;
          break;
        }

        if (action === 'save') {
          await saveDraft(projectRoot, ctx.activeBranch, ctx.entries, 'pending');
          console.log('');
          console.log(chalk.green(`  ✔  ${ctx.entries.length} entr${ctx.entries.length === 1 ? 'y' : 'ies'} saved to drafts.`));
          console.log(chalk.gray(`  Stored in: ${DRAFTS_PATH}`));
          console.log(chalk.gray("  Run bethink again when you're ready to continue."));
          console.log(chalk.gray('  Run bethink --drafts to view saved entries.'));
          console.log('');
          process.exit(0);
        }

        // It's an entry type — collect message + optional rephrase
        const raw = await askMessage(action);
        console.log('');

        let rephrased = raw;

        if (ollamaOk) {
          const rephraseChoice = await askRephraseChoice();

          if (rephraseChoice === 'rephrase') {
            let model = ctx.activeModel;
            let done = false;

            while (!done) {
              const spinner = startSpinner(`Rephrasing with ${model}...`);
              let result;
              try {
                result = await rephraseMessage(raw, action, model);
                spinner.stop(true);
              } catch (err) {
                spinner.stop(false);
                console.log(chalk.yellow(`  LLM error: ${err.message}`));
                const { decision, newModel } = await askLLMError(ctx.models, model);
                if (decision === 'retry') { model = newModel; continue; }
                if (decision === 'raw')   { done = true; break; }
                if (decision === '__back') { break; } // back = skip rephrase entirely
              }

              if (result) {
                console.log('');
                console.log(`  → ${chalk.white(result)}`);
                console.log('');
                const { decision, newModel } = await askRephrasedReview(ctx.models, model);
                model = newModel;
                if (decision === 'keep') { rephrased = result; done = true; }
                // retry: loop again
              }
            }
          }
        }

        ctx.entries.push({ type: action, raw, rephrased });
        console.log('');
        // Stay on ENTRIES state for next entry
        break;
      }

      // ── Generate commit + tag messages ───────────────────────────────────
      case S.MESSAGES: {
        const includeTag    = ctx.mode === 'tag'  || ctx.mode === 'both';
        const includeCommit = ctx.mode === 'commit' || ctx.mode === 'both';

        // Fallback values
        ctx.commitMessage = ctx.entries.map((e) => `${e.type}: ${e.raw}`).join('; ');
        ctx.tagMessage    = includeTag ? ctx.entries.map((e) => e.raw).join('. ') : null;

        if (!ollamaOk) {
          const useFallback = await askOllamaFallback();
          if (!useFallback) { state = S.ENTRIES; break; }
          state = includeTag ? S.RELEASE_TYPE : S.FINAL;
          break;
        }

        let model = ctx.activeModel;
        let generated = false;

        while (!generated) {
          const spinner = startSpinner(`Generating messages with ${model}...`);
          let result;
          try {
            result = await generateCommitAndTag(ctx.entries, model, includeTag);
            spinner.stop(true);
          } catch (err) {
            spinner.stop(false);
            console.log(chalk.yellow(`  LLM error: ${err.message}`));
            const { decision, newModel } = await askLLMError(ctx.models, model);
            if (decision === 'retry')   { model = newModel; continue; }
            if (decision === 'raw')     { generated = true; break; } // use fallback
            if (decision === '__back')  { state = S.ENTRIES; break; }
          }

          if (result) {
            console.log('');
            console.log('  Commit message:');
            console.log(`    ${chalk.yellow(result.commitMessage)}`);
            if (includeTag && result.tagMessage) {
              console.log('');
              console.log('  Tag message:');
              console.log(`    ${chalk.yellow(result.tagMessage)}`);
            }
            console.log('');

            const { decision, newModel } = await askCommitTagReview(ctx.models, model);
            model = newModel;

            if (decision === 'keep') {
              if (includeCommit) ctx.commitMessage = result.commitMessage;
              if (includeTag)    ctx.tagMessage    = result.tagMessage;
              generated = true;
            } else if (decision === '__back') {
              state = S.ENTRIES;
              break;
            }
            // retry: loop again
          }
        }

        if (state === S.ENTRIES) break; // went back
        state = includeTag ? S.RELEASE_TYPE : S.FINAL;
        break;
      }

      // ── Pre-release type ─────────────────────────────────────────────────
      case S.RELEASE_TYPE: {
        const result = await askPreRelease();
        if (result === '__back') { state = S.MESSAGES; break; }
        ctx.preRelease = result;
        console.log('');
        state = S.VERSION;
        break;
      }

      // ── Version bump confirmation ────────────────────────────────────────
      case S.VERSION: {
        // ctx.overrideBump is null normally, or 'major'/'minor'/'patch' if user overrode
        const { nextVersion, baseType } = calculateNextVersion(
          currentVersion, ctx.entries, ctx.preRelease, ctx.overrideBump ?? null
        );
        ctx.nextVersion = nextVersion;
        ctx.baseType    = baseType;

        const confirmed = await confirmVersionBump(currentVersion, nextVersion, baseType, ctx.preRelease);

        if (confirmed === '__back') { state = S.RELEASE_TYPE; break; }

        if (confirmed === 'override') {
          const level = await askBumpLevel();
          if (level === '__back') break; // stay on VERSION, re-show bump
          ctx.overrideBump = level;
          break; // loop VERSION again with new override
        }

        // 'yes'
        ctx.overrideBump = null; // reset for future runs
        state = S.FINAL;
        break;
      }

      // ── Final summary + confirm ──────────────────────────────────────────
      case S.FINAL: {
        const includeCommit = ctx.mode === 'commit' || ctx.mode === 'both';
        const summary = buildSummary({
          mode: ctx.mode,
          nextVersion: ctx.nextVersion,
          branch: ctx.activeBranch,
          entries: ctx.entries,
          commitMessage: includeCommit ? ctx.commitMessage : null,
          tagMessage: ctx.tagMessage,
        });
        const confirmed = await confirmFinalAction(summary);
        if (confirmed === '__back') { state = S.MESSAGES; break; }
        if (!confirmed) {
          console.log(chalk.yellow('  Cancelled. Nothing was written.'));
          process.exit(0);
        }
        state = S.EXECUTE;
        break;
      }

      // ── Execute ──────────────────────────────────────────────────────────
      case S.EXECUTE: {
        const includeTag    = ctx.mode === 'tag'  || ctx.mode === 'both';
        const includeCommit = ctx.mode === 'commit' || ctx.mode === 'both';
        console.log('');

        try {
          if (includeTag) {
            const s1 = startSpinner('Writing changelog...');
            await writeChangelog(ctx.nextVersion, ctx.entries);
            s1.stop(true);

            const s2 = startSpinner('Bumping package.json...');
            await writeNewVersion(ctx.nextVersion);
            s2.stop(true);
          }

          if (includeCommit) {
            const s3 = startSpinner('Running git add ...');
            gitAddAll();
            s3.stop(true);

            const s4 = startSpinner('Committing...');
            gitCommit(ctx.commitMessage);
            s4.stop(true);

            const hash = getLastCommitHash();

            if (ctx.mode === 'commit') {
              await saveDraft(projectRoot, ctx.activeBranch, ctx.entries, 'committed', hash);
              console.log('');
              console.log(chalk.bold.green('  ✔  Committed successfully!'));
              console.log(chalk.gray(`  Hash: ${hash.slice(0, 7)}`));
              console.log(chalk.gray("  Entries saved to drafts for when you're ready to tag."));
              console.log(chalk.gray(`  File: ${DRAFTS_PATH}`));
              console.log('');
              process.exit(0);
            }
          }

          if (includeTag) {
            if (ctx.mode === 'tag') {
              const s5 = startSpinner('Staging version files...');
              gitAddAll();
              s5.stop(true);

              const s6 = startSpinner('Committing version bump...');
              gitCommit(`chore: bump version to ${ctx.nextVersion}`);
              s6.stop(true);
            }

            const s7 = startSpinner(`Tagging v${ctx.nextVersion}...`);
            gitTag(ctx.nextVersion, ctx.tagMessage);
            s7.stop(true);
          }

          await clearDrafts(projectRoot, ctx.activeBranch);

          console.log('');
          if (ctx.mode === 'both') {
            console.log(chalk.bold.green(`  🎉  Released v${ctx.nextVersion} successfully!`));
          } else if (ctx.mode === 'tag') {
            console.log(chalk.bold.green(`  🏷   Tagged v${ctx.nextVersion} successfully!`));
          }
          console.log(chalk.gray(`  Branch: ${ctx.activeBranch}`));
          console.log(chalk.gray("  Don't forget to push: git push && git push --tags"));
          console.log('');

        } catch (err) {
          console.log('');
          console.error(chalk.red(`  ✖  ${err.message}`));
          process.exit(1);
        }

        state = S.DONE;
        break;
      }
    }
  }
}

// ─── LLM error prompt (used inline in state machine) ─────────────────────────

async function askLLMError(models, currentModel) {
  const { default: inquirer } = await import('inquirer');
  const choices = [
    { name: '↺  Retry with same model', value: 'retry' },
    { name: '📝  Proceed with raw message', value: 'raw' },
    { name: '◀  Go back', value: '__back' },
  ];
  if (models.length > 1) {
    choices.splice(1, 0, { name: '⇄  Retry with different model', value: 'switch' });
  }

  const { decision } = await inquirer.prompt([{
    type: 'list', name: 'decision',
    message: 'What would you like to do?',
    choices,
  }]);

  if (decision === 'switch') {
    const others = models.filter((m) => m !== currentModel);
    const { model } = await inquirer.prompt([{
      type: 'list', name: 'model',
      message: 'Switch to which model?',
      choices: others,
    }]);
    return { decision: 'retry', newModel: model };
  }

  return { decision, newModel: currentModel };
}

main().catch((err) => {
  console.error(chalk.red(`\n  Unexpected error: ${err.message}`));
  process.exit(1);
});
