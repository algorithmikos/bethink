#!/usr/bin/env node

/**
 * cli.js
 *
 * Entry point for bethink. Implements a linear state machine that guides
 * the user through provider selection, branch management, action selection,
 * entry collection, and execution. One repo, one project — no package selection.
 *
 * States:
 *   PROVIDER → BRANCH → ACTIONS → STATE → ENTRIES → VERSION → FINAL → EXECUTE → DONE
 */

import chalk from 'chalk';

import { loadConfig }                                           from '../src/core/config-manager.js';
import { loadState, clearState }                               from '../src/core/state-store.js';
import { checkProviderHealth }                                 from '../src/llm/llm-client.js';
import { collectAndEnrichEntries }                             from '../src/core/workflow-orchestrator.js';
import { executeBump, executeCommit, executeTag }              from '../src/core/action-executor.js';
import { readManifestVersion }                                 from '../src/adapters/manifest-adapter.js';
import { calculateNextVersion }                                from '../src/core/version-engine.js';
import {
  getRepoRoot, isGitRepo, getCurrentBranch, getLocalBranches,
  getLatestTag, revertCommit, resetSoft, checkoutBranch, createAndCheckoutBranch,
} from '../src/core/git-engine.js';
import {
  startSpinner, printHeader, printInfo, printSuccess, printWarning, printError,
  askProvider, askBranchAction, askActionSelection,
  askResumeState, askRollbackStrategy,
  askPreReleaseChannel, confirmVersionBump, askBumpLevel,
  confirmFinalAction,
} from '../src/ui/ui-renderer.js';

import { runConfigWizard } from './config-wizard.js';

// ─── State Labels ─────────────────────────────────────────────────────────────

const S = {
  PROVIDER: 'PROVIDER',
  BRANCH:   'BRANCH',
  ACTIONS:  'ACTIONS',
  STATE:    'STATE',
  ENTRIES:  'ENTRIES',
  VERSION:  'VERSION',
  FINAL:    'FINAL',
  EXECUTE:  'EXECUTE',
  DONE:     'DONE',
};

// ─── Display Helpers ──────────────────────────────────────────────────────────

/**
 * Renders the startup banner to stdout.
 */
function printBanner() {
  console.log('');
  console.log(chalk.bold.cyan('  bethink') + chalk.gray('  — release assistant'));
  console.log(chalk.gray('  ─────────────────────────────────'));
  console.log('');
}

/**
 * Renders an inline list of accumulated entries for review.
 *
 * @param {object[]} entries
 */
function printEntries(entries) {
  if (entries.length === 0) return;
  console.log(chalk.bold('  Logged entries:'));
  entries.forEach((e, i) => {
    console.log(`  ${chalk.gray(`${i + 1}.`)} ${chalk.dim(`[${e.type}]`)} ${e.rephrased ?? e.raw}`);
  });
  console.log('');
}

/**
 * Builds a pre-execution summary string from the resolved session context.
 *
 * @param {object} ctx
 * @returns {string}
 */
function buildSummary(ctx) {
  const lines = [
    '',
    chalk.bold('  ── Summary ─────────────────────────────────────────'),
    `  ${chalk.bold('Branch')}   ${chalk.cyan(ctx.branch)}`,
    `  ${chalk.bold('Actions')}  ${[
      ctx.actions.bump   && chalk.blue('Bump'),
      ctx.actions.commit && chalk.yellow('Commit'),
      ctx.actions.tag    && chalk.magenta('Tag'),
    ].filter(Boolean).join(' + ')}`,
  ];

  if (ctx.nextVersion) {
    lines.push(`  ${chalk.bold('Version')}  ${chalk.gray(ctx.currentVersion)} → ${chalk.cyan(`v${ctx.nextVersion}`)}`);
  }

  if (ctx.entries.length > 0) {
    lines.push('', chalk.bold('  Entries:'));
    ctx.entries.forEach((e) => lines.push(`    ${chalk.dim(`[${e.type}]`)} ${e.rephrased ?? e.raw}`));
  }

  if (ctx.actions.commit && ctx.commitMessage) {
    lines.push('', chalk.bold('  Commit:'), `    ${chalk.yellow(ctx.commitMessage)}`);
  }

  lines.push('', chalk.gray('  ─────────────────────────────────────────────────────'));
  return lines.join('\n');
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  printBanner();

  // ── CLI flags ────────────────────────────────────────────────────────────
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log([
      '  Usage: bethink [flags]',
      '',
      '  Flags:',
      '    (none)     Run the interactive release workflow',
      '    --config   Open the provider configuration wizard',
      '    --state    Inspect saved session state for the current branch',
      '    --help     Show this help text',
      '',
      '  Workflow actions (selected interactively):',
      '    Bump       Increment the version in the detected manifest file',
      '    Commit     Stage all changes and commit with an LLM-polished message',
      '    Tag        Create an annotated Git tag at HEAD',
      '',
      '  Any combination of actions is supported.',
      '  Manifests detected: package.json · pyproject.toml · composer.json · go.mod',
      '',
    ].join('\n'));
    process.exit(0);
  }

  if (process.argv.includes('--config')) {
    await runConfigWizard();
    process.exit(0);
  }

  // ── Preconditions ────────────────────────────────────────────────────────
  if (!isGitRepo()) {
    printError('Not a git repository. Run bethink from your project root.');
    process.exit(1);
  }

  const projectRoot   = getRepoRoot();
  const initialBranch = getCurrentBranch();

  // ── Inspect state flag ───────────────────────────────────────────────────
  if (process.argv.includes('--state')) {
    const saved = await loadState(projectRoot, initialBranch);
    if (!saved) {
      console.log(chalk.gray(`  No saved state on branch ${chalk.cyan(initialBranch)}.`));
    } else {
      console.log(chalk.bold('  Saved state:'));
      console.log(`  Status:        ${chalk.cyan(saved.status)}`);
      console.log(`  Bumped to:     ${saved.bumpedVersion ?? chalk.gray('(not yet bumped)')}`);
      console.log(`  Saved at:      ${chalk.gray(new Date(saved.savedAt).toLocaleString())}`);
      if (saved.pendingEntries?.length) {
        console.log(`  Entries (${saved.pendingEntries.length}):`);
        saved.pendingEntries.forEach((e) => {
          console.log(`    ${chalk.dim(`[${e.type}]`)} ${e.rephrased ?? e.raw}`);
        });
      }
    }
    console.log('');
    process.exit(0);
  }

  // ── Load config ──────────────────────────────────────────────────────────
  const config = await loadConfig();

  // ── Session context ──────────────────────────────────────────────────────
  const ctx = {
    providers:      config.providers,
    provider:       null,
    branch:         initialBranch,
    actions:        { bump: false, commit: false, tag: false },
    entries:        [],
    currentVersion: null,
    nextVersion:    null,
    preReleaseId:   null,
    overrideBump:   null,
    alreadyBumped:  false,
    commitMessage:  null,
    savedState:     null,
  };

  let state = S.PROVIDER;

  // ── State machine ─────────────────────────────────────────────────────────
  while (state !== S.DONE) {
    switch (state) {

      // ── Provider selection ─────────────────────────────────────────────
      case S.PROVIDER: {
        ctx.provider = await askProvider(ctx.providers);
        console.log('');

        const spinner = startSpinner(`Checking ${ctx.provider.type}:${ctx.provider.model}…`);
        const healthy = await checkProviderHealth(ctx.provider);
        spinner.stop(healthy);

        if (!healthy) {
          printWarning(`${ctx.provider.type}:${ctx.provider.model} is unreachable. LLM features will fall back.`);
        }
        console.log('');
        state = S.BRANCH;
        break;
      }

      // ── Branch management ──────────────────────────────────────────────
      case S.BRANCH: {
        const localBranches = getLocalBranches();
        const result        = await askBranchAction(ctx.branch, localBranches);

        if (result.action === '__back') { state = S.PROVIDER; break; }

        if (result.action === 'switch') {
          try {
            checkoutBranch(result.branch);
            printSuccess(`Switched to ${chalk.cyan(result.branch)}`);
          } catch (err) {
            printError(err.message);
            break; // stay on BRANCH
          }
        } else if (result.action === 'create') {
          try {
            createAndCheckoutBranch(result.branch);
            printSuccess(`Created and switched to ${chalk.cyan(result.branch)}`);
          } catch (err) {
            printError(err.message);
            break; // stay on BRANCH
          }
        }

        ctx.branch = result.branch;
        printInfo(`Active branch: ${chalk.cyan(ctx.branch)}`);
        console.log('');
        state = S.ACTIONS;
        break;
      }

      // ── Action selection ───────────────────────────────────────────────
      case S.ACTIONS: {
        ctx.actions = await askActionSelection();
        console.log('');
        state = S.STATE;
        break;
      }

      // ── Saved state handling ───────────────────────────────────────────
      case S.STATE: {
        ctx.entries      = [];
        ctx.savedState   = await loadState(projectRoot, ctx.branch);

        if (!ctx.savedState) { state = S.ENTRIES; break; }

        const choice = await askResumeState(ctx.savedState);

        if (choice === '__back') { state = S.ACTIONS; break; }

        if (choice === 'rollback') {
          if (!ctx.savedState.commitHash) {
            printWarning('No commit hash found in saved state — nothing to roll back.');
            state = S.ENTRIES;
            break;
          }
          const strategy = await askRollbackStrategy();
          console.log('');
          try {
            if (strategy === 'revert') {
              const s = startSpinner(`Reverting ${ctx.savedState.commitHash.slice(0, 7)}…`);
              revertCommit(ctx.savedState.commitHash);
              s.stop(true);
            } else {
              const s = startSpinner('Resetting last commit (soft)…');
              resetSoft();
              s.stop(true);
            }
            await clearState(projectRoot, ctx.branch);
            printSuccess('State cleared.');
          } catch (err) {
            printError(`Rollback failed: ${err.message}`);
          }
          console.log('');
          process.exit(0);
        }

        if (choice === 'discard') {
          await clearState(projectRoot, ctx.branch);
          ctx.savedState = null;
          printInfo('State discarded. Starting fresh.');
          console.log('');
        }

        // choice === 'resume': pendingEntries and bumpedVersion carried in ctx.savedState
        state = S.ENTRIES;
        break;
      }

      // ── Entry collection ───────────────────────────────────────────────
      case S.ENTRIES: {
        const { entries } = await collectAndEnrichEntries({
          projectRoot,
          branch:         ctx.branch,
          currentVersion: ctx.currentVersion,
          provider:       ctx.provider,
          providers:      ctx.providers,
          savedState:     ctx.savedState,
        });

        if (entries.length === 0) {
          printWarning('No entries collected. Add at least one entry to proceed.');
          break; // stay on ENTRIES
        }

        ctx.entries = entries;
        printEntries(ctx.entries);

        // If only Commit (no Bump, no Tag) — skip VERSION entirely.
        state = ctx.actions.bump || ctx.actions.tag ? S.VERSION : S.FINAL;
        break;
      }

      // ── Version bump decision ──────────────────────────────────────────
      case S.VERSION: {
        // When a Tag action follows a prior Bump-only session, the version
        // was already written to the manifest — the state store has it.
        if (ctx.savedState?.bumpedVersion && !ctx.actions.bump) {
          ctx.nextVersion  = ctx.savedState.bumpedVersion;
          ctx.alreadyBumped = true;
          printInfo(`Version ${chalk.cyan(ctx.nextVersion)} was bumped in a prior session.`);
          console.log('');
          state = S.FINAL;
          break;
        }

        const latestTag = getLatestTag();
        const detected  = await readManifestVersion(projectRoot, latestTag);

        if (!detected) {
          printError('No supported manifest file found (package.json, pyproject.toml, composer.json, go.mod).');
          process.exit(1);
        }

        ctx.currentVersion = detected.version;

        // ── Pre-release channel ─────────────────────────────────────────
        const preReleaseResult = await askPreReleaseChannel();
        if (preReleaseResult === '__back') { state = S.ENTRIES; break; }
        ctx.preReleaseId = preReleaseResult;
        console.log('');

        // ── Bump confirmation loop ──────────────────────────────────────
        let confirmed = false;
        let wentBack  = false;

        while (!confirmed && !wentBack) {
          const { nextVersion, baseType } = calculateNextVersion(
            ctx.currentVersion, ctx.entries, ctx.preReleaseId, ctx.overrideBump,
          );

          const decision = await confirmVersionBump(
            ctx.currentVersion, nextVersion, baseType, ctx.preReleaseId,
          );

          if (decision === '__back')         { wentBack = true; break; }
          if (decision === 'already-bumped') {
            ctx.nextVersion   = ctx.currentVersion;
            ctx.alreadyBumped = true;
            confirmed         = true;
            break;
          }
          if (decision === 'override') {
            const level = await askBumpLevel();
            if (level === '__back') continue;
            ctx.overrideBump = level;
            continue; // recalculate
          }

          // 'yes'
          ctx.nextVersion  = nextVersion;
          ctx.overrideBump = null;
          confirmed        = true;
        }

        if (wentBack) { state = S.ENTRIES; break; }
        console.log('');
        state = S.FINAL;
        break;
      }

      // ── Final summary + confirmation ───────────────────────────────────
      case S.FINAL: {
        const summary   = buildSummary(ctx);
        const confirmed = await confirmFinalAction(summary);

        if (confirmed === '__back') {
          // Navigate back to the appropriate prior state depending on which
          // actions were selected. Commit-only sessions never visited VERSION.
          state = (ctx.actions.bump || ctx.actions.tag) ? S.VERSION : S.ENTRIES;
          break;
        }
        if (!confirmed) {
          printWarning('Cancelled. Nothing was written.');
          process.exit(0);
        }
        state = S.EXECUTE;
        break;
      }

      // ── Execute ────────────────────────────────────────────────────────
      case S.EXECUTE: {
        console.log('');
        try {
          // ── Bump ───────────────────────────────────────────────────────
          if (ctx.actions.bump && !ctx.alreadyBumped) {
            const { newVersion } = await executeBump({
              projectDir:   projectRoot,
              projectRoot,
              branch:       ctx.branch,
              entries:      ctx.entries,
              preReleaseId: ctx.preReleaseId,
              overrideBump: ctx.overrideBump,
            });
            ctx.nextVersion = newVersion;
          }

          // ── Commit ─────────────────────────────────────────────────────
          if (ctx.actions.commit) {
            const { commitMessage } = await executeCommit({
              entries:     ctx.entries,
              provider:    ctx.provider,
              providers:   ctx.providers,
              projectRoot,
              branch:      ctx.branch,
              willTag:     ctx.actions.tag,
            });
            ctx.commitMessage = commitMessage;
          }

          // ── Tag ────────────────────────────────────────────────────────
          if (ctx.actions.tag) {
            const version = ctx.nextVersion ?? ctx.savedState?.bumpedVersion;
            if (!version) {
              printError('No version available to tag. Run with the Bump action first.');
              process.exit(1);
            }
            await executeTag({
              version,
              entries:     ctx.entries,
              provider:    ctx.provider,
              providers:   ctx.providers,
              projectRoot,
              branch:      ctx.branch,
            });
          }

          // ── Post-execution output ──────────────────────────────────────
          console.log('');
          if (ctx.actions.bump && ctx.actions.commit && ctx.actions.tag) {
            console.log(chalk.bold.green(`  🎉  Released v${ctx.nextVersion} successfully!`));
          } else if (ctx.actions.bump && ctx.actions.commit) {
            console.log(chalk.bold.green(`  ✔  Bumped to v${ctx.nextVersion} and committed.`));
            printInfo("Run bethink again and select Tag when you're ready to cut the release.");
          } else if (ctx.actions.tag) {
            console.log(chalk.bold.green(`  🏷   Tagged v${ctx.nextVersion} successfully.`));
          } else if (ctx.actions.commit) {
            printSuccess('Committed successfully.');
          } else if (ctx.actions.bump) {
            printSuccess(`Bumped to v${ctx.nextVersion}.`);
            printInfo("Run bethink again and select Commit + Tag when ready to release.");
          }

          console.log(chalk.gray(`  Branch: ${ctx.branch}`));
          if (ctx.actions.tag || ctx.actions.commit) {
            console.log(chalk.gray("  Don't forget to push: git push && git push --tags"));
          }
          console.log('');

        } catch (err) {
          console.log('');
          printError(err.message);
          process.exit(1);
        }

        state = S.DONE;
        break;
      }
    }
  }
}

main().catch((err) => {
  printError(`Unexpected error: ${err.message}`);
  process.exit(1);
});
