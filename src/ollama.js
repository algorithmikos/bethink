const OLLAMA_BASE_URL = 'http://localhost:11434';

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
    feature: {
      label: 'new feature',
      verbs: 'Added, Introduced, Implemented, Exposed, Enabled',
      example: 'Added paginated export support to the Reports dashboard.',
    },
    fix: {
      label: 'bug fix',
      verbs: 'Fixed, Resolved, Corrected, Prevented, Restored',
      example: 'Fixed missing loading indicator on the Admin Users page.',
    },
    major: {
      label: 'major / breaking change',
      verbs: 'Migrated, Replaced, Redesigned, Refactored, Removed, Upgraded',
      example: 'Migrated authentication layer from JWT to OAuth 2.0.',
    },
  }[type];

  const prompt = `You are a technical writer maintaining a professional software changelog.
Your job is to rewrite a raw developer note into a polished changelog entry.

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

export async function generateCommitAndTag(entries, model) {
  const entriesList = entries
    .map((e) => `[${e.type.toUpperCase()}] ${e.rephrased}`)
    .join('\n');

  const prompt = `You are a software engineer writing git messages.
Based on the following changelog entries, generate two things:
1. A professional git commit message (subject line max 72 chars, optionally followed by a blank line and a short body)
2. A git tag annotation message (2-4 sentences summarizing the release)

Entries:
${entriesList}

Respond ONLY with valid JSON in this exact shape, no markdown, no thinking, no extra text:
{"commitMessage": "...", "tagMessage": "..."}`;

  const raw = await ollamaChat(prompt, model, true);

  try {
    const cleaned = raw.replace(/```json|```/g, '').trim();
    return JSON.parse(cleaned);
  } catch {
    const commitMatch = raw.match(/"commitMessage"\s*:\s*"([^"]+)"/);
    const tagMatch = raw.match(/"tagMessage"\s*:\s*"([^"]+)"/);
    return {
      commitMessage: commitMatch?.[1] ?? 'chore: release new version',
      tagMessage: tagMatch?.[1] ?? entries.map((e) => e.rephrased).join(' '),
    };
  }
}
