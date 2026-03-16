import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

export const CONFIG_PATH = join(homedir(), '.bethink.json');

const DEFAULTS = {
  providers: [
    { type: 'ollama', model: 'qwen2.5:14b' },
  ],
  packages: [],
};

// ─── Migration from old flat schema ──────────────────────────────────────────
// Old shape: { models: [...], ... }
// New shape: { providers: [...], packages: [...] }

function migrate(raw) {
  const out = { ...DEFAULTS };

  // Migrate old models array → ollama providers
  if (raw.models && !raw.providers) {
    out.providers = raw.models.map((m) => ({ type: 'ollama', model: m }));
  } else if (raw.providers) {
    out.providers = raw.providers;
  }

  // Migrate old model string
  if (raw.model && !raw.providers && !raw.models) {
    out.providers = [{ type: 'ollama', model: raw.model }];
  }

  out.packages = raw.packages ?? [];

  return out;
}

export async function loadConfig() {
  try {
    const raw = JSON.parse(await readFile(CONFIG_PATH, 'utf-8'));
    return migrate(raw);
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveConfig(config) {
  await writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

// ─── Provider helpers ─────────────────────────────────────────────────────────

export function providerLabel(provider) {
  if (provider.type === 'ollama') return `ollama:${provider.model}`;
  if (provider.type === 'gemini') return `gemini:${provider.model}`;
  return `${provider.type}:${provider.model}`;
}

// ─── Package helpers ──────────────────────────────────────────────────────────

export function defaultPackages(packages) {
  return packages.filter((p) => p.default).map((p) => p.name);
}
