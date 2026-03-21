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
 * Runs LLM rephrasing and public-inclusion decisions for a single entry.
 * Falls back to the raw message when the LLM is unavailable.
 *
 * @param {object}   entry            - Raw entry { type, raw }.
 * @param {object}   provider         - The active LLM provider.
 * @param {object[]} providers        - All configured providers (for retry/switch UI).
 * @returns {Promise<object>}         - Enriched entry with rephrased and public fields.
 */
async function enrichEntry(entry, provider, providers) {
  let rephrased      = entry.raw;
  let activeProvider = provider;

  // ── Rephrase decision ──────────────────────────────────────────────────────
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
  let includeInPublic  = false;
  let publicRephrased  = '';

  const pubSpinner  = ui.startSpinner('Evaluating public relevance…');
  const suggestion  = await llm.suggestPublicEntry(entry.raw, rephrased, entry.type, activeProvider);
  pubSpinner.stop(suggestion.fromLLM);

  const publicChoice = await ui.askPublicInclusion(suggestion);

  if (publicChoice === 'include-suggested') {
    includeInPublic = true;
    publicRephrased = suggestion.publicRephrased;
  } else if (publicChoice === 'include-rephrase') {
    publicRephrased = await ui.askEditMessage(suggestion.publicRephrased);
    includeInPublic = true;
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

  try {
    await clipboardy.write(clipboardText);
    ui.printSuccess('Full context copied to clipboard.');
    console.log('');
    ui.printInfo('Paste the context into a web LLM, then paste the JSON result back here.');
    console.log('');

    const raw   = await ui.askPasteResult();
    const match = raw.match(/\{[\s\S]*\}/);
    return JSON.parse(match ? match[0] : raw);
  } catch {
    ui.printError('Smart Copy failed — clipboard inaccessible or result unparseable.');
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
export async function collectAndEnrichEntries({ projectRoot, branch, currentVersion, provider, providers, savedState }) {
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

  if (postBumpGapCommits.length > 0) {
    ui.printWarning(`${postBumpGapCommits.length} commit(s) detected after the last bump. These will be appended to release artifacts.`);
    postBumpGapCommits.forEach((c) => console.log(`    ${c.hash}  ${c.subject}`));
    console.log('');
  }

  // ── Restore pending entries from saved state ───────────────────────────────
  let entries = savedState?.pendingEntries ?? [];

  if (entries.length > 0) {
    ui.printInfo(`${entries.length} pending entr${entries.length === 1 ? 'y' : 'ies'} restored from previous session.`);
  }

  // ── Entry collection loop ──────────────────────────────────────────────────
  let collecting = true;
  while (collecting) {
    const action = await ui.askEntryAction(entries.length > 0);

    if (action === '__back') {
      collecting = false;
      break;
    }

    if (action === 'proceed') {
      collecting = false;
      break;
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
    const healthy = await llm.checkProviderHealth(provider);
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
    const enriched = await enrichEntry(rawEntry, provider, providers);
    entries.push(enriched);
  }

  return { entries, postBumpGapCommits };
}
