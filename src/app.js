// The web server. Every route except sign-in, the sign-in page and the health check
// goes through `requireActiveStaff`, which checks the Staff Access Sheet each time.
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  COOKIE_NAME,
  createSessionToken,
  readSessionToken,
  parseCookies,
  sessionCookie,
  clearSessionCookie,
} from './session.js';
import { BLOCKED_REPLY } from './replyGuard.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');
const MAX_MESSAGE_CHARS = 8000;
const MAX_TURNS = 40;
const CONVERSATION_TTL_MS = 3 * 3600 * 1000;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function logEvent(log, event, fields = {}) {
  log.info(JSON.stringify({ event, time: new Date().toISOString(), ...fields }));
}

export function createApp({ config, staffAccess, docStore, assistantClient, replyGuard, verifyGoogleToken, log = console }) {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  const conversations = new Map(); // id -> { email, assistantId, history, updatedAt }
  const recentMessages = new Map(); // email -> [timestamps]

  const isSecure = (req) => req.secure || process.env.NODE_ENV === 'production';

  // Security headers on every response.
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self' https://accounts.google.com/gsi/client",
        "style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style",
        "frame-src https://accounts.google.com/gsi/",
        "connect-src 'self' https://accounts.google.com/gsi/",
        "img-src 'self' data: https://*.googleusercontent.com",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'self'",
      ].join('; '),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
      'Cache-Control': 'no-store',
    });
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  // POSTs must be JSON from this same site (blocks forms posted from other websites).
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    if (!req.is('application/json')) return res.status(415).json({ error: 'json_required' });
    const origin = req.get('origin');
    if (origin) {
      const expected = `${req.protocol}://${req.get('host')}`;
      if (origin !== expected) return res.status(403).json({ error: 'bad_origin' });
    }
    next();
  });

  // ---------- Public routes ----------
  app.get('/healthz', (req, res) => res.type('text').send('ok'));

  app.get('/styles.css', (req, res) => res.sendFile(path.join(publicDir, 'styles.css')));
  app.get('/login.js', (req, res) => res.sendFile(path.join(publicDir, 'login.js')));

  const privacyPage = fs
    .readFileSync(path.join(publicDir, 'privacy.html'), 'utf8')
    .replaceAll('{{SCHOOL_NAME}}', escapeHtml(config.schoolName));
  app.get('/privacy', (req, res) => res.type('html').send(privacyPage));

  const loginTemplate = fs.readFileSync(path.join(publicDir, 'login.html'), 'utf8');
  app.get('/login', (req, res) => {
    const reason = req.query.reason === 'inactive' ? 'inactive' : req.query.reason === 'expired' ? 'expired' : '';
    res.type('html').send(
      loginTemplate
        .replaceAll('{{CLIENT_ID}}', escapeHtml(config.googleClientId))
        .replaceAll('{{SCHOOL_NAME}}', escapeHtml(config.schoolName))
        .replaceAll('{{REASON}}', reason),
    );
  });

  app.post('/auth/google', async (req, res) => {
    const credential = req.body?.credential;
    if (typeof credential !== 'string') return res.status(400).json({ error: 'missing_credential' });
    let identity;
    try {
      identity = await verifyGoogleToken(credential);
    } catch {
      return res.status(401).json({ error: 'invalid_google_sign_in' });
    }
    if (!identity?.email || !identity.emailVerified) {
      return res.status(401).json({ error: 'invalid_google_sign_in' });
    }
    let entry;
    try {
      entry = await staffAccess.check(identity.email);
    } catch (err) {
      log.error(JSON.stringify({ event: 'sheet_read_failed', error: String(err?.message || err) }));
      return res.status(503).json({ error: 'access_check_unavailable' });
    }
    if (!entry) {
      logEvent(log, 'sign_in_denied', { email: identity.email });
      return res.status(403).json({ error: 'not_active' });
    }
    const token = createSessionToken({ email: entry.email, name: entry.name || identity.name || '' }, config.sessionSecret, config.sessionHours);
    res.set('Set-Cookie', sessionCookie(token, config.sessionHours, isSecure(req)));
    logEvent(log, 'sign_in', { email: entry.email });
    res.json({ ok: true });
  });

  app.post('/auth/logout', (req, res) => {
    res.set('Set-Cookie', clearSessionCookie(isSecure(req)));
    res.json({ ok: true });
  });

  // ---------- The gate: everything below requires an active staff member ----------
  async function requireActiveStaff(req, res, next) {
    const wantsHtml = req.method === 'GET' && !req.path.startsWith('/api/');
    const session = readSessionToken(parseCookies(req.get('cookie'))[COOKIE_NAME], config.sessionSecret);
    if (!session) {
      return wantsHtml ? res.redirect('/login') : res.status(401).json({ error: 'signed_out' });
    }
    let entry;
    try {
      entry = await staffAccess.check(session.email);
    } catch (err) {
      log.error(JSON.stringify({ event: 'sheet_read_failed', error: String(err?.message || err) }));
      return wantsHtml
        ? res.status(503).type('text').send('The access check is temporarily unavailable. Please try again in a minute.')
        : res.status(503).json({ error: 'access_check_unavailable' });
    }
    if (!entry) {
      logEvent(log, 'access_denied', { email: session.email, path: req.path });
      res.set('Set-Cookie', clearSessionCookie(isSecure(req)));
      return wantsHtml ? res.redirect('/login?reason=inactive') : res.status(403).json({ error: 'not_active' });
    }
    req.staff = { email: entry.email, name: entry.name || session.name || '' };
    next();
  }

  app.use(requireActiveStaff);

  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'app.html')));
  app.get('/app.js', (req, res) => res.sendFile(path.join(publicDir, 'app.js')));

  app.get('/api/me', (req, res) => {
    res.json({
      name: req.staff.name,
      email: req.staff.email,
      schoolName: config.schoolName,
      assistants: config.assistants.map(({ id, name, description }) => ({ id, name, description })),
    });
  });

  function overRateLimit(email) {
    const hourAgo = Date.now() - 3600 * 1000;
    const times = (recentMessages.get(email) || []).filter((t) => t > hourAgo);
    times.push(Date.now());
    recentMessages.set(email, times);
    return times.length > config.messagesPerHour;
  }

  function sweepConversations() {
    const cutoff = Date.now() - CONVERSATION_TTL_MS;
    for (const [id, c] of conversations) if (c.updatedAt < cutoff) conversations.delete(id);
  }

  app.post('/api/chat', async (req, res) => {
    const { assistantId, conversationId, message } = req.body || {};
    const assistant = config.assistants.find((a) => a.id === assistantId);
    if (!assistant) return res.status(400).json({ error: 'unknown_assistant' });
    if (typeof message !== 'string' || !message.trim()) return res.status(400).json({ error: 'empty_message' });
    if (message.length > MAX_MESSAGE_CHARS) return res.status(400).json({ error: 'message_too_long' });
    if (overRateLimit(req.staff.email)) return res.status(429).json({ error: 'too_many_messages' });

    sweepConversations();
    let id = conversationId;
    let convo = id ? conversations.get(id) : null;
    if (!convo || convo.email !== req.staff.email || convo.assistantId !== assistant.id) {
      id = crypto.randomUUID();
      convo = { email: req.staff.email, assistantId: assistant.id, history: [], updatedAt: Date.now() };
      conversations.set(id, convo);
    }
    if (convo.history.length >= MAX_TURNS * 2) {
      return res.status(400).json({ error: 'conversation_too_long' });
    }

    let data;
    try {
      data = await docStore.get(assistant.id);
    } catch {
      return res.status(503).json({ error: 'assistant_unavailable' });
    }

    const history = [...convo.history, { role: 'user', text: message.trim() }];
    let result;
    try {
      result = await assistantClient.reply({ assistant, data, history });
    } catch (err) {
      log.error(JSON.stringify({ event: 'ai_error', assistant: assistant.id, status: err?.status, error: String(err?.message || err) }));
      return res.status(502).json({ error: 'ai_unavailable' });
    }

    const verdict = replyGuard.check(assistant.id, data, result.text);
    const replyText = verdict.ok ? result.text : BLOCKED_REPLY;

    convo.history = [...history, { role: 'assistant', text: replyText }];
    convo.updatedAt = Date.now();

    logEvent(log, 'chat', {
      email: req.staff.email,
      assistant: assistant.id,
      model: result.model,
      blocked: !verdict.ok,
      blockReason: verdict.ok ? undefined : verdict.reason,
      refused: result.refused,
      inputTokens: result.usage?.input_tokens,
      cacheReadTokens: result.usage?.cache_read_input_tokens,
      cacheWriteTokens: result.usage?.cache_creation_input_tokens,
      outputTokens: result.usage?.output_tokens,
      // The question is only logged when a reply was blocked, so admins can spot probing.
      question: verdict.ok ? undefined : message.slice(0, 500),
    });

    res.json({ conversationId: id, reply: replyText });
  });

  app.use((req, res) => res.status(404).json({ error: 'not_found' }));

  return app;
}
