/**
 * config-manager.js
 *
 * Manages two configuration scopes:
 *
 *   Global  (~/.bethink.json)          — LLM providers and tool-wide behaviour flags.
 *   Project (.bethink.project.json)    — Per-repo settings committed alongside the code.
 *
 * Applies forward-compatible migration from earlier global config schema versions.
 */

import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

// ─── Constants ────────────────────────────────────────────────────────────────

export const CONFIG_FILE_PATH         = join(homedir(), '.bethink.json');
export const PROJECT_CONFIG_FILE_NAME = '.bethink.project.json';

/**
 * The default global configuration applied when no config file is found.
 *
 * @type {object}
 */
const GLOBAL_DEFAULTS = {
  providers: [
    { type: 'ollama', model: 'qwen2.5:14b' },
  ],
  // When true, the LLM public-notes suggestion is called automatically for
  // every entry. When false (default), the user is asked first.
  autoSuggestPublicNotes: false,
  // LLM request timeout in milliseconds. Increase for large local models.
  llmTimeoutMs: 30_000,
  // Conventional commit type prefix used in generated commit messages.
  // Common values: 'conventional' (feat/fix/chore), 'angular', or a custom string
  // passed verbatim as a hint to the LLM prompt.
  commitConvention: 'conventional',
  // Default actions pre-selected when the action checkbox prompt opens.
  // Any combination of 'bump', 'commit', 'tag'.
  defaultActions: ['bump', 'commit', 'tag'],
};

/**
 * The default project configuration applied when no project config file exists.
 *
 * @type {object}
 */
const PROJECT_DEFAULTS = {
  // When false, the public release-notes flow is skipped entirely for this
  // repository. Set to false for internal tools, backends, and libraries
  // where public-facing release notes are not meaningful.
  publicNotes: true,
};

// ─── Migration ────────────────────────────────────────────────────────────────

/**
 * Migrates earlier configuration schema shapes to the current format.
 * Handles:
 *   - v1 flat `model` string  → `providers` array
 *   - v2 `models` array       → `providers` array
 *
 * @param {object} raw
 * @returns {object}
 */
function migrateConfig(raw) {
  const out = { ...GLOBAL_DEFAULTS };

  if (raw.models && !raw.providers) {
    // v2 schema: models[] → providers[]
    out.providers = raw.models.map((m) => ({ type: 'ollama', model: m }));
  } else if (raw.model && !raw.providers && !raw.models) {
    // v1 schema: single model string → providers[]
    out.providers = [{ type: 'ollama', model: raw.model }];
  } else if (raw.providers) {
    out.providers = raw.providers;
  }

  // Preserve explicit false; only fall back to default when the field is absent.
  if (typeof raw.autoSuggestPublicNotes === 'boolean') {
    out.autoSuggestPublicNotes = raw.autoSuggestPublicNotes;
  }
  if (typeof raw.llmTimeoutMs === 'number' && raw.llmTimeoutMs > 0) {
    out.llmTimeoutMs = raw.llmTimeoutMs;
  }
  if (typeof raw.commitConvention === 'string' && raw.commitConvention.trim()) {
    out.commitConvention = raw.commitConvention.trim();
  }
  if (Array.isArray(raw.defaultActions)) {
    out.defaultActions = raw.defaultActions.filter((a) => ['bump', 'commit', 'tag'].includes(a));
  }

  return out;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Loads and migrates the user configuration from disk.
 * Returns DEFAULTS when the file is absent or unparseable.
 *
 * @returns {Promise<object>}
 */
export async function loadConfig() {
  try {
    const raw = JSON.parse(await readFile(CONFIG_FILE_PATH, 'utf-8'));
    return migrateConfig(raw);
  } catch {
    return { ...GLOBAL_DEFAULTS };
  }
}

// ─── Project Config ───────────────────────────────────────────────────────────

/**
 * Loads the per-project configuration from .bethink.project.json at the
 * given project root. Returns PROJECT_DEFAULTS when the file is absent.
 *
 * @param {string} projectRoot
 * @returns {Promise<object>}
 */
export async function loadProjectConfig(projectRoot) {
  try {
    const raw = JSON.parse(
      await readFile(join(projectRoot, PROJECT_CONFIG_FILE_NAME), 'utf-8'),
    );
    return {
      ...PROJECT_DEFAULTS,
      ...(typeof raw.publicNotes === 'boolean' ? { publicNotes: raw.publicNotes } : {}),
    };
  } catch {
    return { ...PROJECT_DEFAULTS };
  }
}

/**
 * Writes the per-project configuration to .bethink.project.json at the
 * given project root.
 *
 * @param {string} projectRoot
 * @param {object} projectConfig
 */
export async function saveProjectConfig(projectRoot, projectConfig) {
  await writeFile(
    join(projectRoot, PROJECT_CONFIG_FILE_NAME),
    JSON.stringify(projectConfig, null, 2) + '\n',
    'utf-8',
  );
}

/**
 * Writes the configuration object to disk.
 *
 * @param {object} config
 */
export async function saveConfig(config) {
  await writeFile(CONFIG_FILE_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

/**
 * Returns a human-readable label for a provider configuration object.
 * Format: `type:model`
 *
 * @param {object} provider
 * @returns {string}
 */
export function providerLabel(provider) {
  return `${provider.type}:${provider.model}`;
}
