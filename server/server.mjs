import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const VENV_PYTHON = path.resolve(__dirname, '..', '.venv', 'bin', 'python');
const HOMR_BRIDGE_SCRIPT = path.resolve(__dirname, 'homr_bridge.py');
const PDF_OMR_SCRIPT = path.resolve(__dirname, 'pdf_omr.py');

// Hardcoded allow-list for Python interpreter (prefers dedicated .venv with homr 1.0.0)
const PYTHON_CANDIDATES = [
  '/opt/anaconda3/bin/python3',
  '/opt/homebrew/bin/python3',
  '/usr/local/bin/python3',
  '/usr/bin/python3',
];
const USE_HOMR = fsSync.existsSync(VENV_PYTHON) && fsSync.existsSync(HOMR_BRIDGE_SCRIPT);
const PYTHON_BIN = USE_HOMR ? VENV_PYTHON : (PYTHON_CANDIDATES.find((p) => fsSync.existsSync(p)) || null);
const ACTIVE_OMR_SCRIPT = USE_HOMR ? HOMR_BRIDGE_SCRIPT : PDF_OMR_SCRIPT;

const HOST = '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT || '3456', 10);
const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD']);
const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;

// TODO(security): For multi-user internet deployment, replace ephemeral in-memory
// sessions with authenticated accounts, HTTPS/TLS, and __Host- Secure cookies.
const SESSION_COOKIE_NAME = 'keyflow_sid';
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const sessions = new Map();

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 20;
const rateBuckets = new Map();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.ico': 'image/x-icon',
};

const ALLOWED_SHEET_EXTS = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);

function detectMagicExt(buf) {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return '.pdf';
  if (
    buf.length >= 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) return '.png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (
    buf.length >= 12
    && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) return '.webp';
  return null;
}

const ALLOWED_TIME_SIGS = new Set(['auto', '4/4', '3/4', '2/4', '6/8', '3/8', '2/2']);
const ALLOWED_INSTRUMENTS = new Set(['electone', 'piano']);

const STRICT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function setSecurityHeaders(res, isApi = false) {
  res.setHeader('Content-Security-Policy', STRICT_CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store');
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  setSecurityHeaders(res, true);
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function parseCookies(cookieHeader) {
  const out = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key && key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
      out[key] = val;
    }
  }
  return out;
}

function getOrCreateSession(req) {
  const now = Date.now();
  for (const [sid, rec] of sessions.entries()) {
    if (rec.expiresAt <= now) sessions.delete(sid);
  }
  const cookies = parseCookies(req.headers.cookie);
  const existing = cookies[SESSION_COOKIE_NAME];
  if (existing && sessions.has(existing)) {
    const rec = sessions.get(existing);
    if (rec.expiresAt > now) {
      rec.expiresAt = now + SESSION_TTL_MS;
      return { sid: existing, csrfToken: rec.csrfToken };
    }
    sessions.delete(existing);
  }
  const sid = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(32).toString('hex');
  sessions.set(sid, { csrfToken, expiresAt: now + SESSION_TTL_MS });
  return { sid, csrfToken };
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  return origin === `http://${HOST}:${PORT}` || origin === `http://localhost:${PORT}`;
}

function checkRateLimit(req) {
  const ip = req.socket?.remoteAddress || '127.0.0.1';
  const now = Date.now();
  const list = (rateBuckets.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX_REQUESTS) {
    rateBuckets.set(ip, list);
    return false;
  }
  list.push(now);
  rateBuckets.set(ip, list);
  return true;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_JSON_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', () => reject(new Error('READ_ERROR')));
  });
}

async function handlePdfToMidi(req, res) {
  if (!isAllowedOrigin(req)) return sendJson(res, 403, { error: 'Origin not allowed.' });
  if (!checkRateLimit(req)) return sendJson(res, 429, { error: 'Too many conversions. Please wait a moment.' });

  const cookies = parseCookies(req.headers.cookie);
  const sid = cookies[SESSION_COOKIE_NAME];
  const session = sid ? sessions.get(sid) : null;
  if (!session || session.expiresAt <= Date.now() || !timingSafeEqualStr(req.headers['x-csrf-token'], session.csrfToken)) {
    return sendJson(res, 403, { error: 'Session expired. Reload the page and retry.' });
  }

  if (!PYTHON_BIN || !fsSync.existsSync(ACTIVE_OMR_SCRIPT)) {
    return sendJson(res, 503, { error: 'PDF-to-MIDI engine is unavailable on this machine.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
      error: err.message === 'PAYLOAD_TOO_LARGE' ? 'PDF exceeds the 10 MB limit.' : 'Malformed request payload.',
    });
  }

  if (!body || typeof body.dataBase64 !== 'string' || typeof body.fileName !== 'string') {
    return sendJson(res, 400, { error: 'Missing PDF data.' });
  }

  const safeBaseName = path.basename(body.fileName).replace(/[^\w.\- ()]/g, '_').slice(0, 100);
  const reqExt = path.extname(safeBaseName).toLowerCase();
  if (!ALLOWED_SHEET_EXTS.has(reqExt)) {
    return sendJson(res, 400, { error: 'Accepted sheet music formats: .pdf, .png, .jpg, .jpeg, .webp.' });
  }

  const cleanB64 = body.dataBase64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    return sendJson(res, 400, { error: 'Invalid file encoding.' });
  }

  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length < 32 || buf.length > MAX_PDF_BYTES) {
    return sendJson(res, 400, { error: 'File must be between 32 bytes and 10 MB.' });
  }

  // Magic-byte validation for PDF / PNG / JPEG / WebP
  const magicExt = detectMagicExt(buf);
  if (!magicExt) {
    return sendJson(res, 400, { error: 'File header is not a valid PDF, PNG, JPEG, or WebP image.' });
  }

  // Strictly validate options before forwarding as JSON string argv to Python
  let keyOverride = '';
  if (body.keyOverride !== undefined && body.keyOverride !== null && body.keyOverride !== '' && body.keyOverride !== 'auto') {
    const k = Number.parseInt(String(body.keyOverride), 10);
    if (Number.isFinite(k) && k >= -7 && k <= 7) keyOverride = k;
  }
  const timeSig = ALLOWED_TIME_SIGS.has(body.timeSig) ? body.timeSig : 'auto';
  const instrumentMode = ALLOWED_INSTRUMENTS.has(body.instrumentMode) ? body.instrumentMode : 'electone';
  const startPage = Math.max(1, Math.min(50, Number.parseInt(String(body.startPage || 1), 10) || 1));
  const maxPages = Math.max(1, Math.min(10, Number.parseInt(String(body.maxPages || 4), 10) || 4));
  let bpmOverride = null;
  if (body.bpmOverride !== undefined && body.bpmOverride !== null && body.bpmOverride !== '') {
    const b = Number.parseInt(String(body.bpmOverride), 10);
    if (Number.isFinite(b) && b >= 40 && b <= 220) bpmOverride = b;
  }

  const optionsJson = JSON.stringify({
    originalName: safeBaseName,
    keyOverride,
    timeSig,
    bpmOverride,
    startPage,
    maxPages,
    instrumentMode,
  });

  let tmpDir = null;
  try {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'keyflow-sheet-'));
    const inputFilePath = path.join(tmpDir, `${crypto.randomUUID()}${magicExt}`);
    await fs.writeFile(inputFilePath, buf, { mode: 0o600 });

    const { stdout } = await execFileAsync(PYTHON_BIN, [ACTIVE_OMR_SCRIPT, inputFilePath, optionsJson], {
      timeout: 240000,
      maxBuffer: 40 * 1024 * 1024,
      shell: false,
    });

    const parsed = JSON.parse(stdout);
    if (!parsed || !parsed.ok) {
      return sendJson(res, 422, { error: parsed?.error || 'Could not extract notes from PDF.' });
    }
    return sendJson(res, 200, parsed);
  } catch (err) {
    // Attempt to surface safe error JSON emitted by pdf_omr.py on non-zero exit
    if (err?.stdout) {
      try {
        const parsedErr = JSON.parse(String(err.stdout));
        if (parsedErr?.error) {
          return sendJson(res, 422, { error: String(parsedErr.error).slice(0, 220) });
        }
      } catch {
        // fall through to generic message
      }
    }
    console.error('PDF-to-MIDI failed:', err?.code || err?.name || 'Error');
    return sendJson(res, 500, { error: 'PDF conversion failed. Ensure the file is a clear sheet music PDF.' });
  } finally {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function serveStatic(req, res, urlPath) {
  let cleanPath = urlPath === '/' ? '/index.html' : urlPath;
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  if (cleanPath.includes('\0')) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const resolved = path.resolve(PUBLIC_DIR, '.' + cleanPath);
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(resolved);
    if (!stat.isFile()) {
      setSecurityHeaders(res, false);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fs.readFile(resolved);
    setSecurityHeaders(res, false);
    res.writeHead(200, { 'Content-Type': mime });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  } catch {
    setSecurityHeaders(res, false);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  if (!ALLOWED_METHODS.has(req.method)) {
    setSecurityHeaders(res, true);
    res.writeHead(405, { Allow: 'GET, POST, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const pathname = parsedUrl.pathname;

  if (pathname === '/api/session' && req.method === 'GET') {
    if (!isAllowedOrigin(req)) return sendJson(res, 403, { error: 'Origin not allowed' });
    const { sid, csrfToken } = getOrCreateSession(req);
    // TODO(security): Add Secure flag and __Host- cookie prefix when served over TLS/HTTPS.
    const cookieVal = `${SESSION_COOKIE_NAME}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
    return sendJson(res, 200, { csrfToken, pdfEngineReady: Boolean(PYTHON_BIN), omrEngine: USE_HOMR ? 'homr-1.0.0' : 'opencv-fallback' }, { 'Set-Cookie': cookieVal });
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { status: 'ok', version: '3.0.0', pdfEngineReady: Boolean(PYTHON_BIN), omrEngine: USE_HOMR ? 'homr-1.0.0' : 'opencv-fallback' });
  }

  if (pathname === '/api/pdf-to-midi' && req.method === 'POST') {
    return handlePdfToMidi(req, res);
  }

  if (pathname.startsWith('/api/')) {
    return sendJson(res, 404, { error: 'API endpoint not found' });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  return serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`KeyFlow Studio running at http://${HOST}:${PORT} (OMR: ${USE_HOMR ? 'homr 1.0.0 neural' : PYTHON_BIN ? 'opencv fallback' : 'unavailable'})`);
});
