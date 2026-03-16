#!/usr/bin/env node

import chalk from 'chalk';
import { resolve, join } from 'path';
import {
  askProvider, askPackages, askReleaseMode, askBranch,
  askResumeDraft, askRollbackStrategy,
  askEntryAction, askMessage, askRephraseChoice, askPublicInclusion,
  askRephrasedReview, askCommitTagReview,
  askPreRelease, confirmVersionBump, askBumpLevel,
  askProviderFallback, confirmFinalAction,
  ENTRY_TYPES,
} from '../src/prompts.js';
import { readPackageJson, calculateNextVersion, writeNewVersion } from '../src/versioning.js';
import { writeChangelog, writeReleaseNotes } from '../src/changelog.js';
import {
  checkProviderHealth, rephraseMessage, suggestPublicEntry, generateCommitAndTag,
  startSpinner, providerLabel,
} from '../src/providers.js';
import {
  gitAddAll, gitCommit, gitTag, gitRevert, gitResetSoft,
  getLastCommitHash, gitCheckout, gitCheckoutNew,
  getCurrentBranch, getLocalBranches, isGitRepo,
} from '../src/git.js';
import { loadConfig, defaultPackages } from '../src/config.js';
import { loadDrafts, saveDraft, clearDrafts, DRAFTS_PATH } from '../src/drafts.js';
import { runConfigWizard } from './config-wizard.js';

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

function buildSummary({ mode, nextVersion, branch, selectedPackages, entries, commitMessage, tagMessage }) {
  const modeLabel = { 'commit-bump': chalk.blue('Commit + Bump'), tag: chalk.magenta('Tag only'), both: chalk.cyan('Commit + Tag'), commit: chalk.gray('Commit only') }[mode];
  const lines = [
    '',
    chalk.bold('  ── Summary ──────────────────────────────────────'),
    `  ${chalk.bold('Mode')}       ${modeLabel}`,
    `  ${chalk.bold('Branch')}     ${chalk.cyan(branch)}`,
  ];

  if (selectedPackages?.length) {
    lines.push(`  ${chalk.bold('Packages')}   ${selectedPackages.join(', ')}`);
  }
  if (nextVersion && Object.keys(nextVersion).length) {
    Object.entries(nextVersion).forEach(([name, v]) => {
      if (v) lines.push(`  ${chalk.bold('Version')}    ${chalk.gray(name)} → ${chalk.cyan(`v${v}`)}`);
    });
  }

  lines.push('', chalk.bold('  Entries:'));
  entries.forEach((e) => lines.push(`    ${typeIcon[e.type]} ${chalk.dim(`[${e.type}]`)} ${e.rephrased}`));

  if (commitMessage) lines.push('', chalk.bold('  Commit:'), `    ${chalk.yellow(commitMessage)}`);
  if (tagMessage)    lines.push('', chalk.bold('  Tag:'),    `    ${chalk.yellow(tagMessage)}`);
  lines.push('', chalk.gray('  ─────────────────────────────────────────────────'));
  return lines.join('\n');
}

// ─── LLM error prompt ─────────────────────────────────────────────────────────

async function askLLMError(providers, currentProvider) {
  const { default: inquirer } = await import('inquirer');
  const choices = [
    { name: '↺  Retry with same provider',   value: 'retry' },
    { name: '📝  Proceed with raw message',   value: 'raw' },
    { name: '◀  Go back',                    value: '__back' },
  ];
  if (providers.length > 1) choices.splice(1, 0, { name: '⇄  Retry with different provider', value: 'switch' });

  const { decision } = await inquirer.prompt([{ type: 'list', name: 'decision', message: 'What would you like to do?', choices }]);

  if (decision === 'switch') {
    const others = providers.filter((p) => providerLabel(p) !== providerLabel(currentProvider));
    const { idx } = await inquirer.prompt([{
      type: 'list', name: 'idx', message: 'Switch to which provider?',
      choices: others.map((p, i) => ({ name: providerLabel(p), value: i })),
    }]);
    return { decision: 'retry', newProvider: others[idx] };
  }

  return { decision, newProvider: currentProvider };
}

// ─── States ───────────────────────────────────────────────────────────────────

const S = {
  PROVIDER: 'PROVIDER', MODE: 'MODE', BRANCH: 'BRANCH', PACKAGES: 'PACKAGES',
  DRAFT: 'DRAFT', ENTRIES: 'ENTRIES', MESSAGES: 'MESSAGES',
  RELEASE_TYPE: 'RELEASE_TYPE', VERSION: 'VERSION',
  FINAL: 'FINAL', EXECUTE: 'EXECUTE', DONE: 'DONE',
};

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  printBanner();

  // ── Flags ──
  if (process.argv.includes('--config')) {
    await runConfigWizard();
    process.exit(0);
  }

  const projectRoot  = resolve(process.cwd());
  const currentBranch = getCurrentBranch();

  if (process.argv.includes('--drafts')) {
    const draft = await loadDrafts(projectRoot, currentBranch);
    if (!draft) {
      console.log(chalk.gray(`  No saved drafts for this project on branch ${chalk.cyan(currentBranch)}.`));
      console.log(chalk.gray(`  File: ${DRAFTS_PATH}`));
    } else {
      const shortHash   = draft.commitHash?.slice(0, 7) ?? '';
      const statusLabel = draft.status === 'committed'
        ? chalk.green('committed  ') + chalk.gray(`(${shortHash})`)
        : chalk.yellow('pending');
      console.log(chalk.bold('  Saved draft  ') + chalk.gray(`(${DRAFTS_PATH})`));
      console.log(`  Status: ${statusLabel}`);
      if (draft.savedAt) console.log(`  Saved:  ${chalk.gray(new Date(draft.savedAt).toLocaleString())}`);
      if (draft.nextVersion && Object.keys(draft.nextVersion).length) {
        console.log('  Versions: ' + Object.entries(draft.nextVersion).map(([k, v]) => `${k}@${v}`).join(', '));
      }
      console.log('');
      const all = draft.allEntries ?? draft.entries;
      all.forEach((e, i) => {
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

  // ── Load config ──
  const config = await loadConfig();

  // ── State machine context ──
  const ctx = {
    providers:        config.providers,
    activeProvider:   null,
    mode:             null,
    activeBranch:     null,
    selectedPackages: [],   // array of package config objects { name, path }
    entries:          [],   // current session entries
    commitMessage:    null,
    tagMessage:       null,
    nextVersion:      {},   // { packageName: '1.3.0' }
    preRelease:       null,
    baseType:         null,
    overrideBump:     null,
    providerOk:       false,
  };

  let state = S.PROVIDER;

  while (state !== S.DONE) {
    switch (state) {

      // ── Provider selection ───────────────────────────────────────────────
      case S.PROVIDER: {
        ctx.activeProvider = await askProvider(ctx.providers);
        console.log('');

        const spinner = startSpinner(`Checking ${providerLabel(ctx.activeProvider)}...`);
        ctx.providerOk = await checkProviderHealth(ctx.activeProvider);
        spinner.stop(ctx.providerOk);

        if (!ctx.providerOk) {
          console.log(chalk.yellow(`  ⚠  ${providerLabel(ctx.activeProvider)} is not reachable. LLM features will be unavailable.`));
        }
        console.log('');
        state = S.MODE;
        break;
      }

      // ── Release mode ─────────────────────────────────────────────────────
      case S.MODE: {
        const result = await askReleaseMode();
        if (result === '__back') { state = S.PROVIDER; break; }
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
          try { gitCheckout(result.branch); console.log(chalk.green(`  ✔  Switched to ${chalk.cyan(result.branch)}`)); }
          catch (err) { console.error(chalk.red(`  ✖  ${err.message}`)); break; }
        } else if (result.action === 'create') {
          try { gitCheckoutNew(result.branch); console.log(chalk.green(`  ✔  Created branch ${chalk.cyan(result.branch)}`)); }
          catch (err) { console.error(chalk.red(`  ✖  ${err.message}`)); break; }
        }

        ctx.activeBranch = result.action === 'stay' ? currentBranch : result.branch;
        console.log(chalk.gray(`  Active branch: ${chalk.cyan(ctx.activeBranch)}`));
        console.log('');
        state = S.PACKAGES;
        break;
      }

      // ── Package selection ────────────────────────────────────────────────
      case S.PACKAGES: {
        const pkgs      = config.packages;
        const defaults  = defaultPackages(pkgs);

        if (pkgs.length === 0) {
          // No packages configured — work from repo root
          ctx.selectedPackages = [{ name: 'root', path: '.' }];
          state = S.DRAFT;
          break;
        }

        const selected = await askPackages(pkgs, defaults);
        if (selected === '__back') { state = S.BRANCH; break; }

        ctx.selectedPackages = pkgs.filter((p) => selected.includes(p.name));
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

        if (draftChoice === '__back') { state = S.PACKAGES; break; }

        if (draftChoice === 'rollback') {
          const strategy = await askRollbackStrategy();
          console.log('');
          try {
            if (strategy === 'revert') {
              const s = startSpinner(`Reverting ${savedDraft.commitHash.slice(0, 7)}...`);
              gitRevert(savedDraft.commitHash); s.stop(true);
            } else {
              const s = startSpinner('Resetting last commit (soft)...');
              gitResetSoft(); s.stop(true);
            }
            await clearDrafts(projectRoot, ctx.activeBranch);
            console.log(chalk.green('  ✔  Draft cleared.\n'));
            console.log(chalk.bold.green('  Rollback complete.'));
          } catch (err) {
            console.error(chalk.red(`  ✖  Rollback failed: ${err.message}`));
          }
          console.log('');
          process.exit(0);
        }

        if (draftChoice === 'resume') {
          ctx.entries = savedDraft.entries ?? [];
          // Restore previously decided version + packages if present
          if (savedDraft.nextVersion)      ctx.nextVersion      = savedDraft.nextVersion;
          if (savedDraft.selectedPackages) {
            ctx.selectedPackages = config.packages.filter((p) =>
              savedDraft.selectedPackages.includes(p.name)
            );
          }
          const label = savedDraft.status === 'committed'
            ? chalk.green('resumed') + chalk.gray(` (committed ${savedDraft.commitHash?.slice(0, 7) ?? ''})`)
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

        if (action === '__back') { ctx.entries = []; state = S.BRANCH; break; }

        if (action === 'proceed') {
          if (ctx.entries.length === 0) {
            console.log(chalk.yellow('  Add at least one entry before proceeding.\n'));
            break;
          }
          state = S.MESSAGES;
          break;
        }

        if (action === 'save') {
          await saveDraft(projectRoot, ctx.activeBranch, {
            entries: ctx.entries,
            status: 'pending',
            nextVersion: ctx.nextVersion,
            selectedPackages: ctx.selectedPackages.map((p) => p.name),
          });
          console.log('');
          console.log(chalk.green(`  ✔  ${ctx.entries.length} entr${ctx.entries.length === 1 ? 'y' : 'ies'} saved.`));
          console.log(chalk.gray(`  File: ${DRAFTS_PATH}`));
          console.log('');
          process.exit(0);
        }

        // Entry type selected — collect + optionally rephrase
        const raw = await askMessage(action);
        console.log('');

        let rephrased        = raw;
        let includeInPublic  = false;
        let publicRephrased  = null;

        if (ctx.providerOk) {
          const choice = await askRephraseChoice();

          if (choice === 'rephrase') {
            let provider = ctx.activeProvider;
            let devDone  = false;

            while (!devDone) {
              const spinner = startSpinner(`Rephrasing with ${providerLabel(provider)}...`);
              let devResult;
              try {
                devResult = await rephraseMessage(raw, action, provider);
                spinner.stop(true);
              } catch (err) {
                spinner.stop(false);
                console.log(chalk.yellow(`  LLM error: ${err.message}`));
                const { decision, newProvider } = await askLLMError(ctx.providers, provider);
                provider = newProvider;
                if (decision === 'retry')  continue;
                if (decision === 'raw')    { devDone = true; break; }
                if (decision === '__back') break;
              }

              if (devResult !== undefined) {
                console.log('');
                console.log(`  Dev changelog:  ${chalk.white(devResult)}`);

                const { decision, newProvider } = await askRephrasedReview(ctx.providers, provider);
                provider = newProvider;
                if (decision === 'keep') { rephrased = devResult; devDone = true; }
                if (decision === '__back') break;
                // retry: loop
              }
            }
          }

          // ── Public release notes decision ──────────────────────────────
          // Always run regardless of whether dev was rephrased or kept as-is
          const pubSpinner = startSpinner(`Evaluating for Release Notes...`);
          let suggestion;
          try {
            suggestion = await suggestPublicEntry(raw, rephrased, action, provider);
            pubSpinner.stop(true);
          } catch (err) {
            pubSpinner.stop(false);
            // Fallback: ask without LLM suggestion
            suggestion = { recommendation: 'exclude', reason: 'LLM unavailable.', publicRephrased: rephrased };
          }

          const pubChoice = await askPublicInclusion(suggestion);

          if (pubChoice === 'include-suggested') {
            includeInPublic = true;
            publicRephrased = suggestion.publicRephrased;
          } else if (pubChoice === 'include-rephrase') {
            // Let them retry the public rephrase
            let pubDone  = false;
            let pubProv  = ctx.activeProvider;
            let pubText  = suggestion.publicRephrased;

            while (!pubDone) {
              const s = startSpinner(`Re-phrasing for public with ${providerLabel(pubProv)}...`);
              let pubResult;
              try {
                pubResult = await suggestPublicEntry(raw, rephrased, action, pubProv);
                s.stop(true);
              } catch (err) {
                s.stop(false);
                console.log(chalk.yellow(`  LLM error: ${err.message}`));
                const { decision, newProvider } = await askLLMError(ctx.providers, pubProv);
                pubProv = newProvider;
                if (decision === 'retry')  continue;
                if (decision === 'raw')    { pubText = rephrased; pubDone = true; break; }
                if (decision === '__back') break;
              }

              if (pubResult) {
                console.log('');
                console.log(`  Public text:  ${chalk.white(pubResult.publicRephrased)}`);
                console.log('');
                const { decision, newProvider } = await askRephrasedReview(ctx.providers, pubProv);
                pubProv = newProvider;
                if (decision === 'keep')    { pubText = pubResult.publicRephrased; pubDone = true; }
                if (decision === '__back')  break;
              }
            }

            includeInPublic = true;
            publicRephrased = pubText;
          }
          // 'exclude': both flags stay false/null
        }

        ctx.entries.push({ type: action, raw, rephrased, includeInPublic, publicRephrased });
        console.log('');
        break; // stay on ENTRIES
      }

      // ── Generate commit + tag messages ───────────────────────────────────
      case S.MESSAGES: {
        const includeTag    = ctx.mode === 'tag' || ctx.mode === 'both' || ctx.mode === 'commit-bump';
        const includeCommit = ctx.mode !== 'tag';

        // For tag message: use ALL accumulated entries (across sessions)
        // We'll load the saved draft's allEntries and merge with current entries
        const savedDraft    = await loadDrafts(projectRoot, ctx.activeBranch);
        const prevAllEntries = savedDraft?.allEntries ?? [];
        const existingKeys   = new Set(prevAllEntries.map((e) => `${e.type}::${e.raw}`));
        const freshEntries   = ctx.entries.filter((e) => !existingKeys.has(`${e.type}::${e.raw}`));
        const allEntries     = [...prevAllEntries, ...freshEntries];

        ctx.commitMessage = ctx.entries.map((e) => `${e.type}: ${e.raw}`).join('; ');
        ctx.tagMessage    = allEntries.map((e) => e.raw).join('. ');

        if (!ctx.providerOk) {
          const useFallback = await askProviderFallback();
          if (!useFallback) { state = S.ENTRIES; break; }
          state = (ctx.mode === 'commit') ? S.FINAL : S.RELEASE_TYPE;
          break;
        }

        // For tag-only resuming a committed draft with version already set — skip straight to messages
        const tagOnlyFromDraft = ctx.mode === 'tag'
          && savedDraft?.status === 'committed'
          && savedDraft?.nextVersion
          && Object.keys(savedDraft.nextVersion).length > 0;

        let provider = ctx.activeProvider;
        let generated = false;

        while (!generated) {
          const label = `Generating messages with ${providerLabel(provider)}...`;
          const spinner = startSpinner(label);
          let result;
          try {
            // Commit message: current session entries only (raw)
            // Tag message: ALL accumulated entries (raw)
            const commitEntries = ctx.entries;
            const tagEntries    = allEntries;

            // Generate commit from session entries, tag from all entries
            const [commitResult, tagResult] = await Promise.all([
              includeCommit
                ? generateCommitAndTag(commitEntries, provider, false)
                : Promise.resolve({ commitMessage: ctx.commitMessage, tagMessage: '' }),
              (includeTag && tagEntries.length > 0)
                ? generateCommitAndTag(tagEntries, provider, true)
                : Promise.resolve({ commitMessage: '', tagMessage: '' }),
            ]);

            spinner.stop(true);
            result = {
              commitMessage: commitResult.commitMessage,
              tagMessage:    tagResult.tagMessage,
            };
          } catch (err) {
            spinner.stop(false);
            console.log(chalk.yellow(`  LLM error: ${err.message}`));
            const { decision, newProvider } = await askLLMError(ctx.providers, provider);
            provider = newProvider;
            if (decision === 'retry')   continue;
            if (decision === 'raw')     { generated = true; break; }
            if (decision === '__back')  { state = S.ENTRIES; break; }
          }

          if (result) {
            console.log('');
            if (includeCommit) {
              console.log('  Commit message:');
              console.log(`    ${chalk.yellow(result.commitMessage)}`);
            }
            if (includeTag && result.tagMessage) {
              console.log('');
              console.log('  Tag message:');
              console.log(`    ${chalk.yellow(result.tagMessage)}`);
            }
            console.log('');

            const { decision, newProvider } = await askCommitTagReview(ctx.providers, provider);
            provider = newProvider;

            if (decision === 'keep') {
              if (includeCommit) ctx.commitMessage = result.commitMessage;
              if (includeTag)    ctx.tagMessage    = result.tagMessage;
              generated = true;
            } else if (decision === '__back') {
              state = S.ENTRIES; break;
            }
          }
        }

        if (state === S.ENTRIES) break;

        // Tag-only from draft: version already decided, skip to FINAL
        if (tagOnlyFromDraft) {
          ctx.nextVersion = savedDraft.nextVersion;
          state = S.FINAL;
        } else {
          state = ctx.mode === 'commit' ? S.FINAL : S.RELEASE_TYPE;
        }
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

      // ── Version bump (per selected package) ──────────────────────────────
      case S.VERSION: {
        // Calculate version for each selected package independently
        let allConfirmed = false;

        while (!allConfirmed) {
          const newVersions = {};

          for (const pkg of ctx.selectedPackages) {
            const pkgDir = join(projectRoot, pkg.path);
            let pkgData;
            try { pkgData = await readPackageJson(pkgDir); }
            catch (err) { console.error(chalk.red(`  ✖  ${err.message}`)); break; }

            const { nextVersion, baseType } = calculateNextVersion(
              pkgData.version, ctx.entries, ctx.preRelease, ctx.overrideBump
            );
            newVersions[pkg.name] = { next: nextVersion, current: pkgData.version, baseType };
          }

          // Show all packages at once and ask
          console.log('');
          console.log(chalk.bold('  Version bumps:'));
          Object.entries(newVersions).forEach(([name, { current, next, baseType }]) => {
            if (baseType === 'major') console.log(chalk.gray(`  ℹ  ${name}: major bump due to Removed entry.`));
            console.log(`  ${chalk.gray(name)}  ${current} → ${chalk.cyan(next)}  ${chalk.gray(`[${baseType}]`)}`);
          });
          console.log('');

          const firstPkg  = Object.values(newVersions)[0];
          const confirmed = await confirmVersionBump(
            Object.values(newVersions).map((v) => v.current).join(' / '),
            Object.values(newVersions).map((v) => v.next).join(' / '),
            firstPkg.baseType, ctx.preRelease
          );

          if (confirmed === '__back')   { state = S.RELEASE_TYPE; break; }
          if (confirmed === 'override') {
            const level = await askBumpLevel();
            if (level !== '__back') ctx.overrideBump = level;
            continue; // recalculate
          }

          // 'yes'
          ctx.nextVersion = Object.fromEntries(
            Object.entries(newVersions).map(([name, { next }]) => [name, next])
          );
          ctx.overrideBump = null;
          allConfirmed = true;
        }

        if (state === S.RELEASE_TYPE) break;
        state = S.FINAL;
        break;
      }

      // ── Final summary + confirm ──────────────────────────────────────────
      case S.FINAL: {
        const includeCommit = ctx.mode !== 'tag';
        const summary = buildSummary({
          mode: ctx.mode,
          nextVersion: ctx.nextVersion,
          branch: ctx.activeBranch,
          selectedPackages: ctx.selectedPackages.map((p) => p.name),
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
        const includeTag    = ctx.mode === 'tag' || ctx.mode === 'both' || ctx.mode === 'commit-bump';
        const includeCommit = ctx.mode !== 'tag';
        console.log('');

        try {
          // Write changelog + bump version for each selected package
          if (includeTag && ctx.mode !== 'tag') {
            for (const pkg of ctx.selectedPackages) {
              const pkgDir = join(projectRoot, pkg.path);
              const ver    = ctx.nextVersion[pkg.name];
              if (!ver) continue;

              const s1 = startSpinner(`Writing ${pkg.name} changelog...`);
              await writeChangelog(ver, ctx.entries, pkgDir);
              s1.stop(true);

              const s1b = startSpinner(`Writing ${pkg.name} release notes...`);
              await writeReleaseNotes(ver, ctx.entries, pkgDir);
              s1b.stop(true);

              const s2 = startSpinner(`Bumping ${pkg.name} to ${ver}...`);
              await writeNewVersion(ver, pkgDir);
              s2.stop(true);
            }
          }

          if (includeCommit) {
            const s3 = startSpinner('Staging changes...');
            gitAddAll(); s3.stop(true);

            const s4 = startSpinner('Committing...');
            gitCommit(ctx.commitMessage); s4.stop(true);

            const hash = getLastCommitHash();

            // commit-bump: save draft with committed status + nextVersion for later tag session
            if (ctx.mode === 'commit-bump') {
              await saveDraft(projectRoot, ctx.activeBranch, {
                entries: ctx.entries,
                status: 'committed',
                commitHash: hash,
                nextVersion: ctx.nextVersion,
                selectedPackages: ctx.selectedPackages.map((p) => p.name),
              });
              console.log('');
              console.log(chalk.bold.green('  ✔  Committed + bumped successfully!'));
              console.log(chalk.gray(`  Hash: ${hash.slice(0, 7)}`));
              console.log(chalk.gray(`  Build your project, then run bethink again and choose "Tag only" to cut the release tag.`));
              console.log(chalk.gray(`  File: ${DRAFTS_PATH}`));
              console.log('');
              process.exit(0);
            }

            // commit-only: save draft (no version bump)
            if (ctx.mode === 'commit') {
              await saveDraft(projectRoot, ctx.activeBranch, {
                entries: ctx.entries,
                status: 'committed',
                commitHash: hash,
                nextVersion: {},
                selectedPackages: ctx.selectedPackages.map((p) => p.name),
              });
              console.log('');
              console.log(chalk.bold.green('  ✔  Committed successfully!'));
              console.log(chalk.gray(`  Hash: ${hash.slice(0, 7)}`));
              console.log('');
              process.exit(0);
            }
          }

          // Tag-only: stage dist + version files, commit, then tag
          if (ctx.mode === 'tag') {
            const s5 = startSpinner('Staging all files (including dist)...');
            gitAddAll(); s5.stop(true);

            const s6 = startSpinner('Committing dist...');
            const tagVer = Object.values(ctx.nextVersion)[0];
            gitCommit(ctx.commitMessage || `chore: release ${tagVer}`);
            s6.stop(true);
          }

          // Commit+Tag (both): tag after the commit above
          if (ctx.mode === 'both' || ctx.mode === 'tag') {
            const tagVer    = Object.values(ctx.nextVersion)[0]; // use first package version for tag
            const s7 = startSpinner(`Tagging v${tagVer}...`);
            gitTag(tagVer, ctx.tagMessage); s7.stop(true);
          }

          await clearDrafts(projectRoot, ctx.activeBranch);

          console.log('');
          if (ctx.mode === 'both') {
            const tagVer = Object.values(ctx.nextVersion)[0];
            console.log(chalk.bold.green(`  🎉  Released v${tagVer} successfully!`));
          } else if (ctx.mode === 'tag') {
            const tagVer = Object.values(ctx.nextVersion)[0];
            console.log(chalk.bold.green(`  🏷   Tagged v${tagVer} successfully!`));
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

main().catch((err) => {
  console.error(chalk.red(`\n  Unexpected error: ${err.message}`));
  process.exit(1);
});
