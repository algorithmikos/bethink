/**
 * ui-renderer.js
 *
 * Barrel re-export for the UI layer. All display and prompt symbols are
 * re-exported from their respective domain modules:
 *
 *   display-renderer.js  — chalk output, spinner, printX helpers
 *   prompt-handler.js    — all inquirer interactive prompts
 *
 * Consumers import from 'ui-renderer.js' as a single stable entry point.
 */

export * from './display-renderer.js';
export * from './prompt-handler.js';
