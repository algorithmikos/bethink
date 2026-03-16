import { providerLabel } from './config.js';

const OLLAMA_BASE_URL = 'http://localhost:11434';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const SPINNER_FRAMES  = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// ─── Spinner ──────────────────────────────────────────────────────────────────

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

// ─── Health checks ────────────────────────────────────────────────────────────

export async function checkOllamaHealth() {
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function checkGeminiHealth(apiKey, model) {
  try {
    const url = `${GEMINI_BASE_URL}/${model}:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }] }),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function checkProviderHealth(provider) {
  if (provider.type === 'ollama') return checkOllamaHealth();
  if (provider.type === 'gemini') return checkGeminiHealth(provider.apiKey, provider.model);
  return false;
}

// ─── Raw completions ──────────────────────────────────────────────────────────

async function ollamaComplete(prompt, provider, expectJson = false) {
  const res = await fetch(`${OLLAMA_BASE_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: provider.model,
      prompt,
      stream: false,
      ...(expectJson && { format: 'json' }),
    }),
  });
  if (!res.ok) throw new Error(`Ollama responded with status ${res.status}`);
  const data = await res.json();
  return data.response.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

async function geminiComplete(prompt, provider) {
  const url = `${GEMINI_BASE_URL}/${provider.model}:generateContent?key=${provider.apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.4 },
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(`Gemini error ${res.status}: ${err?.error?.message ?? 'unknown'}`);
  }
  const data = await res.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
}

async function complete(prompt, provider, expectJson = false) {
  if (provider.type === 'ollama') return ollamaComplete(prompt, provider, expectJson);
  if (provider.type === 'gemini') return geminiComplete(prompt, provider);
  throw new Error(`Unknown provider type: ${provider.type}`);
}

// ─── Public LLM tasks ─────────────────────────────────────────────────────────

const REPHRASE_GUIDANCE = {
  added:      { label: 'new feature or addition',                         verbs: 'Added, Introduced, Implemented, Enabled, Exposed',                    example: 'Added paginated export support to the Reports dashboard.' },
  changed:    { label: 'change to existing functionality',                verbs: 'Updated, Improved, Refactored, Integrated, Replaced, Enhanced',        example: 'Improved search index performance by switching to a trie-based structure.' },
  deprecated: { label: 'deprecation of a feature',                        verbs: 'Deprecated, Marked, Flagged',                                          example: 'Deprecated the legacy CSV export endpoint in favor of the new streaming API.' },
  removed:    { label: 'removal of a feature',                            verbs: 'Removed, Dropped, Eliminated, Deleted',                                example: 'Removed the unused legacy authentication middleware.' },
  fixed:      { label: 'bug fix',                                         verbs: 'Fixed, Resolved, Corrected, Prevented, Restored',                      example: 'Fixed missing loading indicator on the Admin Users page.' },
  security:   { label: 'security fix or improvement',                     verbs: 'Patched, Fixed, Resolved, Hardened, Secured, Addressed',               example: 'Patched SQL injection vulnerability in the user search endpoint.' },
};

export async function rephraseMessage(rawMessage, type, provider) {
  const g = REPHRASE_GUIDANCE[type];
  const prompt = `You are a technical writer maintaining a professional software changelog.
Rewrite the raw developer note below into a single polished changelog entry for end users.

Rules:
- One sentence only. No bullet points, no markdown, no punctuation beyond the final period.
- Start with one of these verbs: ${g.verbs}.
- Describe the outcome, not the act of doing it.
- Be specific and concise. No filler words.
- Do not mirror the raw message word-for-word.
- Return only the final sentence. No preamble, no explanation.

Entry type: ${g.label}
Example: "${g.example}"

Raw note: "${rawMessage}"
Rewritten:`;

  return await complete(prompt, provider);
}

// ─── Public release notes ─────────────────────────────────────────────────────

// Types that almost always belong in public release notes
const PUBLIC_LIKELY    = new Set(['added', 'fixed', 'security']);
// Types that rarely belong in public release notes
const PUBLIC_UNLIKELY  = new Set(['deprecated', 'removed', 'changed']);

export async function suggestPublicEntry(rawMessage, devRephrased, type, provider) {
  const likeliness = PUBLIC_LIKELY.has(type) ? 'likely' : PUBLIC_UNLIKELY.has(type) ? 'unlikely' : 'neutral';

  const prompt = `You are writing release notes for a general (non-technical) audience.

A developer logged this change:
- Type: ${type}
- Raw note: "${rawMessage}"
- Technical description: "${devRephrased}"

Your tasks:
1. Decide whether this change is worth mentioning to regular users (recommendation: "include" or "exclude").
   - Include: features, bug fixes, security improvements, removals that affect users.
   - Exclude: internal refactors, dependency updates, dev tooling, code cleanup, anything invisible to users.
   - Hint: this change type is ${likeliness} to be relevant to users, but use your judgment.
2. Write a one-sentence plain-language description IF it should be included.
   Rules for the public version:
   - No technical jargon. No class names, endpoint names, library names, SQL terms.
   - Focus on what the user experiences or benefits from, not what the developer did.
   - Warm, clear, human tone. Start with a verb in past tense.
   - Max 20 words.
   - Examples:
     - Dev: "Patched SQL injection in user search" → Public: "Fixed a security issue that could have exposed your account data."
     - Dev: "Refactored authentication middleware" → Public: (exclude — invisible to users)
     - Dev: "Added dark mode toggle to settings" → Public: "Added a dark mode option in Settings."
3. Write one very short reason for your recommendation (max 10 words).

Respond ONLY with valid JSON, no markdown:
{"recommendation": "include" or "exclude", "reason": "...", "publicRephrased": "..."}`;

  const raw = await complete(prompt, provider, provider.type === 'ollama');

  try {
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    return {
      recommendation:  parsed.recommendation === 'include' ? 'include' : 'exclude',
      reason:          parsed.reason          ?? '',
      publicRephrased: parsed.publicRephrased ?? devRephrased,
    };
  } catch {
    // Fallback: use type-based heuristic
    return {
      recommendation:  PUBLIC_LIKELY.has(type) ? 'include' : 'exclude',
      reason:          'Could not parse LLM response.',
      publicRephrased: devRephrased,
    };
  }
}

export async function generateCommitAndTag(entries, provider, includeTag = true) {
  const list = entries.map((e) => `[${e.type.toUpperCase()}] ${e.raw}`).join('\n');

  const tagLine = includeTag
    ? `2. A git tag annotation: 2-4 terse technical sentences summarizing all changes for developers reading git log.`
    : `2. tagMessage: empty string "".`;

  const prompt = `You are a software engineer writing git messages for a developer audience.
Generate from these raw notes:
1. A git commit message: conventional commit format, subject max 72 chars, optional short body. Technical and direct.
${tagLine}

Raw notes:
${list}

Respond ONLY with valid JSON, no markdown, no thinking:
{"commitMessage": "...", "tagMessage": "..."}`;

  const raw = await complete(prompt, provider, provider.type === 'ollama');

  try {
    return JSON.parse(raw.replace(/```json|```/g, '').trim());
  } catch {
    const cm = raw.match(/"commitMessage"\s*:\s*"([^"]+)"/);
    const tm = raw.match(/"tagMessage"\s*:\s*"([^"]+)"/);
    return {
      commitMessage: cm?.[1] ?? 'chore: update codebase',
      tagMessage:    tm?.[1] ?? entries.map((e) => e.raw).join('. '),
    };
  }
}

export { providerLabel };
