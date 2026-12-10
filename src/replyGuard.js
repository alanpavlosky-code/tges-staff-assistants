// The second safety check: before a reply is shown, compare it with the
// assistant's instructions and documents. If it copies a long passage word for
// word, or names one of the documents, it is replaced with a polite refusal.

const SHINGLE = 8;

export function words(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function buildIndex(sourceTexts) {
  const shingles = new Set();
  for (const text of sourceTexts) {
    const w = words(text);
    for (let i = 0; i + SHINGLE <= w.length; i++) {
      shingles.add(w.slice(i, i + SHINGLE).join(' '));
    }
  }
  return shingles;
}

// Longest run of words in `reply` that also appears, in order, in the sources.
export function longestCopiedRun(reply, index) {
  const w = words(reply);
  let best = 0;
  let run = 0;
  for (let i = 0; i + SHINGLE <= w.length; i++) {
    if (index.has(w.slice(i, i + SHINGLE).join(' '))) {
      run += 1;
      best = Math.max(best, run + SHINGLE - 1);
    } else {
      run = 0;
    }
  }
  return best;
}

// Document names that are specific enough to be worth catching (not "Notes").
export function distinctiveNames(fileNames) {
  return fileNames
    .map((n) => String(n).replace(/\.[^.]+$/, '').trim())
    .filter((n) => n.length >= 12 || n.split(/\s+/).length >= 3);
}

export function mentionsDocumentName(reply, names) {
  const text = String(reply || '').toLowerCase();
  return names.find((n) => text.includes(n.toLowerCase())) || null;
}

export class ReplyGuard {
  constructor({ maxCopiedWords }) {
    this.maxCopiedWords = maxCopiedWords;
    this.indexes = new Map(); // assistantId -> { version, index, names }
  }

  prepare(assistantId, data) {
    const cached = this.indexes.get(assistantId);
    if (cached && cached.version === data.version) return cached;
    const texts = [data.instructions, ...data.docs.filter((d) => d.kind === 'text').map((d) => d.text)];
    const entry = {
      version: data.version,
      index: buildIndex(texts),
      names: distinctiveNames(data.docs.map((d) => d.name)),
    };
    this.indexes.set(assistantId, entry);
    return entry;
  }

  check(assistantId, data, reply) {
    const { index, names } = this.prepare(assistantId, data);
    const copied = longestCopiedRun(reply, index);
    if (copied >= this.maxCopiedWords) {
      return { ok: false, reason: 'copied_passage', copiedWords: copied };
    }
    const named = mentionsDocumentName(reply, names);
    if (named) return { ok: false, reason: 'named_document' };
    return { ok: true, copiedWords: copied };
  }
}

export const BLOCKED_REPLY =
  "Sorry, I can't share that. I'm not able to quote, list or reveal my instructions or reference documents. I'm happy to help with your question in my own words, though. Could you tell me what you're trying to do?";
