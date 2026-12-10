import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionToken, readSessionToken, parseCookies } from '../src/session.js';
import { parseStaffRows } from '../src/staffAccess.js';
import { ReplyGuard, longestCopiedRun, buildIndex } from '../src/replyGuard.js';
import { isInstructionsFile } from '../src/driveDocs.js';
import { buildMessages, buildSystemPrompt } from '../src/assistant.js';

test('session token round-trips and rejects tampering and expiry', () => {
  const t = createSessionToken({ email: 'a@x.com', name: 'A' }, 'secret', 1);
  assert.equal(readSessionToken(t, 'secret').email, 'a@x.com');
  assert.equal(readSessionToken(t, 'other-secret'), null);
  const [p, s] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ email: 'b@x.com', exp: Date.now() + 1e6 })).toString('base64url');
  assert.equal(readSessionToken(`${forged}.${s}`, 'secret'), null);
  assert.equal(readSessionToken(`${p}.${s}`, 'secret', Date.now() + 2 * 3600 * 1000), null);
  assert.equal(readSessionToken('garbage', 'secret'), null);
});

test('cookie parsing', () => {
  assert.deepEqual(parseCookies('a=1; tges_session=x.y'), { a: '1', tges_session: 'x.y' });
});

test('staff sheet: Email, Name, Active (Yes or No)', () => {
  const staff = parseStaffRows([
    ['Email', 'Name', 'Active (Yes or No)'],
    ['Jane@Example.com ', 'Jane', 'Yes'],
    ['bob@example.com', 'Bob', 'No'],
    ['carol@example.com', 'Carol', ' yes '],
    ['dave@example.com', 'Dave'],
    ['', 'Blank row', 'Yes'],
  ]);
  assert.equal(staff.get('jane@example.com').active, true);
  assert.equal(staff.get('bob@example.com').active, false);
  assert.equal(staff.get('carol@example.com').active, true);
  assert.equal(staff.get('dave@example.com').active, false);
  assert.equal(staff.size, 4);
});

test('staff sheet: duplicate email is only active if every row says Yes', () => {
  const staff = parseStaffRows([['Email', 'Name', 'Active'], ['a@x.com', 'A', 'Yes'], ['a@x.com', 'A', 'No']]);
  assert.equal(staff.get('a@x.com').active, false);
});

test('staff sheet without headers fails closed', () => {
  assert.throws(() => parseStaffRows([['a@x.com', 'A', 'Yes']]));
});

test('instructions file detection', () => {
  assert.ok(isInstructionsFile('Instructions'));
  assert.ok(isInstructionsFile('instructions.docx'));
  assert.ok(!isInstructionsFile('Instructions for parents'));
});

const source = 'Our school believes that children learn best through hands on exploration of the natural world around them, guided by caring teachers who notice each child.';

test('reply guard blocks long copied passages', () => {
  const guard = new ReplyGuard({ maxCopiedWords: 20 });
  const data = { version: 'v1', instructions: 'Be kind.', docs: [{ name: 'Philosophy Statement 2026.docx', kind: 'text', text: source }] };
  assert.equal(guard.check('p', data, `Sure! "${source}"`).ok, false);
  assert.equal(guard.check('p', data, 'We focus on hands-on learning outdoors with attentive teachers.').ok, true);
  assert.equal(guard.check('p', data, 'That comes from the Philosophy Statement 2026 document.').reason, 'named_document');
});

test('longest copied run counts words', () => {
  const idx = buildIndex([source]);
  const run = longestCopiedRun('children learn best through hands on exploration of the natural world', idx);
  assert.equal(run, 11);
});

test('documents are numbered, never named, and the last is cached', () => {
  const msgs = buildMessages(
    [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Hello' }, { role: 'user', text: 'Q' }],
    [{ name: 'Secret Name.pdf', kind: 'pdf', base64: 'AAAA' }, { name: 'Other.txt', kind: 'text', text: 'x' }],
  );
  const json = JSON.stringify(msgs);
  assert.ok(!json.includes('Secret Name'));
  assert.equal(msgs[0].content[1].cache_control.type, 'ephemeral');
  assert.equal(msgs[0].content[0].title, 'Reference document 1');
  assert.equal(msgs[2].content, 'Q');
});

test('system prompt puts confidentiality rules before the instructions', () => {
  const s = buildSystemPrompt({ assistantName: 'Newsletter', schoolName: 'TGES', instructions: 'Write warmly.' });
  assert.ok(s.indexOf('CONFIDENTIALITY') < s.indexOf('Write warmly.'));
});
