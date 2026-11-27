// Drives the real setup page in a browser. What you type in one section must show up
// in the other sections straight away, without losing your place in the text box.
// Needs the dev dependency playwright-core and its Chromium; skipped when they are missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let chromium = null;
try {
  ({ chromium } = await import('playwright-core'));
  fs.accessSync(chromium.executablePath());
} catch {
  chromium = null;
}
const skip = chromium ? false : 'playwright-core or its Chromium is not installed';

/** Starts the server on its own port and data folder, seeded with 3 kids, 3 tagged photos and 3 questions. */
async function setup(t) {
  const port = 4000 + Math.floor(Math.random() * 900);
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfo-ui-'));
  const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port), DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'inherit'] });
  const browser = await chromium.launch();
  t.after(async () => { await browser.close(); srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('running') && r()));

  const files = [];
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${base}/api/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.from(`${i}`)]) });
    files.push((await r.json()).file);
  }
  const cfg = await (await fetch(`${base}/api/config`)).json();
  const [a] = cfg.kids;
  cfg.settings.lang = 'en'; // these tests read the English texts; test/danish-ui.test.js covers Danish
  cfg.kids.forEach((k, i) => { k.name = `Kid ${i + 1}`; });
  cfg.photos = files.map((file, i) => ({ id: `p${i}`, file, kidId: cfg.kids[i].id }));
  cfg.questions = [
    { id: 'q1', type: 'kid', photoId: 'p0' },
    { id: 'q2', type: 'pick', kidId: a.id, photoIds: ['p2', 'p1', 'p0'] },
    { id: 'q3', type: 'custom', text: 'Old text', options: ['One', 'Two'], correct: 0 },
  ];
  const put = await fetch(`${base}/api/config`, { method: 'PUT', body: JSON.stringify(cfg) });
  assert.equal(put.status, 200);

  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.on('dialog', (d) => d.accept());
    await page.goto(`${base}/host`);
    await page.waitForSelector('.kid input[type=text]');
    return page;
  };
  const serverConfig = async () => (await fetch(`${base}/api/config`)).json();
  return { base, open, serverConfig };
}

const texts = (page, sel) => page.locator(sel).allTextContents();
const saved = (page) => page.waitForFunction(() => document.getElementById('saved').textContent === 'Saved ✓');

test('renaming a kid updates the photo tags, counts and questions at once', { skip }, async (t) => {
  const { open, serverConfig } = await setup(t);
  const page = await open();
  await page.locator('.q', { hasText: 'Old text' }).getByRole('button', { name: 'Edit' }).click();

  const name = page.locator('.kid input[type=text]').first();
  await name.click();
  await name.selectText();
  await page.keyboard.type('Freja', { delay: 15 });

  // no other click, no reload: sections 3 and 4 already show the new name
  assert.equal((await texts(page, '.counts .badge'))[0], 'Freja: 1', 'count badge in section 3');
  assert.deepEqual(await texts(page, '.photo .tags button:first-child'), ['Freja', 'Freja', 'Freja'], 'tag buttons in section 3');
  const rows = await texts(page, '.q .txt');
  assert.match(rows[0], /Answer: Freja/, 'kid question in section 4');
  assert.match(rows[1], /Which baby is Freja\?/, 'pick question in section 4');
  assert.equal((await texts(page, '.editor select option'))[1], 'Freja', '"About" list in the question editor');

  // the text box keeps focus and the cursor stays where it was, also after the save has gone through
  await saved(page);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('X');
  await saved(page);
  await page.keyboard.type('Y');
  assert.equal(await name.inputValue(), 'FreXYja');
  assert.deepEqual(await texts(page, '.photo .tags button:first-child'), ['FreXYja', 'FreXYja', 'FreXYja']);
  await saved(page);
  assert.equal((await serverConfig()).kids[0].name, 'FreXYja');

  // tags are stored by kid, not by name: the photo is still that kid's
  const cfg = await serverConfig();
  assert.equal(cfg.photos[0].kidId, cfg.kids[0].id);
});

test('an emptied kid name falls back to "Kid N" everywhere, like the server does', { skip }, async (t) => {
  const { open, serverConfig } = await setup(t);
  const page = await open();
  const name = page.locator('.kid input[type=text]').nth(1);
  await name.click();
  await name.selectText();
  await page.keyboard.press('Backspace');
  assert.deepEqual(await texts(page, '.photo .tags button:nth-child(2)'), ['Kid 2', 'Kid 2', 'Kid 2']);
  await page.locator('h2').first().click(); // leave the box
  assert.equal(await name.inputValue(), 'Kid 2');
  await saved(page);
  assert.equal((await serverConfig()).kids[1].name, 'Kid 2');
});

test('question text typed in the editor and in Game rules shows in the question list at once', { skip }, async (t) => {
  const { open } = await setup(t);
  const page = await open();
  await page.locator('.q', { hasText: 'Old text' }).getByRole('button', { name: 'Edit' }).click();

  await page.locator('.editor > input[type=text]').fill('Who cried the most?');
  await page.locator('.editor .optrow input[type=text]').first().fill('Mum');
  let rows = await texts(page, '.q .txt');
  assert.match(rows[2], /Who cried the most\?/);
  assert.match(rows[2], /Answer: Mum/);

  await page.locator('.settings input[type=text]').fill('Guess the baby!');
  rows = await texts(page, '.q .txt');
  assert.match(rows[0], /Guess the baby!/);
});

test('a setup tab that is out of date cannot overwrite newer changes', { skip }, async (t) => {
  const { open, serverConfig } = await setup(t);
  const fresh = await open();
  const stale = await open();

  // tab 1 renames kid 1 and untags a photo
  const n1 = fresh.locator('.kid input[type=text]').first();
  await n1.click();
  await n1.selectText();
  await fresh.keyboard.type('Anna');
  await saved(fresh);

  // tab 2 was loaded before that and now renames kid 2
  const n2 = stale.locator('.kid input[type=text]').nth(1);
  await n2.click();
  await n2.selectText();
  await stale.keyboard.type('Bo');
  await stale.waitForFunction(() => /Saved|Not saved|out of date/i.test(document.getElementById('saved').textContent + (document.querySelector('.toast')?.textContent || '')));
  await stale.waitForTimeout(400);

  assert.equal((await serverConfig()).kids[0].name, 'Anna', 'the newer change from tab 1 is still on the server');
  // the stale tab has caught up with the server instead of showing old data
  assert.equal(await stale.locator('.kid input[type=text]').first().inputValue(), 'Anna');
});

test('"Make questions from photos" builds every ticked round and all of them are playable', { skip }, async (t) => {
  const { base, open, serverConfig } = await setup(t);
  // six photos, two per kid
  const cfg = await serverConfig();
  for (let i = 3; i < 6; i++) {
    const r = await fetch(`${base}/api/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.from(`${i}`)]) });
    cfg.photos.push({ id: `p${i}`, file: (await r.json()).file, kidId: cfg.kids[i % 3].id });
  }
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', body: JSON.stringify(cfg) })).status, 200);

  const page = await open();
  await page.getByRole('button', { name: /Make questions from photos/ }).click();
  await saved(page);
  let qs = (await serverConfig()).questions;
  const count = (type) => qs.filter((q) => q.type === type).length;
  assert.equal(count('kid'), 6, 'one "Who is this baby?" per photo');
  assert.equal(count('pick'), 3, 'one "Which baby is …?" per kid');
  assert.equal(count('odd'), 3, 'one odd-one-out per kid');
  assert.equal(count('same'), 4, 'two same and two different pairs');
  assert.equal(qs.filter((q) => q.blur).length, 2, 'every fourth photo is blurry');
  assert.equal(count('custom'), 1, 'own questions are kept');
  assert.equal(qs.at(-1).double, true);
  assert.deepEqual(await (await fetch(`${base}/api/check`)).json(), { playable: 17, warnings: [], bad: [], duplicates: [] });
  assert.equal(await page.locator('.q').count(), 17);
  assert.equal(await page.locator('.q.bad').count(), 0);

  // ask for 8: fewer photos are used, but every kind of round is still in the game
  await page.locator('#howmany').fill('8');
  await page.locator('#make').click();
  await saved(page);
  qs = (await serverConfig()).questions;
  assert.equal(qs.length - count('custom'), 8, 'eight made, own question kept on top of that');
  assert.ok(count('kid') < 6, 'not every photo is used');
  assert.ok(qs.some((q) => q.type === 'kid' && !q.blur) && qs.some((q) => q.blur) && count('pick') && count('odd') && count('same'), 'every kind is there');
  const perKid = (await serverConfig()).kids.map((k) => qs.filter((q) => q.type === 'kid' && (cfg.photos.find((p) => p.id === q.photoId) || {}).kidId === k.id).length);
  assert.ok(Math.max(...perKid) - Math.min(...perKid) <= 1, `who-is-it questions are spread over the kids: ${perKid}`);
  assert.deepEqual(await (await fetch(`${base}/api/check`)).json(), { playable: 9, warnings: [], bad: [], duplicates: [] });
  await page.reload();
  await page.waitForSelector('#howmany');
  assert.equal(await page.locator('#howmany').inputValue(), '8', 'the number is remembered');
  await page.locator('#howmany').fill('20');

  // untick two rounds and make a fresh set
  await page.getByLabel(/Odd one out/).uncheck();
  await page.getByLabel(/Blurry babies/).uncheck();
  await page.getByRole('button', { name: /Make questions from photos/ }).click();
  await saved(page);
  qs = (await serverConfig()).questions;
  assert.equal(count('odd'), 0);
  assert.equal(qs.filter((q) => q.blur).length, 0);
  assert.equal(count('pick'), 3);
  assert.deepEqual(await (await fetch(`${base}/api/check`)).json(), { playable: 14, warnings: [], bad: [], duplicates: [] });
});

test('a kid added after one was removed gets a colour nobody else has', { skip }, async (t) => {
  const { open, serverConfig } = await setup(t);
  const page = await open();
  await page.locator('.kid').first().getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: '+ Add a kid' }).click();
  await saved(page);
  const colors = (await serverConfig()).kids.map((k) => k.color);
  assert.equal(colors.length, 3);
  assert.equal(new Set(colors).size, 3, `colours ${colors.join(' ')}`);
});

test('photos are uploaded first; a kid\'s "now" photo is picked from that pile and stays a baby photo', { skip }, async (t) => {
  const { open, serverConfig } = await setup(t);
  const page = await open();
  assert.deepEqual((await texts(page, 'section h2')).slice(1, 3), ['2Photos', '3The kids'], 'upload comes before the kids');
  const before = await serverConfig();

  await page.locator('.kid .nowpic').first().click();
  assert.equal(await page.locator('.nowpicker .choice').count(), 3, 'every uploaded photo is on offer');
  await page.locator('.nowpicker .choice').first().click(); // Kid 1's own photos come first in the picker
  await saved(page);
  let cfg = await serverConfig();
  assert.equal(cfg.kids[0].nowPhoto, before.photos[0].file, 'the now photo is the uploaded photo');
  assert.deepEqual(cfg.photos, before.photos, 'and it is still a baby photo, with its name');
  assert.equal(cfg.questions.length, before.questions.length, 'no question is lost');
  assert.equal(await page.locator('.kid .nowpic img').count(), 1);
  assert.equal(await page.locator('.nowpicker').count(), 0, 'the picker closes');
  assert.match(await page.locator('.uploaded').textContent(), /3 photos uploaded/, 'counted once');

  await page.locator('.kid').first().getByRole('button', { name: 'Remove photo' }).click();
  await saved(page);
  cfg = await serverConfig();
  assert.equal(cfg.kids[0].nowPhoto, null);
  assert.deepEqual(cfg.photos, before.photos);
});

test('the photos are shown kid by kid, and a click on a kid shows only that kid\'s photos', { skip }, async (t) => {
  const { base, open, serverConfig } = await setup(t);
  const cfg = await serverConfig();
  // six photos uploaded in mixed order: kid 3, kid 1, nobody, kid 2, kid 1, a friend
  const who = [2, 0, null, 1, 0, 'friend'];
  cfg.photos = [];
  for (let i = 0; i < who.length; i++) {
    const r = await fetch(`${base}/api/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.from(`g${i}`)]) });
    cfg.photos.push({ id: `g${i}`, file: (await r.json()).file, kidId: typeof who[i] === 'number' ? cfg.kids[who[i]].id : null, friend: who[i] === 'friend' });
  }
  cfg.questions = [];
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', body: JSON.stringify(cfg) })).status, 200);
  const page = await open();
  const shown = () => page.locator('.photo').evaluateAll((els) => els.map((el) => [...el.querySelectorAll('.tags button.on')].map((b) => b.textContent).join('+') || '?'));

  assert.deepEqual(await shown(), ['?', 'Kid 1', 'Kid 1', 'Kid 2', 'Kid 3', 'A friend'], 'no name first, then kid by kid, friends last');
  assert.deepEqual(await texts(page, '.counts .badge'), ['Kid 1: 2', 'Kid 2: 1', 'Kid 3: 1', 'A friend: 1', '1 still need a name', 'Show all (6)']);
  await page.locator('.counts .badge', { hasText: 'Kid 1' }).click();
  assert.deepEqual(await shown(), ['Kid 1', 'Kid 1']);
  await page.locator('.counts .badge', { hasText: 'A friend' }).click();
  assert.deepEqual(await shown(), ['A friend']);
  await page.locator('.counts .badge', { hasText: 'still need a name' }).click();
  assert.deepEqual(await shown(), ['?']);
  await page.locator('.photo .tags button').nth(1).click(); // name it: it leaves the "no name" group
  await saved(page);
  assert.deepEqual(await shown(), ['Kid 1', 'Kid 1', 'Kid 2', 'Kid 2', 'Kid 3', 'A friend'], 'nothing left without a name: back to all');
  await page.locator('.counts .badge', { hasText: 'Kid 2' }).click();
  await page.locator('.counts .badge', { hasText: 'Show all' }).click();
  assert.equal((await shown()).length, 6);
});

test('a photo can be tagged with two kids or as a friend, and both become questions', { skip }, async (t) => {
  const { open, serverConfig } = await setup(t);
  const page = await open();
  const first = page.locator('.photo').nth(0); // tagged photos keep their order: this one is Kid 1's
  const second = page.locator('.photo').nth(1);

  await first.locator('.tags button').nth(1).click(); // add Kid 2: now both are in the photo
  await saved(page);
  assert.deepEqual(await first.locator('.tags button.on').allTextContents(), ['Kid 1', 'Kid 2']);
  await second.getByRole('button', { name: 'A friend' }).click();
  await saved(page);
  const friendCard = page.locator('.photo', { has: page.locator('.friendbox') }); // friends are shown last, so find it by its name box
  assert.deepEqual(await friendCard.locator('.tags button.on').allTextContents(), ['A friend']);
  assert.equal(await page.locator('.photo.untagged').count(), 0, 'a friend counts as named');

  let cfg = await serverConfig();
  const [kid1, kid2] = cfg.kids;
  assert.deepEqual(cfg.photos.filter((p) => p.kidId === kid1.id && p.kidId2 === kid2.id).length, 1);
  assert.equal(cfg.photos.filter((p) => p.friend && !p.kidId).length, 1);
  assert.match((await texts(page, '.counts .badge')).join(' '), /Kid 1: 1 Kid 2: 1 Kid 3: 1 A friend: 1/);

  await page.locator('#make').click();
  await saved(page);
  cfg = await serverConfig();
  assert.equal(cfg.questions.filter((q) => q.type === 'kid').length, 3, 'one "who is it" for each of the three photos');
  assert.equal((await (await fetch(`${new URL(page.url()).origin}/api/check`)).json()).warnings.length, 0, 'all of them playable');
  const rows = await texts(page, '.q .txt');
  assert.ok(rows.some((r) => r === 'Who are these two?Answer: Kid 1 and Kid 2'), rows.join(' | '));
  assert.ok(rows.some((r) => r === 'Who is this baby?Answer: None of them (a friend)'));

  // name the friend and type wrong answers: the same photo is now a "Who's that friend?" question, without a reload
  await friendCard.getByPlaceholder("Friend's name").fill('Oscar');
  await friendCard.getByPlaceholder(/Wrong answers/).fill('Noah, William');
  assert.ok((await texts(page, '.q .txt')).includes("Who's that friend?Answer: Oscar (Noah, William)"), (await texts(page, '.q .txt')).join(' | '));
  await saved(page);
  cfg = await serverConfig();
  assert.deepEqual([cfg.photos.find((p) => p.friend).friendName, cfg.photos.find((p) => p.friend).decoys], ['Oscar', 'Noah, William']);
  assert.equal((await (await fetch(`${new URL(page.url()).origin}/api/check`)).json()).warnings.length, 0);

  await first.locator('.tags button').nth(0).click(); // take Kid 1 off again: only Kid 2 is left
  await saved(page);
  cfg = await serverConfig();
  assert.equal(cfg.photos.filter((p) => p.kidId === kid2.id && !p.kidId2).length, 1);
});

test('there is room for six kids, each with its own colour, and five is enough to stop "Which baby is …?" at four photos', { skip }, async (t) => {
  const { base, open, serverConfig } = await setup(t);
  const page = await open();
  for (let i = 0; i < 3; i++) { await page.getByRole('button', { name: '+ Add a kid' }).click(); await saved(page); }
  assert.equal(await page.locator('.kid').count(), 6);
  assert.equal(await page.getByRole('button', { name: '+ Add a kid' }).count(), 0, 'six is the limit');
  let cfg = await serverConfig();
  assert.equal(new Set(cfg.kids.map((k) => k.color)).size, 6);

  // give kids 4 and 5 a photo each (kid 6 has none), then make questions
  for (let i = 3; i < 5; i++) {
    const r = await fetch(`${base}/api/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.concat([PNG, Buffer.from(`x${i}`)]) });
    cfg.photos.push({ id: `p${i}`, file: (await r.json()).file, kidId: cfg.kids[i].id });
  }
  assert.equal((await fetch(`${base}/api/config`, { method: 'PUT', body: JSON.stringify(cfg) })).status, 200);
  await page.reload();
  await page.waitForSelector('#make');
  await page.locator('#make').click();
  await saved(page);
  cfg = await serverConfig();
  const picks = cfg.questions.filter((q) => q.type === 'pick');
  assert.equal(picks.length, 5, 'one per kid with a photo');
  assert.ok(picks.every((q) => q.photoIds.length === 4), 'four photos each, not five');
  const check = await (await fetch(`${base}/api/check`)).json();
  assert.deepEqual(check.warnings, []);
});

test('a photo can be tagged "After": it leaves the questions and counts as the kid\'s after-picture', { skip }, async (t) => {
  const { base, open, serverConfig } = await setup(t);
  const page = await open();
  const first = page.locator('.photo').nth(0); // Kid 1's photo

  await first.getByRole('button', { name: 'After' }).click();
  await saved(page);
  let cfg = await serverConfig();
  assert.equal(cfg.photos[0].after, true);
  assert.equal(cfg.photos[0].kidId, cfg.kids[0].id, 'it is still Kid 1\'s picture');
  assert.match((await texts(page, '.counts .badge')).join(' | '), /Kid 1: 0 \| Kid 2: 1 \| Kid 3: 1 \| After: 1/);
  assert.match(await page.locator('.kid').first().textContent(), /0 baby photos · 1 after/);
  // the questions that showed it as a baby photo are now flagged
  assert.equal((await (await fetch(`${base}/api/check`)).json()).warnings.length, 2);

  await page.locator('#make').click();
  await saved(page);
  cfg = await serverConfig();
  const used = cfg.questions.flatMap((q) => [q.photoId, ...(q.photoIds || [])]);
  assert.ok(!used.includes(cfg.photos[0].id), 'a fresh set never asks about the after-picture');
  assert.equal((await (await fetch(`${base}/api/check`)).json()).warnings.length, 0);

  // only that group
  await page.locator('.counts .badge', { hasText: 'After' }).click();
  assert.equal(await page.locator('.photo').count(), 1);
  await page.locator('.counts .badge', { hasText: 'Show all' }).click();

  // an after-picture belongs to one kid: no kid, no "After"
  const friendless = page.locator('.photo').nth(0);
  await friendless.locator('.tags button.on').first().click(); // untag the kid of the first photo shown
  await saved(page);
  await page.locator('.photo.untagged').getByRole('button', { name: 'After' }).click();
  assert.match(await page.locator('.toast').textContent(), /Tap the kid first/);
});
