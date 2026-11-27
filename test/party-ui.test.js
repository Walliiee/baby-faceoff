// A whole party in real browser pages: the big screen plus phones, played from the lobby to the podium.
// Set SHOTS=/some/folder to save a screenshot of every step.
// Needs the dev dependency playwright-core and its Chromium; skipped when they are missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeVoices } from '../test-support/browser.js';
import { SPOKEN } from '../public/i18n.js';

let chromium = null;
try {
  ({ chromium } = await import('playwright-core'));
  fs.accessSync(chromium.executablePath());
} catch {
  chromium = null;
}
const skip = chromium ? false : 'playwright-core or its Chromium is not installed';
const SHOTS = process.env.SHOTS || '';

test('a full game on the big screen and four phones', { skip, timeout: 120000 }, async (t) => {
  const port = 5000 + Math.floor(Math.random() * 900);
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfo-party-'));
  const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('running') && r()));

  const errors = [];
  const watch = (page, who) => {
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
    page.on('dialog', (d) => d.accept());
  };
  let shotNo = 0;
  const shot = async (page, name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${String(++shotNo).padStart(2, '0')}-${name}.png`) });
  };

  // ---- build a quiz: 3 kids, made-up pictures (tall and wide), 4 questions
  const setupPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  watch(setupPage, 'setup');
  await setupPage.goto(`${base}/host`);
  const pics = [['Freja baby 1', '#e8573f', 900, 1200], ['Karl baby 1', '#1f9e89', 1600, 1000], ['Bo baby 1', '#e0a100', 1000, 1000],
    ['Freja baby 2', '#b8432f', 1600, 1000], ['Karl baby 2', '#14705f', 900, 1200], ['Bo baby 2', '#a87900', 900, 1200],
    ['Freja now', '#e8573f', 1200, 1600], ['Karl now', '#1f9e89', 1600, 1200], ['Bo now', '#e0a100', 1200, 1600],
    ['Freja + Karl', '#7b4fd6', 1600, 1000], ['A friend', '#5d566f', 1000, 1000]];
  const files = await setupPage.evaluate(async (list) => {
    const out = [];
    for (const [label, color, w, hgt] of list) {
      const c = document.createElement('canvas');
      c.width = w; c.height = hgt;
      const g = c.getContext('2d');
      g.fillStyle = color; g.fillRect(0, 0, w, hgt);
      g.fillStyle = '#fff'; g.font = `bold ${Math.round(w / 9)}px sans-serif`; g.textAlign = 'center';
      g.fillText(label, w / 2, hgt / 2);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8));
      const res = await fetch('/api/upload', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob });
      out.push((await res.json()).file);
    }
    return out;
  }, pics);
  const cfg = await (await fetch(`${base}/api/config`)).json();
  ['Freja', 'Karl-Emil', 'Bo'].forEach((name, i) => { cfg.kids[i].name = name; cfg.kids[i].nowPhoto = files[6 + i]; });
  cfg.title = 'Baby Quiz';
  cfg.settings.scoreboardEvery = 1; // walk through the scoreboard after every question
  cfg.settings.lang = 'en'; // this test reads the English texts; test/danish-ui.test.js covers Danish
  cfg.photos = files.slice(0, 6).map((file, i) => ({ id: `p${i}`, file, kidId: cfg.kids[i % 3].id }));
  cfg.photos.push({ id: 'duo', file: files[9], kidId: cfg.kids[0].id, kidId2: cfg.kids[1].id }, { id: 'friend', file: files[10], friend: true });
  cfg.questions = [
    { id: 'q1', type: 'kid', photoId: 'p0' },
    { id: 'q2', type: 'pick', kidId: cfg.kids[1].id, photoIds: ['p2', 'p1', 'p0'] },
    { id: 'q3', type: 'custom', text: 'Who slept through the night first?', options: ['Freja', 'Karl-Emil', 'Bo', 'None of them, ever'], correct: 3 },
    { id: 'q5', type: 'kid', photoId: 'p2', blur: true },
    { id: 'q6', type: 'odd', kidId: cfg.kids[0].id, photoIds: ['p0', 'p1', 'p3'] },
    { id: 'q7', type: 'same', photoIds: ['p0', 'p3'] },
    { id: 'q8', type: 'same', photoIds: ['p1', 'p2'] },
    { id: 'q9', type: 'kid', photoId: 'duo' },
    { id: 'q10', type: 'kid', photoId: 'friend' },
    { id: 'q4', type: 'kid', photoId: 'p4', double: true },
  ];
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', body: JSON.stringify(cfg) })).status, 200);
  await setupPage.reload();
  await setupPage.waitForSelector('.q');
  await shot(setupPage, 'setup');
  await setupPage.screenshot(SHOTS ? { path: path.join(SHOTS, '00-setup-full.png'), fullPage: true } : {});

  // ---- big screen and phones
  const screen = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  watch(screen, 'screen');
  await screen.addInitScript(fakeVoices);
  await screen.goto(`${base}/screen`);
  await screen.waitForSelector('.qr svg');
  const phone = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    watch(page, name);
    await page.goto(base);
    await page.fill('.field', name);
    return page;
  };
  const join = async (page) => { await page.getByRole('button', { name: "Let's play" }).click(); };
  const phones = [];
  for (const name of ['Grandma', 'Uncle Bo', 'Lily']) phones.push(await phone(name));
  await shot(phones[0], 'phone-join');
  for (const p of phones) { await join(p); await p.waitForSelector('text=You\'re in!'); }
  const [g, u, l] = phones;
  await screen.waitForFunction(() => document.querySelectorAll('.pchip').length === 3);
  await shot(screen, 'screen-lobby');
  await shot(g, 'phone-lobby');

  const settle = () => screen.waitForTimeout(650); // the keyboard ignores "next" for a moment after each step
  const onScreen = (sel) => screen.locator(sel).count();

  // ---- Q1: "Who is this baby?"
  await screen.getByRole('button', { name: /Start game/ }).click();
  await screen.waitForSelector('.intro');
  await shot(screen, 'screen-intro');
  await settle();
  await screen.keyboard.press('Space'); // "Go now"
  await screen.waitForSelector('.clock');
  await screen.waitForTimeout(500);
  assert.equal(await onScreen('.clock'), 1, 'one press of Space opens the question and does not also close it');
  await g.waitForSelector('.answers');
  await shot(screen, 'screen-question-kid');
  await shot(g, 'phone-question-kid');
  const fits = await g.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  assert.ok(fits[0] <= fits[1], `photo, answers and jokers fit on one phone screen (${fits})`);
  await u.getByRole('button', { name: /50\/50/ }).click();
  await u.waitForSelector('.ans.removed');
  await shot(u, 'phone-fifty');
  await g.locator('.ans').nth(0).click();
  await g.waitForSelector('text=Locked in!');
  await shot(g, 'phone-locked');
  await u.locator('.ans').nth(0).click();
  await l.locator('.ans').nth(1).click();
  await screen.waitForSelector('.revealtext');
  await screen.waitForTimeout(1300);
  await shot(screen, 'screen-reveal-then-now');
  await g.waitForSelector('.result.good');
  await l.waitForSelector('.result.bad');
  await shot(g, 'phone-result-good');
  await shot(l, 'phone-result-bad');

  // a guest who arrives while the answer is on screen gets in straight away
  const late = await phone('Late Lars');
  await join(late);
  await late.waitForSelector('header.me .name', { timeout: 3000 });
  assert.equal(await late.locator('header.me .name').textContent(), 'Late Lars');
  await shot(late, 'phone-late-joiner');

  // two quick presses move one step, not two
  await settle();
  await screen.keyboard.press('Space');
  await screen.waitForTimeout(60);
  await screen.keyboard.press('Space');
  await screen.waitForTimeout(400);
  assert.equal(await onScreen('.lb'), 1, 'a double press on the answer shows the scoreboard, not the next question');
  await screen.waitForTimeout(1600);
  await shot(screen, 'screen-scoreboard');
  await shot(g, 'phone-scoreboard');

  // holding the key down moves one step, not through the whole next question
  await settle();
  for (let i = 0; i < 6; i++) await screen.keyboard.down('Space');
  await screen.keyboard.up('Space');
  await screen.waitForTimeout(300);
  assert.equal(await onScreen('.revealtext'), 0, 'holding Space does not skip the next question');
  assert.equal(await onScreen('.intro'), 1, 'holding Space lands on the next question\'s intro');

  // ---- Q2: "Which baby is Karl-Emil?" (photos as answers; the right one is B)
  await screen.waitForSelector('.picks', { timeout: 6000 });
  await g.waitForSelector('.answers');
  await shot(screen, 'screen-question-pick');
  await shot(g, 'phone-question-pick');
  await g.locator('.ans').nth(1).click();
  await u.locator('.ans').nth(1).click();
  await l.locator('.ans').nth(1).click();
  await late.locator('.ans').nth(0).click();
  await screen.waitForSelector('.revealtext');
  await screen.waitForTimeout(1300);
  await shot(screen, 'screen-reveal-pick');
  await settle();
  await screen.keyboard.press('Enter');
  await screen.waitForSelector('.lb');
  await settle();
  await screen.keyboard.press('ArrowRight');

  // ---- Q3: own question with four answers; nobody answers and the host stops the clock
  await screen.waitForSelector('.clock', { timeout: 6000 });
  await g.waitForSelector('.answers');
  await shot(screen, 'screen-question-custom');
  await shot(g, 'phone-question-custom');
  // no photo in this question: the four answers fill the phone
  const tiles = await g.locator('.answers').boundingBox();
  assert.ok(tiles.height > 844 * 0.5, `answer tiles are ${Math.round(tiles.height)}px of an 844px screen`);
  const whole = await g.evaluate(() => [document.documentElement.scrollHeight, innerHeight]);
  assert.ok(whole[0] <= whole[1], 'and nothing is pushed off the screen');
  await settle();
  await screen.keyboard.press('Space'); // "Stop the clock"
  await screen.waitForSelector('.revealtext');
  assert.match(await screen.locator('.fastest').textContent(), /Nobody got this one/);
  await g.waitForSelector('.result.none');
  await shot(screen, 'screen-reveal-nobody');
  await shot(g, 'phone-result-none');
  const everyone = [g, u, l, late];
  const scoreboardThenNext = async () => {
    await settle();
    await screen.keyboard.press('Space');
    await screen.waitForSelector('.lb');
    await settle();
    await screen.keyboard.press('Space');
    await screen.waitForSelector('.clock', { timeout: 6000 });
    await g.waitForSelector('.answers');
  };
  const allAnswer = async (i) => {
    for (const p of everyone) await p.locator('.ans').nth(i).click();
    await screen.waitForSelector('.revealtext');
    await screen.waitForTimeout(1300);
  };
  const blurOf = (page, sel) => page.locator(sel).evaluate((el) => getComputedStyle(el).filter);

  // ---- blurry round: a smudge on the screen and on the phones, sharp again at the reveal
  await scoreboardThenNext();
  await screen.waitForTimeout(300);
  assert.match(await blurOf(screen, '.media > img'), /blur\(\d/, 'photo is blurred on the big screen');
  assert.match(await blurOf(g, '.qimg'), /blur\(\d/, 'photo is blurred on the phone');
  await shot(screen, 'screen-question-blurry');
  await shot(g, 'phone-question-blurry');
  await allAnswer(2);
  assert.equal(await blurOf(screen, '.thennow img >> nth=0'), 'none', 'photo is sharp at the reveal');
  assert.equal(await screen.locator('.revealtext').textContent(), "It's Bo!");

  // ---- odd one out: two Frejas and a Karl-Emil
  await scoreboardThenNext();
  assert.equal(await screen.locator('.qtop h1').textContent(), 'Which baby is NOT Freja?');
  await shot(screen, 'screen-question-odd');
  await shot(g, 'phone-question-odd');
  await allAnswer(1);
  assert.equal(await screen.locator('.revealtext').textContent(), "That's Karl-Emil!");
  await shot(screen, 'screen-reveal-odd');

  // ---- same baby or two different: once the same, once different
  await scoreboardThenNext();
  assert.equal(await screen.locator('.thennow img').count(), 2);
  assert.equal(await screen.locator('.thennow figcaption').count(), 0, 'no names under the photos before the answer');
  await shot(screen, 'screen-question-same');
  await shot(g, 'phone-question-same');
  await allAnswer(0);
  assert.equal(await screen.locator('.revealtext').textContent(), 'Both are Freja!');
  await shot(screen, 'screen-reveal-same');
  await scoreboardThenNext();
  await allAnswer(1);
  assert.equal(await screen.locator('.revealtext').textContent(), 'Karl-Emil and Bo!');
  assert.deepEqual(await screen.locator('.thennow figcaption').allTextContents(), ['Karl-Emil', 'Bo']);
  await shot(screen, 'screen-reveal-different');
  await g.waitForSelector('.result.good');

  // ---- a photo of two kids: the answers are pairs
  await scoreboardThenNext();
  assert.equal(await screen.locator('.qtop h1').textContent(), 'Who are these two?');
  assert.deepEqual(await screen.locator('.tile .lab').allTextContents(), ['Freja and Karl-Emil', 'Freja and Bo', 'Karl-Emil and Bo']);
  await shot(screen, 'screen-question-two-kids');
  await shot(g, 'phone-question-two-kids');
  await allAnswer(0);
  assert.equal(await screen.locator('.revealtext').textContent(), "It's Freja and Karl-Emil!");

  // ---- a photo of a friend: the right answer is "None of them"
  await scoreboardThenNext();
  assert.deepEqual(await screen.locator('.tile .lab').allTextContents(), ['Freja', 'Karl-Emil', 'Bo', 'None of them']);
  await shot(screen, 'screen-question-friend');
  await shot(g, 'phone-question-friend');
  await allAnswer(3);
  assert.equal(await screen.locator('.revealtext').textContent(), "None of them: it's a friend!");
  await shot(screen, 'screen-reveal-friend');

  // ---- last question, double points, then the podium
  await scoreboardThenNext();
  await shot(screen, 'screen-question-double');
  await g.locator('.ans').nth(1).click();
  await u.locator('.ans').nth(1).click();
  await l.locator('.ans').nth(1).click();
  await late.locator('.ans').nth(2).click();
  await screen.waitForSelector('.revealtext');
  await screen.waitForTimeout(1300);
  await shot(screen, 'screen-reveal-tall-then-wide-now');
  await screen.keyboard.press('Space');
  await screen.waitForSelector('.final');
  await screen.waitForSelector('.awards.show', { timeout: 12000 });
  await screen.waitForTimeout(900);
  await shot(screen, 'screen-final');
  await g.waitForSelector('.podium-mini');
  await shot(g, 'phone-final');
  assert.match(await screen.locator('.step.p1 .nm').textContent(), /Grandma/);

  // the announcer read the questions, the answers and the winner, with an English voice
  const said = await screen.evaluate(() => window.__said);
  const lines = said.map(([text]) => text);
  // "Who is this baby?" came up four times (plain, blurry, the friend, the last one): said in
  // different words, never the same way twice in a row
  const asked = lines.filter((x) => SPOKEN.en.q_kid.includes(x));
  assert.equal(asked.length, 4, `announcer lines: ${lines.join(' | ')}`);
  assert.ok(asked.every((x, i) => i === 0 || x !== asked[i - 1]), `said: ${asked.join(' | ')}`);
  assert.ok(new Set(asked).size >= 2);
  assert.ok(lines.includes("It's Freja!"));
  assert.ok(lines.includes('Which baby is NOT Freja?'));
  assert.ok(lines.includes('And the winner is… Grandma!'));
  assert.ok(said.every(([, lang]) => lang === 'en-US'));

  assert.deepEqual(errors, [], 'no errors on any page during the game');
});
