// The optional ElevenLabs announcer voice, tested against a stand-in for ElevenLabs' servers:
// no real key, no credits, nothing leaves this computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { announcerLines } from '../game.js';
import { spokenVariants } from '../public/i18n.js';

let chromium = null;
try {
  ({ chromium } = await import('playwright-core'));
  fs.accessSync(chromium.executablePath());
} catch {
  chromium = null;
}

/** Answers like ElevenLabs does for the two calls the game makes. Refuses the newest model, to test falling back. */
function fakeElevenLabs() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, body, type = 'application/json') => { res.writeHead(status, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
    if (req.headers['xi-api-key'] !== 'test-key') return send(401, { detail: { status: 'invalid_api_key', message: 'Invalid API key' } });
    if (req.method === 'GET' && url.pathname === '/v2/voices') {
      return send(200, { voices: [{ voice_id: 'v-sara', name: 'Sara', category: 'premade', labels: { gender: 'female', accent: 'danish' } }, { voice_id: 'v-bo', name: 'Bo', category: 'cloned', labels: {} }], has_more: false });
    }
    const tts = url.pathname.match(/^\/v1\/text-to-speech\/(.+)$/);
    if (req.method === 'POST' && tts) {
      let raw = '';
      for await (const c of req) raw += c;
      const body = JSON.parse(raw);
      calls.push({ voice: tts[1], format: url.searchParams.get('output_format'), ...body });
      if (body.model_id === 'eleven_v4') return send(400, { detail: { status: 'model_not_available', message: 'This model is not available on your plan' } });
      if (body.text.includes('FAIL')) return send(429, { detail: { status: 'quota_exceeded', message: 'You have no credits left' } });
      return send(200, Buffer.from(`MP3:${body.text}`), 'audio/mpeg');
    }
    send(404, { detail: 'Not found' });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

test('announcer voice: key in, sentences made, big screen plays them', { timeout: 60000 }, async (t) => {
  const eleven = await fakeElevenLabs();
  const port = 7000 + Math.floor(Math.random() * 900);
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfo-voice-'));
  const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ELEVENLABS_URL: eleven.url }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { srv.kill(); eleven.server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('running') && r()));
  const api = async (pathname, method = 'GET', body) => {
    const res = await fetch(base + pathname, { method, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };

  // a small Danish quiz: three kids, one photo each, one question
  const cfg = (await api('/api/config')).body;
  ['Freja', 'Karl', 'Bo'].forEach((name, i) => { cfg.kids[i].name = name; });
  const up = await fetch(`${base}/api/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from('not really a png') });
  cfg.photos = [{ id: 'p0', file: (await up.json()).file, kidId: cfg.kids[1].id }];
  cfg.questions = [{ id: 'q0', type: 'kid', photoId: 'p0' }];
  assert.equal((await api('/api/config', 'PUT', cfg)).status, 200);

  // ---- before a key: nothing is ready, and nothing has been sent anywhere
  let v = (await api('/api/voice')).body;
  const lines = announcerLines((await api('/api/config')).body);
  // some questions are recorded in several wordings, so there is more to record than there are sentences on screen
  const sentences = lines.flatMap((line) => spokenVariants(line, 'da'));
  assert.equal(sentences.length, lines.length + 10);
  assert.equal(spokenVariants('Hvem er den her baby?', 'da').length, 5);
  assert.deepEqual(spokenVariants('Det er Karl!', 'da'), ['Det er Karl!']);
  assert.deepEqual([v.hasKey, v.ready, v.total], [false, 0, sentences.length]);
  assert.ok(lines.includes('Hvem er den her baby?') && lines.includes('Det er Karl!') && lines.includes('Hvilken baby er IKKE Bo?') && lines.includes('Freja og Karl!') && lines.includes('Og vinderen er …'), lines.join(' | '));
  assert.equal((await api('/api/voice/generate', 'POST', {})).status, 400, 'no key, no generating');
  assert.equal(eleven.calls.length, 0);

  // ---- a wrong key is refused with ElevenLabs' own words; the right one is kept but never shown again
  const bad = await api('/api/voice', 'PUT', { key: 'wrong' });
  assert.deepEqual([bad.status, bad.body.error], [400, 'Invalid API key']);
  assert.equal((await api('/api/voice')).body.hasKey, false);
  const good = await api('/api/voice', 'PUT', { key: 'test-key' });
  assert.equal(good.status, 200);
  assert.equal(good.body.hasKey, true);
  assert.deepEqual((await api('/api/voice/voices')).body.voices.map((x) => [x.id, x.name, x.about]), [['v-sara', 'Sara', 'female, danish'], ['v-bo', 'Bo', '']]);
  for (const p of ['/api/voice', '/api/config', '/api/join-info']) assert.ok(!JSON.stringify((await api(p)).body).includes('test-key'), `${p} must not leak the key`);
  assert.equal((await fetch(`${base}/voice.json`)).status, 404, 'the settings file with the key is not served');
  assert.equal((await fetch(`${base}/voice/../voice.json`)).status, 404);

  // ---- pick a voice, try it, then make everything a few sentences at a time
  await api('/api/voice', 'PUT', { voiceId: 'v-sara', voiceName: 'Sara' });
  const sample = (await api('/api/voice/generate', 'POST', { sample: true })).body;
  assert.match(sample.sample, /^[a-f0-9]{24}\.mp3$/);
  assert.deepEqual(eleven.calls.map((c) => c.model_id), ['eleven_v4', 'eleven_v3'], 'the newest model was refused, the next one worked');
  assert.deepEqual([eleven.calls[1].voice, eleven.calls[1].text, eleven.calls[1].language_code, eleven.calls[1].format], ['v-sara', 'Hvem er den her baby?', 'da', 'mp3_44100_128']);
  for (let guard = 0; guard < 40; guard++) {
    v = (await api('/api/voice/generate', 'POST', { limit: 4 })).body;
    assert.equal(v.failed, null);
    if (v.ready >= v.total) break;
  }
  assert.deepEqual([v.ready, v.total], [sentences.length, sentences.length]);
  assert.equal(v.files['Hvem er den her baby?'].length, 5, 'five recordings of the question that comes up most');
  assert.equal(v.files['Det er Karl!'].length, 1);
  assert.equal(eleven.calls.filter((c) => c.model_id === 'eleven_v4').length, 1, 'the model that worked is remembered');
  assert.equal(eleven.calls.filter((c) => c.model_id === 'eleven_v3').length, sentences.length, 'every sentence was made once, the sample was not made twice');
  assert.ok(eleven.calls.some((c) => c.text === 'Hvem kigger vi på her?'));
  const mp3 = await fetch(`${base}/voice/${v.files['Det er Karl!'][0]}`);
  assert.deepEqual([mp3.status, mp3.headers.get('content-type'), await mp3.text()], [200, 'audio/mpeg', 'MP3:Det er Karl!']);
  assert.equal((await api('/api/voice/generate', 'POST', {})).body.made, 0, 'nothing left to make: no more calls');

  // ---- a new name means new sentences; a failure is reported in ElevenLabs' words and the rest is kept
  const renamed = (await api('/api/config')).body;
  renamed.kids[2].name = 'FAIL';
  await api('/api/config', 'PUT', renamed);
  v = (await api('/api/voice')).body;
  assert.ok(v.ready < v.total && v.ready > 0, `${v.ready} of ${v.total}`);
  const failed = (await api('/api/voice/generate', 'POST', { limit: 8 })).body;
  assert.equal(failed.failed.error, 'You have no credits left');
  renamed.kids[2].name = 'Bo';
  await api('/api/config', 'PUT', { ...renamed, rev: undefined });
  assert.equal((await api('/api/voice')).body.ready, sentences.length, 'the earlier sentences are still there');

  // ---- the big screen plays the made sentence instead of the computer's own voice
  if (!chromium) return t.diagnostic('browser part skipped: playwright-core or its Chromium is not installed');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const screen = await browser.newPage();
  await screen.addInitScript(() => {
    window.__played = [];
    window.__spoken = [];
    window.Audio = class { constructor(src) { this.src = src; } play() { window.__played.push(this.src); return Promise.resolve(); } pause() {} };
    const voices = [{ name: 'Robot', lang: 'da-DK', localService: true }];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => voices, speak: (u) => window.__spoken.push(u.text), cancel() {} } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  });
  await screen.goto(`${base}/screen`);
  await screen.waitForSelector('.qr svg');
  const guest = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((r) => guest.on('open', r));
  guest.send(JSON.stringify({ type: 'join', name: 'Mormor' }));
  await screen.waitForSelector('[data-start]:not([disabled])');
  await screen.locator('[data-start]').click();
  await screen.waitForFunction(() => window.__played.length === 1);
  const asked = (await screen.evaluate(() => window.__played))[0];
  assert.ok(v.files['Hvem er den her baby?'].map((f) => `/voice/${f}`).includes(asked), 'one of the recordings of the question');
  guest.send(JSON.stringify({ type: 'answer', choice: 1 }));
  await screen.waitForSelector('.clock', { timeout: 6000 });
  guest.send(JSON.stringify({ type: 'answer', choice: 1 }));
  await screen.waitForSelector('.revealtext');
  await screen.waitForFunction(() => window.__played.length === 2);
  assert.equal((await screen.evaluate(() => window.__played))[1], `/voice/${v.files['Det er Karl!'][0]}`);
  await screen.waitForTimeout(650); // the keyboard ignores "next" for a moment after each step
  await screen.keyboard.press('Space'); // the only question: on to the podium
  await screen.waitForSelector('.final');
  await screen.waitForFunction(() => window.__played.length === 3, null, { timeout: 12000 });
  assert.equal((await screen.evaluate(() => window.__played))[2], `/voice/${v.files['Og vinderen er …'][0]}`, 'the winner line without a name: a ready-made voice cannot know the guests');
  assert.deepEqual(await screen.evaluate(() => window.__spoken), [], 'the built-in voice stays quiet');
  guest.close();
});

test('announcer voice: the whole thing from the setup page', { skip: chromium ? false : 'playwright-core or its Chromium is not installed', timeout: 60000 }, async (t) => {
  const eleven = await fakeElevenLabs();
  const port = 7900 + Math.floor(Math.random() * 90);
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfo-voice-ui-'));
  const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ELEVENLABS_URL: eleven.url }, stdio: ['ignore', 'pipe', 'inherit'] });
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); srv.kill(); eleven.server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('running') && r()));

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => { window.__played = []; window.Audio = class { constructor(src) { this.src = src; } play() { window.__played.push(this.src); return Promise.resolve(); } }; });
  await page.goto(`${base}/host`);
  await page.waitForSelector('#voicekey');

  // a wrong key: ElevenLabs' answer is shown, and what was typed is still in the box
  await page.fill('#voicekey', 'wrong');
  await page.getByRole('button', { name: 'Gem nøgle' }).click();
  await page.waitForSelector('#voiceerror');
  assert.equal(await page.locator('#voiceerror').textContent(), 'ElevenLabs svarede: Invalid API key');

  await page.fill('#voicekey', 'test-key');
  await page.getByRole('button', { name: 'Gem nøgle' }).click();
  await page.waitForSelector('#voicepick');
  assert.deepEqual(await page.locator('#voicepick option').allTextContents(), ['Vælg en stemme …', 'Sara (female, danish)', 'Bo']);
  assert.equal(await page.locator('#makevoice').isDisabled(), true, 'a voice has to be chosen first');
  await page.selectOption('#voicepick', 'v-sara');
  await page.waitForSelector('#makevoice:not([disabled])');

  await page.getByRole('button', { name: '▶ Prøv stemmen' }).click();
  await page.waitForFunction(() => window.__played.length === 1);
  await page.locator('#makevoice').click();
  await page.waitForFunction(() => /^Alle \d+ sætninger er klar/.test(document.getElementById('voicestatus')?.textContent || ''), null, { timeout: 30000 });
  const status = await (await fetch(`${base}/api/voice`)).json();
  assert.equal(status.ready, status.total);
  assert.equal(status.total, 37, 'recordings for three kids: 27 sentences, 10 of them extra wordings');

  // renaming a kid shows straight away that sentences are missing again
  const name = page.locator('.kid input[type=text]').first();
  await name.click();
  await name.selectText();
  await page.keyboard.type('Freja');
  await page.waitForFunction(() => /^\d+ af \d+ sætninger klar/.test(document.getElementById('voicestatus')?.textContent || ''));
  assert.equal(await name.inputValue(), 'Freja');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.kid input[type=text]')), true, 'typing a name is not interrupted');

  // the key box is never filled in again, and "Glem nøgle" removes it
  assert.equal(await page.locator('#voicekey').count(), 0);
  await page.getByRole('button', { name: 'Glem nøgle' }).click();
  await page.waitForSelector('#voicekey');
  assert.equal((await (await fetch(`${base}/api/voice`)).json()).hasKey, false);
  assert.deepEqual(errors, []);
  if (process.env.SHOTS) await page.locator('#voice').screenshot({ path: path.join(process.env.SHOTS, 'voice-section.png') });
});
