// Optional: a natural announcer voice made with ElevenLabs.
// Nothing in here runs, and nothing leaves this computer, until the host saves an ElevenLabs key
// in setup and clicks the button. The sentences the announcer needs are turned into MP3 files in
// data/voice/; the big screen plays those instead of the computer's built-in voice.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spokenVariants } from './public/i18n.js';

const api = () => (process.env.ELEVENLABS_URL || 'https://api.elevenlabs.io').replace(/\/$/, '');
// Newest first; an account or voice that cannot use one falls through to the next.
const MODELS = ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2'];

/** What ElevenLabs said went wrong, as one sentence. */
async function reason(res) {
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  const d = body?.detail;
  const text = typeof d === 'string' ? d : Array.isArray(d) ? d.map((x) => x.msg).filter(Boolean).join('; ') : d?.message || body?.message;
  return text || `HTTP ${res.status}`;
}

export function createVoice(dataDir) {
  const dir = path.join(dataDir, 'voice');
  const settingsFile = path.join(dataDir, 'voice.json'); // holds the key: stays in data/, never sent to a page
  fs.mkdirSync(dir, { recursive: true });
  let s = { key: '', voiceId: '', voiceName: '', model: '' };
  try { s = { ...s, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch { /* first run */ }
  const save = () => fsp.writeFile(settingsFile, JSON.stringify(s, null, 2), { mode: 0o600 });

  /** Spoken text: no emoji, single spaces. */
  const clean = (text) => String(text).replace(/\p{Extended_Pictographic}|️/gu, '').replace(/\s+/g, ' ').trim();
  /** One file per voice, language and sentence, so a new voice or a new name makes new files. */
  const fileFor = (text, lang) => `${crypto.createHash('sha1').update(`${s.voiceId}|${lang}|${clean(text)}`).digest('hex').slice(0, 24)}.mp3`;
  const have = (f) => fs.existsSync(path.join(dir, f));

  const call = (pathname, init = {}) => fetch(api() + pathname, {
    ...init, headers: { 'xi-api-key': s.key, ...(init.headers || {}) }, signal: AbortSignal.timeout(45000),
  });

  /** The voices in the host's ElevenLabs account. */
  async function voices() {
    const res = await call('/v2/voices?page_size=100');
    if (!res.ok) throw Object.assign(new Error(await reason(res)), { status: 400 });
    const body = await res.json();
    return (body.voices || []).map((v) => ({
      id: v.voice_id, name: v.name, category: v.category || '',
      about: [v.labels?.gender, v.labels?.age, v.labels?.accent, v.labels?.description, v.labels?.use_case].filter(Boolean).join(', '),
    }));
  }

  /** One sentence as MP3 bytes. */
  async function speak(text, lang) {
    let last = 'no model worked';
    for (const model of s.model ? [s.model, ...MODELS.filter((m) => m !== s.model)] : MODELS) {
      const res = await call(`/v1/text-to-speech/${encodeURIComponent(s.voiceId)}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: clean(text), model_id: model, language_code: lang, // the language is said outright: a short Danish sentence must not come out Norwegian
          voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.3 },
        }),
      });
      if (res.ok) {
        if (s.model !== model) { s.model = model; await save(); }
        return Buffer.from(await res.arrayBuffer());
      }
      last = await reason(res);
      if (res.status === 401 || res.status === 429) break; // wrong key, or out of credits: another model will not help
    }
    throw new Error(last);
  }

  return {
    /** What setup and the big screen need to know. The key itself is never included. */
    /**
     * `files` maps each sentence the screen shows to the recordings there are of it: one, or several
     * for a question that is asked in slightly different words each time.
     */
    status(lines, lang) {
      const files = {};
      let total = 0;
      let ready = 0;
      for (const line of lines) {
        for (const said of spokenVariants(line, lang)) {
          total++;
          const f = fileFor(said, lang);
          if (s.voiceId && have(f)) { ready++; (files[line] ||= []).push(f); }
        }
      }
      return { hasKey: !!s.key, voiceId: s.voiceId, voiceName: s.voiceName, total, ready, files };
    },
    voices,
    /** Save a key (checked against ElevenLabs first) and/or the chosen voice. */
    async configure({ key, voiceId, voiceName }) {
      if (key != null) {
        const before = s.key;
        s.key = String(key).trim().slice(0, 200);
        try { if (s.key) await voices(); } catch (e) { s.key = before; throw e; }
        if (!s.key) Object.assign(s, { voiceId: '', voiceName: '', model: '' });
      }
      if (voiceId != null) Object.assign(s, { voiceId: String(voiceId).slice(0, 80), voiceName: String(voiceName || '').slice(0, 80), model: '' });
      await save();
    },
    /** Make up to `limit` of the sentences that have no file yet. Stops at the first failure. */
    async generate(lines, lang, limit = 4) {
      if (!s.key || !s.voiceId) throw Object.assign(new Error('No key or voice yet.'), { status: 400 });
      const missing = lines.flatMap((line) => spokenVariants(line, lang)).filter((said) => !have(fileFor(said, lang))).slice(0, limit);
      let made = 0;
      for (const line of missing) {
        try {
          await fsp.writeFile(path.join(dir, fileFor(line, lang)), await speak(line, lang));
          made++;
        } catch (e) {
          return { made, failed: { text: line, error: e.message } };
        }
      }
      return { made, failed: null };
    },
    dir,
  };
}
