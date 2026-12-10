// Starts the app. On Cloud Run, Google credentials come from the service account
// attached to the service, so no key file is needed.
import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { loadConfig } from './config.js';
import { StaffAccess } from './staffAccess.js';
import { DocStore } from './driveDocs.js';
import { AssistantClient } from './assistant.js';
import { ReplyGuard } from './replyGuard.js';
import { createApp } from './app.js';

const config = loadConfig();

const googleAuth = new google.auth.GoogleAuth({
  scopes: [
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/spreadsheets.readonly',
  ],
});
const drive = google.drive({ version: 'v3', auth: googleAuth });
const sheets = google.sheets({ version: 'v4', auth: googleAuth });

const oauthClient = new OAuth2Client(config.googleClientId);
async function verifyGoogleToken(credential) {
  const ticket = await oauthClient.verifyIdToken({ idToken: credential, audience: config.googleClientId });
  const p = ticket.getPayload();
  return { email: p.email, emailVerified: p.email_verified === true, name: p.name };
}

const staffAccess = new StaffAccess({
  sheets,
  sheetId: config.staffSheetId,
  range: config.staffSheetRange,
  cacheSeconds: config.accessCacheSeconds,
});
const docStore = new DocStore({ drive, assistants: config.assistants, refreshMinutes: config.docsRefreshMinutes });
const assistantClient = new AssistantClient({ defaultModel: config.defaultModel, effort: config.effort, schoolName: config.schoolName });
const replyGuard = new ReplyGuard({ maxCopiedWords: config.maxCopiedWords });

const app = createApp({ config, staffAccess, docStore, assistantClient, replyGuard, verifyGoogleToken });

app.listen(config.port, () => {
  console.info(JSON.stringify({ event: 'started', port: config.port }));
  // Warm up: load every assistant's folder so the first question is fast and
  // any sharing problem shows up in the logs straight away.
  for (const a of config.assistants) docStore.get(a.id).catch(() => {});
});
