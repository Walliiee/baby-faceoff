import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STRINGS, LANGS, DEFAULT_LANG, makeT, SPOKEN, spokenVariants } from '../public/i18n.js';

test('every language has the same texts with the same {placeholders}', () => {
  const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join(' ');
  const english = Object.keys(STRINGS.en).sort();
  assert.deepEqual(Object.keys(LANGS).sort(), Object.keys(STRINGS).sort());
  for (const [lang, table] of Object.entries(STRINGS)) {
    assert.deepEqual(Object.keys(table).sort(), english, `keys of ${lang}`);
    for (const key of english) {
      assert.ok(table[key].trim(), `${lang}.${key} is empty`);
      // a language may leave out a placeholder it has no use for ("3rd" vs "nr. 3"), but never invent one
      const extra = holes(table[key]).split(' ').filter((h) => h && !['{ord}', '{rank}'].includes(h) && !holes(STRINGS.en[key]).includes(h));
      assert.deepEqual(extra, [], `${lang}.${key} uses a placeholder English does not have`);
    }
  }
});

test('Danish is the default; numbers, places and plurals follow the language', () => {
  assert.equal(DEFAULT_LANG, 'da');
  const da = makeT('da');
  const en = makeT('en');
  assert.equal(makeT(undefined), da);
  assert.equal(makeT('xx'), da);
  assert.equal(da('q_pick', { name: 'Freja' }), 'Hvilken baby er Freja?');
  assert.equal(en('q_pick', { name: 'Freja' }), 'Which baby is Freja?');
  assert.equal(da.fmt(1081), '1.081');
  assert.equal(en.fmt(1081), '1,081');
  assert.equal(da.dec(0.44), '0,4');
  assert.equal(en.dec(0.44), '0.4');
  assert.equal(da.ord(3), '3.');
  assert.deepEqual([1, 2, 3, 4, 11, 22].map(en.ord), ['1st', '2nd', '3rd', '4th', '11th', '22nd']);
  assert.equal(da.n('players', 1), '1 spiller');
  assert.equal(da.n('players', 4), '4 spillere');
  assert.equal(en('no_such_key'), 'no_such_key');
});

test('spoken variations: same questions in every language, each starting with the text on screen', () => {
  for (const lang of Object.keys(STRINGS)) {
    assert.deepEqual(Object.keys(SPOKEN[lang]).sort(), Object.keys(SPOKEN.en).sort());
    for (const [key, ways] of Object.entries(SPOKEN[lang])) {
      assert.equal(ways[0], STRINGS[lang][key], `${lang}.${key} starts with the screen text`);
      assert.equal(new Set(ways).size, ways.length, `${lang}.${key} has no doubles`);
      assert.deepEqual(spokenVariants(STRINGS[lang][key], lang), ways);
    }
  }
  assert.deepEqual(spokenVariants('Something of my own?', 'da'), ['Something of my own?']);
});
