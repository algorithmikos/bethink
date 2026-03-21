/**
 * config-manager.js
 *
 * Manages the user configuration file at ~/.bethink.json.
 * Applies forward-compatible migration from earlier schema versions.
 * Provides helpers for building human-readable provider labels.
 */

import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

// ─── Constants ────────────────────────────────────────────────────────────────

export const CONFIG_FILE_PATH = join(homedir(), '.bethink.json');

/**
 * The default configuration applied when no config file is found.
 *
 * @type {object}
 */
const DEFAULTS = {
  providers: [
    { type: 'ollama', model: 'qwen2.5:14b' },
  ],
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
  const out = { ...DEFAULTS };

  if (raw.models && !raw.providers) {
    // v2 schema: models[] → providers[]
    out.providers = raw.models.map((m) => ({ type: 'ollama', model: m }));
  } else if (raw.model && !raw.providers && !raw.models) {
    // v1 schema: single model string → providers[]
    out.providers = [{ type: 'ollama', model: raw.model }];
  } else if (raw.providers) {
    out.providers = raw.providers;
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
    return { ...DEFAULTS };
  }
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
