/**
 * llm-client.js
 *
 * Provider-agnostic LLM completion layer. Supported providers:
 *   - Ollama  (local inference, http://localhost:11434)
 *   - Gemini  (Google Generative Language API)
 *
 * Prompts are loaded from external .txt template files at runtime.
 * Template variables are interpolated via a simple {{KEY}} substitution.
 *
 * All public functions catch provider errors internally and return a
 * typed failure result, ensuring the calling workflow is never terminated
 * by an LLM failure.
 */

import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// ─── Constants ────────────────────────────────────────────────────────────────

const OLLAMA_BASE_URL = 'http://localhost:11434';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const PROMPT_DIR      = join(dirname(fileURLToPath(import.meta.url)), '../../config/prompts');

// Request timeout — overridden at startup by configure() from the global config.
let REQUEST_TIMEOUT = 30_000; // ms

// Commit convention hint — overridden at startup by configure().
let COMMIT_CONVENTION = 'conventional';

/**
 * Applies runtime configuration from the loaded global config object.
 * Called once at startup in cli.js before any LLM calls are made.
 *
 * @param {object} config
 * @param {number}  [config.llmTimeoutMs]
 * @param {string}  [config.commitConvention]
 */
export function configure({ llmTimeoutMs, commitConvention } = {}) {
  if (typeof llmTimeoutMs === 'number' && llmTimeoutMs > 0) REQUEST_TIMEOUT = llmTimeoutMs;
  if (typeof commitConvention === 'string' && commitConvention.trim()) COMMIT_CONVENTION = commitConvention.trim();
}

// ─── Rephrase Guidance ───────────────────────────────────────────────────────

/**
 * Per-type verb and example data injected into the rephrase prompt template.
 *
 * @type {Record<string, { label: string, verbs: string, example: string }>}
 */
const REPHRASE_GUIDANCE = {
  added:      { label: 'new feature or addition',          verbs: 'Added, Introduced, Implemented, Enabled, Exposed',               example: 'Added paginated export support to the Reports dashboard.' },
  changed:    { label: 'change to existing functionality', verbs: 'Updated, Improved, Refactored, Integrated, Replaced, Enhanced',  example: 'Improved search index performance by switching to a trie-based structure.' },
  deprecated: { label: 'deprecation of a feature',        verbs: 'Deprecated, Marked, Flagged',                                     example: 'Deprecated the legacy CSV export endpoint in favour of the new streaming API.' },
  removed:    { label: 'removal of a feature',            verbs: 'Removed, Dropped, Eliminated, Deleted',                           example: 'Removed the unused legacy authentication middleware.' },
  fixed:      { label: 'bug fix',                         verbs: 'Fixed, Resolved, Corrected, Prevented, Restored',                 example: 'Fixed missing loading indicator on the Admin Users page.' },
  security:   { label: 'security fix or improvement',     verbs: 'Patched, Fixed, Resolved, Hardened, Secured, Addressed',          example: 'Patched SQL injection vulnerability in the user search endpoint.' },
  build:      { label: 'build or infrastructure change',  verbs: 'Updated, Bumped, Replaced, Rebuilt',                              example: 'Updated CI pipeline to use Node.js 22 LTS.' },
};

const PUBLIC_LIKELY   = new Set(['added', 'fixed', 'security']);
const PUBLIC_UNLIKELY = new Set(['deprecated', 'removed', 'changed']);

// ─── Prompt Loading ───────────────────────────────────────────────────────────

/**
 * Loads a prompt template from the config/prompts directory and interpolates
 * all {{KEY}} placeholders with the provided values map.
 *
 * @param {string}              templateName  - Filename without path (e.g., 'rephrase-entry.txt').
 * @param {Record<string,string>} variables
 * @returns {Promise<string>}
 */
async function loadPrompt(templateName, variables = {}) {
  const raw = await readFile(join(PROMPT_DIR, templateName), 'utf-8');
  return Object.entries(variables).reduce(
    (text, [key, value]) => text.replaceAll(`{{${key}}}`, value ?? ''),
    raw,
  );
}

// ─── Raw Completion Functions ─────────────────────────────────────────────────

/**
 * Sends a completion request to the local Ollama server.
 *
 * @param {string}  prompt
 * @param {object}  provider
 * @param {boolean} expectJson
 * @returns {Promise<string>}
 */
async function ollamaComplete(prompt, provider, expectJson = false) {
  const res = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    signal:  AbortSignal.timeout(REQUEST_TIMEOUT),
    body:    JSON.stringify({
      model:    provider.model,
      prompt,
      stream:   false,
      ...(expectJson && { format: 'json' }),
    }),
  });
  if (!res.ok) throw new Error(`Ollama responded with status ${res.status}`);
  const data = await res.json();
  // <think> blocks from reasoning models are stripped from the response.
  return data.response.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/**
 * Sends a completion request to the Gemini API.
 *
 * @param {string} prompt
 * @param {object} provider
 * @returns {Promise<string>}
 */
async function geminiComplete(prompt, provider) {
  const url = `${GEMINI_BASE_URL}/${provider.model}:generateContent?key=${provider.apiKey}`;
  const res = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    signal:  AbortSignal.timeout(REQUEST_TIMEOUT),
    body:    JSON.stringify({
      contents:         [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.4 },
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`Gemini error ${res.status}: ${err?.error?.message ?? 'unknown'}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
}

/**
 * Dispatches a prompt to the appropriate provider backend.
 *
 * @param {string}  prompt
 * @param {object}  provider
 * @param {boolean} expectJson
 * @returns {Promise<string>}
 */
async function complete(prompt, provider, expectJson = false) {
  if (provider.type === 'ollama') return ollamaComplete(prompt, provider, expectJson);
  if (provider.type === 'gemini') return geminiComplete(prompt, provider);
  throw new Error(`Unknown provider type: ${provider.type}`);
}

// ─── Health Checks ────────────────────────────────────────────────────────────

/**
 * Returns true if the Ollama server is reachable.
 *
 * @returns {Promise<boolean>}
 */
export async function checkOllamaHealth() {
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Returns true if the Gemini API responds to a minimal probe request.
 *
 * @param {string} apiKey
 * @param {string} model
 * @returns {Promise<boolean>}
 */
export async function checkGeminiHealth(apiKey, model) {
  try {
    const url = `${GEMINI_BASE_URL}/${model}:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      signal:  AbortSignal.timeout(5000),
      body:    JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }] }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Dispatches a health check to the correct provider.
 *
 * @param {object} provider
 * @returns {Promise<boolean>}
 */
export async function checkProviderHealth(provider) {
  if (provider.type === 'ollama') return checkOllamaHealth();
  if (provider.type === 'gemini') return checkGeminiHealth(provider.apiKey, provider.model);
  return false;
}

// ─── LLM Tasks ────────────────────────────────────────────────────────────────

/**
 * Rephrases a raw developer note into a polished changelog entry.
 * Returns the raw message on LLM failure (fail-safe).
 *
 * @param {string} rawMessage
 * @param {string} type
 * @param {object} provider
 * @returns {Promise<{ text: string, fromLLM: boolean }>}
 */
export async function rephraseEntry(rawMessage, type, provider) {
  const guidance = REPHRASE_GUIDANCE[type] ?? REPHRASE_GUIDANCE.changed;
  try {
    const prompt = await loadPrompt('rephrase-entry.txt', {
      VERBS:       guidance.verbs,
      TYPE_LABEL:  guidance.label,
      EXAMPLE:     guidance.example,
      RAW_MESSAGE: rawMessage,
    });
    const text = await complete(prompt, provider);
    return { text, fromLLM: true };
  } catch {
    return { text: rawMessage, fromLLM: false };
  }
}

/**
 * Asks the LLM whether a changelog entry should appear in public release notes,
 * and requests a plain-language rephrasing if inclusion is recommended.
 * Returns a safe default on failure.
 *
 * @param {string} rawMessage
 * @param {string} devRephrased
 * @param {string} type
 * @param {object} provider
 * @returns {Promise<{ recommendation: 'include'|'exclude', reason: string, publicRephrased: string, fromLLM: boolean }>}
 */
export async function suggestPublicEntry(rawMessage, devRephrased, type, provider) {
  if (type === 'build') {
    return { recommendation: 'exclude', reason: 'Build entries are dev-only.', publicRephrased: '', fromLLM: true };
  }

  const likeliness = PUBLIC_LIKELY.has(type) ? 'likely' : PUBLIC_UNLIKELY.has(type) ? 'unlikely' : 'neutral';

  try {
    const prompt = await loadPrompt('public-entry-suggestion.txt', {
      TYPE:          type,
      RAW_MESSAGE:   rawMessage,
      DEV_REPHRASED: devRephrased,
      LIKELINESS:    likeliness,
    });
    const raw      = await complete(prompt, provider, provider.type === 'ollama');
    const match    = raw.match(/\{[\s\S]*\}/);
    const parsed   = JSON.parse(match ? match[0] : raw.trim());
    return {
      recommendation:  parsed.recommendation === 'include' ? 'include' : 'exclude',
      reason:          parsed.reason          ?? '',
      publicRephrased: parsed.publicRephrased ?? devRephrased,
      fromLLM:         true,
    };
  } catch {
    return {
      recommendation:  PUBLIC_LIKELY.has(type) ? 'include' : 'exclude',
      reason:          'LLM unavailable — default applied.',
      publicRephrased: devRephrased,
      fromLLM:         false,
    };
  }
}

/**
 * Generates a conventional commit message and optional tag annotation
 * from a list of changelog entries.
 * Returns safe fallback strings on LLM failure.
 *
 * @param {object[]} entries
 * @param {object}   provider
 * @param {boolean}  includeTag
 * @returns {Promise<{ commitMessage: string, tagMessage: string, fromLLM: boolean }>}
 */
export async function generateCommitAndTag(entries, provider, includeTag = true) {
  const entriesList = entries
    .map((e) => `[${e.type.toUpperCase()}] ${e.raw}`)
    .join('\n');

  try {
    const prompt = await loadPrompt('commit-and-tag.txt', {
      ENTRIES_LIST:       entriesList,
      COMMIT_CONVENTION:  COMMIT_CONVENTION,
      TAG_NOTE:           includeTag
        ? '2-4 terse technical sentences summarizing all changes for developers reading git log.'
        : 'Leave tagMessage as an empty string "".',
    });
    const raw    = await complete(prompt, provider, provider.type === 'ollama');
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    return { commitMessage: parsed.commitMessage, tagMessage: parsed.tagMessage, fromLLM: true };
  } catch (err) {
    // Regex fallback extracts values even from malformed JSON responses.
    const cm = (err?.partialResponse ?? '').match(/"commitMessage"\s*:\s*"([^"]+)"/);
    const tm = (err?.partialResponse ?? '').match(/"tagMessage"\s*:\s*"([^"]+)"/);
    return {
      commitMessage: cm?.[1] ?? `chore: update ${entries.length} change(s)`,
      tagMessage:    tm?.[1] ?? entries.map((e) => e.raw).join('. '),
      fromLLM:       false,
    };
  }
}

/**
 * Builds the full clipboard fallback context string.
 * This is copied to the system clipboard when the LLM is unreachable,
 * allowing the user to process the context via a web-based LLM.
 *
 * @param {object} context
 * @param {string}   context.projectRoot
 * @param {string}   context.branch
 * @param {string}   context.currentVersion
 * @param {object[]} context.entries
 * @param {string}   context.commitsSinceTag
 * @param {string}   context.diffStat
 * @param {string[]} context.tasks
 * @returns {Promise<string>}
 */
export async function buildClipboardContext(context) {
  return loadPrompt('clipboard-fallback.txt', {
    PROJECT_ROOT:      context.projectRoot,
    BRANCH:            context.branch,
    CURRENT_VERSION:   context.currentVersion,
    COMMITS_SINCE_TAG: context.commitsSinceTag || '(none)',
    ENTRIES_LIST:      context.entries.map((e) => `[${e.type.toUpperCase()}] ${e.raw}`).join('\n') || '(none)',
    DIFF_STAT:         context.diffStat,
    TASKS:             context.tasks.join('\n'),
  });
}
