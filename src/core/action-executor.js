/**
 * action-executor.js
 *
 * Executes the three atomic actions: Bump, Commit, and Tag.
 * Each action is independently invocable. The caller determines which
 * combination runs based on the user's multi-select from ui-renderer.js.
 *
 * No prompt I/O is performed here — all confirmation was obtained upstream.
 * No rollback support. Single repo, single project.
 */

import * as git        from '../core/git-engine.js';
import * as manifest   from '../adapters/manifest-adapter.js';
import * as changelog  from '../core/changelog-writer.js';
import * as vEngine    from '../core/version-engine.js';
import * as store      from '../core/state-store.js';
import * as llm        from '../llm/llm-client.js';
import * as ui         from '../ui/ui-renderer.js';

// ─── Bump ─────────────────────────────────────────────────────────────────────

/**
 * Increments the version in the detected manifest file, writes CHANGELOG.md
 * and RELEASE-NOTES.md, then persists the bumped version to the state store.
 *
 * @param {object}   opts
 * @param {string}   opts.projectDir
 * @param {string}   opts.projectRoot
 * @param {string}   opts.branch
 * @param {object[]} opts.entries
 * @param {string|null} opts.preReleaseId
 * @param {string|null} opts.overrideBump
 * @returns {Promise<{ newVersion: string, strategyName: string }>}
 */
export async function executeBump({ projectDir, projectRoot, branch, entries, preReleaseId, overrideBump }) {
  const latestTag = git.getLatestTag();
  const detected  = await manifest.readManifestVersion(projectDir, latestTag);

  if (!detected) {
    throw new Error('No supported manifest file found in project directory.');
  }

  const { version: currentVersion, strategy } = detected;
  const { nextVersion } = vEngine.calculateNextVersion(currentVersion, entries, preReleaseId, overrideBump);

  const s1 = ui.startSpinner(`Writing ${nextVersion} to ${strategy.name}…`);
  await manifest.writeManifestVersion(projectDir, nextVersion);
  s1.stop();

  const s2 = ui.startSpinner('Writing CHANGELOG.md…');
  await changelog.writeChangelog(nextVersion, entries, projectDir);
  s2.stop();

  const s3 = ui.startSpinner('Writing RELEASE-NOTES.md…');
  await changelog.writeReleaseNotes(nextVersion, entries, projectDir);
  s3.stop();

  // The bumped version is persisted so the Tag action can reference it
  // even if the user closes and reopens the tool before tagging.
  await store.saveState(projectRoot, branch, {
    pendingEntries: entries,
    bumpedVersion:  nextVersion,
    status:         'bumped',
  });

  return { newVersion: nextVersion, strategyName: strategy.name };
}

// ─── Commit ───────────────────────────────────────────────────────────────────

/**
 * Stages all working tree changes and creates a Git commit with an
 * LLM-generated conventional commit message. Falls back to a raw message
 * on LLM failure. The user is given an edit opportunity before execution.
 *
 * The commit hash is persisted to the state store so the Tag action can
 * reference it across sessions, and so rollback remains available.
 *
 * @param {object}   opts
 * @param {object[]} opts.entries
 * @param {object}   opts.provider
 * @param {object[]} opts.providers
 * @param {string}   opts.projectRoot
 * @param {string}   opts.branch
 * @param {boolean}  opts.willTag  - When true, the LLM is asked to produce a tag
 *                                   annotation alongside the commit message so both
 *                                   can be reviewed in the same round-trip.
 * @returns {Promise<{ commitMessage: string, commitHash: string }>}
 */
export async function executeCommit({ entries, provider, providers, projectRoot, branch, willTag }) {
  const spinner = ui.startSpinner('Generating commit message…');
  const result  = await llm.generateCommitAndTag(entries, provider, willTag);
  spinner.stop(result.fromLLM);

  if (!result.fromLLM) {
    ui.printWarning('LLM unavailable — a raw commit message was applied.');
  }

  let commitMessage = result.commitMessage;

  // Review loop — stays open until the user accepts or goes back.
  // Edits update the candidate in-place; the loop re-displays before re-prompting.
  while (true) {
    console.log(`\n  ${commitMessage}\n`);
    const { decision, editedText } = await ui.askLLMReview(
      'Keep this commit message', providers, provider, commitMessage,
    );
    if (decision === 'keep')  { break; }
    if (decision === 'edit')  { commitMessage = editedText; continue; }
    if (decision === 'retry') {
      const spinner2 = ui.startSpinner('Regenerating commit message…');
      const retry    = await llm.generateCommitAndTag(entries, provider, willTag);
      spinner2.stop(retry.fromLLM);
      if (retry.fromLLM) commitMessage = retry.commitMessage;
      continue;
    }
    // '__back' — fall through, commitMessage stays as-is (caller decides what to do)
    break;
  }

  const s2 = ui.startSpinner('Staging all changes…');
  git.stageAll();
  s2.stop();

  const s3 = ui.startSpinner('Creating commit…');
  git.commit(commitMessage);
  s3.stop();

  const commitHash = git.getHeadHash();

  // The commit hash is persisted so the subsequent Tag action and rollback
  // support can both reference it, even across tool restarts.
  await store.saveState(projectRoot, branch, {
    commitHash,
    status: 'committed',
  });

  return { commitMessage, commitHash };
}

// ─── Tag ──────────────────────────────────────────────────────────────────────

/**
 * Creates an annotated Git tag at the current HEAD.
 * The annotation is LLM-generated from all accumulated entries.
 * State is cleared on success — the tag becomes the canonical version reference.
 *
 * @param {object}   opts
 * @param {string}   opts.version
 * @param {object[]} opts.entries
 * @param {object}   opts.provider
 * @param {object[]} opts.providers
 * @param {string}   opts.projectRoot
 * @param {string}   opts.branch
 * @returns {Promise<void>}
 */
export async function executeTag({ version, entries, provider, providers, projectRoot, branch }) {
  const spinner = ui.startSpinner('Generating tag annotation…');
  const result  = await llm.generateCommitAndTag(entries, provider, true);
  spinner.stop(result.fromLLM);

  if (!result.fromLLM) {
    ui.printWarning('LLM unavailable — a raw tag annotation was applied.');
  }

  let tagMessage = result.tagMessage || entries.map((e) => e.raw).join('. ');

  // Review loop — stays open until the user accepts or goes back.
  while (true) {
    console.log(`\n  ${tagMessage}\n`);
    const { decision, editedText } = await ui.askLLMReview(
      'Keep this tag annotation', providers, provider, tagMessage,
    );
    if (decision === 'keep')  { break; }
    if (decision === 'edit')  { tagMessage = editedText; continue; }
    if (decision === 'retry') {
      const spinner2 = ui.startSpinner('Regenerating tag annotation…');
      const retry    = await llm.generateCommitAndTag(entries, provider, true);
      spinner2.stop(retry.fromLLM);
      if (retry.fromLLM) tagMessage = retry.tagMessage;
      continue;
    }
    break;
  }

  const s2 = ui.startSpinner(`Creating tag v${version}…`);
  git.createTag(version, tagMessage);
  s2.stop();

  // The tag is now the canonical version reference — state is no longer needed.
  await store.clearState(projectRoot, branch);

  ui.printSuccess(`Tagged v${version} successfully.`);
}
