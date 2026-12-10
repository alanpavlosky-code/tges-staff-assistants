// All settings come from environment variables, so nothing secret lives in the code.
// On Cloud Run these are set on the service; secrets come from Secret Manager.

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required setting: ${name}`);
  return value;
}

function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

export const ASSISTANTS = [
  {
    id: 'parent-messages',
    name: 'Parent Messages',
    description: 'Drafts clear, warm messages to parents.',
    folderEnv: 'FOLDER_PARENT_MESSAGES',
  },
  {
    id: 'newsletter',
    name: 'Newsletter',
    description: 'Helps write and polish newsletter content.',
    folderEnv: 'FOLDER_NEWSLETTER',
  },
  {
    id: 'behavior-documentation',
    name: 'Behavior Documentation',
    description: 'Helps document student behavior clearly and consistently.',
    folderEnv: 'FOLDER_BEHAVIOR_DOCUMENTATION',
  },
  {
    id: 'philosophy-curriculum',
    name: 'Philosophy and Curriculum',
    description: "Answers questions about the school's philosophy and curriculum.",
    folderEnv: 'FOLDER_PHILOSOPHY_CURRICULUM',
  },
];

export function loadConfig() {
  const assistants = ASSISTANTS.map((a) => ({
    ...a,
    folderId: required(a.folderEnv),
    model: optional(`MODEL_${a.folderEnv.replace('FOLDER_', '')}`, undefined),
  }));

  return {
    port: Number(optional('PORT', '8080')),
    googleClientId: required('GOOGLE_CLIENT_ID'),
    sessionSecret: required('SESSION_SECRET'),
    staffSheetId: required('STAFF_SHEET_ID'),
    staffSheetRange: optional('STAFF_SHEET_RANGE', 'A:C'),
    accessCacheSeconds: Number(optional('ACCESS_CACHE_SECONDS', '60')),
    docsRefreshMinutes: Number(optional('DOCS_REFRESH_MINUTES', '5')),
    sessionHours: Number(optional('SESSION_HOURS', '12')),
    defaultModel: optional('CLAUDE_MODEL', 'claude-sonnet-5-5'),
    effort: optional('CLAUDE_EFFORT', 'medium'),
    maxCopiedWords: Number(optional('MAX_COPIED_WORDS', '25')),
    messagesPerHour: Number(optional('MESSAGES_PER_HOUR', '60')),
    schoolName: optional('SCHOOL_NAME', 'The Good Earth School'),
    assistants,
  };
}
