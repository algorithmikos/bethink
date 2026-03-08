# bethink

> Interactive release assistant — versioning, changelog, commit, and tag automation with local LLM polish.

---

## What it does

1. Asks you to log release entries (features, bug fixes, major changes)
2. Sends each message to a local Ollama LLM to rephrase for a unified, professional tone
3. Calculates the next semver version automatically (patch / minor / major)
4. Writes a `CHANGELOG.md` entry following [Keep a Changelog](https://keepachangelog.com) format
5. Bumps `package.json` version
6. Runs `git add .`, creates a commit, and tags the release — all in one shot

---

## Requirements

- Node.js ≥ 18
- [Ollama](https://ollama.com) running locally at `localhost:11434`
- Git repo with a `package.json` at the root

---

## Install

```bash
npm install -g .
```

Or from a published package:

```bash
npm install -g bethink
```

---

## Usage

Run from your project root:

```bash
bethink
```

---

## Configuration

A config file is created at `~/.bethink.json` on first run (or you can create it manually):

```json
{
  "model": "kamekichi128/qwen3-4b-instruct-2507"
}
```

Change `model` to any model available in your local Ollama instance.

---

## Versioning logic

| Entry type    | Semver bump |
|---------------|-------------|
| Bug fix       | patch       |
| Feature       | minor       |
| Major change  | major       |

If you log a mix of types, the highest-priority bump wins.

---

## After release

bethink does **not** push automatically. After a successful release, run:

```bash
git push && git push --tags
```

---

## Ollama not running?

If Ollama isn't reachable, bethink will warn you and offer to proceed with your raw (unpolished) messages instead of aborting.
