/**
 * workflow-orchestrator.js
 *
 * Coordinates the core versioning workflow. Responsibilities:
 *   - Resolving commits since the last Git tag (build commits excluded).
 *   - Detecting the "post-bump gap": commits added after a bump but before tagging.
 *   - Orchestrating per-entry LLM rephrasing and public-inclusion decisions.
 *   - Routing LLM failures to the Smart Copy clipboard fallback.
 *
 * No I/O logic resides here. All prompt and display calls are delegated
 * to ui-renderer.js. No rollback support. Single repo, single project.
 */

import * as git    from '../core/git-engine.js';
import * as store  from '../core/state-store.js';
import * as llm    from '../llm/llm-client.js';
import * as ui     from '../ui/ui-renderer.js';
import clipboardy  from 'clipboardy';
import chalk       from 'chalk';

// ─── Commit Filtering ─────────────────────────────────────────────────────────

/**
 * Filters out commits whose subject matches a conventional `build:` prefix.
 * Build commits are emitted by bethink itself and excluded from release context.
 *
 * @param {{ hash: string, subject: string }[]} commits
 * @returns {{ hash: string, subject: string }[]}
 */
function filterBuildCommits(commits) {
  return commits.filter((c) => !/^build(\(.+\))?:/i.test(c.subject));
}

// ─── Post-Bump Gap Detection ──────────────────────────────────────────────────

/**
 * Detects commits added after a bump but before a tag is created.
 * These represent unrecorded changes that must be surfaced in release artifacts.
 *
 * @param {string} sinceRef  - A commit hash or tag ref marking the bump point.
 * @returns {{ hash: string, subject: string }[]}
 */
function detectPostBumpGap(sinceRef) {
  if (!sinceRef) return [];
  try {
    return filterBuildCommits(git.getCommitsSinceRef(sinceRef));
  } catch {
    return [];
  }
}

// ─── Single Entry Enrichment ──────────────────────────────────────────────────

/**
 * Runs LLM rephrasing and (when enabled) public-inclusion decisions for a
 * single entry. Falls back to the raw message when the LLM is unavailable.
 *
 * @param {object}   entry                          - Raw entry { type, raw }.
 * @param {object}   provider                       - The active LLM provider.
 * @param {object[]} providers                      - All configured providers.
 * @param {object}   projectConfig                  - Per-repo config { publicNotes }.
 * @param {boolean}  autoSuggestPublicNotes         - Global flag from ~/.bethink.json.
 * @returns {Promise<object>}                       - Enriched entry.
 */
async function enrichEntry(entry, provider, providers, projectConfig, autoSuggestPublicNotes) {
  let rephrased      = entry.raw;
  let activeProvider = provider;

  // ── Rephrase decision ──────────────────────────────────────────────────────
  // Build entries describe CI/CD or infrastructure changes. LLM rephrasing
  // adds no value here — the type itself is self-explanatory. Skip straight
  // through; the raw message is used as-is.
  if (entry.type === 'build') {
    return {
      ...entry,
      rephrased:       entry.raw,
      includeInPublic: false,
      publicRephrased: '',
    };
  }

  const rephraseChoice = await ui.askRephraseChoice();

  if (rephraseChoice === 'rephrase') {
    // pendingText holds the current candidate — updated on each LLM call or manual edit.
    let pendingText = entry.raw;
    let loop        = true;

    while (loop) {
      const spinner = ui.startSpinner('Rephrasing…');
      const result  = await llm.rephraseEntry(entry.raw, entry.type, activeProvider);
      spinner.stop(result.fromLLM);

      if (!result.fromLLM) {
        ui.printWarning('LLM unavailable — raw message retained.');
        break;
      }

      pendingText = result.text;

      // Inner review loop — stays open until the user accepts or goes back.
      let reviewing = true;
      while (reviewing) {
        console.log(`\n  ${pendingText}\n`);
        const { decision, newProvider, editedText } = await ui.askLLMReview(
          'Keep this rephrasing', providers, activeProvider, pendingText,
        );
        activeProvider = newProvider;

        if (decision === 'keep') {
          rephrased = pendingText;
          loop      = false;
          reviewing = false;
        } else if (decision === 'edit') {
          // The edited text becomes the new candidate; shown again for a final review.
          pendingText = editedText;
        } else if (decision === 'retry') {
          // Exit inner loop, re-run the LLM with the original raw message.
          reviewing = false;
        } else {
          // '__back' — abandon rephrasing, keep the raw message.
          loop      = false;
          reviewing = false;
        }
      }
    }
  }

  // ── Public inclusion decision ──────────────────────────────────────────────
  // Skipped entirely when the project is not configured for public release notes.
  let includeInPublic = false;
  let publicRephrased = '';

  if (projectConfig.publicNotes) {
    let suggestion = null;

    if (autoSuggestPublicNotes) {
      // Global flag: call LLM first, then present the result for review.
      const pubSpinner = ui.startSpinner('Evaluating public relevance…');
      suggestion       = await llm.suggestPublicEntry(entry.raw, rephrased, entry.type, activeProvider);
      pubSpinner.stop(suggestion.fromLLM);
    }

    // Single prompt covers: use suggestion / manual / exclude / call-llm.
    const result = await ui.askPublicInclusion(suggestion);

    if (result.action === 'call-llm') {
      // User explicitly requested the LLM — call it now and ask again with the result.
      const pubSpinner2 = ui.startSpinner('Evaluating public relevance…');
      suggestion        = await llm.suggestPublicEntry(entry.raw, rephrased, entry.type, activeProvider);
      pubSpinner2.stop(suggestion.fromLLM);
      const result2 = await ui.askPublicInclusion(suggestion);
      if (result2.action === 'include') {
        includeInPublic = true;
        publicRephrased = result2.text || rephrased;
      } else if (result2.action === 'manual') {
        publicRephrased = await ui.askEditMessage(rephrased);
        includeInPublic = true;
      }
    } else if (result.action === 'include') {
      includeInPublic = true;
      publicRephrased = result.text || rephrased;
    } else if (result.action === 'manual') {
      publicRephrased = await ui.askEditMessage(rephrased);
      includeInPublic = true;
    }
    // result.action === 'exclude' — nothing to do
  }

  return { ...entry, rephrased, includeInPublic, publicRephrased };
}

// ─── Clipboard Fallback ───────────────────────────────────────────────────────

/**
 * Aggregates full session context, copies it to the system clipboard,
 * and waits for the user to paste back a JSON result from a web LLM.
 *
 * @param {object} context
 * @returns {Promise<object|null>} - Parsed LLM result, or null on failure.
 */
export async function runSmartCopyFallback(context) {
  const clipboardText = await llm.buildClipboardContext(context);

  // Attempt clipboard write. On headless servers, SSH sessions, or environments
  // without a display, clipboardy will throw. In that case the context is printed
  // to stdout so the user can copy it manually.
  let clipboardWritten = false;
  try {
    await clipboardy.write(clipboardText);
    clipboardWritten = true;
    ui.printSuccess('Full context copied to clipboard.');
  } catch {
    ui.printWarning('Clipboard unavailable (headless / SSH environment).');
    ui.printInfo('Copy the context below manually, process it with a web LLM, then paste the result.');
    console.log('');
    console.log(chalk.gray('─'.repeat(60)));
    console.log(clipboardText);
    console.log(chalk.gray('─'.repeat(60)));
  }

  console.log('');
  if (clipboardWritten) {
    ui.printInfo('Paste the context into a web LLM, then paste the JSON result back here.');
  }
  console.log('');

  try {
    const raw   = await ui.askPasteResult();
    const match = raw.match(/\{[\s\S]*\}/);
    return JSON.parse(match ? match[0] : raw);
  } catch {
    ui.printError('Could not parse the pasted result.');
    return null;
  }
}

// ─── Main Export ─────────────────────────────────────────────────────────────

/**
 * Collects and enriches changelog entries for the current session.
 *
 * Handles:
 *   - Git context (commits since last tag, post-bump gap detection).
 *   - Saved state resumption and discard.
 *   - Interactive entry collection loop.
 *   - Per-entry LLM enrichment with fallback routing.
 *
 * @param {object}      opts
 * @param {string}      opts.projectRoot
 * @param {string}      opts.branch
 * @param {string}      opts.currentVersion
 * @param {object}      opts.provider
 * @param {object[]}    opts.providers
 * @param {object|null} opts.savedState
 * @returns {Promise<{ entries: object[], postBumpGapCommits: object[] }>}
 */
export async function collectAndEnrichEntries({ projectRoot, branch, currentVersion, provider, providers, savedState, projectConfig, autoSuggestPublicNotes }) {
  const latestTag       = git.getLatestTag();
  const commitsSinceTag = filterBuildCommits(git.getCommitsSinceRef(latestTag));

  ui.printInfo(`${commitsSinceTag.length} relevant commit(s) found since ${latestTag ?? 'the beginning of history'}.`);

  // ── Post-bump gap ─────────────────────────────────────────────────────────
  // When a bump was committed in a prior session but no tag followed, any
  // commits added after that specific bump commit are detected and surfaced.
  // The saved commitHash — not the latest tag — is the range start, ensuring
  // only genuinely new work (not the bump commit itself) is reported.
  const postBumpGapCommits = (savedState?.bumpedVersion && savedState?.commitHash)
    ? detectPostBumpGap(savedState.commitHash)
    : [];

  // ── Restore pending entries from saved state ───────────────────────────────
  let entries = savedState?.pendingEntries ?? [];

  if (entries.length > 0) {
    ui.printInfo(`${entries.length} pending entr${entries.length === 1 ? 'y' : 'ies'} restored from previous session.`);
  }

  // ── Surface post-bump gap commits ─────────────────────────────────────────
  // Commits added after the bump but before the tag are listed once, clearly.
  // They are not auto-added as entries — the user decides what to log for them.
  if (postBumpGapCommits.length > 0) {
    console.log('');
    ui.printWarning(`${postBumpGapCommits.length} commit(s) were made after the last bump with no changelog entry:`);
    postBumpGapCommits.forEach((c) => console.log(`    ${chalk.gray(c.hash)}  ${c.subject}`));
    ui.printInfo('Add entries below to document these changes before proceeding.');
    console.log('');
  }

  // ── Entry collection loop ──────────────────────────────────────────────────
  // Provider health is checked at most once per collection session.
  let sessionProviderHealthy = null;
  let collecting = true;
  while (collecting) {
    const action = await ui.askEntryAction(entries.length > 0);

    if (action === '__back') {
      // Offer to save before discarding, so the user doesn't lose work.
      if (entries.length > 0) {
        const saveChoice = await ui.askSaveBeforeBack();
        if (saveChoice === 'save') {
          await store.saveState(projectRoot, branch, {
            pendingEntries: entries,
            bumpedVersion:  savedState?.bumpedVersion ?? null,
            status:         'pending',
          });
          ui.printSuccess('Session saved. Run bethink again to resume.');
          process.exit(0);
        }
        // saveChoice === 'discard' — fall through and exit the loop
      }
      collecting = false;
      break;
    }

    if (action === 'proceed') {
      collecting = false;
      break;
    }

    if (action === 'review') {
      entries = await ui.reviewEntries(entries);
      // Persist the corrected entries immediately so an interruption after
      // editing does not restore the pre-edit versions from state.
      await store.saveState(projectRoot, branch, {
        pendingEntries: entries,
        bumpedVersion:  savedState?.bumpedVersion ?? null,
        status:         'pending',
      });
      continue;
    }

    if (action === 'save') {
      await store.saveState(projectRoot, branch, {
        pendingEntries: entries,
        bumpedVersion:  savedState?.bumpedVersion ?? null,
        status:         'pending',
      });
      ui.printSuccess('Session saved. Run bethink again to resume.');
      process.exit(0);
    }

    // An entry type key was returned — collect the raw message.
    const raw      = await ui.askEntryMessage(action);
    const rawEntry = { type: action, raw };

    // ── LLM health gate ────────────────────────────────────────────────────
    // The health result is cached for the lifetime of the collection loop.
    // A live HTTP check is made only on the first entry; subsequent entries
    // reuse the cached result. If the provider goes down mid-session, the
    // next entry will still use the cached 'healthy' value — but the LLM
    // call itself will fail and fall back gracefully through the existing
    // error handling in rephraseEntry / suggestPublicEntry.
    if (sessionProviderHealthy === null) {
      sessionProviderHealthy = await llm.checkProviderHealth(provider);
    }
    const healthy = sessionProviderHealthy;
    if (!healthy) {
      const fallbackChoice = await ui.askLLMFallback();

      if (fallbackChoice === 'abort') {
        process.exit(0);
      }

      if (fallbackChoice === 'clipboard') {
        const result = await runSmartCopyFallback({
          projectRoot,
          branch,
          currentVersion,
          entries:         [...entries, rawEntry],
          commitsSinceTag: commitsSinceTag.map((c) => `${c.hash}  ${c.subject}`).join('\n'),
          diffStat:        git.getDiffStat(),
          tasks:           ['rephrase entries', 'generate commit message', 'generate tag annotation'],
        });

        if (result?.rephrasedEntries) {
          const enriched = result.rephrasedEntries.map((r) => ({
            type:            r.type,
            raw:             r.raw,
            rephrased:       r.rephrased,
            includeInPublic: false,
            publicRephrased: '',
          }));
          entries    = [...entries, ...enriched];
          collecting = false;
          break;
        }
      }

      // Fallback: keep raw, unpolished message and continue.
      entries.push({ ...rawEntry, rephrased: raw, includeInPublic: false, publicRephrased: '' });
      continue;
    }

    // ── Normal LLM enrichment ─────────────────────────────────────────────
    const enriched = await enrichEntry(rawEntry, provider, providers, projectConfig, autoSuggestPublicNotes);
    entries.push(enriched);
  }

  return { entries, postBumpGapCommits };
}
