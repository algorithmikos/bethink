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

  const prompt = `Act as a Senior Technical Writer. Rewrite the following developer note into a professional, single-sentence changelog entry.

**Constraints:**

**Format:** One sentence only. No Markdown, no bullets, and no punctuation except a final period.

**Syntax:** Start immediately with one of these verbs: [${typeGuidance.verbs}].

**Perspective:** Describe the functional state of the software or the user's new reality. Avoid "Developer-speak" (e.g., instead of "Fixed a bug in the logic," use "Resolves inconsistent UI rendering").

**Economy:** Delete all filler words, adjectives, and redundant phrases. Do not repeat the raw message.

**Output:** Return ONLY the rewritten sentence. No preamble, no quotes, and no commentary.

**Context:**

Entry Category: ${typeGuidance.label}

Style Reference: "${typeGuidance.example}"

**Raw Developer Note:** "${rawMessage}"
**Changelog Entry:**`;

  return await ollamaChat(prompt, model);
}

export async function generateCommitAndTag(entries, model) {
  const entriesList = entries
    .map((e) => `[${e.type.toUpperCase()}] ${e.rephrased}`)
    .join('\n');

  const prompt = `Act as a Principal Software Engineer. Generate a standardized Git commit message and a Release Tag annotation based on the provided changelog entries.

**Git Commit Standards:**
- **Structure:** <type>: <description>
- **Types:** Use [feat] for new features, [fix] for bug fixes, [refactor] for code changes, or [major] for breaking changes.
- **Header:** Maximum 72 characters, lowercase, no period at the end.
- **Body:** Use a single blank line after the header. Briefly explain the "why" if the entries are complex.

**Tag Annotation Standards:**
- **Length:** 2-4 concise sentences.
- **Tone:** Professional and objective. 
- **Focus:** Summarize the collective impact of this release on the system.

**Input Entries:**
${entriesList}

**Response Format:**
Return ONLY a JSON object. No Markdown blocks, no preamble, no "here is your JSON."
{
  "commitMessage": "type: description\n\nOptional body text.",
  "tagMessage": "Summary sentence one. Summary sentence two."
}`;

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
