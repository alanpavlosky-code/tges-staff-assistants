// Reads each assistant's Instructions document and reference documents from its
// Google Drive folder, using the app's own service account. Nothing here is ever
// sent to the browser: the text only goes to the AI, server-side.
import mammoth from 'mammoth';

const GOOGLE_DOC = 'application/vnd.google-apps.document';
const GOOGLE_SHEET = 'application/vnd.google-apps.spreadsheet';
const GOOGLE_SLIDES = 'application/vnd.google-apps.presentation';
const GOOGLE_FOLDER = 'application/vnd.google-apps.folder';
const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function isInstructionsFile(name) {
  const base = String(name || '').replace(/\.[^.]+$/, '').trim().toLowerCase();
  return base === 'instructions';
}

async function listFolder(drive, folderId) {
  const files = [];
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id, name, mimeType, modifiedTime)',
      pageSize: 100,
      orderBy: 'name',
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    files.push(...(res.data.files || []));
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return files;
}

async function exportText(drive, fileId, mimeType) {
  const res = await drive.files.export(
    { fileId, mimeType },
    { responseType: 'text' },
  );
  return String(res.data);
}

async function download(drive, fileId) {
  const res = await drive.files.get(
    { fileId, alt: 'media', supportsAllDrives: true },
    { responseType: 'arraybuffer' },
  );
  return Buffer.from(res.data);
}

// Returns { kind: 'text', text } or { kind: 'pdf', base64 } or null if unsupported.
async function readFile(drive, file) {
  switch (file.mimeType) {
    case GOOGLE_DOC:
    case GOOGLE_SLIDES:
      return { kind: 'text', text: await exportText(drive, file.id, 'text/plain') };
    case GOOGLE_SHEET:
      return { kind: 'text', text: await exportText(drive, file.id, 'text/csv') };
    case PDF:
      return { kind: 'pdf', base64: (await download(drive, file.id)).toString('base64') };
    case DOCX: {
      const { value } = await mammoth.extractRawText({ buffer: await download(drive, file.id) });
      return { kind: 'text', text: value };
    }
    default:
      if (file.mimeType?.startsWith('text/')) {
        return { kind: 'text', text: (await download(drive, file.id)).toString('utf8') };
      }
      return null;
  }
}

export async function loadAssistantDocs(drive, assistant, log = console) {
  const files = await listFolder(drive, assistant.folderId);
  let instructions = '';
  const docs = [];
  const skipped = [];

  for (const file of files) {
    if (file.mimeType === GOOGLE_FOLDER) {
      skipped.push(file.name);
      continue;
    }
    let content;
    try {
      content = await readFile(drive, file);
    } catch (err) {
      log.error(JSON.stringify({ event: 'doc_read_failed', assistant: assistant.id, file: file.name, error: String(err?.message || err) }));
      continue;
    }
    if (!content) {
      skipped.push(file.name);
      continue;
    }
    if (isInstructionsFile(file.name) && content.kind === 'text' && !instructions) {
      instructions = content.text.trim();
    } else {
      docs.push({ name: file.name, ...content });
    }
  }

  if (!instructions) {
    log.warn(JSON.stringify({ event: 'no_instructions_doc', assistant: assistant.id }));
  }
  if (skipped.length) {
    log.warn(JSON.stringify({ event: 'docs_skipped', assistant: assistant.id, files: skipped }));
  }

  return {
    instructions,
    docs,
    loadedAt: Date.now(),
    // Fingerprint so we can tell when the folder changed.
    version: files.map((f) => `${f.id}:${f.modifiedTime}`).join('|'),
  };
}

// Keeps a copy of every assistant's documents in memory and refreshes it every few minutes.
export class DocStore {
  constructor({ drive, assistants, refreshMinutes, log = console }) {
    this.drive = drive;
    this.assistants = assistants;
    this.refreshMs = refreshMinutes * 60 * 1000;
    this.log = log;
    this.cache = new Map();
    this.loading = new Map();
  }

  async get(assistantId) {
    const assistant = this.assistants.find((a) => a.id === assistantId);
    if (!assistant) return null;
    const cached = this.cache.get(assistantId);
    const stale = !cached || Date.now() - cached.loadedAt > this.refreshMs;
    if (!stale) return cached;
    if (cached) {
      // Serve the current copy now and refresh in the background.
      this.refresh(assistant).catch(() => {});
      return cached;
    }
    return this.refresh(assistant);
  }

  refresh(assistant) {
    if (!this.loading.has(assistant.id)) {
      const p = loadAssistantDocs(this.drive, assistant, this.log)
        .then((data) => {
          this.cache.set(assistant.id, data);
          return data;
        })
        .catch((err) => {
          this.log.error(JSON.stringify({ event: 'folder_load_failed', assistant: assistant.id, error: String(err?.message || err) }));
          const cached = this.cache.get(assistant.id);
          if (cached) return cached;
          throw err;
        })
        .finally(() => this.loading.delete(assistant.id));
      this.loading.set(assistant.id, p);
    }
    return this.loading.get(assistant.id);
  }
}
