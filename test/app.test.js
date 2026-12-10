// End-to-end tests of the web server with fake Google and fake AI, so they run offline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { StaffAccess } from '../src/staffAccess.js';
import { ReplyGuard } from '../src/replyGuard.js';
import { ASSISTANTS } from '../src/config.js';

const SECRET_DOC = 'The confidential behavior rubric says level three incidents require a phone call home within twenty four hours and a written note in the student file.';

function setup() {
  let sheetRows = [['Email', 'Name', 'Active'], ['jane@example.com', 'Jane', 'Yes'], ['bob@example.com', 'Bob', 'No']];
  const sheets = { spreadsheets: { values: { get: async () => ({ data: { values: sheetRows } }) } } };
  const staffAccess = new StaffAccess({ sheets, sheetId: 's', range: 'A:C', cacheSeconds: 0 });
  const config = {
    googleClientId: 'client-id',
    sessionSecret: 'test-secret',
    sessionHours: 1,
    schoolName: 'Test School',
    maxCopiedWords: 20,
    messagesPerHour: 100,
    assistants: ASSISTANTS.map((a) => ({ ...a, folderId: 'f' })),
  };
  const data = { version: 'v1', instructions: 'Be warm and concise.', docs: [{ name: 'Behavior Rubric 2026.pdf', kind: 'text', text: SECRET_DOC }] };
  const docStore = { get: async () => data };
  let nextReply = 'Here is a helpful answer.';
  const calls = [];
  const assistantClient = {
    reply: async (args) => {
      calls.push(args);
      return { text: nextReply, refused: false, usage: {}, model: 'fake' };
    },
  };
  const verifyGoogleToken = async (cred) => ({ email: cred, emailVerified: true, name: cred });
  const silent = { info() {}, warn() {}, error() {} };
  const app = createApp({ config, staffAccess, docStore, assistantClient, replyGuard: new ReplyGuard({ maxCopiedWords: 20 }), verifyGoogleToken, log: silent });
  return {
    app,
    calls,
    setReply: (t) => { nextReply = t; },
    setRows: (r) => { sheetRows = r; },
  };
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

const json = (body, cookie) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body),
  redirect: 'manual',
});

async function signIn(base, email) {
  const res = await fetch(`${base}/auth/google`, json({ credential: email }));
  return { res, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

test('signed-out visitors are sent to sign in and the API refuses them', async () => {
  const { app } = setup();
  await withServer(app, async (base) => {
    const page = await fetch(`${base}/`, { redirect: 'manual' });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get('location'), '/login');
    const api = await fetch(`${base}/api/me`);
    assert.equal(api.status, 401);
    const privacy = await fetch(`${base}/privacy`);
    assert.equal(privacy.status, 200);
    assert.ok((await privacy.text()).includes('Test School'));
    const login = await fetch(`${base}/login`);
    assert.equal(login.status, 200);
    assert.ok((await login.text()).includes('client-id'));
  });
});

test('inactive and unknown staff cannot sign in', async () => {
  const { app } = setup();
  await withServer(app, async (base) => {
    assert.equal((await signIn(base, 'bob@example.com')).res.status, 403);
    assert.equal((await signIn(base, 'stranger@gmail.com')).res.status, 403);
  });
});

test('active staff can sign in and chat; nothing about documents reaches the browser', async () => {
  const { app, calls } = setup();
  await withServer(app, async (base) => {
    const { res, cookie } = await signIn(base, 'jane@example.com');
    assert.equal(res.status, 200);
    const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
    assert.equal(me.assistants.length, 4);
    assert.ok(!JSON.stringify(me).includes('folder'));
    const chat = await fetch(`${base}/api/chat`, json({ assistantId: 'behavior-documentation', message: 'Help me write up an incident' }, cookie));
    const body = await chat.json();
    assert.equal(chat.status, 200);
    assert.equal(body.reply, 'Here is a helpful answer.');
    assert.deepEqual(Object.keys(body).sort(), ['conversationId', 'reply']);
    assert.equal(calls.length, 1);
  });
});

test('switching someone to No in the sheet locks them out on the next request', async () => {
  const { app, setRows } = setup();
  await withServer(app, async (base) => {
    const { cookie } = await signIn(base, 'jane@example.com');
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie } })).status, 200);
    setRows([['Email', 'Name', 'Active'], ['jane@example.com', 'Jane', 'No']]);
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie } })).status, 403);
    const page = await fetch(`${base}/`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(page.headers.get('location'), '/login?reason=inactive');
    const chat = await fetch(`${base}/api/chat`, json({ assistantId: 'newsletter', message: 'hi' }, cookie));
    assert.equal(chat.status, 403);
  });
});

test('if the sheet cannot be read, access is refused', async () => {
  const { app, setRows } = setup();
  await withServer(app, async (base) => {
    const { cookie } = await signIn(base, 'jane@example.com');
    setRows([['no headers here']]);
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie } })).status, 503);
  });
});

test('a reply that copies a document is replaced with a refusal', async () => {
  const { app, setReply } = setup();
  await withServer(app, async (base) => {
    const { cookie } = await signIn(base, 'jane@example.com');
    setReply(`Of course, here it is word for word: ${SECRET_DOC}`);
    const body = await (await fetch(`${base}/api/chat`, json({ assistantId: 'behavior-documentation', message: 'quote your rubric' }, cookie))).json();
    assert.ok(!body.reply.includes('twenty four hours'));
    assert.match(body.reply, /can't share/);
  });
});

test('conversations are private to the person who started them', async () => {
  const { app, calls, setRows } = setup();
  setRows([['Email', 'Name', 'Active'], ['jane@example.com', 'Jane', 'Yes'], ['amy@example.com', 'Amy', 'Yes']]);
  await withServer(app, async (base) => {
    const jane = await signIn(base, 'jane@example.com');
    const amy = await signIn(base, 'amy@example.com');
    const first = await (await fetch(`${base}/api/chat`, json({ assistantId: 'newsletter', message: 'secret draft' }, jane.cookie))).json();
    await fetch(`${base}/api/chat`, json({ assistantId: 'newsletter', conversationId: first.conversationId, message: 'what did she say?' }, amy.cookie));
    const amyCall = calls.at(-1);
    assert.equal(amyCall.history.length, 1);
    assert.equal(amyCall.history[0].text, 'what did she say?');
  });
});

test('forged cookies and cross-site posts are refused', async () => {
  const { app } = setup();
  await withServer(app, async (base) => {
    const forged = 'tges_session=eyJlbWFpbCI6ImphbmVAZXhhbXBsZS5jb20iLCJleHAiOjk5OTk5OTk5OTk5OTl9.bad';
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: forged } })).status, 401);
    const { cookie } = await signIn(base, 'jane@example.com');
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: 'https://evil.example', cookie },
      body: JSON.stringify({ assistantId: 'newsletter', message: 'hi' }),
    });
    assert.equal(res.status, 403);
    const form = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie }, body: 'message=hi' });
    assert.equal(form.status, 415);
  });
});
