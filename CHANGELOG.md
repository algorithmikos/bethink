# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.1] - 2026-03-21

### Fixed
- Resolved intermittent interface errors that previously caused unexpected application behavior for some users.

## [1.5.0] - 2026-03-21

### Changed
- Refactored the release tool into a language-agnostic utility that supports multiple manifest formats and provides a flexible, modular workflow for versioning and tagging.

## [1.4.0] - 2026-03-16

### Added
- bethink --config flag launches an interactive wizard to manage AI providers (Ollama and Gemini) and repo packages without editing config files manually
- Gemini API support as a second LLM provider alongside Ollama, configured with model name and API key
- Multi-package repo support — packages are configured with name and relative path, each versioned independently
- New Commit + Bump release mode: bumps version and writes changelog at commit time, leaving the tag for after the build step
- Public-facing RELEASE-NOTES.md generated alongside CHANGELOG.md, with plain-language section headings (What's New, No Longer Broken, Security Fix, etc.)
- LLM automatically evaluates each entry for public inclusion, suggests include/exclude with a reason, and generates a plain-language public version — pre-selected as the default in your prompt
- allEntries accumulation in drafts: tag messages now summarize all commits since the last tag across sessions, not just the current session

### Changed
- ollama.js replaced by providers.js, abstracting Ollama and Gemini behind a single interface
- readPackageJson, writeNewVersion, and writeChangelog now take an explicit package directory path instead of assuming the repo root
- Draft schema extended with allEntries, nextVersion (per-package object), and selectedPackages
- Config schema migrated from flat { models: [...] } to { providers: [...], packages: [...] } with automatic backward migration
- Tag message generation uses accumulated allEntries across all sessions; commit message uses current session entries only
- Version bump confirmation now shows all selected packages at once with their individual bumps

### Removed
- ollama.js — functionality consolidated into providers.js

## [1.3.1] - 2026-03-08

### Changed
- Updated version numbering behavior to allow opting in to retain auto-calculated version types or customize them based on removals.

## [1.3.0] - 2026-03-08

### Added
- Introduced a 'Go Back' option at every step of the tool lifecycle, enabling users to navigate freely within the workflow.

### Removed
- Removed streaming of LLM responses to reduce machine resource load and now displays a loading indicator while waiting for the response.

## [1.2.0] - 2026-03-08

### Added
- Implemented refined input handling and commit message generation.

## [1.1.0] - 2026-03-08

### Added
- Introduced bethink release assistant to streamline deployment processes.

