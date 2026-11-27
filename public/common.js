// Shared helpers for the setup, big-screen and player pages.
import { makeT, spokenVariants } from '/i18n.js';

// The page's language. The server writes the game's language into <html lang>; it can change
// while the page is open (the host flips the switch in setup), so always call t() when drawing.
export let t = makeT(document.documentElement.lang);
/** Switch language. Returns true when it changed, so the caller knows to redraw. */
export function setLang(lang) {
  if (!lang || makeT(lang) === t) return false;
  t = makeT(lang);
  document.documentElement.lang = t.lang;
  return true;
}

/** Build DOM safely: text children are always text nodes, never HTML. */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) if (sv != null) sk.startsWith('--') ? el.style.setProperty(sk, sv) : (el.style[sk] = sv);
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
export const fmt = (n) => t.fmt(n);
export const ordinal = (n) => t.ord(n);

/** Self-reconnecting WebSocket. */
export function connect(path, { onOpen, onMessage, onStatus }) {
  let ws;
  let closedByUs = false;
  let retry = 500;
  function open() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`);
    ws.onopen = () => { retry = 500; onStatus?.(true); onOpen?.(); };
    ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    ws.onclose = () => {
      onStatus?.(false);
      if (!closedByUs) setTimeout(open, retry = Math.min(retry * 1.6, 4000));
    };
  }
  open();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && ws.readyState > 1) { retry = 500; open(); }
  });
  return {
    send: (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg)),
    close: () => { closedByUs = true; ws.close(); },
  };
}

let toastTimer;
export function toast(message, ms = 3500) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, message);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), ms);
}

export function connBanner(ok) {
  let el = document.querySelector('.conn');
  if (ok) return el?.remove();
  if (!el) document.body.append(h('div', { class: 'conn' }, t('reconnecting')));
}

// ---------- sound: tiny synth, no audio files ----------
let ctx;
export const sound = {
  on: true,
  unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctx = new AC();
    }
    ctx?.resume?.();
  },
  tone(freq, dur = 0.15, type = 'triangle', vol = 0.18, when = 0) {
    if (!this.on || !ctx) return;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.05);
  },
  tick() { this.tone(880, 0.06, 'square', 0.06); },
  blip() { this.tone(660 + Math.random() * 300, 0.08, 'sine', 0.08); },
  join() { this.tone(523, 0.1, 'triangle', 0.12); this.tone(784, 0.14, 'triangle', 0.12, 0.08); },
  go() { [392, 523, 659].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.16, i * 0.09)); },
  reveal() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.3, 'triangle', 0.15, i * 0.07)); },
  sad() { [392, 330].forEach((f, i) => this.tone(f, 0.3, 'sawtooth', 0.07, i * 0.18)); },
  timeUp() { this.tone(220, 0.4, 'square', 0.1); },
  drum(n = 12) { for (let i = 0; i < n; i++) this.tone(120 + Math.random() * 40, 0.07, 'square', 0.08, i * 0.08); },
  fanfare() { [523, 523, 523, 698, 880, 784, 1047].forEach((f, i) => this.tone(f, i === 6 ? 0.7 : 0.16, 'triangle', 0.16, [0, .12, .24, .36, .6, .78, .96][i])); },
};

// ---------- announcer: reads questions and answers aloud with a voice built into the computer ----------
const synth = typeof window !== 'undefined' && window.speechSynthesis ? window.speechSynthesis : null;
synth?.getVoices(); // some browsers only load the list after the first ask
function voiceFor(tag) {
  const two = tag.slice(0, 2).toLowerCase();
  const score = (v) => (v.lang.replace('_', '-').toLowerCase() === tag.toLowerCase() ? 4 : 0)
    + (/premium|enhanced|forbedret|siri/i.test(v.name) ? 2 : 0) + (v.localService ? 1 : 0);
  return synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith(two)).sort((a, b) => score(b) - score(a))[0] || null;
}
let playing = null; // the ElevenLabs sentence that is being played
const lastSaid = {}; // sentence -> which of its variations was used last, so the next one is different
/** One of the options, but not the one used last time for this sentence. */
function another(text, options) {
  const fresh = options.length > 1 ? options.filter((o) => o !== lastSaid[text]) : options;
  return (lastSaid[text] = fresh[Math.floor(Math.random() * fresh.length)]);
}
export const announcer = {
  on: true,
  pack: {}, // sentence -> MP3 file made with ElevenLabs in setup; empty when the host has not made any
  /** Fetch the list of ready-made sentences. Cheap: the big screen asks before every question. */
  async refresh() {
    try { this.pack = (await fetch('/api/voice').then((r) => r.json())).files || {}; } catch { /* keep what we have */ }
  },
  hasPack() {
    return Object.keys(this.pack).length > 0;
  },
  /** True when there is something to speak with: ElevenLabs sentences, or a built-in voice in the game's language. */
  available() {
    return this.hasPack() || (!!synth && !!voiceFor(t('speech')));
  },
  say(text) {
    if (!this.on || !text) return;
    this.stop();
    const files = [].concat(this.pack[String(text).trim()] || []); // several recordings: the same question in slightly different words
    if (files.length) {
      const file = another(text, files);
      playing = new Audio(`/voice/${file}`);
      playing.play().catch(() => { /* the browser wants a click first */ });
      return;
    }
    if (this.hasPack()) return; // a real voice is in use: do not let the robot voice cut in for one sentence
    if (!synth) return;
    const voice = voiceFor(t('speech'));
    if (!voice) return; // a voice for another language would only mangle the names
    const u = new SpeechSynthesisUtterance(another(text, spokenVariants(String(text).trim(), t.lang)).replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').trim());
    u.voice = voice;
    u.lang = voice.lang.replace('_', '-');
    u.rate = 1;
    u.pitch = 1.05;
    synth.speak(u);
  },
  stop() {
    playing?.pause();
    playing = null;
    synth?.cancel();
  },
};

// ---------- confetti ----------
export function confetti(ms = 3500, colors = ['#e8573f', '#1f9e89', '#e0a100', '#7b4fd6', '#ff7aa8', '#f2b705']) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = h('canvas', { class: 'confetti' });
  document.body.append(c);
  const g = c.getContext('2d');
  const dpr = devicePixelRatio || 1;
  const W = (c.width = innerWidth * dpr);
  const H = (c.height = innerHeight * dpr);
  const parts = Array.from({ length: Math.min(260, Math.round(innerWidth / 5)) }, () => ({
    x: Math.random() * W, y: -Math.random() * H * 0.6, w: (6 + Math.random() * 8) * dpr, h: (8 + Math.random() * 10) * dpr,
    vx: (Math.random() - 0.5) * 3 * dpr, vy: (2 + Math.random() * 4) * dpr, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  const end = performance.now() + ms;
  (function frame(now) {
    g.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vy += 0.03 * dpr;
      if (now < end && p.y > H) { p.y = -20; p.vy = (2 + Math.random() * 4) * dpr; }
      g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore();
    }
    if (now < end + 2500) requestAnimationFrame(frame);
    else c.remove();
  })(performance.now());
}

/** Countdown driven by the server's remaining time, immune to clock differences. */
export function makeDeadline(remainingMs) {
  return performance.now() + remainingMs;
}
export const msLeft = (deadline) => Math.max(0, deadline - performance.now());

/**
 * Blurry rounds: the photo starts soft, hard but not impossible to recognise, and is sharp when
 * 40% of the time is left, so waiting makes it easier but costs speed points. Call on every animation frame.
 */
export function blurPhoto(img, deadline, limitMs) {
  const k = Math.max(0, (msLeft(deadline) / limitMs - 0.4) / 0.6);
  img.style.filter = k > 0 ? `blur(${((img.clientWidth || 600) * 0.028 * k).toFixed(1)}px)` : '';
}
