// Starts the real server and plays a full game over WebSockets: host + 3 phones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function client(pathname) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}${pathname}`);
  const msgs = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    msgs.push(m);
    for (const w of waiters.slice()) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  return {
    ws, msgs,
    ready: new Promise((r) => ws.on('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    waitFor: (pred, ms = 5000) => new Promise((resolve, reject) => {
      const hit = msgs.slice().reverse().find(pred);
      if (hit) return resolve(hit);
      const w = { pred, resolve };
      waiters.push(w);
      setTimeout(() => reject(new Error('timeout waiting for message')), ms);
    }),
    clear: () => msgs.splice(0),
  };
}
const phase = (p) => (m) => m.type === 'state' && m.state.phase === p;
// the answer to one particular question: a late message about the previous question must not be mistaken for it
const revealOf = (index) => (m) => phase('reveal')(m) && m.state.question.index === index;

test('full game over the network', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfo-'));
  const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('running') && r()));

  // pages
  for (const p of ['/', '/host', '/screen', '/player.js', '/style.css']) assert.equal((await fetch(BASE + p)).status, 200, p);
  assert.equal((await fetch(`${BASE}/../server.js`)).status, 404);

  // upload 3 photos, configure kids + questions
  const files = [];
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${BASE}/api/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.from(`${i}`)]) });
    assert.equal(r.status, 200);
    files.push((await r.json()).file);
  }
  assert.equal((await fetch(`${BASE}/uploads/${files[0]}`)).status, 200);
  assert.equal((await fetch(`${BASE}/api/upload`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' })).status, 415);
  const cfg = await (await fetch(`${BASE}/api/config`)).json();
  const [a, b, c] = cfg.kids;
  cfg.photos = files.map((file, i) => ({ id: `p${i}`, file, kidId: cfg.kids[i].id }));
  cfg.questions = [
    { id: 'q1', type: 'kid', photoId: 'p0' },
    { id: 'q2', type: 'pick', kidId: b.id, photoIds: ['p2', 'p1', 'p0'], double: true },
    { id: 'q3', type: 'custom', text: 'Who was born first?', options: [a.name, c.name], correct: 1 },
  ];
  cfg.settings.timeLimit = 10;
  cfg.settings.lang = 'en';
  cfg.settings.scoreboardEvery = 1;
  const put = await fetch(`${BASE}/api/config`, { method: 'PUT', body: JSON.stringify(cfg) });
  assert.equal(put.status, 200);
  const check = await (await fetch(`${BASE}/api/check`)).json();
  assert.deepEqual(check, { playable: 3, warnings: [], bad: [], duplicates: [] });
  const info = await (await fetch(`${BASE}/api/join-info`)).json();
  assert.match(info.qr, /^<svg/);
  assert.match(info.url, /^http:\/\/.+:\d+\/$/);

  // host + players
  const host = client('/ws/host');
  await host.ready;
  const players = await Promise.all(['Grandma', 'Uncle Bo', 'Lily'].map(async (name, i) => {
    const p = client('/ws');
    await p.ready;
    p.send({ type: 'hello', token: null });
    await p.waitFor((m) => m.type === 'needJoin');
    p.send({ type: 'join', name, avatar: '🦊' });
    const j = await p.waitFor((m) => m.type === 'joined');
    p.token = j.token;
    p.i = i;
    return p;
  }));
  const dup = client('/ws');
  await dup.ready;
  dup.send({ type: 'join', name: 'grandma' });
  assert.equal((await dup.waitFor((m) => m.type === 'joinError')).type, 'joinError');
  dup.ws.close();
  await host.waitFor((m) => m.type === 'state' && m.state.players.length === 3);

  host.send({ type: 'start' });
  await host.waitFor(phase('question'), 6000);

  // Q1 (kid, answer index 0): Grandma right, Uncle Bo uses 50/50 then answers right, Lily wrong
  const [g, u, l] = players;
  g.send({ type: 'answer', choice: 0 });
  u.send({ type: 'joker', kind: 'fifty' });
  const uq = await u.waitFor((m) => m.type === 'state' && m.state.question?.removed?.length === 1);
  assert.notEqual(uq.state.question.removed[0], 0);
  u.send({ type: 'answer', choice: 0 });
  l.send({ type: 'answer', choice: 2 });
  const rev = await host.waitFor(revealOf(0));
  assert.equal(rev.state.question.correct, 0);
  assert.deepEqual(rev.state.question.distribution, [2, 0, 1]);
  assert.equal(rev.state.question.fastest.name, 'Grandma');
  assert.ok(rev.state.question.reveal.text.includes(a.name));
  const gv = await g.waitFor(phase('reveal'));
  assert.equal(gv.state.result.correct, true);
  assert.ok(gv.state.me.score > 1000);
  assert.equal(gv.state.me.rank, 1);

  // Lily's phone drops and comes back with her token
  l.ws.close();
  const l2 = client('/ws');
  await l2.ready;
  l2.send({ type: 'hello', token: l.token });
  await l2.waitFor((m) => m.type === 'joined');
  const lv = await l2.waitFor(phase('reveal'));
  assert.equal(lv.state.me.name, 'Lily');
  assert.equal(lv.state.result.correct, false);
  assert.ok(lv.state.ahead.gap > 0);

  host.clear();
  host.send({ type: 'next' });
  await host.waitFor(phase('leaderboard'));
  host.send({ type: 'next' });
  await host.waitFor(phase('question'), 6000);

  // Q2 (pick, double, correct is index 1): everyone right
  for (const p of [g, u, l2]) p.send({ type: 'answer', choice: 1 });
  const rev2 = await host.waitFor(revealOf(1));
  assert.equal(rev2.state.question.correct, 1);
  assert.equal(rev2.state.question.double, true);
  const gDelta = rev2.state.players.find((p) => p.name === 'Grandma').last.delta;
  assert.ok(gDelta >= 1000 * 2 && gDelta <= 2300, `double-point delta ${gDelta}`);

  host.clear();
  host.send({ type: 'next' });
  await host.waitFor(phase('leaderboard'));
  host.send({ type: 'next' });
  await host.waitFor(phase('question'), 6000);
  // Q3: host stops the clock early; nobody answered
  host.send({ type: 'next' });
  const rev3 = await host.waitFor(revealOf(2));
  assert.deepEqual(rev3.state.question.distribution, [0, 0]);
  host.send({ type: 'next' });
  const fin = await host.waitFor(phase('final'));
  assert.equal(fin.state.players[0].name, 'Grandma');
  assert.ok(fin.state.awards.length >= 2);
  const lf = await l2.waitFor(phase('final'));
  assert.equal(lf.state.podium.length, 3);

  // kick + play again
  host.send({ type: 'kick', id: fin.state.players.find((p) => p.name === 'Uncle Bo').id });
  await u.waitFor((m) => m.type === 'kicked');
  host.send({ type: 'lobby' });
  const lob = await host.waitFor((m) => phase('lobby')(m) && m.state.players.length === 2);
  assert.ok(lob.state.players.every((p) => p.score === 0));

  for (const c of [host, g, u, l2]) c.ws.close();
});
