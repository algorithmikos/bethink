import { readFile, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

const CONFIG_PATH = join(homedir(), '.bethink.json');

const DEFAULTS = {
  models: ['qwen2.5:14b', 'kamekichi128/qwen3-4b-instruct-2507', 'llama3.1:8b', 'dolphin-llama3'],
};

export async function loadConfig() {
  try {
    const raw = await readFile(CONFIG_PATH, 'utf-8');
    const parsed = JSON.parse(raw);

    // Normalise: support legacy single `model` string
    if (!parsed.models) {
      parsed.models = parsed.model
        ? [parsed.model, ...DEFAULTS.models].filter(
            (m, i, arr) => arr.indexOf(m) === i
          )
        : [...DEFAULTS.models];
    }

    return { ...DEFAULTS, ...parsed };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveConfig(config) {
  await writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

export { CONFIG_PATH };
