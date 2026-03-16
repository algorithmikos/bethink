import inquirer from 'inquirer';
import chalk from 'chalk';
import { loadConfig, saveConfig, CONFIG_PATH, providerLabel } from '../src/config.js';

// ─── Main wizard ──────────────────────────────────────────────────────────────

export async function runConfigWizard() {
  console.log('');
  console.log(chalk.bold.cyan('  bethink config wizard'));
  console.log(chalk.gray('  ─────────────────────────────────'));
  console.log(chalk.gray(`  Config file: ${CONFIG_PATH}`));
  console.log('');

  const config = await loadConfig();

  while (true) {
    const { action } = await inquirer.prompt([{
      type: 'list', name: 'action',
      message: 'What would you like to configure?',
      choices: [
        { name: `🤖  Manage providers  (${config.providers.length} configured)`, value: 'providers' },
        { name: `📦  Manage packages   (${config.packages.length} configured)`,  value: 'packages' },
        { name: '💾  Save and exit',                                               value: 'save' },
        { name: '✖  Exit without saving',                                         value: 'exit' },
      ],
    }]);

    if (action === 'save') {
      await saveConfig(config);
      console.log(chalk.green(`\n  ✔  Config saved to ${CONFIG_PATH}\n`));
      break;
    }
    if (action === 'exit') { console.log(''); break; }
    if (action === 'providers') await manageProviders(config);
    if (action === 'packages')  await managePackages(config);
  }
}

// ─── Providers ────────────────────────────────────────────────────────────────

async function manageProviders(config) {
  while (true) {
    console.log('');
    console.log(chalk.bold('  Providers (first = default):'));
    if (config.providers.length === 0) {
      console.log(chalk.gray('  (none)'));
    } else {
      config.providers.forEach((p, i) => {
        const tag = i === 0 ? chalk.cyan(' ← default') : '';
        console.log(`  ${i + 1}. ${providerLabel(p)}${tag}`);
      });
    }
    console.log('');

    const { action } = await inquirer.prompt([{
      type: 'list', name: 'action',
      message: 'Provider actions:',
      choices: [
        { name: '➕  Add provider',          value: 'add' },
        { name: '✏️   Edit provider',         value: 'edit' },
        { name: '🗑   Remove provider',       value: 'remove' },
        { name: '⬆️   Move up (change order)', value: 'move' },
        { name: '◀  Back',                   value: '__back' },
      ],
    }]);

    if (action === '__back') break;
    if (action === 'add')    await addProvider(config);
    if (action === 'edit')   await editProvider(config);
    if (action === 'remove') await removeProvider(config);
    if (action === 'move')   await moveProvider(config);
  }
}

async function addProvider(config) {
  const { type } = await inquirer.prompt([{
    type: 'list', name: 'type',
    message: 'Provider type:',
    choices: [
      { name: '🖥  Ollama (local)',      value: 'ollama' },
      { name: '🌐  Gemini (Google API)', value: 'gemini' },
    ],
  }]);

  const { model } = await inquirer.prompt([{
    type: 'input', name: 'model',
    message: type === 'ollama' ? 'Model name (e.g. qwen2.5:14b):' : 'Model name (e.g. gemini-1.5-flash):',
    validate: (v) => v.trim().length > 0 || 'Model name cannot be empty.',
  }]);

  const provider = { type, model: model.trim() };

  if (type === 'gemini') {
    const { apiKey } = await inquirer.prompt([{
      type: 'password', name: 'apiKey',
      message: 'Gemini API key:',
      validate: (v) => v.trim().length > 0 || 'API key cannot be empty.',
    }]);
    provider.apiKey = apiKey.trim();
  }

  config.providers.push(provider);
  console.log(chalk.green(`  ✔  Added ${providerLabel(provider)}`));
}

async function editProvider(config) {
  if (config.providers.length === 0) { console.log(chalk.yellow('  No providers to edit.')); return; }

  const { idx } = await inquirer.prompt([{
    type: 'list', name: 'idx',
    message: 'Which provider to edit?',
    choices: config.providers.map((p, i) => ({ name: providerLabel(p), value: i })),
  }]);

  const p = config.providers[idx];

  const { model } = await inquirer.prompt([{
    type: 'input', name: 'model',
    message: 'Model name:',
    default: p.model,
    validate: (v) => v.trim().length > 0 || 'Model name cannot be empty.',
  }]);
  p.model = model.trim();

  if (p.type === 'gemini') {
    const { updateKey } = await inquirer.prompt([{
      type: 'confirm', name: 'updateKey',
      message: 'Update API key?',
      default: false,
    }]);
    if (updateKey) {
      const { apiKey } = await inquirer.prompt([{
        type: 'password', name: 'apiKey',
        message: 'New Gemini API key:',
        validate: (v) => v.trim().length > 0 || 'API key cannot be empty.',
      }]);
      p.apiKey = apiKey.trim();
    }
  }

  console.log(chalk.green(`  ✔  Updated to ${providerLabel(p)}`));
}

async function removeProvider(config) {
  if (config.providers.length === 0) { console.log(chalk.yellow('  No providers to remove.')); return; }

  const { idx } = await inquirer.prompt([{
    type: 'list', name: 'idx',
    message: 'Which provider to remove?',
    choices: config.providers.map((p, i) => ({ name: providerLabel(p), value: i })),
  }]);

  const [removed] = config.providers.splice(idx, 1);
  console.log(chalk.green(`  ✔  Removed ${providerLabel(removed)}`));
}

async function moveProvider(config) {
  if (config.providers.length < 2) { console.log(chalk.yellow('  Need at least 2 providers to reorder.')); return; }

  const { idx } = await inquirer.prompt([{
    type: 'list', name: 'idx',
    message: 'Move which provider up?',
    choices: config.providers.map((p, i) => ({ name: providerLabel(p), value: i })).filter((_, i) => i > 0),
  }]);

  const [p] = config.providers.splice(idx, 1);
  config.providers.splice(idx - 1, 0, p);
  console.log(chalk.green(`  ✔  ${providerLabel(p)} is now at position ${idx}`));
}

// ─── Packages ─────────────────────────────────────────────────────────────────

async function managePackages(config) {
  while (true) {
    console.log('');
    console.log(chalk.bold('  Packages:'));
    if (config.packages.length === 0) {
      console.log(chalk.gray('  (none — bethink will look for package.json in the repo root)'));
    } else {
      config.packages.forEach((p, i) => {
        const tag = p.default ? chalk.cyan(' ← default') : '';
        console.log(`  ${i + 1}. ${chalk.white(p.name)}  ${chalk.gray(p.path)}${tag}`);
      });
    }
    console.log('');

    const { action } = await inquirer.prompt([{
      type: 'list', name: 'action',
      message: 'Package actions:',
      choices: [
        { name: '➕  Add package',             value: 'add' },
        { name: '✏️   Edit package',            value: 'edit' },
        { name: '🗑   Remove package',          value: 'remove' },
        { name: '⭐  Set default selection',    value: 'defaults' },
        { name: '◀  Back',                     value: '__back' },
      ],
    }]);

    if (action === '__back') break;
    if (action === 'add')      await addPackage(config);
    if (action === 'edit')     await editPackage(config);
    if (action === 'remove')   await removePackage(config);
    if (action === 'defaults') await setPackageDefaults(config);
  }
}

async function addPackage(config) {
  const { name } = await inquirer.prompt([{
    type: 'input', name: 'name',
    message: 'Package display name (e.g. frontend):',
    validate: (v) => v.trim().length > 0 || 'Name cannot be empty.',
  }]);

  const { path } = await inquirer.prompt([{
    type: 'input', name: 'path',
    message: 'Relative path from repo root (e.g. frontend):',
    default: name.trim(),
    validate: (v) => v.trim().length > 0 || 'Path cannot be empty.',
  }]);

  const { isDefault } = await inquirer.prompt([{
    type: 'confirm', name: 'isDefault',
    message: 'Include in default selection?',
    default: false,
  }]);

  config.packages.push({ name: name.trim(), path: path.trim(), default: isDefault });
  console.log(chalk.green(`  ✔  Added package ${name.trim()} at ${path.trim()}`));
}

async function editPackage(config) {
  if (config.packages.length === 0) { console.log(chalk.yellow('  No packages to edit.')); return; }

  const { idx } = await inquirer.prompt([{
    type: 'list', name: 'idx',
    message: 'Which package to edit?',
    choices: config.packages.map((p, i) => ({ name: `${p.name} (${p.path})`, value: i })),
  }]);

  const p = config.packages[idx];

  const { name } = await inquirer.prompt([{
    type: 'input', name: 'name', message: 'Display name:', default: p.name,
    validate: (v) => v.trim().length > 0 || 'Name cannot be empty.',
  }]);
  const { path } = await inquirer.prompt([{
    type: 'input', name: 'path', message: 'Relative path:', default: p.path,
    validate: (v) => v.trim().length > 0 || 'Path cannot be empty.',
  }]);

  p.name = name.trim();
  p.path = path.trim();
  console.log(chalk.green(`  ✔  Updated to ${p.name} at ${p.path}`));
}

async function removePackage(config) {
  if (config.packages.length === 0) { console.log(chalk.yellow('  No packages to remove.')); return; }

  const { idx } = await inquirer.prompt([{
    type: 'list', name: 'idx',
    message: 'Which package to remove?',
    choices: config.packages.map((p, i) => ({ name: `${p.name} (${p.path})`, value: i })),
  }]);

  const [removed] = config.packages.splice(idx, 1);
  console.log(chalk.green(`  ✔  Removed ${removed.name}`));
}

async function setPackageDefaults(config) {
  if (config.packages.length === 0) { console.log(chalk.yellow('  No packages configured.')); return; }

  const { selected } = await inquirer.prompt([{
    type: 'checkbox', name: 'selected',
    message: 'Which packages should be pre-selected by default?',
    choices: config.packages.map((p) => ({
      name: p.name, value: p.name, checked: p.default,
    })),
  }]);

  config.packages.forEach((p) => { p.default = selected.includes(p.name); });
  console.log(chalk.green(`  ✔  Default selection updated: ${selected.join(', ') || '(none)'}`));
}
