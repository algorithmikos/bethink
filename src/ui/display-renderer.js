/**
 * display-renderer.js
 *
 * Stateless output utilities for stdout. Manages the terminal spinner
 * and all chalk-formatted print helpers. No inquirer calls reside here.
 * Import this module when display output is needed without prompting.
 */

import chalk from 'chalk';

// ─── Constants ────────────────────────────────────────────────────────────────

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/**
 * Metadata for each supported changelog entry type.
 * Used by the entry collection loop and summary display.
 *
 * @type {Record<string, { icon: string, label: string }>}
 */
export const ENTRY_TYPE_META = {
  added:      { icon: '✨', label: 'Added       — new feature or capability' },
  changed:    { icon: '🔄', label: 'Changed     — improvement, refactor, integration' },
  deprecated: { icon: '⚠️ ', label: 'Deprecated  — functionality marked for removal' },
  removed:    { icon: '🗑 ', label: 'Removed     — deleted feature or code' },
  fixed:      { icon: '🐛', label: 'Fixed       — bug fix' },
  security:   { icon: '🔒', label: 'Security    — vulnerability or security improvement' },
  build:      { icon: '🏗 ', label: 'Build       — infrastructure or CI/CD change' },
};

// ─── Spinner ──────────────────────────────────────────────────────────────────

/**
 * Starts a terminal spinner with a label. Returns a stop handle.
 * The stop handle renders a success or failure icon when called.
 *
 * @param {string} label
 * @returns {{ stop: (success?: boolean) => void }}
 */
export function startSpinner(label) {
  let i = 0;
  const interval = setInterval(() => {
    process.stdout.write(`\r  \x1b[36m${SPINNER_FRAMES[i % SPINNER_FRAMES.length]}\x1b[0m  ${label}`);
    i++;
  }, 80);
  return {
    stop(success = true) {
      clearInterval(interval);
      const icon  = success ? '✔' : '✖';
      const color = success ? '\x1b[32m' : '\x1b[31m';
      process.stdout.write(`\r  ${color}${icon}\x1b[0m  ${label}\n`);
    },
  };
}

// ─── Print Helpers ────────────────────────────────────────────────────────────

/**
 * Renders a formatted section header to stdout.
 *
 * @param {string} title
 */
export function printHeader(title) {
  console.log('');
  console.log(chalk.bold.cyan(`  ── ${title} ──`));
  console.log('');
}

/**
 * Renders an informational message to stdout.
 *
 * @param {string} message
 */
export function printInfo(message) {
  console.log(chalk.gray(`  ℹ  ${message}`));
}

/**
 * Renders a success message to stdout.
 *
 * @param {string} message
 */
export function printSuccess(message) {
  console.log(chalk.green(`  ✔  ${message}`));
}

/**
 * Renders a warning message to stdout.
 *
 * @param {string} message
 */
export function printWarning(message) {
  console.log(chalk.yellow(`  ⚠  ${message}`));
}

/**
 * Renders an error message to stdout.
 *
 * @param {string} message
 */
export function printError(message) {
  console.log(chalk.red(`  ✖  ${message}`));
}
