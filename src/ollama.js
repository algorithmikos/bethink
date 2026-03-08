const OLLAMA_BASE_URL = 'http://localhost:11434';

// ─── Spinner ──────────────────────────────────────────────────────────────────

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function startSpinner(label) {
  let i = 0;
  const interval = setInterval(() => {
    process.stdout.write(`\r  ${chalk_cyan(SPINNER_FRAMES[i % SPINNER_FRAMES.length])}  ${label}`);
    i++;
  }, 80);

  return {
    stop(success = true) {
      clearInterval(interval);
      const icon = success ? '✔' : '✖';
      const color = success ? '\x1b[32m' : '\x1b[31m';
      process.stdout.write(`\r  ${color}${icon}\x1b[0m  ${label}\n`);
    },
  };
}

// Minimal chalk-free cyan for use before chalk is available
function chalk_cyan(s) { return `\x1b[36m${s}\x1b[0m`; }

// ─── Core request ─────────────────────────────────────────────────────────────

async function ollamaChat(prompt, model, expectJson = false) {
  const response = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt,
      stream: false,
      ...(expectJson && { format: 'json' }),
    }),
  });

  if (!response.ok) {
    throw new Error(`Ollama responded with status ${response.status}`);
  }

  const data = await response.json();
  return data.response
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function checkOllamaHealth() {
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function rephraseMessage(rawMessage, type, model) {
  const typeGuidance = {
    added: {
      label: 'new feature or addition',
      verbs: 'Added, Introduced, Implemented, Enabled, Exposed',
      example: 'Added paginated export support to the Reports dashboard.',
    },
    changed: {
      label: 'change to existing functionality (improvement, refactor, integration)',
      verbs: 'Updated, Improved, Refactored, Integrated, Replaced, Reorganized, Enhanced',
      example: 'Improved performance of the search index by switching to a trie-based structure.',
    },
    deprecated: {
      label: 'deprecation of a feature',
      verbs: 'Deprecated, Marked, Flagged',
      example: 'Deprecated the legacy CSV export endpoint in favor of the new streaming API.',
    },
    removed: {
      label: 'removal of a feature',
      verbs: 'Removed, Dropped, Eliminated, Deleted',
      example: 'Removed the unused legacy authentication middleware.',
    },
    fixed: {
      label: 'bug fix',
      verbs: 'Fixed, Resolved, Corrected, Prevented, Restored',
      example: 'Fixed missing loading indicator on the Admin Users page.',
    },
    security: {
      label: 'security fix or improvement',
      verbs: 'Patched, Fixed, Resolved, Hardened, Secured, Addressed',
      example: 'Patched SQL injection vulnerability in the user search endpoint.',
    },
  }[type];

  const prompt = `You are a technical writer maintaining a professional software changelog.
Your job is to rewrite a raw developer note into a polished changelog entry aimed at end users and stakeholders.

Rules:
- One sentence only. No bullet points, no markdown, no punctuation beyond the final period.
- Start with one of these verbs (pick the most accurate): ${typeGuidance.verbs}.
- Describe the outcome or the change itself — not the act of doing it.
- Be specific and concise. Do not pad with filler words.
- Do not mirror the raw message word-for-word. Actually rewrite it.
- Return only the final sentence. No preamble, no explanation, no <think> blocks.

Entry type: ${typeGuidance.label}
Example of good output: "${typeGuidance.example}"

Raw note: "${rawMessage}"
Rewritten changelog entry:`;

  return await ollamaChat(prompt, model);
}

export async function generateCommitAndTag(entries, model, includeTag = true) {
  const entriesList = entries
    .map((e) => `[${e.type.toUpperCase()}] ${e.raw}`)
    .join('\n');

  const tagInstruction = includeTag
    ? `2. A git tag annotation message: 2-4 terse technical sentences summarizing what changed, written for developers reading git log.`
    : `2. tagMessage: leave this as an empty string "".`;

  const prompt = `You are a software engineer writing git messages for a developer audience.
Based on the following raw change notes, generate:
1. A git commit message: conventional commit format preferred, subject line max 72 chars, optional short body. Technical and direct.
${tagInstruction}

Raw notes:
${entriesList}

Respond ONLY with valid JSON, no markdown, no thinking, no extra text:
{"commitMessage": "...", "tagMessage": "..."}`;

  const raw = await ollamaChat(prompt, model, true);

  try {
    const cleaned = raw.replace(/```json|```/g, '').trim();
    return JSON.parse(cleaned);
  } catch {
    const commitMatch = raw.match(/"commitMessage"\s*:\s*"([^"]+)"/);
    const tagMatch = raw.match(/"tagMessage"\s*:\s*"([^"]+)"/);
    return {
      commitMessage: commitMatch?.[1] ?? 'chore: update codebase',
      tagMessage: tagMatch?.[1] ?? entries.map((e) => e.raw).join('. '),
    };
  }
}
