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

import chalk    from 'chalk';
import inquirer from 'inquirer';

import { loadConfig, loadProjectConfig, saveProjectConfig, PROJECT_CONFIG_FILE_NAME } from '../src/core/config-manager.js';
import { loadState, saveState, clearState }                     from '../src/core/state-store.js';
import { checkProviderHealth, configure as configureLLM }      from '../src/llm/llm-client.js';
import { collectAndEnrichEntries }                             from '../src/core/workflow-orchestrator.js';
import { executeBump, executeCommit, executeTag }              from '../src/core/action-executor.js';
import { readManifestVersion, fileExistsAt }                    from '../src/adapters/manifest-adapter.js';
import { calculateNextVersion }                                from '../src/core/version-engine.js';
import {
  getRepoRoot, isGitRepo, getCurrentBranch, getLocalBranches,
  getLatestTag, getCommitsSinceRef, getHeadHash, hasRemote,
  revertCommit, resetSoft, checkoutBranch, createAndCheckoutBranch,
} from '../src/core/git-engine.js';
import {
  startSpinner, printInfo, printSuccess, printWarning, printError,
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

  if (ctx.actions.tag) {
    if (ctx.tagMessage) {
      lines.push('', chalk.bold('  Tag annotation:'), `    ${chalk.yellow(ctx.tagMessage)}`);
    } else {
      lines.push('', chalk.dim('  Tag annotation will be generated and reviewed during execution.'));
    }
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
      '    --init     Write .bethink.project.json for this repository',
      '    --state    Inspect saved session state for the current branch',
      '    --help     Show this help text',
      '',
      '  Workflow actions (selected interactively):',
      '    Bump       Increment the version in the detected manifest file',
      '    Commit     Stage all changes and commit with an LLM-polished message',
      '    Tag        Create an annotated Git tag at HEAD',
      '',
      '  Any combination of actions is supported.',
      '  Manifests detected: package.json · pyproject.toml · Cargo.toml · composer.json · pom.xml · build.gradle · Package.swift · .csproj · Gemfile · go.mod · bethink.version.json (fallback)',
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
    const saved      = await loadState(projectRoot, initialBranch);
    const latestTag  = getLatestTag();
    const detected   = await readManifestVersion(projectRoot, latestTag).catch(() => null);

    // When no real manifest exists, readManifestVersion returns the bethink.version.json
    // fallback strategy with version '0.1.0'. Only show that if the file actually exists;
    // otherwise tell the user it will be created on first Bump.
    let manifestDisplay;
    if (!detected) {
      manifestDisplay = chalk.gray('(no manifest found)');
    } else if (detected.strategy.name === 'bethink.version.json') {
      const bethinkFileExists = await fileExistsAt(projectRoot, 'bethink.version.json');
      manifestDisplay = bethinkFileExists
        ? chalk.cyan(`${detected.version}  (bethink.version.json)`)
        : chalk.gray('(no manifest — bethink.version.json will be created on first Bump)');
    } else {
      manifestDisplay = chalk.cyan(`${detected.version}  (${detected.strategy.name})`);
    }

    console.log(chalk.bold('  ── Project state ──────────────────────────────────'));
    console.log(`  Branch:          ${chalk.cyan(initialBranch)}`);
    console.log(`  Latest tag:      ${latestTag ? chalk.cyan(latestTag) : chalk.gray('(no tags yet)')}`);
    console.log(`  Manifest:        ${manifestDisplay}`);

    if (!saved) {
      console.log(`  Session state:   ${chalk.gray('none')}`);
    } else {
      console.log(`  Session state:   ${chalk.cyan(saved.status)}`);
      if (saved.bumpedVersion) {
        console.log(`  Bumped to:       ${chalk.cyan(saved.bumpedVersion)}  ${chalk.gray('(not yet tagged)')}`);
      }
      if (saved.commitHash) {
        console.log(`  Commit:          ${chalk.gray(saved.commitHash.slice(0, 7))}`);
        // Show gap commits since the bump commit. The hash may no longer exist
        // if the branch was rebased or force-pushed — catch gracefully.
        try {
          const gapCommits = getCommitsSinceRef(saved.commitHash).filter(
            (c) => !/^build(\(.+\))?:/i.test(c.subject),
          );
          if (gapCommits.length > 0) {
            console.log(`  Gap commits (${gapCommits.length}):`);
            gapCommits.forEach((c) => console.log(`    ${chalk.gray(c.hash)}  ${c.subject}`));
          }
        } catch {
          console.log(`  ${chalk.gray('(commit hash no longer reachable — branch may have been rebased)')}`);
        }
      }
      if (saved.savedAt) {
        console.log(`  Saved at:        ${chalk.gray(new Date(saved.savedAt).toLocaleString())}`);
      }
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

  // ── Init flag: write .bethink.project.json ───────────────────────────────
  if (process.argv.includes('--init')) {
    const existing = await loadProjectConfig(projectRoot);
    const { publicNotes } = await inquirer.prompt([{
      type:    'list',
      name:    'publicNotes',
      message: 'Does this project have a public audience? (enables RELEASE-NOTES.md)',
      default: existing.publicNotes,
      choices: [
        { name: '✅  Yes — generate public Release Notes',                  value: true  },
        { name: '🚫  No  — developer changelog only (backend, library…)',   value: false },
      ],
    }]);
    await saveProjectConfig(projectRoot, { publicNotes });
    printSuccess(`Project config written to ${PROJECT_CONFIG_FILE_NAME}`);
    printInfo(publicNotes ? 'RELEASE-NOTES.md will be written on each tag.' : 'RELEASE-NOTES.md will be skipped for this project.');
    printInfo(`Commit this file so the setting follows the repository: git add ${PROJECT_CONFIG_FILE_NAME}`);
    console.log('');
    process.exit(0);
  }

  // ── Load config ──────────────────────────────────────────────────────────
  const config        = await loadConfig();
  const projectConfig = await loadProjectConfig(projectRoot);

  // Apply runtime config to the LLM client (timeout, commit convention).
  configureLLM({ llmTimeoutMs: config.llmTimeoutMs, commitConvention: config.commitConvention });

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
    tagMessage:     null,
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

        // Health check is shown when multiple providers are configured so the
        // user knows which one is active. For single-provider setups the check
        // is skipped — provider failures are surfaced lazily during LLM calls.
        if (ctx.providers.length > 1) {
          const spinner = startSpinner(`Checking ${ctx.provider.type}:${ctx.provider.model}…`);
          const healthy = await checkProviderHealth(ctx.provider);
          spinner.stop(healthy);
          if (!healthy) {
            printWarning(`${ctx.provider.type}:${ctx.provider.model} is unreachable. LLM features will fall back.`);
          }
        }
        // Always print a separator line before the branch prompt regardless
        // of whether the health check was shown.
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
        ctx.actions = await askActionSelection(config.defaultActions);
        console.log('');

        // Guard: Tag without a version source is a no-op. Detect this early
        // (before the user spends time writing entries) rather than at execution.
        // A version source exists when Bump is also selected, or when a prior
        // session already bumped a version that is saved in state.
        // The state is read once here and cached on ctx to avoid a second read
        // in S.STATE immediately after.
        if (ctx.actions.tag && !ctx.actions.bump) {
          ctx.savedState = await loadState(projectRoot, ctx.branch);
          if (!ctx.savedState?.bumpedVersion) {
            printWarning('Tag requires a version. Select Bump alongside Tag, or resume a prior session that already bumped a version.');
            console.log('');
            break; // stay on ACTIONS
          }
        }

        state = S.STATE;
        break;
      }

      // ── Saved state handling ───────────────────────────────────────────
      case S.STATE: {
        ctx.entries    = [];
        // ctx.savedState may already be populated by the S.ACTIONS tag-only guard.
        if (!ctx.savedState) {
          ctx.savedState = await loadState(projectRoot, ctx.branch);
        }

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

        // choice === 'resume': pendingEntries and bumpedVersion carried in ctx.savedState.
        // Fast-path: if only Tag is selected and a bumped version exists, skip entry
        // collection entirely and go straight to version resolution. Entries from
        // the saved state are loaded into ctx so executeTag has full context for
        // the tag annotation and CHANGELOG.md write.
        if (choice === 'resume' && ctx.savedState?.bumpedVersion && ctx.actions.tag && !ctx.actions.bump && !ctx.actions.commit) {
          ctx.entries = ctx.savedState.pendingEntries ?? [];
          printInfo(`Fast-path: tagging previously bumped version ${chalk.cyan(ctx.savedState.bumpedVersion)}.`);
          if (ctx.entries.length > 0) {
            printEntries(ctx.entries);
          }
          console.log('');
          state = S.VERSION;
        } else {
          state = S.ENTRIES;
        }
        break;
      }

      // ── Entry collection ───────────────────────────────────────────────
      case S.ENTRIES: {
        const { entries } = await collectAndEnrichEntries({
          projectRoot,
          branch:              ctx.branch,
          currentVersion:      ctx.currentVersion,
          provider:            ctx.provider,
          providers:           ctx.providers,
          savedState:          ctx.savedState,
          projectConfig,
          autoSuggestPublicNotes: config.autoSuggestPublicNotes,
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
          // readManifestVersion always returns a result now (falls back to bethink.version.json).
          // This branch is unreachable but kept as a safety net.
          printError('Manifest detection failed unexpectedly. Please report this as a bug.');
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

        if (wentBack) {
          // Clear any override set during this visit so the next visit to
          // S.VERSION starts with clean auto-detection.
          ctx.overrideBump = null;
          state = S.ENTRIES;
          break;
        }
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
          // ctx.nextVersion was confirmed by the user in S.VERSION — pass it
          // directly so executeBump writes exactly what was approved.
          if (ctx.actions.bump && !ctx.alreadyBumped) {
            await executeBump({
              projectDir:  projectRoot,
              projectRoot,
              branch:      ctx.branch,
              nextVersion: ctx.nextVersion,
              entries:     ctx.entries,
            });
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
          // Resolve the version here so the success message below can use
          // it regardless of whether it came from a Bump this session or a
          // prior session's bumpedVersion.
          const tagVersion = ctx.nextVersion ?? ctx.savedState?.bumpedVersion ?? null;

          if (ctx.actions.tag) {
            if (!tagVersion) {
              // This path should not be reachable after the S.ACTIONS guard,
              // but is retained as a safety net.
              printError('No version available to tag. Run with the Bump action first.');
              process.exit(1);
            }
            await executeTag({
              version:     tagVersion,
              entries:     ctx.entries,
              provider:    ctx.provider,
              providers:   ctx.providers,
              projectRoot,
              projectDir:  projectRoot,
              branch:      ctx.branch,
              publicNotes: projectConfig.publicNotes,
            });
          }

          // ── Post-execution output ──────────────────────────────────────
          console.log('');
          if (ctx.actions.bump && ctx.actions.commit && ctx.actions.tag) {
            console.log(chalk.bold.green(`  🎉  Released v${tagVersion} successfully!`));
          } else if (ctx.actions.bump && ctx.actions.commit) {
            console.log(chalk.bold.green(`  ✔  Bumped to v${ctx.nextVersion} and committed.`));
            console.log('');
            printWarning('CHANGELOG.md and RELEASE-NOTES.md will NOT be written until you run the Tag action.');
            printInfo("Run bethink again and select Tag when you're ready to cut the release.");
          } else if (ctx.actions.tag) {
            console.log(chalk.bold.green(`  🏷   Tagged v${tagVersion} successfully.`));
          } else if (ctx.actions.commit) {
            // Persist the final enriched entries for the commit-only path.
            // There is no Tag action to clear state, so this acts as an audit
            // trail that --state can display and future sessions can reference.
            await saveState(projectRoot, ctx.branch, {
              pendingEntries: ctx.entries,
              commitHash:     ctx.commitMessage ? getHeadHash() : null,
              status:         'committed',
            });
            printSuccess('Committed successfully.');
          } else if (ctx.actions.bump) {
            printSuccess(`Bumped to v${ctx.nextVersion}.`);
            console.log('');
            printWarning('CHANGELOG.md and RELEASE-NOTES.md will NOT be written until you run the Tag action.');
            printInfo("Run bethink again and select Commit + Tag when ready to release.");
          }

          console.log(chalk.gray(`  Branch: ${ctx.branch}`));
          if ((ctx.actions.tag || ctx.actions.commit) && hasRemote()) {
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
