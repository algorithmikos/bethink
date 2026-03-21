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
import * as store      from '../core/state-store.js';
import * as llm        from '../llm/llm-client.js';
import * as ui         from '../ui/ui-renderer.js';

// ─── Bump ─────────────────────────────────────────────────────────────────────

/**
 * Writes the confirmed version to the detected manifest file and persists
 * the bumped version to the state store.
 *
 * Changelog and release-notes files are NOT written here — they are written
 * by executeTag at the moment the release is actually cut, ensuring the
 * documents are final and include any post-bump gap commits.
 *
 * The version to write is passed in as opts.nextVersion — it was already
 * calculated and confirmed by the user in S.VERSION. No recalculation is
 * performed here; this function is a pure write executor.
 *
 * @param {object}   opts
 * @param {string}   opts.projectDir
 * @param {string}   opts.projectRoot
 * @param {string}   opts.branch
 * @param {string}   opts.nextVersion  - The confirmed version string to write.
 * @param {object[]} opts.entries
 * @returns {Promise<{ newVersion: string, strategyName: string }>}
 */
export async function executeBump({ projectDir, projectRoot, branch, nextVersion, entries }) {
  const latestTag = git.getLatestTag();
  const detected  = await manifest.readManifestVersion(projectDir, latestTag);

  if (!detected) {
    throw new Error('No supported manifest file found in project directory.');
  }

  const { strategy } = detected;

  // When bethink.version.json is being written for the first time, tell the
  // user what it is so the new file is not surprising.
  const isNewBethinkFile = strategy.name === manifest.BETHINK_VERSION_FILE
    && !(await manifest.fileExistsAt(projectDir, manifest.BETHINK_VERSION_FILE));

  const s1 = ui.startSpinner(`Writing ${nextVersion} to ${strategy.name}…`);
  await manifest.writeManifestVersion(projectDir, nextVersion);
  s1.stop();

  if (isNewBethinkFile) {
    ui.printInfo(
      `bethink.version.json was created — this is a lightweight version file ` +
      `used by bethink when no package manager manifest is detected. ` +
      `Commit it alongside your code.`,
    );
  }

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

  // Stage all changes. git.stageAll() is used here because the user has
  // already reviewed the entries and confirmed. If a pre-commit hook rejects
  // the commit, the staged changes remain intact and the error is surfaced
  // with a recovery suggestion rather than leaving state inconsistent.
  const s2 = ui.startSpinner('Staging all changes…');
  git.stageAll();
  s2.stop();

  const s3 = ui.startSpinner('Creating commit…');
  try {
    git.commit(commitMessage);
  } catch (err) {
    s3.stop(false);
    // A pre-commit hook or other git error rejected the commit.
    // The manifest version has already been written (if Bump ran before Commit).
    // Persist current state so the user can fix the hook issue and resume.
    await store.saveState(projectRoot, branch, {
      status: 'pending',
    });
    throw new Error(
      `Commit failed: ${err.message}\n` +
      `  Staged changes have been preserved. Fix the issue above, then run:\n` +
      `  git commit -m "${commitMessage.split('\n')[0]}"\n` +
      `  Or run bethink again to resume from the saved session.`,
    );
  }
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
 * Creates an annotated Git tag at the current HEAD, and writes CHANGELOG.md
 * and (when publicNotes is enabled) RELEASE-NOTES.md at the moment of tagging.
 * The annotation is LLM-generated from all accumulated entries.
 * State is cleared on success — the tag becomes the canonical version reference.
 *
 * @param {object}   opts
 * @param {string}   opts.version
 * @param {object[]} opts.entries
 * @param {object}   opts.provider
 * @param {object[]} opts.providers
 * @param {string}   opts.projectRoot
 * @param {string}   opts.projectDir
 * @param {string}   opts.branch
 * @param {boolean}  opts.publicNotes  - When false, RELEASE-NOTES.md is not written.
 * @returns {Promise<void>}
 */
export async function executeTag({ version, entries, provider, providers, projectRoot, projectDir, branch, publicNotes }) {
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

  // ── Create the tag first ──────────────────────────────────────────────────
  // The tag is created before changelog files are written so that a tag
  // creation failure (duplicate tag, permission error) leaves no partial
  // file state on disk. If the file writes fail after a successful tag,
  // the tag still exists as the canonical version reference and the
  // changelogs can be written manually or by re-running the tool.
  const s2 = ui.startSpinner(`Creating tag v${version}…`);
  git.createTag(version, tagMessage);
  s2.stop();

  // ── Write changelog files after the tag is confirmed ─────────────────────
  const sc = ui.startSpinner('Writing CHANGELOG.md…');
  await changelog.writeChangelog(version, entries, projectDir);
  sc.stop();

  if (publicNotes) {
    const sp = ui.startSpinner('Writing RELEASE-NOTES.md…');
    await changelog.writeReleaseNotes(version, entries, projectDir);
    sp.stop();
  }

  // The tag is now the canonical version reference — state is no longer needed.
  await store.clearState(projectRoot, branch);

  ui.printSuccess(`Tagged v${version} successfully.`);
}
