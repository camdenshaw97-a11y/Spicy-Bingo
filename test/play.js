'use strict';
/*
 * Plays Spicy Bingo against a real server: the PIN lock, the hub ticket, QR joins, a two-player
 * night on phones with a shared screen, a three-player night with a player on the screen and the
 * bottle, cooling the night down, a phones-only night, and a restart restored from the backup.
 * Runs the clocks fast. `npm test`.
 */
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');
const Spicy = require('../spicy');
const Deck = require('../deck');

const PORT = 3900 + Math.floor(Math.random() * 400);
const PIN = '2468';
const ENV = Object.assign({}, process.env, { PORT: String(PORT), SPICY_PIN: PIN, SPEED_UP: '20', BACKUP_KEY: 'test-key-' + PORT });
let srv = null, passed = 0, failed = 0;

function ok(cond, what) { if (cond) { passed++; console.log('  ✓ ' + what); } else { failed++; console.log('  ✗ ' + what); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
function boot(env) {
  return new Promise((resolve, reject) => {
    srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: env || ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    srv.stdout.on('data', d => { out += d; if (out.includes('on port')) resolve(); });
    srv.stderr.on('data', d => process.stderr.write(d));
    setTimeout(() => reject(new Error('server did not start')), 8000);
  });
}
function stop() { return new Promise(r => { if (!srv) return r(); srv.on('exit', () => r()); srv.kill(); srv = null; }); }
function req(method, p, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: opts.headers || {} }, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}
const cookieOf = res => (res.headers['set-cookie'] || []).map(c => c.split(';')[0]).join('; ');

// A screen or a phone: a socket with a cookie, the latest state, and a way to wait for things.
function client(cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws', { headers: cookie ? { cookie } : {} });
    const c = { ws, msgs: [], state: null, waiters: [] };
    c.send = m => ws.send(JSON.stringify(m));
    c.wait = (pred, ms, fresh) => { const where = new Error('timed out waiting').stack.split('\n').slice(2, 5).join(' / '); return new Promise((res, rej) => {
      const hit = fresh ? null : c.msgs.find(pred);
      if (hit) { c.msgs.splice(c.msgs.indexOf(hit), 1); return res(hit); }
      const w = { pred, res };
      c.waiters.push(w);
      setTimeout(() => { const i = c.waiters.indexOf(w); if (i >= 0) { c.waiters.splice(i, 1); rej(new Error('timed out (' + (c.state && c.state.phase) + ') at ' + where)); } }, ms || 4000);
    }); };
    c.until = (pred, ms) => {
      const safe = x => { try { return !!pred(x); } catch (e) { return false; } };
      if (c.state && safe(c.state)) return Promise.resolve(c.state);
      return c.wait(m => m.t === 'state' && safe(m.s), ms, true).then(m => m.s);
    };
    ws.on('message', raw => {
      const m = JSON.parse(raw);
      if (m.t === 'state') c.state = m.s;
      if (process.env.DBG && m.t === 'state') console.log('    [state]', cookie.slice(0,8), c.waiters.length, m.s.phase, m.s.game && m.s.game.call ? m.s.game.call.n : '');
      const w = c.waiters.find(x => x.pred(m));
      if (w) { c.waiters.splice(c.waiters.indexOf(w), 1); w.res(m); } else { c.msgs.push(m); if (c.msgs.length > 200) c.msgs.shift(); }
    });
    ws.on('open', () => resolve(c));
    ws.on('unexpected-response', (q, res) => reject(new Error('refused ' + res.statusCode)));
    ws.on('error', e => reject(e));
  });
}

// Answer whatever the square asks of the players, the way an eager couple would.
async function playCall(screen, phones, style) {
  const s = screen.state, g = s.game, call = g.call;
  for (const t of call.tasks) {
    const who = t.pids[0];
    const sock = phones[who] || screen;
    if (t.kind === 'c' && t.state === 'ask') {
      const a = style === 'dare' ? 'dare' : 'have';
      sock.send({ t: 'answer', task: t.n, a });
      if (a === 'dare') {
        const st = await screen.until(x => x.game.call && x.game.call.n === call.n && x.game.call.tasks[t.n].state === 'dare');
        const tt = st.game.call.tasks[t.n];
        const by = phones[tt.with] || screen;
        by.send({ t: 'answer', task: t.n, a: 'done' });
      }
    } else if (t.state === 'act') sock.send({ t: 'answer', task: t.n, a: 'done' });
  }
  return screen.until(x => !x.game || x.game.phase !== 'call' || (x.game.call && x.game.call.n === call.n && x.game.call.done));
}
async function playRound(screen, phones, style, maxCalls) {
  for (let i = 0; i < (maxCalls || 60); i++) {
    const s = await screen.until(x => x.game && (x.game.phase === 'bingo' || x.game.phase === 'roundOver' || x.game.phase === 'gameOver' || (x.game.phase === 'call' && x.game.call)), 6000);
    if (s.game.phase !== 'call') return s;
    const n = s.game.call.n;
    const after = await playCall(screen, phones, style);
    if (after.game && after.game.phase === 'call') { screen.send({ t: 'h', a: 'next' }); await screen.until(x => !x.game || x.game.phase !== 'call' || (x.game.call && x.game.call.n > n), 6000); }
  }
  return screen.state;
}

async function main() {
  await boot();
  console.log('The lock');
  let r = await req('GET', '/');
  ok(r.status === 200 && r.body.includes('Members only'), 'the phone page shows the lock without the PIN');
  r = await req('GET', '/tv');
  ok(r.body.includes('Members only'), 'so does the big screen');
  r = await req('GET', '/common.js');
  ok(r.status === 403, 'the game’s scripts are locked too');
  r = await req('GET', '/health');
  ok(r.body === 'ok', '/health answers (the hub uses it to wake the game)');
  r = await req('GET', '/qr.svg?u=x');
  ok(r.status === 200 && r.body.includes('<svg'), '/qr.svg answers without the PIN');
  r = await req('GET', '/style.css');
  ok(r.status === 200, 'the lock page’s look loads');
  r = await req('GET', '/deck.js');
  ok(r.status === 404, 'the squares are never served as a file');
  r = await req('POST', '/unlock', { body: JSON.stringify({ pin: '0000' }), headers: { 'x-forwarded-for': '10.0.0.1' } });
  ok(r.status === 403 && !r.headers['set-cookie'], 'a wrong PIN is refused');
  r = await req('POST', '/unlock', { body: JSON.stringify({ pin: PIN }), headers: { 'x-forwarded-for': '10.0.0.1' } });
  const pass = cookieOf(r), ticket = JSON.parse(r.body).ticket;
  ok(r.status === 200 && /sb_pass=/.test(pass) && ticket, 'the right PIN hands out a pass and a ticket');
  r = await req('GET', '/tv', { headers: { cookie: pass } });
  ok(r.body.includes('data-access="full"') && r.body.includes('Big screen'), 'with the pass, the big screen opens');
  r = await req('GET', '/tv?ticket=' + encodeURIComponent(ticket));
  ok(r.status === 302 && /sb_pass=/.test(cookieOf(r)) && r.headers.location === '/tv', 'the hub’s ticket opens the game and tidies the address');
  r = await req('GET', '/tv?ticket=1.forged');
  ok(r.status === 302 && !r.headers['set-cookie'], 'a forged ticket opens nothing');
  r = await req('GET', '/', { headers: { cookie: 'sb_pass=forged' } });
  ok(r.body.includes('Members only'), 'a forged pass opens nothing');
  for (let i = 0; i < 8; i++) await req('POST', '/unlock', { body: JSON.stringify({ pin: '1' + i }), headers: { 'x-forwarded-for': '10.9.9.9' } });
  r = await req('POST', '/unlock', { body: JSON.stringify({ pin: PIN }), headers: { 'x-forwarded-for': '10.9.9.9' } });
  ok(r.status === 429, 'after eight wrong tries, even the right PIN waits ten minutes');
  r = await req('OPTIONS', '/unlock', { headers: { origin: 'https://friendgamenight.onrender.com' } });
  ok(r.headers['access-control-allow-origin'] === 'https://friendgamenight.onrender.com', 'the Game Night hub may check a PIN from its own page');
  r = await req('OPTIONS', '/unlock', { headers: { origin: 'https://evil.example' } });
  ok(!r.headers['access-control-allow-origin'], 'other websites may not');
  let refused = false;
  try { await client(''); } catch (e) { refused = /403/.test(e.message); }
  ok(refused, 'the live connection refuses anyone without the PIN');

  console.log('A night for two, with a big screen');
  const tv = await client(pass);
  tv.send({ t: 'create', settings: { heat: 2, rounds: ['line'] } });
  const created = await tv.wait(m => m.t === 'created');
  let s = await tv.until(x => x.code === created.code);
  ok(s.settings.heat === 2 && s.settings.rounds.join() === 'line', 'the screen opens a room with its settings');
  r = await req('GET', '/?code=' + s.code + '&k=' + s.joinKey);
  const roomPass = cookieOf(r);
  ok(r.status === 302 && /sb_room=/.test(roomPass), 'scanning the room’s QR lets a phone in without the PIN');
  r = await req('GET', '/', { headers: { cookie: roomPass } });
  ok(r.body.includes('data-access="room:' + s.code + '"'), 'the phone page knows it may join only that room');
  r = await req('GET', '/tv', { headers: { cookie: roomPass } });
  ok(r.body.includes('Members only'), 'a QR pass does not open the big screen');
  r = await req('GET', '/?code=' + s.code + '&k=wrongkey');
  ok(!r.headers['set-cookie'], 'a wrong QR key opens nothing');
  const alex = await client(roomPass);
  alex.send({ t: 'create', as: 'phone', name: 'Alex' });
  let e = await alex.wait(m => m.t === 'error');
  ok(e.msg === 'Locked.', 'a QR pass cannot start a room of its own');
  alex.send({ t: 'join', code: 'ZZZZ', name: 'Alex' });
  e = await alex.wait(m => m.t === 'error');
  ok(e.code === 'locked', 'or join a different room');
  alex.send({ t: 'join', code: s.code, name: 'Alex', face: '😈' });
  const aj = await alex.wait(m => m.t === 'joined');
  const sam = await client(pass);
  sam.send({ t: 'join', code: s.code, name: 'Sam', face: '😇' });
  const sj = await sam.wait(m => m.t === 'joined');
  s = await tv.until(x => x.players.length === 2);
  ok(s.players[0].face === '😈' && s.players[1].name === 'SAM', 'both phones are in, with their faces');
  ok((await alex.until(x => x.me && x.me.isCaptain)).me.isCaptain, 'the first phone in is captain');
  ok(s.partners[aj.id] === sj.id && s.partners[sj.id] === aj.id, 'two players are partners without picking');
  tv.send({ t: 'h', a: 'start' });
  s = await tv.until(x => x.game && x.game.phase === 'intro');
  const g0 = s.game;
  ok(g0.band.lo === 2 && g0.band.hi === 2, 'one round at Steamy is played at Steamy');
  ok(g0.players[aj.id].mates.join() === sj.id && g0.players[sj.id].mates.join() === aj.id, 'and they play as partners');
  const ids = Object.keys(g0.players);
  const cardsOK = ids.every(id => { const c = g0.players[id].card; return c.length === 25 && c[12] === 0 && new Set(c).size === 25 && c.every(x => x === 0 || g0.squares[x]); });
  ok(cardsOK, 'each card is 24 different squares from the round plus the free kiss');
  const heats = Object.values(g0.squares).map(q => q.heat);
  ok(Object.keys(g0.squares).length === 48 && heats.every(h => h === 2), 'the round draws 48 squares, all at its heat');
  const kinds = Object.values(g0.squares).map(q => q.kind);
  ok(kinds.filter(k => k === 'c').length === 24, 'half confessions, half things to do');
  ok(g0.players[aj.id].card.join() !== g0.players[sj.id].card.join(), 'each player has a different card');
  tv.send({ t: 'h', a: 'skip' });
  s = await tv.until(x => x.game.phase === 'call');
  const call1 = s.game.call;
  const holders = ids.filter(id => s.game.players[id].card.includes(call1.sid));
  ok(call1.tasks.reduce((n, t) => n + t.pids.length, 0) === holders.length, 'everyone who has the square owes it something');
  const phones = { [aj.id]: alex, [sj.id]: sam };
  // Find a confession for the rules checks.
  let guard = 0;
  while (!(tv.state.game.call.tasks.some(t => t.kind === 'c')) && guard++ < 40) {
    await playCall(tv, phones, 'have');
    if (tv.state.game.phase !== 'call') break;
    const n = tv.state.game.call.n;
    tv.send({ t: 'h', a: 'next' });
    await tv.until(x => x.game.phase !== 'call' || x.game.call.n > n);
  }
  if (tv.state.game.phase === 'call') {
    const t = tv.state.game.call.tasks.find(x => x.kind === 'c');
    const owner = t.pids[0], other = owner === aj.id ? sj.id : aj.id;
    phones[other].send({ t: 'answer', task: t.n, a: 'have' });
    await sleep(150);
    ok(tv.state.game.call.tasks[t.n].state === 'ask', 'only the player with the confession can own up to it');
    phones[owner].send({ t: 'answer', task: t.n, a: 'dare' });
    s = await tv.until(x => x.game.call.tasks[t.n].state === 'dare');
    const tt = s.game.call.tasks[t.n];
    const dq = s.game.squares[tt.dare];
    ok(tt.with === other && !tt.spun && dq && dq.kind === 'd' && dq.heat === 2 && Deck.dares.some(d => d.id === tt.dare), '“Never, dare me” turns it into a dare from this heat, to do with your partner');
    phones[other].send({ t: 'answer', task: t.n, a: 'done' });
    s = await tv.until(x => x.game.call.tasks[t.n].state === 'done');
    const sq = s.game.players[owner].card.indexOf(t.sid);
    ok(s.game.players[owner].marks[sq], 'the partner can mark the dare done, and the square is daubed');
  }
  s = await playRound(tv, phones, 'have');
  ok(s.game.phase === 'bingo', 'a good couple gets a bingo');
  const w = s.game.bingo.winners[0];
  ok(Spicy.distance(Spicy.patternById('line'), s.game.players[w].marks).away === 0, 'the winner really has a line');
  const pz = s.game.bingo.prizes[w];
  ok(pz.choices.length === 3 && pz.from && pz.from !== w, 'the winner gets three prizes to pick from, delivered by their partner');
  const loser = w === aj.id ? sj.id : aj.id;
  if (s.game.bingo.winners.length === 1) {
    phones[loser].send({ t: 'prize', pid: w, prize: pz.choices[0].id });
    await sleep(150);
    ok(!tv.state.game.bingo.prizes[w].pick, 'only the winner picks the prize');
  } else ok(true, 'both of you won (skipped the picker check)');
  for (const id of s.game.bingo.winners) phones[id].send({ t: 'prize', pid: id, prize: s.game.bingo.prizes[id].choices[1].id });
  s = await tv.until(x => x.game.bingo && Object.values(x.game.bingo.prizes).every(z => z.pick));
  for (const id of s.game.bingo.winners) phones[s.game.bingo.prizes[id].from].send({ t: 'prizeDone', pid: id });
  s = await tv.until(x => x.game.phase === 'roundOver');
  ok(s.game.round.winners.length >= 1, 'once the prize is delivered the round is over');
  tv.send({ t: 'h', a: 'skip' });
  s = await tv.until(x => x.game.phase === 'gameOver');
  ok(s.game.champions.length >= 1 && s.game.awards.some(a => a.title === 'OPEN BOOK'), 'the night ends with a champion and awards');
  const backup = await tv.wait(m => m.t === 'backup');
  ok(backup.blob && backup.blob.length > 100 && !backup.blob.includes('cougar'), 'the screen holds a sealed copy of the room');

  console.log('Three players, one on the screen, and the bottle');
  tv.send({ t: 'h', a: 'lobby' });
  await tv.until(x => !x.game);
  tv.send({ t: 'h', a: 'addLocal', name: 'Jo', face: '🍒' });
  s = await tv.until(x => x.players.length === 3);
  const jo = s.players.find(p => p.local);
  ok(jo && jo.name === 'JO', 'a player without a phone sits at the screen');
  tv.send({ t: 'h', a: 'settings', settings: { heat: 4, rounds: ['line', 'x'] } });
  tv.send({ t: 'h', a: 'start' });
  s = await tv.until(x => x.game && x.game.phase === 'intro');
  ok(s.game.heats.join() === '2,4' && s.game.band.hi === 2, 'two rounds up to X-rated: Steamy, then X-rated');
  ok(Object.values(s.game.players).every(p => p.mates.length === 2), 'the odd one out makes a three with a pair');
  tv.send({ t: 'h', a: 'skip' });
  phones[jo.id] = null;
  let sawBottle = false, sawScreenTask = false;
  await tv.until(x => x.game.phase === 'call');
  for (let i = 0; i < 40 && !(sawBottle && sawScreenTask); i++) {
    let st = await tv.until(x => x.game.phase === 'call' || x.game.phase === 'bingo' || x.game.phase === 'roundOver' || x.game.phase === 'gameOver');
    if (st.game.phase === 'gameOver') break;
    if (st.game.phase !== 'call') { tv.send({ t: 'h', a: 'skip' }); await sleep(100); continue; }
    const c = tv.state.game.call;
    for (const t of c.tasks) {
      if (t.kind === 'a' && t.spun && t.with && !t.pids.includes(t.with)) sawBottle = true;
      if (t.pids.includes(jo.id) || t.with === jo.id) sawScreenTask = true;
    }
    await playCall(tv, phones, 'have');
    if (tv.state.game.phase !== 'call') continue;
    const n = tv.state.game.call.n;
    tv.send({ t: 'h', a: 'next' });
    await tv.until(x => x.game.phase !== 'call' || x.game.call.n > n);
  }
  ok(sawBottle, 'with three, the bottle picks who you do it with');
  ok(sawScreenTask, 'the screen player gets squares too, and the screen answers for them');
  // Cool it down from a phone.
  await tv.until(x => x.game.phase !== 'gameOver');
  for (let k = tv.state.game.cap; k > 1; k--) { sam.send({ t: 'cool' }); await tv.until(x => x.game.cap === k - 1); }
  s = tv.state;
  ok(s.game.cap === 1 && s.game.band.hi === 1, 'anyone can turn the night all the way down to Flirty');
  ok(Object.values(s.game.players).some(p => p.cooled.some(Boolean)), 'Steamy squares already on the cards are iced over');
  const hot = Object.entries(s.game.players).every(([id, p]) => p.card.every((sid, i) => !sid || (s.game.squares[sid] && s.game.squares[sid].heat <= s.game.cap) || p.marks[i]));
  ok(hot, 'cooling down daubs every square hotter than the new heat');
  ok(s.fx.some(f => f.type === 'cooled' && !f.pid), 'nobody is told who asked');
  tv.send({ t: 'h', a: 'endGame' });
  s = await tv.until(x => x.game.phase === 'gameOver');
  ok(true, 'ending early goes to the standings');

  console.log('A restart, restored from the screen’s copy');
  const last = await tv.wait(m => m.t === 'backup').catch(() => backup);
  const code = tv.state.code;
  tv.ws.close(); alex.ws.close(); sam.ws.close();
  await stop();
  await boot();
  const tv2 = await client(pass);
  tv2.send({ t: 'watch', code, token: created.token });
  e = await tv2.wait(m => m.t === 'error');
  ok(e.code === 'noroom' && e.wait, 'after a restart the room is missing at first');
  tv2.send({ t: 'restore', code, token: 'wrong', blob: last.blob });
  e = await tv2.wait(m => m.t === 'error');
  ok(e.code === 'noroom', 'a copy without the screen’s key is refused');
  tv2.send({ t: 'restore', code, token: created.token, blob: last.blob });
  const back = await tv2.wait(m => m.t === 'watching');
  ok(back.restored && back.admin, 'the screen brings the room back');
  const alex2 = await client(roomPass);
  alex2.send({ t: 'rejoin', code, token: aj.token });
  ok((await alex2.wait(m => m.t === 'joined')).id === aj.id, 'a phone rejoins its seat after the restart');
  tv2.ws.close(); alex2.ws.close();

  console.log('Phones only');
  const p1 = await client(pass);
  p1.send({ t: 'create', as: 'phone', name: 'Riley', settings: { heat: 1, rounds: ['corners'] } });
  const pc = await p1.wait(m => m.t === 'created');
  const pj = await p1.wait(m => m.t === 'joined');
  s = await p1.until(x => x.me && x.me.admin);
  ok(s.me.isCaptain && s.code === pc.code, 'a phone can start a room and run it');
  const p2 = await client(pass);
  p2.send({ t: 'join', code: pc.code, name: 'Casey' });
  const p2j = await p2.wait(m => m.t === 'joined');
  await p1.until(x => x.players.length === 2);
  p1.send({ t: 'h', a: 'start' });
  s = await p1.until(x => x.game && x.game.phase === 'intro');
  ok(Object.values(s.game.squares).every(q => q.heat === 1), 'Flirty means Flirty all night');
  p2.send({ t: 'h', a: 'skip' });
  await sleep(150);
  ok(p1.state.game.phase === 'intro', 'only the captain runs the night');
  p1.send({ t: 'h', a: 'skip' });
  await p1.until(x => x.game.phase === 'call');
  const ph = { [pj.id]: p1, [p2j.id]: p2 };
  // Phones only: the captain's phone acts as the screen for the helper.
  const runner = { state: null, send: m => p1.send(m), until: (pr, ms) => p1.until(pr, ms) };
  Object.defineProperty(runner, 'state', { get: () => p1.state });
  s = await playRound(runner, ph, 'have');
  ok(s.game.phase === 'bingo', 'a phones-only night plays to a bingo');
  const bk = await p1.wait(m => m.t === 'backup');
  ok(!!bk.blob, 'the phone that started the room keeps the sealed copy');
  p1.send({ t: 'cool' });
  await sleep(150);
  ok(p1.state.game.cap === 1, 'Flirty can’t be cooled any further');
  p1.ws.close(); p2.ws.close();

  console.log('Partners, and a fresh card every round');
  const q = [];
  for (const n of ['Ana', 'Ben', 'Cat', 'Dev']) q.push(await client(pass));
  q[0].send({ t: 'create', as: 'phone', name: 'Ana', settings: { heat: 4, rounds: ['line', 'corners', 'heart', 'x', 'two'] } });
  const qc = await q[0].wait(m => m.t === 'created');
  const qid = [(await q[0].wait(m => m.t === 'joined')).id];
  for (let i = 1; i < 4; i++) { q[i].send({ t: 'join', code: qc.code, name: ['Ana', 'Ben', 'Cat', 'Dev'][i] }); qid.push((await q[i].wait(m => m.t === 'joined')).id); }
  s = await q[0].until(x => x.players.length === 4);
  ok(Object.keys(s.partners).length === 0, 'with four, nobody is paired until they pick');
  q[0].send({ t: 'partner', id: qid[2] });
  s = await q[0].until(x => x.partners[qid[0]] === qid[2]);
  ok(s.partners[qid[2]] === qid[0], 'tapping someone makes you partners');
  q[1].send({ t: 'h', a: 'shufflePartners' });
  await sleep(150);
  ok(q[0].state.partners[qid[0]] === qid[2], 'only the captain can shuffle partners');
  q[0].send({ t: 'h', a: 'shufflePartners' });
  s = await q[0].until(x => Object.keys(x.partners).length === 4);
  ok(true, 'the captain can shuffle everyone into pairs');
  q[0].send({ t: 'partner', id: qid[2] });
  await q[0].until(x => x.partners[qid[0]] === qid[2]);
  q[0].send({ t: 'h', a: 'start' });
  s = await q[0].until(x => x.game && x.game.phase === 'intro');
  ok(s.game.players[qid[0]].mates.join() === qid[2] && s.game.players[qid[1]].mates.join() === qid[3], 'the night starts with those partners');
  ok(s.game.heats.join() === '1,2,3,4,4', 'five rounds warm up from Flirty and finish at X-rated');
  const seen = new Set();
  let clash = false, heatOK = true, nobody = 0, partial = 0, calls = 0, partnerTask = true;
  for (let ri = 0; ri < 5; ri++) {
    s = await q[0].until(x => x.game && x.game.ri === ri && x.game.phase === 'intro', 6000);
    const want = s.game.heats[ri];
    if (s.game.band.hi !== want || !Object.values(s.game.squares).every(x => x.heat === want || (ri >= 3 && x.heat === 3))) heatOK = false;
    for (const id of qid) for (const sid of s.game.players[id].card) { if (!sid) continue; if (seen.has(sid)) clash = true; }
    for (const sid of Object.keys(s.game.squares)) seen.add(Number(sid));
    q[0].send({ t: 'h', a: 'skip' });
    let lastN = 0;
    for (;;) {
      s = await q[0].until(x => x.game.phase === 'call' ? !!(x.game.call && x.game.call.n !== lastN) : x.game.phase !== 'intro', 6000);
      if (s.game.phase !== 'call') break;
      const c = s.game.call, holders = qid.filter(id => s.game.players[id].card.includes(c.sid));
      calls++;
      if (!holders.length) nobody++; else if (holders.length < 4) partial++;
      for (const t of c.tasks) if (t.kind === 'a' && t.with && s.game.players[t.pids[0]].mates[0] !== t.with) partnerTask = false;
      lastN = c.n;
      q[0].send({ t: 'h', a: 'skip' });
    }
    if (q[0].state.game.phase === 'roundOver') q[0].send({ t: 'h', a: 'skip' });
  }
  ok(!clash, 'no square comes back in a later round');
  ok(heatOK, 'each round is played at its own heat (the two X-rated rounds top up with leftover Spicy)');
  ok(nobody > 0 && partial > 0, 'like real bingo, some squares are on nobody’s card and most are on only some (' + nobody + ' on nobody’s)');
  ok(partnerTask, 'things to do are always done with your partner');
  s = await q[0].until(x => x.game.phase === 'gameOver', 6000);
  ok(s.game.history.length === 5, 'all five rounds were played');
  q.forEach(c => c.ws.close());

  console.log('Limits, your own squares, swaps, timers, pause, and dropping out');
  const e1 = await client(pass);
  e1.send({ t: 'create', as: 'phone', name: 'Kai', settings: { heat: 4, rounds: ['line', 'corners'] } });
  const ec = await e1.wait(m => m.t === 'created');
  const k1 = await e1.wait(m => m.t === 'joined');
  let e2 = await client(pass);
  e2.send({ t: 'join', code: ec.code, name: 'Lee' });
  let k2 = await e2.wait(m => m.t === 'joined');
  await e1.until(x => x.players.length === 2);
  // Lee drops in the lobby and comes back by name: same seat.
  e2.ws.terminate();
  s = await e1.until(x => x.players.some(p => p.id === k2.id && !p.on));
  ok(s.players.length === 2, 'a phone that drops in the lobby keeps its seat');
  e2 = await client(pass);
  e2.send({ t: 'join', code: ec.code, name: 'Lee' });
  const k2b = await e2.wait(m => m.t === 'joined');
  ok(k2b.id === k2.id, 'and gets it back by typing the same name');
  e1.send({ t: 'limits', ids: ['oral', 'nonsense'] });
  s = await e1.until(x => x.me.limits.length === 1);
  ok(s.me.limits.join() === 'oral' && !JSON.stringify(e2.state).includes('"oral"]') , 'limits are kept, and only the player sees their own');
  e1.send({ t: 'custom', a: 'add', kind: 'c', heat: 1, card: 'I have kissed someone in a lift' });
  e1.send({ t: 'custom', a: 'add', kind: 'a', heat: 1, card: 'Lift kiss', todo: 'Kiss your partner like the doors are about to open.', secs: 30 });
  e2.send({ t: 'custom', a: 'add', kind: 'd', heat: 1, todo: 'Sing your partner a love song.' });
  s = await e1.until(x => x.customCount === 3);
  ok(s.me.custom.length === 2 && s.me.custom[0].card === 'Kissed someone in a lift', 'players add their own squares; each sees only theirs, and “I have” is tidied off');
  e2.send({ t: 'custom', a: 'del', id: s.me.custom[0].id });
  await sleep(150);
  ok(e1.state.customCount === 3, 'nobody can delete someone else’s square');
  e1.send({ t: 'h', a: 'start' });
  s = await e1.until(x => x.game && x.game.phase === 'intro');
  const mineIds = e1.state.me.custom.map(c => c.id);
  ok(mineIds.every(id => s.game.squares[id]), 'your own squares are in the first round');
  const oralIds = Deck.squares.filter(q => q.tags.includes('oral')).map(q => q.id);
  ok([k1.id, k2.id].every(id => !s.game.players[id].card.some(sid => oralIds.includes(sid))), 'a limit keeps oral off both cards (things to do count for partners too)');
  // Swap a square.
  const c1 = s.game.players[k1.id].card, before = c1[0];
  e1.send({ t: 'swap', s: 0 });
  s = await e1.until(x => x.game.players[k1.id].swaps === 1);
  ok(s.game.players[k1.id].card[0] !== before && !s.game.players[k1.id].card.slice(1).includes(s.game.players[k1.id].card[0]), 'a swap puts a different square on the card');
  e1.send({ t: 'swap', s: 12 });
  e1.send({ t: 'swap', s: 1 }); e1.send({ t: 'swap', s: 2 });
  s = await e1.until(x => x.game.players[k1.id].swaps === 0);
  await sleep(100);
  ok(e1.state.game.players[k1.id].swaps === 0 && e1.state.game.players[k1.id].card[12] === 0, 'two swaps a night, and never the free kiss');
  // Pause.
  e2.send({ t: 'pause', on: true });
  s = await e1.until(x => x.game.paused);
  const left0 = s.game.clock && s.game.clock.left;
  e1.send({ t: 'h', a: 'skip' });
  await sleep(400);
  ok(e1.state.game.phase === 'intro' && e1.state.game.paused, 'anyone can pause, and nothing moves while paused');
  ok(!left0 || Math.abs(e1.state.game.clock.left - left0) < 5, 'the clock stops while paused');
  e1.send({ t: 'pause', on: false });
  s = await e1.until(x => !x.game.paused);
  ok(true, 'anyone can carry on');
  e1.send({ t: 'h', a: 'skip' });
  // Find a task with a timer and start it.
  let timed = null;
  for (let i = 0; i < 60 && !timed; i++) {
    s = await e1.until(x => x.game.phase !== 'intro' && x.game.call, 6000);
    if (s.game.phase !== 'call') break;
    const t = s.game.call.tasks.find(t => t.state === 'act' && s.game.squares[t.sid].secs);
    if (t) { timed = t; break; }
    const n = s.game.call.n;
    e1.send({ t: 'h', a: 'skip' });
    await e1.until(x => x.game.phase !== 'call' || x.game.call.n !== n, 6000);
  }
  if (timed) {
    const who = timed.pids.includes(k2.id) || timed.with === k2.id ? e2 : e1;
    who.send({ t: 'answer', task: timed.n, a: 'timer' });
    s = await e1.until(x => x.game.call.tasks[timed.n].timer);
    const tt = s.game.call.tasks[timed.n].timer;
    ok(tt.secs === s.game.squares[timed.sid].secs && tt.left > 0, 'a timer starts once, for everyone');
  } else ok(false, 'found a square with a timer');
  // Lee's phone goes quiet mid-game; they come back by name to the same card.
  const cardBefore = e1.state.game.players[k2.id].card.join();
  e2.ws.terminate();
  await e1.until(x => x.players.some(p => p.id === k2.id && !p.on));
  e2 = await client(pass);
  e2.send({ t: 'join', code: ec.code, name: 'Lee' });
  const k2c = await e2.wait(m => m.t === 'joined');
  s = await e2.until(x => x.game);
  ok(k2c.id === k2.id && s.game.players[k2.id].card.join() === cardBefore, 'a phone that drops mid-game rejoins the same seat and card');
  e1.ws.close(); e2.ws.close();

  console.log('The deck');
  const sqs = Deck.squares;
  ok([1, 2, 3, 4].every(h => ['c', 'a'].every(k => sqs.filter(q => q.heat === h && q.kind === k).length >= 35)), 'every heat has at least 35 of each kind');
  ok(new Set(sqs.map(q => q.card.toLowerCase())).size === sqs.length, 'no square appears twice, at any heat');
  ok([1, 2, 3, 4].every(h => Deck.dares.filter(d => d.heat === h).length >= 10) && new Set(Deck.dares.map(d => d.todo)).size === Deck.dares.length, 'every heat has its own dares');
  ok(sqs.filter(q => q.kind === 'a').every(q => q.todo), 'every action says what to do');
  ok(Deck.sayOf(sqs.find(q => q.card === 'Made out with a cougar')) === 'I have made out with a cougar', 'a confession reads as “I have…”');
  ok([1, 2, 3, 4].every(h => Deck.prizes.filter(p => p.heat === h).length >= 3), 'every heat has prizes');
  ok(Deck.TOPICS.length >= 8 && Deck.TOPICS.every(t => Deck.squares.some(q => q.tags.includes(t.id))), 'every limit covers some squares');
  ok(Deck.dares.filter(d => d.secs).length >= 30, 'most dares have a timer');

  await stop();
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
main().catch(async e => { console.error(e); await stop(); process.exit(1); });
