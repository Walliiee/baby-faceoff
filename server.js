// Baby Face-Off: local party quiz server. Everything stays on this machine:
// photos are saved in ./data, players connect over your Wi-Fi.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { Game, resolveQuestions, announcerLines, DEFAULT_SETTINGS } from './game.js';
import { createVoice } from './voice.js';
import { LIMITS, KID_COLORS } from './public/rules.js';
import { makeT, LANGS, DEFAULT_LANG, KID_QUESTION_DEFAULTS } from './public/i18n.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const CONFIG_FILE = path.join(DATA, 'config.json');
const PORT = Number(process.env.PORT) || 3000;
const MAX_UPLOAD = 20 * 1024 * 1024;

fs.mkdirSync(UPLOADS, { recursive: true });

// What each uploaded file contains, as a fingerprint: the same photo uploaded twice is stored once,
// and copies already in the quiz are pointed out in setup instead of becoming two identical questions.
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const fingerprints = new Map(); // file name -> fingerprint
for (const f of fs.readdirSync(UPLOADS)) {
  try { fingerprints.set(f, sha(fs.readFileSync(path.join(UPLOADS, f)))); } catch { /* unreadable: ignore */ }
}
/** Ids of photos in the quiz that repeat an earlier photo's picture. */
function duplicatePhotos() {
  const seen = new Set();
  const out = [];
  for (const p of config.photos) {
    const print = fingerprints.get(p.file);
    if (!print) continue;
    if (seen.has(print)) out.push(p.id); else seen.add(print);
  }
  return out;
}

const voice = createVoice(DATA); // optional ElevenLabs announcer voice; idle until the host saves a key in setup
const voiceStatus = () => voice.status(announcerLines(config), config.settings.lang);

// ---------------- config ----------------
function defaultConfig() {
  return {
    title: 'Baby Face-Off',
    kids: [1, 2, 3].map((n, i) => ({ id: newId(), name: makeT(DEFAULT_LANG)('kid_n', { n }), color: KID_COLORS[i], nowPhoto: null })),
    photos: [],
    questions: [],
    settings: { ...DEFAULT_SETTINGS, lang: DEFAULT_LANG, kidQuestionText: '', joinHost: '' },
  };
}
const newId = () => crypto.randomBytes(5).toString('hex');
const str = (v, max = 200) => String(v ?? '').slice(0, max);
const fileRef = (v) => (typeof v === 'string' && /^[a-f0-9]{16,40}\.(jpg|png|webp|gif)$/.test(v) ? v : null);
const idRef = (v) => (typeof v === 'string' && /^[a-z0-9]{1,24}$/i.test(v) ? v : null);

function sanitizeConfig(c) {
  const d = defaultConfig();
  const lang = LANGS[c.settings?.lang] ? c.settings.lang : DEFAULT_LANG;
  const t = makeT(lang);
  const kids = Array.isArray(c.kids) ? c.kids.slice(0, LIMITS.kids).map((k, i) => ({
    id: idRef(k.id) || newId(), name: str(k.name, 30).trim() || t('kid_n', { n: i + 1 }),
    color: /^#[0-9a-f]{6}$/i.test(k.color) ? k.color : KID_COLORS[i], nowPhoto: fileRef(k.nowPhoto),
  })) : d.kids;
  // a photo shows one kid, two kids (kidId + kidId2), or a friend who is none of them
  const photos = Array.isArray(c.photos) ? c.photos.filter((p) => fileRef(p.file)).map((p) => {
    const friend = !!p.friend;
    const who = friend ? [] : [...new Set([idRef(p.kidId), idRef(p.kidId2)].filter(Boolean))];
    return {
      id: idRef(p.id) || newId(), file: fileRef(p.file), kidId: who[0] || null, kidId2: who[1] || null, friend,
      after: !!p.after && who.length === 1, // a picture of the kid as they look now: shown at the reveal, never asked about
      friendName: friend ? str(p.friendName, 30) : '', decoys: friend ? str(p.decoys, 120) : '', // name and wrong answers for "Who's that friend?"
    };
  }) : [];
  const questions = Array.isArray(c.questions) ? c.questions.slice(0, 200).map((q) => ({
    id: idRef(q.id) || newId(),
    type: ['kid', 'pick', 'odd', 'same', 'custom'].includes(q.type) ? q.type : 'custom',
    photoId: idRef(q.photoId), kidId: idRef(q.kidId),
    photoIds: Array.isArray(q.photoIds) ? q.photoIds.map(idRef).filter(Boolean).slice(0, 4) : undefined,
    text: q.text != null ? str(q.text, 160) : undefined,
    options: Array.isArray(q.options) ? q.options.slice(0, 4).map((o) => str(o, 60)) : undefined,
    correct: Number.isInteger(q.correct) ? q.correct : undefined,
    image: fileRef(q.image), revealImage: fileRef(q.revealImage),
    double: !!q.double,
    blur: !!q.blur,
    timeLimit: q.timeLimit ? Math.min(120, Math.max(5, Number(q.timeLimit) || 20)) : undefined,
  })) : [];
  const s = c.settings || {};
  // an empty question text means "the standard one, in the game's language"
  const kidQuestionText = str(s.kidQuestionText, 80).trim();
  const settings = {
    lang,
    timeLimit: Math.min(120, Math.max(5, Number(s.timeLimit) || 20)),
    introMs: DEFAULT_SETTINGS.introMs,
    jokers: s.jokers !== false,
    streaks: s.streaks !== false,
    photosOnPhones: s.photosOnPhones !== false,
    scoreboardEvery: Math.min(50, Math.max(1, Math.round(Number(s.scoreboardEvery)) || DEFAULT_SETTINGS.scoreboardEvery)),
    kidQuestionText: KID_QUESTION_DEFAULTS.includes(kidQuestionText) ? '' : kidQuestionText,
    joinHost: str(s.joinHost, 100),
  };
  return { title: str(c.title, 60).trim() || d.title, kids, photos, questions, settings };
}

function loadConfig() {
  try {
    return sanitizeConfig(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
  } catch {
    return defaultConfig();
  }
}
let config = loadConfig();
// Every save gets a new revision. A setup tab that still holds an older one is out of date
// and may not overwrite the newer quiz (two tabs open, or a tab left over from before a restart).
const BOOT = crypto.randomBytes(4).toString('hex');
let saves = 0;
const revision = () => `${BOOT}-${saves}`;
const configWithRev = () => ({ ...config, rev: revision() });
async function saveConfig(next) {
  const langBefore = config.settings.lang;
  config = sanitizeConfig(next);
  saves++;
  if (config.settings.lang !== langBefore) queueBroadcast(); // open screens and phones switch language
  const tmp = CONFIG_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(config, null, 2));
  await fsp.rename(tmp, CONFIG_FILE);
  return config;
}

// ---------------- network ----------------
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const priv = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      const vpn = /^(utun|tun|tap|wg|tailscale|zt)/i.test(name) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address);
      out.push({ address: a.address, iface: name, score: (priv ? 2 : 0) + (vpn ? -3 : 0) + (/^en\d/.test(name) ? 1 : 0) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
function joinUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '') + '/';
  const host = config.settings.joinHost || lanAddresses()[0]?.address || 'localhost';
  return `http://${host}:${PORT}/`;
}
function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

// ---------------- game + sockets ----------------
const hosts = new Set();
const playerSockets = new Map(); // ws -> playerId
let broadcastQueued = false;

const game = new Game({ onChange: queueBroadcast, lang: () => config.settings.lang });
const t = (key, vars) => makeT(config.settings.lang)(key, vars);

function queueBroadcast() {
  if (broadcastQueued) return;
  broadcastQueued = true;
  setImmediate(() => {
    broadcastQueued = false;
    const serverNow = Date.now();
    const lang = config.settings.lang;
    const hv = JSON.stringify({ type: 'state', serverNow, lang, state: game.hostView() });
    for (const ws of hosts) send(ws, hv);
    for (const [ws, pid] of playerSockets) {
      const v = game.playerView(pid);
      if (v) send(ws, JSON.stringify({ type: 'state', serverNow, lang, state: v }));
    }
    // phones still on the join form have no player yet: tell them the language too
    for (const ws of wss.clients) if (ws.role === 'player' && !playerSockets.has(ws)) send(ws, { type: 'lang', lang });
  });
}
function send(ws, data) {
  if (ws.readyState === 1) ws.send(typeof data === 'string' ? data : JSON.stringify(data));
}

function handleHost(ws, msg) {
  const reply = (r) => r?.error && send(ws, { type: 'error', message: r.error });
  switch (msg.type) {
    case 'start': {
      const { questions, warnings } = resolveQuestions(config);
      const kidNames = Object.fromEntries(config.kids.map((k) => [k.id, k.name]));
      const r = game.start(questions, config.settings, kidNames);
      if (r.error) return reply(r);
      if (warnings.length) send(ws, { type: 'notice', message: t('notice_skipped', { n: warnings.length, list: warnings.join(' ') }) });
      return;
    }
    case 'next': return game.next();
    case 'finish': return game.inGame && game.finish();
    case 'lobby': return game.backToLobby();
    case 'kick': {
      const pid = msg.id;
      for (const [sock, id] of playerSockets) if (id === pid) { send(sock, { type: 'kicked' }); playerSockets.delete(sock); }
      return game.kick(pid);
    }
    default:
  }
}

function handlePlayer(ws, msg) {
  const pid = playerSockets.get(ws);
  switch (msg.type) {
    case 'join': {
      if (pid && game.players.has(pid)) return;
      const r = game.join(msg.name, msg.avatar);
      if (r.error) return send(ws, { type: 'joinError', message: r.error });
      playerSockets.set(ws, r.player.id);
      send(ws, { type: 'joined', token: r.player.token, id: r.player.id });
      return queueBroadcast();
    }
    case 'answer': {
      const r = game.answer(pid, msg.choice);
      if (r.error) send(ws, { type: 'error', message: r.error });
      return;
    }
    case 'joker': {
      const r = game.joker(pid, msg.kind);
      if (r.error) send(ws, { type: 'error', message: r.error });
      return;
    }
    default:
  }
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
wss.on('connection', (ws, req, role) => {
  ws.role = role;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  if (role === 'host') {
    hosts.add(ws);
    send(ws, { type: 'state', serverNow: Date.now(), lang: config.settings.lang, state: game.hostView() });
  }
  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (role === 'host') return handleHost(ws, msg);
    if (msg.type === 'hello') {
      const p = msg.token && game.byToken(String(msg.token));
      if (!p) return send(ws, { type: 'needJoin', phase: game.phase, lang: config.settings.lang });
      for (const [sock, id] of playerSockets) if (id === p.id && sock !== ws) { playerSockets.delete(sock); sock.close(); }
      playerSockets.set(ws, p.id);
      game.setConnected(p.id, true);
      send(ws, { type: 'joined', token: p.token, id: p.id });
      return queueBroadcast();
    }
    handlePlayer(ws, msg);
  });
  ws.on('close', () => {
    hosts.delete(ws);
    const pid = playerSockets.get(ws);
    if (pid) {
      playerSockets.delete(ws);
      if (![...playerSockets.values()].includes(pid)) game.setConnected(pid, false);
    }
  });
});
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 10000).unref();

// ---------------- http ----------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.json': 'application/json', '.mp3': 'audio/mpeg' };
const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
async function serveFile(res, file, cache) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': cache ? 'public, max-age=86400' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
}
function safeJoin(base, rel) {
  const p = path.normalize(path.join(base, rel));
  return p.startsWith(base + path.sep) ? p : null;
}
function hostOnly(req, res) {
  if (isLocal(req)) return true;
  res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<meta name="viewport" content="width=device-width"><p style="font:18px system-ui;padding:24px">${t('host_only')} <a href="/">${t('host_only_link')}</a>.</p>`);
  return false;
}
/** The three pages start in the game's language: it is written into <html lang>, which the page scripts read. */
async function servePage(res, name) {
  const html = (await fsp.readFile(path.join(PUBLIC, name), 'utf8')).replace('<html lang="en">', `<html lang="${config.settings.lang}">`);
  res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' });
  res.end(html);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (p === '/' || p === '/play') return await servePage(res, 'player.html');
    if (p === '/host' || p === '/setup') return hostOnly(req, res) && await servePage(res, 'setup.html');
    if (p === '/screen') return hostOnly(req, res) && await servePage(res, 'screen.html');
    if (p.startsWith('/uploads/')) {
      const f = safeJoin(UPLOADS, decodeURIComponent(p.slice(9)));
      return f ? serveFile(res, f, true) : json(res, 404, { error: 'Not found' });
    }
    if (p.startsWith('/voice/')) {
      const f = /^\/voice\/[a-f0-9]{24}\.mp3$/.test(p) ? path.join(voice.dir, p.slice(7)) : null;
      return f ? serveFile(res, f, true) : json(res, 404, { error: 'Not found' });
    }
    if (p.startsWith('/api/')) {
      if (!hostOnly(req, res)) return;
      // ---- announcer voice (ElevenLabs). The key goes in, but never comes back out.
      if (p === '/api/voice' && req.method === 'GET') return json(res, 200, voiceStatus());
      if (p === '/api/voice' && req.method === 'PUT') {
        const body = JSON.parse((await readBody(req, 4096)).toString('utf8'));
        await voice.configure(body);
        return json(res, 200, voiceStatus());
      }
      if (p === '/api/voice/voices' && req.method === 'GET') return json(res, 200, { voices: await voice.voices() });
      if (p === '/api/voice/generate' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 4096)).toString('utf8') || '{}');
        const lines = body.sample ? [makeT(config.settings.lang)('q_kid')] : announcerLines(config);
        const result = await voice.generate(lines, config.settings.lang, body.sample ? 1 : Math.min(8, Math.max(1, Number(body.limit) || 4)));
        const sample = body.sample ? voice.status(lines, config.settings.lang).files[lines[0]]?.[0] || null : undefined;
        return json(res, 200, { ...voiceStatus(), ...result, sample });
      }
      if (p === '/api/config' && req.method === 'GET') return json(res, 200, configWithRev());
      if (p === '/api/config' && req.method === 'PUT') {
        const body = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8'));
        if (body.rev != null && body.rev !== revision()) return json(res, 409, { error: 'This page is out of date.' });
        await saveConfig(body);
        return json(res, 200, configWithRev());
      }
      if (p === '/api/upload' && req.method === 'POST') {
        const ext = IMAGE_EXT[(req.headers['content-type'] || '').split(';')[0].trim()];
        if (!ext) return json(res, 415, { error: t('e_image_type') });
        const buf = await readBody(req, MAX_UPLOAD);
        if (!buf.length) return json(res, 400, { error: t('e_empty_file') });
        const print = sha(buf);
        const same = [...fingerprints].find(([, v]) => v === print);
        if (same) return json(res, 200, { file: same[0], duplicate: true });
        const file = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
        await fsp.writeFile(path.join(UPLOADS, file), buf);
        fingerprints.set(file, print);
        return json(res, 200, { file });
      }
      if (p === '/api/check' && req.method === 'GET') {
        const { questions, warnings, bad } = resolveQuestions(config);
        return json(res, 200, { playable: questions.length, warnings, bad, duplicates: duplicatePhotos() });
      }
      if (p === '/api/join-info' && req.method === 'GET') {
        const u = joinUrl();
        const qr = await QRCode.toString(u, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1d1a2b', light: '#ffffff' } });
        return json(res, 200, { url: u, qr, addresses: lanAddresses().map((a) => ({ address: a.address, iface: a.iface })), title: config.title, lang: config.settings.lang });
      }
      return json(res, 404, { error: 'Unknown endpoint' });
    }
    const f = safeJoin(PUBLIC, p);
    if (f) return serveFile(res, f);
    json(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'Server error' });
    if (!e.status) console.error(e);
  }
});

server.on('upgrade', (req, socket, head) => {
  const { pathname } = new URL(req.url, 'http://x');
  const role = pathname === '/ws/host' ? 'host' : pathname === '/ws' ? 'player' : null;
  if (!role || (role === 'host' && !isLocal(req))) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, role));
});

server.listen(PORT, '0.0.0.0', () => {
  const u = joinUrl();
  console.log(`\n  🎂 Baby Face-Off is running\n`);
  console.log(`  Set up the game:   http://localhost:${PORT}/host`);
  console.log(`  Big screen:        http://localhost:${PORT}/screen`);
  console.log(`  Guests join at:    ${u}  (QR code on the big screen)\n`);
  console.log(`  Photos and questions are saved in ${DATA}\n`);
});

export { server, game };
