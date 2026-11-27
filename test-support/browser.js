// Shared by the browser tests. Lives outside test/ so the test runner does not run it as a test.
import { STRINGS } from '../public/i18n.js';

/** Headless browsers have no voices: give the page two fake ones and record what the announcer says. */
export function fakeVoices() {
  window.__said = [];
  const voices = [{ name: 'Test Sara', lang: 'da-DK', localService: true }, { name: 'Test Sam', lang: 'en-US', localService: true }];
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => voices, speak: (u) => window.__said.push([u.text, u.lang]), cancel() {} } });
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
}

/** Names of texts that show up raw on a page, which means a translation is missing or misspelt. */
export function rawKeys(pageText) {
  const keys = Object.keys(STRINGS.en).filter((k) => k.includes('_'));
  return keys.filter((k) => new RegExp(`(^|[^\\w])${k}([^\\w]|$)`).test(pageText));
}
