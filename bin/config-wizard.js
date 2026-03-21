/**
 * config-wizard.js
 *
 * Interactive setup wizard for ~/.bethink.json.
 * Configures LLM providers. No package or path configuration is collected —
 * the tool operates on the repository root where it is invoked.
 */

import inquirer from 'inquirer';
import chalk    from 'chalk';
import { loadConfig, saveConfig, providerLabel, CONFIG_FILE_PATH } from '../src/core/config-manager.js';
import { checkProviderHealth }                                      from '../src/llm/llm-client.js';
import { startSpinner, printSuccess, printWarning, printInfo }      from '../src/ui/ui-renderer.js';

// ─── Provider Type Definitions ────────────────────────────────────────────────

const PROVIDER_TYPES = [
  { name: 'Ollama  (local inference)',         value: 'ollama'  },
  { name: 'Gemini  (Google Cloud — API key required)', value: 'gemini'  },
];

const OLLAMA_PRESETS = [
  { name: 'qwen2.5:14b  (recommended)',   value: 'qwen2.5:14b'   },
  { name: 'llama3.1:8b',                  value: 'llama3.1:8b'   },
  { name: 'mistral:7b',                   value: 'mistral:7b'    },
  { name: 'gemma3:12b',                   value: 'gemma3:12b'    },
  { name: 'Enter a custom model name',    value: '__custom__'    },
];

const GEMINI_PRESETS = [
  { name: 'gemini-1.5-flash  (fast, free tier)',  value: 'gemini-1.5-flash'  },
  { name: 'gemini-1.5-pro    (higher quality)',   value: 'gemini-1.5-pro'    },
  { name: 'Enter a custom model name',            value: '__custom__'        },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Prompts the user to configure a single LLM provider entry.
 * Health is checked immediately after configuration.
 *
 * @returns {Promise<object>} - A configured provider object.
 */
async function collectProvider() {
  const { type } = await inquirer.prompt([{
    type:    'list',
    name:    'type',
    message: 'Provider type:',
    choices: PROVIDER_TYPES,
  }]);

  if (type === 'ollama') {
    const { modelChoice } = await inquirer.prompt([{
      type:    'list',
      name:    'modelChoice',
      message: 'Ollama model:',
      choices: OLLAMA_PRESETS,
    }]);

    let model = modelChoice;
    if (modelChoice === '__custom__') {
      const { custom } = await inquirer.prompt([{
        type:     'input',
        name:     'custom',
        message:  'Model name (e.g. phi3:mini):',
        validate: (v) => v.trim().length > 0 || 'Model name cannot be empty.',
      }]);
      model = custom.trim();
    }

    const provider = { type: 'ollama', model };
    const spinner  = startSpinner(`Checking ${providerLabel(provider)}…`);
    const healthy  = await checkProviderHealth(provider);
    spinner.stop(healthy);
    if (!healthy) printWarning('Ollama is not reachable — make sure it is running before using bethink.');
    return provider;
  }

  // Gemini
  const { apiKey } = await inquirer.prompt([{
    type:     'input',
    name:     'apiKey',
    message:  'Gemini API key:',
    validate: (v) => v.trim().length > 0 || 'API key cannot be empty.',
  }]);

  const { modelChoice } = await inquirer.prompt([{
    type:    'list',
    name:    'modelChoice',
    message: 'Gemini model:',
    choices: GEMINI_PRESETS,
  }]);

  let model = modelChoice;
  if (modelChoice === '__custom__') {
    const { custom } = await inquirer.prompt([{
      type:     'input',
      name:     'custom',
      message:  'Model name:',
      validate: (v) => v.trim().length > 0 || 'Model name cannot be empty.',
    }]);
    model = custom.trim();
  }

  const provider = { type: 'gemini', model, apiKey: apiKey.trim() };
  const spinner  = startSpinner(`Checking ${providerLabel(provider)}…`);
  const healthy  = await checkProviderHealth(provider);
  spinner.stop(healthy);
  if (!healthy) printWarning('Gemini API key may be invalid — verify it and re-run --config.');
  return provider;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Runs the interactive configuration wizard.
 * The wizard reads the existing config, allows providers to be added or
 * removed, then writes the result back to disk.
 */
export async function runConfigWizard() {
  console.log('');
  console.log(chalk.bold.cyan('  bethink — configuration'));
  console.log(chalk.gray('  ─────────────────────────────────'));
  console.log('');
  printInfo(`Config file: ${CONFIG_FILE_PATH}`);
  console.log('');

  const config = await loadConfig();

  // ── Display existing providers ───────────────────────────────────────────
  if (config.providers.length > 0) {
    console.log(chalk.bold('  Current providers:'));
    config.providers.forEach((p, i) => {
      console.log(`  ${chalk.gray(`${i + 1}.`)} ${providerLabel(p)}`);
    });
    console.log('');
  }

  // ── Provider management loop ─────────────────────────────────────────────
  let managing = true;
  while (managing) {
    const choices = [
      { name: '➕  Add a provider',             value: 'add'    },
    ];

    if (config.providers.length > 0) {
      choices.push({ name: '🗑   Remove a provider',          value: 'remove' });
      choices.push({ name: '⬆️   Set default (move to top)',   value: 'reorder' });
    }

    choices.push({ name: '⚙️   Toggle auto-suggest public notes',  value: 'autosuggest'   });
    choices.push({ name: '⏱   Set LLM request timeout',            value: 'timeout'       });
    choices.push({ name: '📝  Set commit message convention',       value: 'convention'    });
    choices.push({ name: '🎯  Set default actions',                 value: 'defaultactions'});
    choices.push({ name: '✔  Done', value: 'done' });

    const { action } = await inquirer.prompt([{
      type:    'list',
      name:    'action',
      message: 'Provider configuration:',
      choices,
    }]);

    if (action === 'done') {
      managing = false;
      break;
    }

    if (action === 'autosuggest') {
      const current = config.autoSuggestPublicNotes ?? false;
      const { value } = await inquirer.prompt([{
        type:    'list',
        name:    'value',
        message: 'Public notes LLM suggestion behaviour:',
        default: current,
        choices: [
          { name: '⚡  Auto — call LLM automatically for every entry',  value: true  },
          { name: '🙋  Ask  — prompt before calling LLM (default)',      value: false },
        ],
      }]);
      config.autoSuggestPublicNotes = value;
      printSuccess(`autoSuggestPublicNotes set to ${value}.`);
      console.log('');
    }

    if (action === 'timeout') {
      const current = config.llmTimeoutMs ?? 30000;
      const { ms } = await inquirer.prompt([{
        type:     'input',
        name:     'ms',
        message:  `LLM request timeout in milliseconds (current: ${current}):`,
        default:  String(current),
        validate: (v) => (!isNaN(parseInt(v, 10)) && parseInt(v, 10) > 0) || 'Enter a positive number.',
      }]);
      config.llmTimeoutMs = parseInt(ms, 10);
      printSuccess(`LLM timeout set to ${config.llmTimeoutMs}ms.`);
      console.log('');
    }

    if (action === 'convention') {
      const current = config.commitConvention ?? 'conventional';
      const { value } = await inquirer.prompt([{
        type:    'list',
        name:    'value',
        message: 'Commit message convention:',
        default: current,
        choices: [
          { name: 'conventional  (feat/fix/chore/refactor…)',   value: 'conventional' },
          { name: 'angular       (same as conventional)',        value: 'angular'      },
          { name: 'emoji         (🎉 feat, 🐛 fix…)',            value: 'emoji'        },
          { name: 'custom…',                                     value: '__custom__'   },
        ],
      }]);
      if (value === '__custom__') {
        const { custom } = await inquirer.prompt([{
          type:     'input',
          name:     'custom',
          message:  'Describe your convention (this hint is sent to the LLM):',
          validate: (v) => v.trim().length > 0 || 'Cannot be empty.',
        }]);
        config.commitConvention = custom.trim();
      } else {
        config.commitConvention = value;
      }
      printSuccess(`Commit convention set to "${config.commitConvention}".`);
      console.log('');
    }

    if (action === 'defaultactions') {
      const current = config.defaultActions ?? ['bump', 'commit', 'tag'];
      const { selected } = await inquirer.prompt([{
        type:    'checkbox',
        name:    'selected',
        message: 'Which actions should be pre-selected by default?',
        choices: [
          { name: '📦  Bump',    value: 'bump',   checked: current.includes('bump')   },
          { name: '💬  Commit',  value: 'commit', checked: current.includes('commit') },
          { name: '🏷   Tag',    value: 'tag',    checked: current.includes('tag')    },
        ],
      }]);
      config.defaultActions = selected;
      printSuccess(`Default actions set to: ${selected.join(', ') || '(none)'}.`);
      console.log('');
    }

    if (action === 'add') {
      const provider = await collectProvider();
      config.providers.push(provider);
      printSuccess(`Added ${providerLabel(provider)}.`);
      console.log('');
    }

    if (action === 'remove') {
      const { idx } = await inquirer.prompt([{
        type:    'list',
        name:    'idx',
        message: 'Remove which provider?',
        choices: config.providers.map((p, i) => ({ name: providerLabel(p), value: i })),
      }]);
      const removed = config.providers.splice(idx, 1)[0];
      printSuccess(`Removed ${providerLabel(removed)}.`);
      if (config.providers.length > 0) {
        printInfo(`Default provider is now: ${providerLabel(config.providers[0])}`);
      } else {
        printWarning('No providers configured. Add one before running bethink.');
      }
      console.log('');
    }

    if (action === 'reorder') {
      const { idx } = await inquirer.prompt([{
        type:    'list',
        name:    'idx',
        message: 'Which provider should be the default (first)?',
        choices: config.providers.map((p, i) => ({ name: providerLabel(p), value: i })),
      }]);
      const [chosen] = config.providers.splice(idx, 1);
      config.providers.unshift(chosen);
      printSuccess(`${providerLabel(chosen)} is now the default provider.`);
      console.log('');
    }
  }

  if (config.providers.length === 0) {
    printWarning('No providers configured. bethink will prompt for one at startup.');
  }

  await saveConfig(config);
  printSuccess(`Configuration saved to ${CONFIG_FILE_PATH}`);
  console.log('');
}
