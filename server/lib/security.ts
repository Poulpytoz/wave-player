import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Express, Request } from 'express';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const COOKIE = 'wave_session';
// Browsers cap persistent cookies. Renew them on use; server sessions never expire.
const cookieLifetime = 400 * 24 * 60 * 60 * 1000;
type StoredSession = { key: string; id: string; name: string; createdAt: string | null; lastSeenAt: string | null };
let sessions = new Map<string, StoredSession>();
function deviceName(req: Request) {
  const ua = req.get('user-agent') || '';
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'PC Windows' : /Macintosh/.test(ua) ? 'Mac' : 'Appareil';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navigateur';
  return `${system} — ${browser}`;
}
const digest = (value: string) => createHash('sha256').update(value).digest();
const secure = config.publicBaseUrl.startsWith('https://') || process.env.NODE_ENV === 'production';
const cookieOptions = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/' };

function sessionValue(req: Request) {
  const value = req.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : '';
}

const sessionKey = (req: Request) => digest(sessionValue(req)).toString('hex');
const sessionFile = path.join(config.dataDir, 'sessions.json');
const tokenFingerprint = digest(`wave-session-store-v1:${config.authToken}`).toString('hex');
let pendingSave = Promise.resolve();

function changeSessions(change: (next: Map<string, StoredSession>) => void) {
  const saved = pendingSave.then(async () => {
    const next = new Map(sessions);
    change(next);
    const temporary = `${sessionFile}.${randomBytes(8).toString('hex')}.tmp`;
    await fsp.mkdir(config.dataDir, { recursive: true });
    try {
      await fsp.writeFile(temporary, JSON.stringify({ version: 2, tokenFingerprint, sessions: [...next.values()] }), { mode: 0o600 });
      await fsp.rename(temporary, sessionFile);
      sessions = next;
    } finally { await fsp.rm(temporary, { force: true }); }
  });
  pendingSave = saved.catch(() => undefined);
  return saved;
}

function authenticated(req: Request) {
  return sessions.has(sessionKey(req));
}

export function installSecurity(app: Express) {
  if (!config.authToken) throw new Error('AUTH_TOKEN must be configured before starting Wave');
  try {
    const saved = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    if (![1, 2].includes(saved.version) || !Array.isArray(saved.sessions) || saved.sessions.length > 256) throw new Error('Invalid session store');
    const records: StoredSession[] = saved.version === 1
      ? saved.sessions.map((key: string) => ({ key, id: randomBytes(16).toString('hex'), name: 'Appareil déjà connecté', createdAt: null, lastSeenAt: null }))
      : saved.sessions;
    for (const record of records) {
      if (!record || !/^[a-f0-9]{64}$/.test(record.key) || !/^[a-f0-9]{32}$/.test(record.id) ||
          typeof record.name !== 'string' || record.name.length > 100 ||
          ![record.createdAt, record.lastSeenAt].every(value => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value))))) {
        throw new Error('Invalid session store');
      }
    }
    sessions = new Map(saved.tokenFingerprint === tokenFingerprint ? records.map(record => [record.key, record]) : []);
    if (saved.tokenFingerprint !== tokenFingerprint) {
      const temporary = `${sessionFile}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify({ version: 2, tokenFingerprint, sessions: [] }), { mode: 0o600 });
        fs.renameSync(temporary, sessionFile);
      } finally { fs.rmSync(temporary, { force: true }); }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  app.disable('x-powered-by');
  // Never trust arbitrary forwarding headers for authentication or rate limits.
  app.set('trust proxy', false);
  app.use(helmet({
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'], mediaSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'"], fontSrc: ["'self'", 'data:'],
      objectSrc: ["'none'"], frameAncestors: ["'none'"],
      upgradeInsecureRequests: secure ? [] : null
    } },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: secure ? { maxAge: 31536000, includeSubDomains: false } : false,
    crossOriginResourcePolicy: { policy: 'same-origin' }
  }));
  // CORS is deliberately absent. Also reject cross-origin writes (CSRF).
  app.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const allowedOrigin = config.publicBaseUrl
      ? new URL(config.publicBaseUrl).origin : `${req.protocol}://${req.get('host')}`;
    if ((req.get('origin') && req.get('origin') !== allowedOrigin) ||
        req.get('sec-fetch-site') === 'cross-site' || req.get('x-wave-request') !== '1') {
      return res.status(403).json({ error: 'Request origin rejected' });
    }
    next();
  });
  const options = { standardHeaders: 'draft-8' as const, legacyHeaders: false,
    // Synology clients share the proxy IP. Do not accept spoofable X-Forwarded-For.
    validate: { xForwardedForHeader: false } };
  const loginLimit = rateLimit({ ...options, windowMs: 15 * 60 * 1000, limit: 10,
    skipSuccessfulRequests: true });
  const rejectedLimit = rateLimit({ ...options, windowMs: 60 * 1000, limit: 120 });
  const writeLimit = rateLimit({ ...options, windowMs: 60 * 1000, limit: 120 });

  app.post('/api/session', loginLimit, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const supplied = req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
    if (!config.authToken || !timingSafeEqual(digest(supplied), digest(config.authToken))) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const value = randomBytes(32).toString('hex');
    await changeSessions(next => {
      next.delete(sessionKey(req));
      if (next.size >= 256) throw Object.assign(new Error('Session capacity reached'), { status: 503 });
      const key = digest(value).toString('hex');
      const now = new Date().toISOString();
      next.set(key, { key, id: randomBytes(16).toString('hex'), name: deviceName(req), createdAt: now, lastSeenAt: now });
    });
    res.cookie(COOKIE, value, { ...cookieOptions, maxAge: cookieLifetime });
    res.json({ authenticated: true });
  });
  app.delete('/api/session', async (req, res) => {
    if (authenticated(req)) await changeSessions(next => { next.delete(sessionKey(req)); });
    res.clearCookie(COOKIE, cookieOptions);
    res.setHeader('Cache-Control', 'no-store');
    res.status(204).end();
  });
  app.get('/api/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (authenticated(req)) res.cookie(COOKIE, sessionValue(req), { ...cookieOptions, maxAge: cookieLifetime });
    res.status(authenticated(req) ? 200 : 401).json({ authenticated: authenticated(req) });
  });
  app.use(async (req, res, next) => {
    if (req.path === '/api/health' && ['GET', 'HEAD'].includes(req.method)) return next();
    if (!req.path.startsWith('/api') && !req.path.startsWith('/media') &&
        ['GET', 'HEAD'].includes(req.method)) return next();
    if (!authenticated(req)) return rejectedLimit(req, res, () => {
      res.status(401).json({ error: 'Unauthorized' });
    });
    const key = sessionKey(req);
    const record = sessions.get(key)!;
    if (!record.lastSeenAt || Date.now() - Date.parse(record.lastSeenAt) >= 60000 || record.name === 'Appareil déjà connecté') {
      await changeSessions(nextSessions => {
        const current = nextSessions.get(key);
        if (current) nextSessions.set(key, { ...current, name: deviceName(req), lastSeenAt: new Date().toISOString() });
      });
      if (!authenticated(req)) return res.status(401).json({ error: 'Unauthorized' });
    }
    res.cookie(COOKIE, sessionValue(req), { ...cookieOptions, maxAge: cookieLifetime });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return writeLimit(req, res, next);
    next();
  });
  // Parse only after authentication and refuse compressed request bodies.
  app.use(express.json({ limit: '256kb', inflate: false, strict: true }));
  app.get('/api/devices', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json([...sessions.values()].map(({ key, ...device }) => ({ ...device, current: key === sessionKey(req) })));
  });
  app.delete('/api/devices/:id', async (req, res) => {
    const device = [...sessions.values()].find(item => item.id === req.params.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    await changeSessions(next => { next.delete(device.key); });
    if (device.key === sessionKey(req)) res.clearCookie(COOKIE, cookieOptions);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ current: device.key === sessionKey(req) });
  });
}
