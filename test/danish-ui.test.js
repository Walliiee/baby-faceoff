// The game speaks Danish out of the box, and the host can flip every open page to English and back.
// Needs the dev dependency playwright-core and its Chromium; skipped when they are missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeVoices, rawKeys } from '../test-support/browser.js';
import { spokenVariants } from '../public/i18n.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let chromium = null;
try {
  ({ chromium } = await import('playwright-core'));
  fs.accessSync(chromium.executablePath());
} catch {
  chromium = null;
}
const skip = chromium ? false : 'playwright-core or its Chromium is not installed';
const SHOTS = process.env.SHOTS || '';

test('Danish by default, English at the flip of a switch, on every page', { skip, timeout: 90000 }, async (t) => {
  const port = 6000 + Math.floor(Math.random() * 900);
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfo-da-'));
  const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('running') && r()));

  const errors = [];
  const pages = [];
  const watch = (page, who) => {
    pages.push([who, page]);
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${who}: ${m.text()}`));
    page.on('dialog', (d) => d.accept());
  };
  let shotNo = 0;
  const shot = async (page, name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `da-${String(++shotNo).padStart(2, '0')}-${name}.png`), fullPage: name.startsWith('setup') });
  };
  /** No page may show the internal name of a text instead of the text. */
  const noRawKeys = async (when) => {
    for (const [who, page] of pages) assert.deepEqual(rawKeys(await page.locator('body').innerText()), [], `${who} ${when}`);
  };

  // ---- a brand-new game is Danish
  const fresh = await (await fetch(`${base}/api/config`)).json();
  assert.equal(fresh.settings.lang, 'da');
  assert.deepEqual(fresh.kids.map((k) => k.name), ['Barn 1', 'Barn 2', 'Barn 3']);
  const files = [];
  for (let i = 0; i < 6; i++) files.push((await (await fetch(`${base}/api/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.from(`${i}`)]) })).json()).file);
  ['Freja', 'Karl-Emil', 'Bo'].forEach((name, i) => { fresh.kids[i].name = name; });
  fresh.photos = files.map((file, i) => ({ id: `p${i}`, file, kidId: fresh.kids[i % 3].id }));
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', body: JSON.stringify(fresh) })).status, 200);

  const setup = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  watch(setup, 'setup');
  await setup.goto(`${base}/host`);
  await setup.waitForSelector('.kid input[type=text]');
  assert.equal(await setup.locator('html').getAttribute('lang'), 'da');
  assert.deepEqual(await setup.locator('section h2').allTextContents(), ['1Giv spillet et navn', '2Billeder', '3Børnene', '4Spørgsmål', '5Spilleregler', '6Speakerstemme (valgfrit)']);
  assert.equal(await setup.locator('.langs button.on').textContent(), 'Dansk');
  await setup.locator('#make').click();
  await setup.waitForFunction(() => document.getElementById('saved').textContent === 'Gemt ✓');
  const rows = await setup.locator('.q .txt').allTextContents();
  assert.ok(rows.some((r) => r.startsWith('Hvem er den her baby?Svar: ')), rows.join(' | '));
  assert.ok(rows.some((r) => /^Hvilken baby er IKKE (Freja|Karl-Emil|Bo)\?/.test(r)));
  assert.ok(rows.some((r) => r.startsWith('Samme baby – eller to forskellige?Svar: ')));
  assert.match(await setup.locator('#ready').textContent(), /✅ 16 spørgsmål klar til spil/); // 6 photos give 16, fewer than the 20 asked for
  await shot(setup, 'setup');

  // ---- big screen and phones start in Danish too
  const screen = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  watch(screen, 'screen');
  await screen.addInitScript(fakeVoices);
  await screen.goto(`${base}/screen`);
  await screen.waitForSelector('.qr svg');
  const phone = async (who) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    watch(page, who);
    await page.goto(base);
    await page.waitForSelector('.field');
    return page;
  };
  const mormor = await phone('phone 1');
  const waiting = await phone('phone 2'); // stays on the join form
  assert.equal(await mormor.locator('.field').getAttribute('placeholder'), 'Dit navn');
  assert.equal(await mormor.locator('[data-join]').textContent(), 'Vær med');
  await shot(mormor, 'phone-join');
  await mormor.fill('.field', 'Mormor');
  await mormor.locator('[data-join]').click();
  await mormor.waitForSelector('[data-in]');
  assert.equal(await mormor.locator('[data-in]').textContent(), 'Du er med!');
  await screen.waitForFunction(() => document.querySelectorAll('.pchip').length === 1);
  assert.equal(await screen.locator('[data-start]').textContent(), 'Start spillet ▶');
  assert.match(await screen.locator('.joinbox').textContent(), /Scan og vær med/);
  assert.match(await screen.locator('.lobby-right').textContent(), /1 spiller/);
  await shot(screen, 'screen-lobby');
  await noRawKeys('in Danish');

  // ---- flip to English: setup, big screen, the joined phone and the phone on the join form all follow
  await setup.locator('.langs button', { hasText: 'English' }).click();
  await setup.waitForFunction(() => document.getElementById('saved').textContent === 'Saved ✓');
  assert.equal((await setup.locator('section h2').allTextContents())[2], '3The kids');
  assert.ok((await setup.locator('.q .txt').allTextContents()).some((r) => r.startsWith('Who is this baby?Answer: ')));
  await screen.waitForFunction(() => document.querySelector('[data-start]')?.textContent === 'Start game ▶');
  await mormor.waitForFunction(() => document.querySelector('[data-in]')?.textContent === "You're in!");
  await waiting.waitForFunction(() => document.querySelector('[data-join]')?.textContent === "Let's play");
  await noRawKeys('in English');

  // ---- and back to Danish; it sticks after a reload
  await setup.locator('.langs button', { hasText: 'Dansk' }).click();
  await setup.waitForFunction(() => document.getElementById('saved').textContent === 'Gemt ✓');
  await mormor.waitForFunction(() => document.querySelector('[data-in]')?.textContent === 'Du er med!');
  await waiting.waitForFunction(() => document.querySelector('[data-join]')?.textContent === 'Vær med');
  await screen.waitForFunction(() => document.querySelector('[data-start]')?.textContent === 'Start spillet ▶');
  await setup.reload();
  await setup.waitForSelector('.kid input[type=text]');
  assert.equal((await setup.locator('section h2').allTextContents())[2], '3Børnene');

  // ---- one question in Danish, with the announcer
  await screen.locator('[data-start]').click();
  await screen.waitForSelector('.intro');
  const question = await screen.locator('.intro h1').textContent();
  assert.match(await screen.locator('.intro .badge').first().textContent(), /^Spørgsmål 1 af 16$/);
  await screen.waitForSelector('.clock', { timeout: 6000 });
  await mormor.waitForSelector('.answers');
  await shot(screen, 'screen-question');
  await shot(mormor, 'phone-question');
  assert.equal(await mormor.locator('[data-joker=double]').textContent(), '🎲 Dobbelt op');
  await mormor.locator('.ans').first().click();
  await screen.waitForSelector('.revealtext');
  const answer = await screen.locator('.revealtext').textContent();
  assert.match(answer, /^(Det er |Begge er ).+!$|^.+ og .+!$/);
  await mormor.waitForSelector('.result');
  assert.match(await mormor.locator('.result .big').textContent(), /^(Rigtigt!|Ikke helt)$/);
  assert.match(await mormor.locator('.rankcard').textContent(), /Din placering1\./);
  assert.equal(await screen.locator('.controls .btn.primary').textContent(), 'Næste spørgsmål ▶', 'no scoreboard after question 1: straight on');
  await shot(screen, 'screen-reveal');
  await shot(mormor, 'phone-result');
  await noRawKeys('during a Danish game');

  // ---- straight to the podium
  await screen.getByRole('button', { name: 'Afslut spil' }).click();
  await screen.waitForSelector('.awards.show', { timeout: 12000, state: 'attached' }); // one question in: there may be no awards yet
  assert.equal(await screen.locator('.final h1').textContent(), 'Og vinderen er …');
  assert.match(await screen.locator('.step.p1 .sc').textContent(), /^(0|\d\.\d{3}) point$/);
  assert.match(await mormor.locator('h1').textContent(), /^Du blev nr\. 1!$/);
  await shot(screen, 'screen-final');
  await shot(mormor, 'phone-final');
  await noRawKeys('on the podium');

  const said = await screen.evaluate(() => window.__said);
  assert.ok(spokenVariants(question, 'da').includes(said[0][0]), `the question, in one of its wordings: ${said[0][0]}`);
  assert.deepEqual(said.slice(1).map(([text]) => text), [answer, 'Og vinderen er … Mormor!']);
  assert.ok(said.every(([, lang]) => lang === 'da-DK'), 'the announcer uses the Danish voice');
  assert.deepEqual(errors, []);
});
