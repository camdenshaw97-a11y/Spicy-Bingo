'use strict';
/*
 * Spicy Bingo — the server.
 * A bingo night for two (or more) consenting adults. The caller draws squares instead of numbers:
 * confessions ("Made out with a cougar") and things to do together ("Neck kisses"). If a called
 * square is on your card you daub it by owning up ("I have made out with a cougar") or by doing
 * the thing with your partner. Line up the pattern and you win the round and pick a prize.
 *
 * Built like the other Game Night games: one Node process holds every room in memory, a shared
 * screen (optional) and phones join with a 4-letter code or QR, reconnect, and survive a restart
 * because the screen that started the room holds a sealed copy of it.
 *
 * The whole game sits behind a PIN. The PIN is never in the code: it comes from the SPICY_PIN
 * setting on Render. Until that is set, nothing opens.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const Spicy = require('./spicy');
const Deck = require('./deck');

const PORT = process.env.PORT || 3000;
const PUB = __dirname;
const PIN = String(process.env.SPICY_PIN || '').trim();
// Pages that need the PIN, and files anyone may load (the lock page needs its look).
const LOCKED_FILES = new Set(['index.html', 'tv.html', 'common.js', 'spicy.js']);
const OPEN_FILES = new Set(['lock.html', 'style.css', 'playfair-900i.woff2', 'nunito-400.woff2', 'nunito-700.woff2', 'nunito-900.woff2', 'icon.svg']);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.json': 'application/json'
};
// Where the Game Night hub lives: it may ask this server to check the PIN.
const HUB_ORIGINS = new Set(['https://friendgamenight.onrender.com'].concat(String(process.env.HUB_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean)));

const BUILD = (() => {
  const h = crypto.createHash('sha1');
  for (const f of ['index.html', 'tv.html', 'lock.html', 'common.js', 'spicy.js', 'style.css']) {
    try { h.update(fs.readFileSync(path.join(PUB, f))); } catch (e) { /* missing file */ }
  }
  return h.digest('hex').slice(0, 12);
})();

/* ---------------------------------------------------------------- rules */

const MAX_PLAYERS = 8;
const MIN_PLAYERS = 2;
const MAX_ROUNDS = 5;
const POOL_SIZE = 48;                       // squares in play each round; a card holds 24, so about half the calls are on yours
const MIN_POOL = 32;
const NEXT_CHOICES = ['tap', 'auto'];
const SPEED = Number(process.env.SPEED_UP) || 1;
const INTRO_MS = 6500;
const EMPTY_MS = 5000;                      // a square nobody has: shown with a countdown, then the next one
const AUTO_NEXT_MS = 9000;
const ROUND_MS = 12000;
const ROOM_IDLE_MS = 6 * 60 * 60 * 1000;

const BOOT = Date.now();
const RESTORE_WINDOW_MS = Number(process.env.RESTORE_WINDOW_MS) || 10 * 60 * 1000;
const RESTORE_GRACE_MS = 4000;
const SEAT_HOLD_MS = Number(process.env.SEAT_HOLD_MS) || 30000;
const BACKUP_V = 1;
const BACKUP_DELAY_MS = 200;
const BACKUP_MAX = 380 * 1024;

const SEED = (() => {
  let seed = process.env.BACKUP_KEY || process.env.RENDER_SERVICE_ID;
  if (!seed) {
    const file = path.join(__dirname, '.backup-key');
    try { seed = fs.readFileSync(file, 'utf8').trim(); } catch (e) { /* first run */ }
    if (!seed) {
      seed = crypto.randomBytes(32).toString('hex');
      try { fs.writeFileSync(file, seed + '\n', { mode: 0o600 }); } catch (e) { /* read-only disk */ }
    }
  }
  return seed;
})();
const BACKUP_KEY = crypto.createHash('sha256').update('spicy-bingo room backup|' + SEED).digest();
const SIGN_KEY = crypto.createHash('sha256').update('spicy-bingo pass|' + SEED).digest();

const DEFAULT_SETTINGS = { heat: 4, rounds: ['line', 'corners', 'x'], next: 'tap', voice: false, chime: true };
const SWAPS = 2;                            // squares each player may swap out per night
const MAX_CUSTOM = 40;
const LOBBY_HOLD_MS = 90 * 1000;            // a phone that drops in the lobby keeps its seat this long
const rooms = new Map();

/* ------------------------------------------------------------- the PIN */

const sign = s => crypto.createHmac('sha256', SIGN_KEY).update(s).digest('base64url').slice(0, 32);
function same(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// The pass cookie depends on the PIN, so changing the PIN on Render locks every old pass out.
const passValue = () => sign('pass|' + PIN);
const PASS_DAYS = 30;
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
// What a visitor may do: 'full' (gave the PIN), a room code (scanned that room's QR), or nothing.
function accessOf(req) {
  if (!PIN) return null;
  const c = cookies(req);
  if (c.sb_pass && same(c.sb_pass, passValue())) return { full: true };
  if (c.sb_room) {
    const [code, exp, sig] = c.sb_room.split('.');
    if (code && Number(exp) > Date.now() && sig && same(sig, sign('room|' + code + '|' + exp + '|' + PIN))) return { full: false, room: code };
  }
  return null;
}
const secure = req => String(req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https';
function passCookie(req) { return 'sb_pass=' + passValue() + '; Path=/; Max-Age=' + PASS_DAYS * 86400 + '; HttpOnly; SameSite=Lax' + (secure(req) ? '; Secure' : ''); }
function roomCookie(req, code) {
  const exp = Date.now() + 12 * 3600 * 1000;
  return 'sb_room=' + code + '.' + exp + '.' + sign('room|' + code + '|' + exp + '|' + PIN) + '; Path=/; Max-Age=' + 12 * 3600 + '; HttpOnly; SameSite=Lax' + (secure(req) ? '; Secure' : '');
}
// A ticket lets the hub (another website) hand a visitor over after checking their PIN.
function makeTicket() { const exp = Date.now() + 2 * 60 * 1000; return exp + '.' + sign('ticket|' + exp + '|' + PIN); }
function ticketOK(t) { const [exp, sig] = String(t || '').split('.'); return !!(PIN && Number(exp) > Date.now() && sig && same(sig, sign('ticket|' + exp + '|' + PIN))); }

// Wrong PINs: a handful per address, then a cool-off.
const tries = new Map();
const TRY_LIMIT = 8, TRY_WINDOW_MS = 10 * 60 * 1000;
function ipOf(req) { return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(); }
function tooMany(ip) { const t = tries.get(ip); return !!(t && t.n >= TRY_LIMIT && Date.now() - t.at < TRY_WINDOW_MS); }
function missed(ip) { const t = tries.get(ip); if (!t || Date.now() - t.at > TRY_WINDOW_MS) tries.set(ip, { n: 1, at: Date.now() }); else t.n++; }

function corsHeaders(req) {
  const o = req.headers.origin;
  if (o && (HUB_ORIGINS.has(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))) return { 'access-control-allow-origin': o, vary: 'Origin', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type' };
  return {};
}
function unlock(req, res) {
  let body = '';
  req.on('data', d => { body += d; if (body.length > 2000) req.destroy(); });
  req.on('end', () => {
    const head = Object.assign({ 'content-type': 'application/json', 'cache-control': 'no-store' }, corsHeaders(req));
    const ip = ipOf(req);
    let pin = '';
    try { pin = String(JSON.parse(body).pin || ''); } catch (e) { pin = ''; }
    pin = pin.trim().slice(0, 40);
    if (!PIN) { res.writeHead(503, head); return res.end(JSON.stringify({ ok: false, why: 'unset' })); }
    if (tooMany(ip)) { res.writeHead(429, head); return res.end(JSON.stringify({ ok: false, why: 'wait' })); }
    if (!pin || !same(crypto.createHash('sha256').update(pin).digest('hex'), crypto.createHash('sha256').update(PIN).digest('hex'))) {
      missed(ip);
      res.writeHead(403, head); return res.end(JSON.stringify({ ok: false, why: 'wrong' }));
    }
    tries.delete(ip);
    head['set-cookie'] = passCookie(req);
    res.writeHead(200, head);
    res.end(JSON.stringify({ ok: true, ticket: makeTicket() }));
  });
}

/* ------------------------------------------------------------------ http */

function sendFile(res, rel, access) {
  const file = path.join(PUB, rel);
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    const ext = path.extname(file);
    if (ext === '.html') data = Buffer.from(String(data).replace('<html lang="en">', '<html lang="en" data-build="' + BUILD + '" data-access="' + (access ? (access.full ? 'full' : 'room:' + access.room) : 'none') + '" data-pin="' + (PIN ? 'set' : 'unset') + '">'));
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.woff2' ? 'public, max-age=604800' : 'no-cache', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' });
    res.end(data);
  });
}
const server = http.createServer((req, res) => {
  let u, p;
  try { u = new URL(req.url, 'http://localhost'); p = decodeURIComponent(u.pathname); } catch (e) { res.writeHead(400); return res.end(); }
  if (p === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (p === '/version') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end(BUILD); }
  if (p === '/uptime') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); return res.end('started ' + new Date(BOOT).toISOString() + ' · up ' + Math.round((Date.now() - BOOT) / 1000) + 's'); }
  if (p === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('User-agent: *\nDisallow: /\n'); }
  if (p === '/qr.svg') {
    const text = (u.searchParams.get('u') || '').slice(0, 300);
    return QRCode.toString(text || ' ', { type: 'svg', margin: 1, errorCorrectionLevel: 'L' }, (err, svg) => {
      if (err) { res.writeHead(500); return res.end(); }
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' });
      res.end(svg);
    });
  }
  if (p === '/unlock') {
    if (req.method === 'OPTIONS') { res.writeHead(204, corsHeaders(req)); return res.end(); }
    if (req.method === 'POST') return unlock(req, res);
    res.writeHead(405); return res.end();
  }
  if (p === '/lock') { res.writeHead(302, { location: '/', 'set-cookie': ['sb_pass=; Path=/; Max-Age=0', 'sb_room=; Path=/; Max-Age=0'] }); return res.end(); }

  // A ticket from the hub, or a room's QR code: hand out the cookie, then tidy the address.
  const ticket = u.searchParams.get('ticket');
  if (ticket && (p === '/' || p === '/tv')) {
    u.searchParams.delete('ticket');
    const to = p + (u.searchParams.toString() ? '?' + u.searchParams : '');
    if (ticketOK(ticket)) { res.writeHead(302, { location: to, 'set-cookie': passCookie(req), 'cache-control': 'no-store' }); return res.end(); }
    res.writeHead(302, { location: to }); return res.end();
  }
  const k = u.searchParams.get('k'), qcode = String(u.searchParams.get('code') || '').toUpperCase();
  if (k && p === '/') {
    const room = rooms.get(qcode);
    u.searchParams.delete('k');
    const to = '/?' + u.searchParams;
    if (room && PIN && same(k, room.joinKey)) { res.writeHead(302, { location: to, 'set-cookie': roomCookie(req, room.code), 'cache-control': 'no-store' }); return res.end(); }
    res.writeHead(302, { location: to }); return res.end();
  }

  if (p === '/') p = '/index.html';
  if (p === '/tv') p = '/tv.html';
  const rel = p.replace(/^\/+/, '');
  if (OPEN_FILES.has(rel)) return sendFile(res, rel, null);
  if (!LOCKED_FILES.has(rel)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
  const access = accessOf(req);
  const ok = access && (access.full || rel !== 'tv.html');
  if (!ok) {
    if (rel.endsWith('.html')) return sendFile(res, 'lock.html', null);
    res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('Locked');
  }
  sendFile(res, rel, access);
});

/* --------------------------------------------------------------- helpers */

const rid = (n = 12) => crypto.randomBytes(n).toString('base64url');
const pick = a => a[crypto.randomInt(a.length)];
const rand = () => crypto.randomInt(1 << 30) / (1 << 30);
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function makeCode() {
  const letters = 'BCDFGHJKLMNPQRSTVWXZ';
  for (;;) { let c = ''; for (let i = 0; i < 4; i++) c += letters[crypto.randomInt(letters.length)]; if (!rooms.has(c)) return c; }
}
function clean(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max); }
function send(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function cleanSettings(s) {
  const out = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!s || typeof s !== 'object') return out;
  if ([1, 2, 3, 4].includes(s.heat)) out.heat = s.heat;
  if (Array.isArray(s.rounds)) { const r = s.rounds.filter(id => Spicy.patternById(id)).slice(0, MAX_ROUNDS); if (r.length) out.rounds = r; }
  if (NEXT_CHOICES.includes(s.next)) out.next = s.next;
  if (typeof s.voice === 'boolean') out.voice = s.voice;
  if (typeof s.chime === 'boolean') out.chime = s.chime;
  return out;
}

/* ----------------------------------------------------------------- rooms */

function newRoom() {
  const room = {
    code: makeCode(), adminToken: rid(), joinKey: rid(9), touched: Date.now(), displays: new Set(), players: new Map(),
    order: [], pairs: {}, custom: [], settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), game: null, fx: [], fxSeq: 0, timer: null
  };
  rooms.set(room.code, room);
  return room;
}
function fx(room, type, data) {
  room.fx.push(Object.assign({ seq: ++room.fxSeq, type }, data || {}));
  if (room.fx.length > 20) room.fx.shift();
}
const pname = (room, id) => { const p = room.players.get(id); return p ? p.name : '?'; };
const seats = room => room.order.filter(id => room.players.has(id));
// The captain runs the night from a phone when there is no shared screen: the first phone in.
const captainId = room => {
  const ids = seats(room).filter(id => !room.players.get(id).local && !(room.game && room.game.players[id] && room.game.players[id].left));
  return ids.find(id => room.players.get(id).connected) || ids[0] || null;
};
function freeColor(room) {
  const used = new Set([...room.players.values()].filter(p => room.order.includes(p.id)).map(p => p.color));
  for (let k = 0; k < Spicy.PALETTE.length; k++) if (!used.has(k)) return k;
  return crypto.randomInt(Spicy.PALETTE.length);
}
const faceTaken = (room, f, except) => [...room.players.values()].some(x => x !== except && room.order.includes(x.id) && x.face === f);
function freeFace(room) { return Spicy.FACES.find(f => !faceTaken(room, f, null)) || pick(Spicy.FACES); }

/* -------------------------------------------------------------- partners */

// Partners are picked in the lobby: tap someone to pair up. Two players are partners already.
// Anyone left unpicked is paired at random when the night starts; an odd one out makes a three.
function unpair(room, a) { const b = room.pairs[a]; if (b && room.pairs[b] === a) delete room.pairs[b]; delete room.pairs[a]; }
function pairUp(room, a, b) { unpair(room, a); unpair(room, b); if (a !== b) { room.pairs[a] = b; room.pairs[b] = a; } }
function lobbyPairs(room) {
  const ids = seats(room), out = {};
  if (ids.length === 2) { out[ids[0]] = ids[1]; out[ids[1]] = ids[0]; return out; }
  for (const id of ids) { const m = room.pairs[id]; if (m && ids.includes(m) && room.pairs[m] === id) out[id] = m; }
  return out;
}
function shufflePairs(room) {
  room.pairs = {};
  const ids = shuffle(seats(room));
  for (let i = 0; i + 1 < ids.length; i += 2) pairUp(room, ids[i], ids[i + 1]);
}
function makeGroups(room, ids) {
  const fixed = lobbyPairs(room), groups = [], seen = new Set();
  for (const id of ids) if (fixed[id] && ids.includes(fixed[id]) && !seen.has(id)) { groups.push([id, fixed[id]]); seen.add(id); seen.add(fixed[id]); }
  const rest = shuffle(ids.filter(id => !seen.has(id)));
  for (let i = 0; i + 1 < rest.length; i += 2) groups.push([rest[i], rest[i + 1]]);
  if (rest.length % 2) { const odd = rest[rest.length - 1]; if (groups.length) pick(groups).push(odd); else groups.push([odd]); }
  // Keep the pairs for the next game in this room.
  room.pairs = {};
  for (const gr of groups) if (gr.length === 2) pairUp(room, gr[0], gr[1]);
  return groups;
}

/* ---------------------------------------------------- surviving a restart */

function packRoom(room) {
  const data = {
    v: BACKUP_V, at: Date.now(), code: room.code, adminToken: room.adminToken, joinKey: room.joinKey,
    players: [...room.players.values()].map(p => ({ id: p.id, token: p.token, name: p.name, color: p.color, face: p.face, local: !!p.local, limits: p.limits || [] })),
    custom: room.custom || [],
    order: room.order, pairs: room.pairs, settings: room.settings, game: room.game, fxSeq: room.fxSeq
  };
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', BACKUP_KEY, iv);
  const body = Buffer.concat([c.update(zlib.deflateRawSync(JSON.stringify(data))), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function unpackRoom(blob) {
  const raw = Buffer.from(String(blob), 'base64');
  if (raw.length < 30) throw new Error('too short');
  const d = crypto.createDecipheriv('aes-256-gcm', BACKUP_KEY, raw.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(raw.subarray(12, 28));
  const body = Buffer.concat([d.update(raw.subarray(28)), d.final()]);
  return JSON.parse(zlib.inflateRawSync(body, { maxOutputLength: 16 * 1024 * 1024 }));
}
function backupTargets(room) {
  const to = [...room.displays].filter(ws => ws.admin && ws.readyState === 1);
  for (const p of room.players.values()) if (p.ws && p.ws.admin && p.ws.readyState === 1) to.push(p.ws);
  return to;
}
function sendBackup(room) {
  if (rooms.get(room.code) !== room) return;
  const to = backupTargets(room);
  if (!to.length) return;
  let blob;
  try { blob = packRoom(room); } catch (e) { return console.error('backup error', e); }
  if (blob.length > BACKUP_MAX) return;
  const msg = JSON.stringify({ t: 'backup', code: room.code, blob });
  for (const ws of to) ws.send(msg);
}
function queueBackup(room) {
  if (room.backupTimer) return;
  room.backupTimer = setTimeout(() => { room.backupTimer = null; sendBackup(room); }, BACKUP_DELAY_MS);
}
function restoreRoom(blob, code, token, idle) {
  let d;
  try { d = unpackRoom(blob); } catch (e) { return null; }
  if (!d || d.v !== BACKUP_V || d.code !== code || !token || !same(d.adminToken, token)) return null;
  if (!(Date.now() - d.at < ROOM_IDLE_MS) || rooms.has(code)) return null;
  const room = {
    code, adminToken: d.adminToken, joinKey: d.joinKey, touched: Date.now(), displays: new Set(), players: new Map(), order: d.order || [], pairs: d.pairs || {}, custom: (d.custom || []).map(addCustomId),
    settings: cleanSettings(d.settings), game: d.game && d.game.heats ? d.game : null, fx: [], fxSeq: (d.fxSeq || 0) + 50, timer: null
  };
  const hold = Date.now() + SEAT_HOLD_MS;
  for (const p of d.players) room.players.set(p.id, { id: p.id, token: p.token, name: p.name, color: p.color, face: p.face, local: !!p.local, limits: p.limits || [], connected: !!p.local, ws: null, hold: p.local ? 0 : hold });
  const g = room.game;
  if (g && g.clock) {
    const used = Math.max(0, Math.min(Number(idle) || 0, 10 * 60 * 1000));
    g.clock.at = Date.now() + Math.max(0, g.clock.at - d.at - used) + RESTORE_GRACE_MS;
  }
  try { publicState(room); } catch (e) { console.error('restore error', e); return null; }
  rooms.set(code, room);
  armTimer(room);
  fx(room, 'restored');
  console.log('restored room ' + code);
  return room;
}

/* ------------------------------------------------------------ the clock */

function clearTimer(room) { if (room.timer) { clearTimeout(room.timer); room.timer = null; } }
function setClock(room, what, ms, show) {
  ms = Math.round(ms / SPEED);
  room.game.clock = { what, at: Date.now() + ms, len: ms, show: !!show };
  if (room.game.paused) room.game.clock.rest = ms;
  armTimer(room);
}
function stopClock(room) { if (room.game) room.game.clock = null; clearTimer(room); }
function armTimer(room) {
  clearTimer(room);
  const g = room.game;
  if (!g || !g.clock) return;
  const c = g.clock;
  if (g.paused) return;
  room.timer = setTimeout(() => {
    room.timer = null;
    if (room.game !== g || g.clock !== c) return;
    g.clock = null;
    try { onClock(room, c.what); } catch (e) { console.error('clock error', e); }
    pushAll(room);
  }, Math.max(0, c.at - Date.now()));
}
function onClock(room, what) {
  if (what === 'intro') callNext(room);
  else if (what === 'next') callNext(room);
  else if (what === 'round') nextRound(room);
}

/* ------------------------------------------------------------ the game */

const P = (g, id) => g.players[id];
const inGame = g => g.order.filter(id => g.players[id] && !g.players[id].left);
const patternOf = g => Spicy.patternById(g.pattern);
// Squares and dares written by the players for the night live beside the deck, under their own ids.
const customById = new Map();
let customSeq = 100000 + crypto.randomInt(1e6);
function addCustomId(c) { customById.set(c.id, c); return c; }
const sqOf = id => Deck.byId.get(id) || customById.get(id);

/* --------------------------------------------------------------- limits */

const TOPIC_IDS = new Set(Deck.TOPICS.map(t => t.id));
const limitsOf = (room, id) => { const p = room.players.get(id); return p && p.limits ? p.limits : []; };
// May this go on this player's card / be asked of them? Confessions answer to their own limits;
// things to do answer to their partner's too.
function okFor(room, g, id, q) {
  if (!q || !q.tags || !q.tags.length) return true;
  const mine = limitsOf(room, id);
  if (q.tags.some(t => mine.includes(t))) return false;
  if (q.kind === 'c') return true;
  const mates = g ? (((g.groups || []).find(gr => gr.includes(id))) || []).filter(x => x !== id) : [];
  return !mates.some(m => q.tags.some(t => limitsOf(room, m).includes(t)));
}

function newPlayer() {
  return { card: [], marks: [], cooled: [], left: false, wins: 0, swaps: SWAPS, stats: { have: 0, dares: 0, acts: 0, passes: 0, prizes: 0, swaps: 0 } };
}
// A fresh square for this player that isn't in play yet: from the round's heat down. It joins the
// round's pool and the bag of calls.
function extraSquare(room, g, id, avoid) {
  const h = Math.min(g.band.hi, g.cap), used = new Set(g.usedSq), inPool = new Set(g.pool);
  for (let k = h; k >= 1; k--) {
    const q = shuffle(Deck.squares.filter(x => x.heat === k && !used.has(x.id) && !inPool.has(x.id) && !(avoid || []).includes(x.id) && okFor(room, g, id, x)))[0];
    if (q) {
      g.pool.push(q.id); g.usedSq.push(q.id);
      g.bag.splice(crypto.randomInt(g.bag.length + 1), 0, q.id);
      return q.id;
    }
  }
  return null;
}
function dealCard(room, g, id) {
  const me = P(g, id);
  let ids = shuffle(g.pool.filter(sid => okFor(room, g, id, sqOf(sid)))).slice(0, 24);
  while (ids.length < 24) { const x = extraSquare(room, g, id, ids); if (!x) break; ids.push(x); }
  if (ids.length < 24) ids = ids.concat(shuffle(g.pool.filter(sid => !ids.includes(sid))).slice(0, 24 - ids.length));
  me.card = ids.slice(0, 12).concat([0], ids.slice(12));
  me.marks = me.card.map((sid, s) => s === Spicy.FREE);
  me.cooled = me.card.map(() => false);
  // A late arrival gets nothing for squares already gone by, except ones cooled off.
  coolCard(g, me);
}
function coolCard(g, me) {
  me.card.forEach((sid, s) => { if (sid && sqOf(sid).heat > g.cap && !me.marks[s]) { me.marks[s] = true; me.cooled[s] = true; } });
}
// Up to n squares, half confessions and half actions.
function balanced(list, n) {
  const c = list.filter(q => q.kind === 'c'), a = list.filter(q => q.kind === 'a'), out = [];
  while (out.length < n && (c.length || a.length)) out.push((out.length % 2 ? (a.length ? a : c) : (c.length ? c : a)).shift());
  return out;
}
// The squares for this round: all at the round's heat, none used earlier tonight. A heat that comes
// up twice shares its squares between its two rounds, topped up from the heat below.
function buildPool(room, g) {
  const h = Math.min(g.heats[g.ri], g.cap);
  const used = new Set(g.usedSq);
  const fresh = k => shuffle(Deck.squares.filter(q => q.heat === k && !used.has(q.id)));
  const later = g.heats.slice(g.ri + 1).filter(x => Math.min(x, g.cap) === h).length;
  const own = fresh(h);
  let pool = balanced(own, Math.min(POOL_SIZE, Math.floor(own.length / (later + 1))));
  for (let k = h - 1; k >= 1 && pool.length < POOL_SIZE; k--) {
    if (k < h - 1 && pool.length >= MIN_POOL) break;
    pool = pool.concat(balanced(fresh(k), POOL_SIZE - pool.length));
  }
  if (pool.length < MIN_POOL) {
    // Only after a lot of cooling down: nothing fresh is left, so squares from earlier rounds come back.
    const have = new Set(pool.map(q => q.id));
    const back = shuffle(Deck.squares.filter(q => q.heat <= h && !have.has(q.id))).sort((x, y) => y.heat - x.heat);
    pool = pool.concat(balanced(back, MIN_POOL - pool.length));
  }
  // The players' own squares come out from the first round hot enough for them.
  const last = g.ri === g.heats.length - 1;
  const mine = shuffle((room.custom || []).filter(c => c.kind !== 'd' && !used.has(c.id) && (c.heat <= h || last))).slice(0, 16);
  pool = mine.concat(pool.slice(0, Math.max(MIN_POOL, pool.length - mine.length)));
  g.pool = pool.map(q => q.id);
  for (const id of g.pool) if (!used.has(id)) g.usedSq.push(id);
  g.band = { lo: Math.min(h, ...pool.map(q => q.heat)), hi: h };
  // The calls warm up through the round: milder squares tend to come out first.
  const order = pool.map(q => ({ id: q.id, w: q.heat + rand() * 1.4 })).sort((a, b) => a.w - b.w);
  g.bag = order.map(o => o.id);
}

function startGame(room) {
  const ids = seats(room);
  if (ids.length < MIN_PLAYERS || ids.length > MAX_PLAYERS) return;
  const s = room.settings;
  const players = {};
  for (const id of ids) players[id] = newPlayer();
  const rounds = s.rounds.slice(0, Spicy.maxRounds(s.heat));
  room.game = {
    phase: 'intro', started: Date.now(), rounds, heats: Spicy.schedule(rounds.length, s.heat), ri: 0, pattern: rounds[0], top: s.heat, cap: s.heat, next: s.next, voice: s.voice,
    order: ids.slice(), players, groups: makeGroups(room, ids), pool: [], bag: [], called: [], used: [], usedSq: [], call: null, bingo: null, round: null, history: [],
    cooledBy: 0, clock: null, awards: null, champions: null, log: [], logSeq: 0
  };
  beginRound(room);
  fx(room, 'start');
}
function log(room, text, kind) {
  const g = room.game;
  g.log.push({ n: ++g.logSeq, text, kind: kind || '' });
  if (g.log.length > 40) g.log.shift();
}
function beginRound(room) {
  const g = room.game;
  g.phase = 'intro';
  g.pattern = g.rounds[g.ri];
  g.called = []; g.call = null; g.bingo = null; g.round = null;
  buildPool(room, g);
  for (const id of inGame(g)) dealCard(room, g, id);
  log(room, 'Round ' + (g.ri + 1) + ': ' + patternOf(g).name + ', ' + heatName(g.band) + '.', 'round');
  fx(room, 'round', { ri: g.ri });
  setClock(room, 'intro', INTRO_MS, true);
}
function heatName(b) { return b.lo === b.hi ? Spicy.HEATS[b.hi].name : Spicy.HEATS[b.lo].name + ' to ' + Spicy.HEATS[b.hi].name; }

// Who does an action with this player: their partner. In a group of three the bottle picks one of
// the other two; if your partner has left, the bottle picks from everyone.
function mateOf(room, g, id, avoid) {
  const live = x => g.players[x] && !g.players[x].left;
  const choose = list => {
    const ok = list.filter(x => !(avoid || []).includes(x)), from = ok.length ? ok : list;
    const here = from.filter(x => room.players.get(x) && room.players.get(x).connected);
    return pick(here.length ? here : from);
  };
  const mates = ((g.groups || []).find(gr => gr.includes(id)) || []).filter(x => x !== id && live(x));
  if (mates.length === 1) return { id: mates[0], spun: false };
  if (mates.length > 1) return { id: choose(mates), spun: true };
  const others = inGame(g).filter(x => x !== id);
  if (!others.length) return { id: null, spun: false };
  if (others.length === 1) return { id: others[0], spun: false };
  return { id: choose(others), spun: true };
}
function joinGroup(g, id) {
  const live = x => g.players[x] && !g.players[x].left;
  const lonely = (g.groups || []).find(gr => !gr.includes(id) && gr.filter(live).length === 1);
  if ((g.groups || []).some(gr => gr.includes(id))) return;
  if (lonely) lonely.push(id); else g.groups.push([id]);
}
// The next square out of the bag, and a task for everyone who has it.
function callNext(room) {
  const g = room.game;
  if (!g || (g.phase !== 'intro' && g.phase !== 'call')) return;
  stopClock(room);
  g.phase = 'call';
  while (g.bag.length && sqOf(g.bag[0]).heat > g.cap) g.bag.shift();
  if (!g.bag.length) return endRound(room);
  const sid = g.bag.shift();
  const sq = sqOf(sid);
  g.called.push(sid);
  const call = { sid, n: g.called.length, at: Date.now(), tasks: [], done: false };
  g.call = call;
  const holders = inGame(g).filter(id => P(g, id).card.includes(sid) && !P(g, id).marks[P(g, id).card.indexOf(sid)]);
  if (sq.kind === 'c') {
    for (const id of holders) call.tasks.push({ n: call.tasks.length, kind: 'c', pids: [id], state: 'ask', with: null, sid });
  } else {
    const claimed = new Set();
    for (const id of holders) {
      if (claimed.has(id)) continue;
      const mate = mateOf(room, g, id, [...claimed]), partner = mate.id;
      const pids = [id];
      // Both of you have it: you do it once, together, and you both daub.
      if (partner && holders.includes(partner) && !claimed.has(partner)) pids.push(partner);
      pids.forEach(x => claimed.add(x));
      call.tasks.push({ n: call.tasks.length, kind: 'a', pids, state: 'act', with: partner, sid, spun: mate.spun });
      if (mate.spun && partner) fx(room, 'bottle', { pid: id, with: partner });
    }
  }
  fx(room, 'call', { sid, n: call.n, holders });
  log(room, (sq.kind === 'c' ? 'Called: ' : 'Called: ') + sq.card + '.', 'call');
  settle(room);
}
const taskFinal = t => t.state === 'done' || t.state === 'have' || t.state === 'pass';
// After every answer: once nobody owes anything for this square, look for a bingo and line up the next square.
function settle(room) {
  const g = room.game, call = g.call;
  if (!call || call.done) return;
  if (call.tasks.some(t => !taskFinal(t))) return;
  call.done = true;
  const winners = inGame(g).filter(id => Spicy.distance(patternOf(g), P(g, id).marks).away === 0);
  if (winners.length) return bingo(room, winners);
  if (!call.tasks.length) setClock(room, 'next', EMPTY_MS, true);
  else if (g.next === 'auto') setClock(room, 'next', AUTO_NEXT_MS, true);
}
function daubFor(g, id, sid) {
  const me = P(g, id), s = me.card.indexOf(sid);
  if (s >= 0) me.marks[s] = true;
}
// Who may answer a task: the player it's for, their partner for an action, and the shared screen for players sitting at it.
function mayAnswer(room, actor, t) {
  if (actor === 'screen') return t.pids.concat(t.with ? [t.with] : []).some(id => room.players.get(id) && room.players.get(id).local);
  if (t.kind === 'c' && t.state === 'ask') return t.pids.includes(actor);
  return t.pids.includes(actor) || t.with === actor;
}
function answer(room, actor, m) {
  const g = room.game;
  if (!g || g.paused || g.phase !== 'call' || !g.call || g.call.done) return;
  const t = g.call.tasks[Number(m.task)];
  if (!t || taskFinal(t) || !mayAnswer(room, actor, t)) return;
  const who = t.pids[0];
  const st = P(g, who).stats;
  switch (m.a) {
    case 'timer': {
      // One shared countdown for the task: every screen shows it, and it chimes at the end.
      if (t.state !== 'act' && t.state !== 'dare') return;
      const q = sqOf(t.state === 'dare' ? t.dare : t.sid);
      if (!q || !q.secs) return;
      t.timer = { at: Date.now() + q.secs * 1000, secs: q.secs };
      fx(room, 'timer', { task: t.n });
      return;
    }
    case 'have':
      if (t.kind !== 'c' || t.state !== 'ask') return;
      t.state = 'have'; daubFor(g, who, t.sid); st.have++;
      log(room, pname(room, who) + ': “' + Deck.sayOf(sqOf(t.sid)) + '.”', 'have');
      fx(room, 'have', { pid: who, sid: t.sid });
      break;
    case 'dare': {
      if (t.kind !== 'c' || t.state !== 'ask') return;
      // Never have? Earn the square anyway: a dare from this round's heat, done with your partner.
      const hi = Math.min(g.band.hi, g.cap);
      const ok = d => okFor(room, g, who, d) && (!d.custom || !g.used.includes(d.id));
      let options = (room.custom || []).filter(d => d.kind === 'd' && d.heat <= hi && ok(d));
      if (!options.length) options = Deck.dares.filter(d => d.heat === hi && !g.used.includes(d.id) && ok(d));
      if (!options.length) { g.used = g.used.filter(x => !sqOf(x) || sqOf(x).custom || sqOf(x).heat !== hi); options = Deck.dares.filter(d => d.heat <= hi && ok(d)); }
      if (!options.length) options = Deck.dares.filter(d => d.heat === 1);
      const d = pick(options);
      g.used.push(d.id);
      const mate = mateOf(room, g, who);
      t.state = 'dare'; t.dare = d.id; t.with = mate.id; t.spun = mate.spun;
      if (t.spun && t.with) fx(room, 'bottle', { pid: who, with: t.with });
      fx(room, 'dare', { pid: who });
      log(room, pname(room, who) + ' hasn’t, so takes a dare instead.', 'dare');
      break;
    }
    case 'done':
      if (t.state !== 'act' && t.state !== 'dare') return;
      for (const id of t.pids) { daubFor(g, id, t.sid); if (t.state === 'dare') P(g, id).stats.dares++; else P(g, id).stats.acts++; }
      t.state = 'done';
      fx(room, 'done', { pids: t.pids, with: t.with });
      break;
    case 'pass':
      t.state = 'pass'; st.passes++;
      fx(room, 'pass', { pid: who });
      break;
    default: return;
  }
  settle(room);
}
function bingo(room, winners) {
  const g = room.game;
  stopClock(room);
  g.phase = 'bingo';
  const hi = Math.min(g.band.hi, g.cap);
  const prizes = {};
  for (const id of winners) {
    const from = mateOf(room, g, id).id;
    const fine = p => !p.tags.some(t => limitsOf(room, id).includes(t) || (from && limitsOf(room, from).includes(t)));
    const opts = shuffle(Deck.prizes.filter(p => p.heat === hi && fine(p))).slice(0, 3);
    for (let k = hi - 1; k >= 1 && opts.length < 3; k--) opts.push(...shuffle(Deck.prizes.filter(p => p.heat === k && fine(p))).slice(0, 3 - opts.length));
    while (opts.length < 3) { const more = Deck.prizes.filter(p => p.heat === 1 && !opts.includes(p)); if (!more.length) break; opts.push(pick(more)); }
    prizes[id] = { choices: opts.map(p => p.id), pick: null, from, done: false };
    P(g, id).wins++; P(g, id).stats.prizes++;
  }
  g.bingo = { winners, prizes, sid: g.call ? g.call.sid : null, ways: {} };
  for (const id of winners) g.bingo.ways[id] = Spicy.distance(patternOf(g), P(g, id).marks).way;
  log(room, winners.map(id => pname(room, id)).join(' & ') + ' call BINGO!', 'bingo');
  fx(room, 'bingo', { winners });
}
function choosePrize(room, actor, m) {
  const g = room.game;
  if (!g || g.paused || g.phase !== 'bingo') return;
  const pz = g.bingo.prizes[m.pid];
  if (!pz || pz.pick || !(actor === m.pid || (actor === 'screen' && room.players.get(m.pid) && room.players.get(m.pid).local))) return;
  const id = Number(m.prize);
  if (!pz.choices.includes(id)) return;
  pz.pick = id;
  fx(room, 'prize', { pid: m.pid, prize: id });
}
function prizeDone(room, actor, m) {
  const g = room.game;
  if (!g || g.paused || g.phase !== 'bingo') return;
  const pz = g.bingo.prizes[m.pid];
  if (!pz || !pz.pick || pz.done) return;
  const local = id => room.players.get(id) && room.players.get(id).local;
  if (!(actor === m.pid || actor === pz.from || (actor === 'screen' && (local(m.pid) || local(pz.from))))) return;
  pz.done = true;
  if (Object.values(g.bingo.prizes).every(x => x.done)) endRound(room);
}
function endRound(room) {
  const g = room.game;
  stopClock(room);
  const winners = g.bingo ? g.bingo.winners : [];
  g.round = { ri: g.ri, pattern: g.pattern, winners, calls: g.called.length, band: g.band };
  g.history.push(g.round);
  g.phase = 'roundOver';
  if (!winners.length) log(room, 'Out of squares. Round ' + (g.ri + 1) + ' goes to nobody.', 'roundOver');
  fx(room, 'roundOver', { winners });
  setClock(room, 'round', ROUND_MS, true);
}
function nextRound(room) {
  const g = room.game;
  if (g.phase !== 'roundOver') return;
  if (g.ri + 1 >= g.rounds.length) return endGame(room);
  g.ri++;
  beginRound(room);
}
// Anyone may turn the heat down, any time, no questions asked. It stays down for the night.
function coolDown(room) {
  const g = room.game;
  if (!g || g.phase === 'gameOver' || g.cap <= 1) return;
  g.cap--; g.cooledBy++;
  for (const id of g.order) if (g.players[id] && g.players[id].card.length) coolCard(g, g.players[id]);
  if (g.band) g.band = { lo: Math.min(g.band.lo, g.cap), hi: Math.min(g.band.hi, g.cap) };
  if (g.call && !g.call.done && sqOf(g.call.sid).heat > g.cap) { for (const t of g.call.tasks) if (!taskFinal(t)) t.state = 'pass'; }
  else if (g.call && !g.call.done) for (const t of g.call.tasks) if (t.state === 'dare' && sqOf(t.dare).heat > g.cap) t.state = 'pass';
  log(room, 'Someone turned the heat down to ' + Spicy.HEATS[g.cap].name + '.', 'cool');
  fx(room, 'cooled', { cap: g.cap });
  if (g.phase === 'call') settle(room);
}
function skip(room) {
  const g = room.game;
  if (!g || g.paused) return;
  if (g.phase === 'intro') callNext(room);
  else if (g.phase === 'call') {
    if (g.call && !g.call.done) { for (const t of g.call.tasks) if (!taskFinal(t)) t.state = 'pass'; settle(room); if (g.phase === 'call') callNext(room); }
    else callNext(room);
  } else if (g.phase === 'bingo') { for (const pz of Object.values(g.bingo.prizes)) { if (!pz.pick) pz.pick = pz.choices[0]; pz.done = true; } endRound(room); }
  else if (g.phase === 'roundOver') { stopClock(room); nextRound(room); }
}
function next(room) {
  const g = room.game;
  if (!g || g.paused) return;
  if (g.phase === 'call' && g.call && g.call.done) callNext(room);
  else if (g.phase === 'intro' || g.phase === 'roundOver') skip(room);
}
// Anyone can pause, and anyone can carry on. The clocks and timers stop while it's paused.
function pause(room, on) {
  const g = room.game;
  if (!g || g.phase === 'gameOver') return;
  const now = Date.now();
  if (on && !g.paused) {
    g.paused = now;
    if (g.clock) { g.clock.rest = Math.max(0, g.clock.at - now); clearTimer(room); }
    fx(room, 'paused');
  } else if (!on && g.paused) {
    const gap = now - g.paused;
    g.paused = null; g.resumes = (g.resumes || 0) + 1;
    if (g.clock) { g.clock.at = now + (g.clock.rest || 0); delete g.clock.rest; armTimer(room); }
    if (g.call) for (const t of g.call.tasks) if (t.timer) t.timer.at += gap;
    fx(room, 'resumed');
  }
}
// Swap one square on your card for one that isn't on it. Two a night.
function swapSquare(room, g, id, s, free) {
  const me = P(g, id);
  if (!me || !me.card.length || s === Spicy.FREE || s < 0 || s > 24 || me.marks[s]) return false;
  if (!free && me.swaps <= 0) return false;
  if (g.call && !g.call.done && me.card[s] === g.call.sid) return false;
  const called = new Set(g.called);
  let sid = shuffle(g.pool.filter(x => !me.card.includes(x) && !called.has(x) && okFor(room, g, id, sqOf(x))))[0];
  if (!sid) sid = extraSquare(room, g, id, me.card);
  if (!sid) return false;
  me.card[s] = sid;
  if (!free) { me.swaps--; me.stats.swaps++; }
  return true;
}
function swap(room, id, m) {
  const g = room.game;
  if (!g || g.paused || !['intro', 'call'].includes(g.phase)) return;
  if (swapSquare(room, g, id, Number(m.s), false)) { fx(room, 'swap', { pid: id }); }
}
// A player's private limits: kept off their card (and, for things to do, their partner's), out of
// their dares and prizes. Set mid-game, they clear matching squares off the card straight away.
function setLimits(room, p, ids) {
  p.limits = (Array.isArray(ids) ? ids : []).filter(t => TOPIC_IDS.has(t)).slice(0, 20);
  const g = room.game;
  if (!g || g.phase === 'gameOver' || !g.players[p.id]) return;
  const group = ((g.groups || []).find(gr => gr.includes(p.id)) || [p.id]);
  for (const id of group) {
    const me = P(g, id);
    if (!me || !me.card.length) continue;
    me.card.forEach((sid, s) => { if (sid && !me.marks[s] && !okFor(room, g, id, sqOf(sid))) swapSquare(room, g, id, s, true); });
  }
}
// Squares and dares the players write for tonight. Each player sees their own; nobody knows
// whose a square is when it's called.
function custom(room, p, m) {
  if (room.game && room.game.phase !== 'gameOver') return;
  room.custom = room.custom || [];
  if (m.a === 'add') {
    if (room.custom.length >= MAX_CUSTOM) return send(p.ws, { t: 'error', msg: 'That’s plenty for one night (' + MAX_CUSTOM + ').' });
    const kind = ['c', 'a', 'd'].includes(m.kind) ? m.kind : 'c';
    const heat = [1, 2, 3, 4].includes(m.heat) ? m.heat : 1;
    let card = clean(m.card, 60);
    const todo = clean(m.todo, 140);
    if (kind === 'c') card = card.replace(/^I\s+have\s+/i, '').replace(/^./, c => c.toUpperCase());
    if (kind === 'd' ? !todo : !card || (kind === 'a' && !todo)) return send(p.ws, { t: 'error', msg: kind === 'c' ? 'Write the confession.' : 'Write the square and what to do.' });
    const secs = [0, 15, 30, 60, 90].includes(m.secs) ? m.secs : 0;
    const text = kind === 'd' ? todo : card + ' ' + todo;
    room.custom.push(addCustomId({ id: ++customSeq, heat, kind, card: kind === 'd' ? 'A dare' : card, todo: kind === 'c' ? '' : todo, secs: kind === 'c' ? 0 : secs, tags: Deck.tagsOf(kind, text), by: p.id, custom: true }));
  } else if (m.a === 'del') {
    const i = room.custom.findIndex(c => c.id === Number(m.id));
    if (i >= 0 && (room.custom[i].by === p.id || captainId(room) === p.id || p.id === 'screen')) { customById.delete(room.custom[i].id); room.custom.splice(i, 1); }
  } else if (m.a === 'clear' && (captainId(room) === p.id || p.id === 'screen')) {
    for (const c of room.custom) customById.delete(c.id);
    room.custom = [];
  }
}
function endGame(room, why) {
  const g = room.game;
  stopClock(room);
  g.phase = 'gameOver';
  g.played = Date.now() - g.started;
  g.why = why || 'done';
  const ids = inGame(g);
  const top = Math.max(0, ...ids.map(id => P(g, id).wins));
  g.champions = top > 0 ? ids.filter(id => P(g, id).wins === top) : [];
  const out = [];
  const st = id => P(g, id).stats;
  const most = (key, min, title, blurb) => {
    let best = null;
    for (const id of ids) if (st(id)[key] >= min && (!best || st(id)[key] > st(best)[key])) best = id;
    if (best) out.push({ id: best, title, blurb: blurb(st(best)[key]) });
  };
  most('have', 1, 'OPEN BOOK', n => n + ' confession' + (n === 1 ? '' : 's'));
  most('dares', 1, 'DAREDEVIL', n => n + ' dare' + (n === 1 ? '' : 's') + ' taken');
  most('acts', 1, 'HANDS ON', n => n + ' thing' + (n === 1 ? '' : 's') + ' done together');
  g.awards = out;
  fx(room, 'gameOver');
}

/* ----------------------------------------------------- lobby and screen actions */

function addLocal(room, m) {
  if (seats(room).length >= MAX_PLAYERS) return;
  const name = clean(m.name, 12).toUpperCase();
  if (!name || [...room.players.values()].some(x => x.name === name)) return;
  const want = String(m.face || '');
  const p = { id: rid(6), token: rid(), name, color: freeColor(room), face: Spicy.FACES.includes(want) && !faceTaken(room, want, null) ? want : freeFace(room), local: true, connected: true, ws: null };
  room.players.set(p.id, p);
  room.order.push(p.id);
  const g = room.game;
  if (g && g.phase !== 'gameOver') { g.players[p.id] = newPlayer(); g.order.push(p.id); joinGroup(g, p.id); dealCard(room, g, p.id); }
  fx(room, 'joined', { name: p.name, pid: p.id });
}
function control(room, actor, m) {
  const g = room.game;
  switch (m.a) {
    case 'start': if (!g) startGame(room); return;
    case 'again': if (g && g.phase === 'gameOver') { room.game = null; startGame(room); } return;
    case 'settings': if (!g) room.settings = cleanSettings(Object.assign({}, room.settings, m.settings || {})); return;
    case 'kick': { const x = room.players.get(m.id); if (x) dropPlayer(room, x, true); return; }
    case 'addLocal': if (actor === 'screen') addLocal(room, m); return;
    case 'lobby': if (g) { stopClock(room); room.game = null; fx(room, 'lobby'); } return;
    case 'endGame': if (g && g.phase !== 'gameOver') endGame(room, 'early'); return;
    case 'skip': skip(room); return;
    case 'next': next(room); return;
    case 'shufflePartners': if (!g) shufflePairs(room); return;
    case 'pair': if (!g && room.players.has(m.a1) && room.players.has(m.b)) { if (lobbyPairs(room)[m.a1] === m.b) unpair(room, m.a1); else pairUp(room, m.a1, m.b); } return;
    case 'clearPartners': if (!g) room.pairs = {}; return;
  }
}

/* ----------------------------------------------------------------- state */

const sqView = sid => { const s = sqOf(sid); return s ? { id: s.id, heat: s.heat, kind: s.kind, card: s.card, todo: s.todo, secs: s.secs, say: Deck.sayOf(s) } : null; };
const prizeView = id => { const p = Deck.prizes.find(x => x.id === id); return p ? { id: p.id, heat: p.heat, text: p.text } : null; };
function publicState(room) {
  const g = room.game;
  const pl = id => { const p = room.players.get(id); return p ? { id: p.id, name: p.name, on: p.connected, color: p.color, face: p.face, local: !!p.local } : null; };
  const s = {
    code: room.code, joinKey: room.joinKey, phase: g ? g.phase : 'lobby',
    players: (g ? g.order.filter(id => room.players.has(id)) : seats(room)).map(pl).filter(Boolean),
    topics: Deck.TOPICS, customCount: (room.custom || []).length, swaps: SWAPS,
    captain: captainId(room), partners: g ? null : lobbyPairs(room), settings: room.settings, maxRoundsFor: [0, 1, 2, 3, 4].map(h => h ? Spicy.maxRounds(h) : 0), minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS, maxRounds: MAX_ROUNDS,
    fx: room.fx, game: null
  };
  if (g) {
    const players = {};
    for (const id of g.order) {
      const p = g.players[id];
      if (!p) continue;
      const d = p.card.length ? Spicy.distance(patternOf(g), p.marks) : null;
      const mates = ((g.groups || []).find(gr => gr.includes(id)) || []).filter(x => x !== id && g.players[x] && !g.players[x].left);
      players[id] = { wins: p.wins, left: p.left, away: d ? d.away : null, stats: p.stats, card: p.card, marks: p.marks, cooled: p.cooled, mates, swaps: p.swaps };
    }
    const sqs = {};
    for (const id of g.pool) sqs[id] = sqView(id);
    const now = g.paused || Date.now();
    const call = g.call ? { sid: g.call.sid, n: g.call.n, done: g.call.done, tasks: g.call.tasks.map(t => Object.assign({}, t, { timer: t.timer ? { left: Math.max(0, t.timer.at - now), secs: t.timer.secs } : null })) } : null;
    if (call) for (const t of call.tasks) if (t.dare) sqs[t.dare] = sqView(t.dare);
    let bingo = null;
    if (g.bingo) {
      bingo = { winners: g.bingo.winners, ways: g.bingo.ways, prizes: {} };
      for (const id of Object.keys(g.bingo.prizes)) { const z = g.bingo.prizes[id]; bingo.prizes[id] = { choices: z.choices.map(prizeView), pick: z.pick ? prizeView(z.pick) : null, from: z.from, done: z.done }; }
    }
    s.game = {
      phase: g.phase, rounds: g.rounds, heats: g.heats, ri: g.ri, pattern: g.pattern, top: g.top, cap: g.cap, band: g.band, next: g.next, voice: g.voice,
      order: g.order.filter(id => g.players[id]), players, squares: sqs, called: g.called, left: g.bag.length, call, bingo,
      round: g.round, history: g.history,
      clock: g.clock && g.clock.show ? { what: g.clock.what, left: g.paused ? (g.clock.rest || 0) : Math.max(0, g.clock.at - Date.now()), len: g.clock.len } : null,
      paused: !!g.paused, resumes: g.resumes || 0, chime: room.settings.chime,
      elapsed: g.phase === 'gameOver' ? g.played : Date.now() - g.started, log: g.log.slice(-12), awards: g.awards || null, champions: g.champions || null
    };
  }
  return s;
}
function stateFor(room, pub, p) {
  const s = Object.assign({}, pub);
  const g = room.game;
  const playing = g ? !!(g.players[p.id] && !g.players[p.id].left) : room.order.includes(p.id);
  s.me = { id: p.id, name: p.name, color: p.color, face: p.face, isCaptain: pub.captain === p.id, playing, admin: !!(p.ws && p.ws.admin), limits: p.limits || [],
    custom: (room.custom || []).filter(c => c.by === p.id).map(c => ({ id: c.id, heat: c.heat, kind: c.kind, card: c.card, todo: c.todo, secs: c.secs })) };
  return s;
}
function pushAll(room) {
  room.touched = Date.now();
  const pub = publicState(room);
  if (room.displays.size) {
    const d = JSON.stringify({ t: 'state', s: Object.assign({}, pub, { display: true }) });
    for (const ws of room.displays) if (ws.readyState === 1) ws.send(d);
  }
  for (const p of room.players.values()) if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify({ t: 'state', s: stateFor(room, pub, p) }));
  queueBackup(room);
}

/* -------------------------------------------------------------- messages */

function dropPlayer(room, p, kicked) {
  const g = room.game;
  const i = room.order.indexOf(p.id);
  if (g && g.players[p.id] && !g.players[p.id].left && g.phase !== 'gameOver') {
    g.players[p.id].left = true;
    log(room, pname(room, p.id) + ' left.', 'left');
    fx(room, 'leftGame', { pid: p.id });
    if (g.call && !g.call.done) { for (const t of g.call.tasks) if (!taskFinal(t) && (t.pids.includes(p.id) || t.with === p.id)) t.state = 'pass'; if (g.phase === 'call') settle(room); }
    if (g.phase === 'bingo') for (const [id, pz] of Object.entries(g.bingo.prizes)) if (id === p.id || pz.from === p.id) { pz.pick = pz.pick || pz.choices[0]; pz.done = true; }
    if (g.phase === 'bingo' && Object.values(g.bingo.prizes).every(x => x.done)) endRound(room);
    if (inGame(g).length < 2 && room.game === g && g.phase !== 'gameOver') endGame(room, 'left');
  }
  if (!g && i >= 0) room.order.splice(i, 1);
  if (!g || !g.players[p.id]) room.players.delete(p.id);
  else p.connected = false;
  if (p.ws) { send(p.ws, { t: 'left', kicked: !!kicked }); p.ws.room = null; p.ws.pid = null; p.ws = null; }
}
function attach(ws, room, p) {
  if (p.ws && p.ws !== ws) { send(p.ws, { t: 'left', replaced: true }); p.ws.room = null; p.ws.pid = null; try { p.ws.close(); } catch (e) { /* ignore */ } }
  p.ws = ws; p.connected = true; p.hold = 0;
  ws.room = room; ws.pid = p.id;
}
const justStarted = () => Date.now() - BOOT < RESTORE_WINDOW_MS;
function showOn(ws, room, admin) {
  if (ws.display && ws.room && ws.room !== room) ws.room.displays.delete(ws);
  ws.room = room; ws.display = true; ws.admin = admin;
  room.displays.add(ws);
}
const allowedRoom = (ws, code) => ws.access && (ws.access.full || ws.access.room === code);

function joinRoom(ws, room, m) {
  const name = clean(m.name, 12).toUpperCase();
  if (!name) return send(ws, { t: 'error', msg: 'Enter your name.' });
  let p = [...room.players.values()].find(x => x.name === name);
  const g = room.game;
  if (p) {
    if (p.local) return send(ws, { t: 'error', msg: name + ' is playing on the big screen. Pick another name.' });
    // A seat whose phone has gone quiet (dropped without saying so) can be taken back by name.
    if (p.connected && p.ws && Date.now() - (p.ws.lastSeen || 0) < 40000) return send(ws, { t: 'error', msg: 'Someone is already playing as ' + name + '. Pick another name.' });
    if (p.hold && Date.now() < p.hold) return send(ws, { t: 'error', msg: name + ' is still reconnecting. Try again in a few seconds.' });
    p.token = rid();
    if (g && g.players[p.id] && g.players[p.id].left && g.phase !== 'gameOver') { g.players[p.id].left = false; if (!room.order.includes(p.id)) room.order.push(p.id); log(room, name + ' is back.', 'join'); }
  } else {
    if (room.order.length >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'This room is full: ' + MAX_PLAYERS + ' players.' });
    if (g && g.phase === 'gameOver') return send(ws, { t: 'error', msg: 'That game just ended. Join the next one.' });
    const want = String(m.face || '');
    p = { id: rid(6), token: rid(), name, color: freeColor(room), face: Spicy.FACES.includes(want) && !faceTaken(room, want, null) ? want : freeFace(room), connected: true, ws: null };
    room.players.set(p.id, p);
    room.order.push(p.id);
    if (g) { g.players[p.id] = newPlayer(); g.order.push(p.id); joinGroup(g, p.id); dealCard(room, g, p.id); log(room, name + ' joins in.', 'join'); }
    fx(room, 'joined', { name: p.name, pid: p.id, late: !!g });
  }
  attach(ws, room, p);
  send(ws, { t: 'joined', code: room.code, token: p.token, id: p.id });
  pushAll(room);
}

function onMessage(ws, m) {
  if (!m || typeof m.t !== 'string') return;
  if (m.t === 'ping') return;

  if (m.t === 'create') {
    if (!ws.access || !ws.access.full) return send(ws, { t: 'error', msg: 'Locked.' });
    const room = newRoom();
    room.settings = cleanSettings(m.settings);
    if (m.as === 'phone') {
      ws.admin = true;
      send(ws, { t: 'created', code: room.code, token: room.adminToken });
      return joinRoom(ws, room, m);
    }
    showOn(ws, room, true);
    send(ws, { t: 'created', code: room.code, token: room.adminToken });
    return pushAll(room);
  }
  if (m.t === 'watch' || m.t === 'restore') {
    if (!ws.access || !ws.access.full) return send(ws, { t: 'error', msg: 'Locked.' });
    const code = clean(m.code, 4).toUpperCase();
    let room = rooms.get(code), restored = false;
    if (!room && m.t === 'restore' && typeof m.blob === 'string' && m.blob.length <= BACKUP_MAX) { room = restoreRoom(m.blob, code, m.token, m.idle); restored = !!room; }
    if (!room) return send(ws, { t: 'error', code: 'noroom', msg: 'That game is no longer running.', wait: m.t === 'watch' && justStarted() });
    showOn(ws, room, !!m.token && same(m.token, room.adminToken));
    send(ws, { t: 'watching', code: room.code, admin: ws.admin, restored });
    return pushAll(room);
  }
  if (m.t === 'join') {
    const code = clean(m.code, 4).toUpperCase();
    if (!allowedRoom(ws, code)) return send(ws, { t: 'error', code: 'locked', msg: 'That room needs the PIN, or scan its QR code.' });
    const room = rooms.get(code);
    if (!room) return send(ws, { t: 'error', code: 'noroom', msg: "Can't find that room. Check the 4-letter code.", wait: justStarted() });
    return joinRoom(ws, room, m);
  }
  if (m.t === 'rejoin') {
    const code = clean(m.code, 4).toUpperCase();
    if (!allowedRoom(ws, code)) return send(ws, { t: 'error', code: 'locked', msg: 'Locked.' });
    let room = rooms.get(code);
    if (!room && m.backup && typeof m.backup.blob === 'string' && m.backup.blob.length <= BACKUP_MAX) room = restoreRoom(m.backup.blob, code, m.backup.admin, m.backup.idle);
    const p = room && [...room.players.values()].find(x => !x.local && same(x.token, String(m.token || '')));
    if (!p) return send(ws, { t: 'error', code: 'noroom', msg: 'That game has ended.', wait: !room && justStarted() });
    if (m.backup && m.backup.admin && same(m.backup.admin, room.adminToken)) ws.admin = true;
    attach(ws, room, p);
    send(ws, { t: 'joined', code: room.code, token: p.token, id: p.id });
    return pushAll(room);
  }

  const room = ws.room;
  if (!room) return;
  const g = room.game;
  if (ws.display) {
    if (!ws.admin) return;
    if (m.t === 'h') control(room, 'screen', m);
    else if (m.t === 'answer') answer(room, 'screen', m);
    else if (m.t === 'prize') choosePrize(room, 'screen', m);
    else if (m.t === 'prizeDone') prizeDone(room, 'screen', m);
    else if (m.t === 'cool') coolDown(room);
    else if (m.t === 'pause') pause(room, !!m.on);
    else if (m.t === 'swap') { const x = room.players.get(m.pid); if (x && x.local) swap(room, x.id, m); }
    else if (m.t === 'custom') custom(room, { id: 'screen', ws }, m);
    else return;
    return pushAll(room);
  }
  const p = room.players.get(ws.pid);
  if (!p) return;
  switch (m.t) {
    case 'face': {
      const f = String(m.f || '');
      if (!Spicy.FACES.includes(f)) break;
      if (faceTaken(room, f, p)) { send(ws, { t: 'error', msg: 'Someone already has that one.' }); break; }
      p.face = f;
      break;
    }
    case 'h':
      if (m.a === 'next') { next(room); break; }
      // With a shared screen in the room, the screen runs the night; otherwise the captain does.
      if (captainId(room) !== p.id) break;
      if (['start', 'skip', 'again', 'settings', 'kick', 'endGame', 'shufflePartners', 'clearPartners'].includes(m.a) || (m.a === 'lobby' && g && g.phase === 'gameOver')) control(room, p.id, m);
      break;
    case 'partner':
      if (g) break;
      if (m.id && m.id !== p.id && room.players.has(m.id) && room.order.includes(m.id)) pairUp(room, p.id, m.id);
      else unpair(room, p.id);
      break;
    case 'answer': answer(room, p.id, m); break;
    case 'prize': choosePrize(room, p.id, m); break;
    case 'prizeDone': prizeDone(room, p.id, m); break;
    case 'cool': coolDown(room); break;
    case 'pause': pause(room, !!m.on); break;
    case 'swap': swap(room, p.id, m); break;
    case 'limits': setLimits(room, p, m.ids); break;
    case 'custom': custom(room, p, m); break;
    case 'leave': dropPlayer(room, p, false); break;
    default: return;
  }
  pushAll(room);
}
function onClose(ws) {
  const room = ws.room;
  if (!room) return;
  if (ws.display) { room.displays.delete(ws); return; }
  const p = room.players.get(ws.pid);
  if (p && p.ws === ws) {
    p.connected = false; p.ws = null;
    // A phone that drops in the lobby keeps its seat (and partner) for a while, in case it comes back.
    if (!room.game) setTimeout(() => {
      if (p.connected || room.game || room.players.get(p.id) !== p) return;
      const i = room.order.indexOf(p.id); if (i >= 0) room.order.splice(i, 1); room.players.delete(p.id); unpair(room, p.id);
      pushAll(room);
    }, LOBBY_HOLD_MS).unref();
    pushAll(room);
  }
}

/* ------------------------------------------------------------- websocket */

const wss = new WebSocketServer({
  server, path: '/ws', maxPayload: 512 * 1024,
  verifyClient: (info, done) => { const a = accessOf(info.req); if (!a) return done(false, 403); info.req.access = a; done(true); }
});
wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.access = req.access;
  ws.lastSeen = Date.now();
  ws.on('pong', () => { ws.isAlive = true; ws.lastSeen = Date.now(); });
  ws.on('message', raw => {
    let m;
    ws.lastSeen = Date.now();
    try { m = JSON.parse(raw); } catch (e) { return; }
    try { onMessage(ws, m); } catch (e) { console.error('message error', e); }
  });
  ws.on('close', () => { try { onClose(ws); } catch (e) { console.error('close error', e); } });
  ws.on('error', () => {});
});
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* ignore */ }
  }
  const now = Date.now();
  for (const [code, room] of rooms) if (now - room.touched > ROOM_IDLE_MS) { for (const c of room.custom || []) customById.delete(c.id); clearTimer(room); clearTimeout(room.backupTimer); rooms.delete(code); }
  for (const [ip, t] of tries) if (now - t.at > TRY_WINDOW_MS) tries.delete(ip);
}, 30000).unref();

if (require.main === module) {
  server.listen(PORT, () => console.log('Spicy Bingo on port ' + PORT + ' (build ' + BUILD + ')' + (PIN ? '' : ' — SPICY_PIN is not set, so the game stays locked')));
}
module.exports = { server, rooms, packRoom, restoreRoom, _t: { Spicy, Deck } };
