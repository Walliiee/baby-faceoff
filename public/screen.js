import { h, connect, toast, connBanner, fmt, LETTERS, sound, announcer, confetti, makeDeadline, msLeft, blurPhoto, t, setLang } from '/common.js';

const stage = document.querySelector('.stage');
const controls = document.querySelector('.controls');
let state = null;
let prev = null;
let viewKey = '';
let deadline = 0;
let introDeadline = 0;
let joinInfo = null;
let readiness = null;
let lastTickSecond = -1;
let phaseChangedAt = 0;
const timers = [];

try {
  sound.on = localStorage.getItem('bfo-sound') !== 'off';
  announcer.on = localStorage.getItem('bfo-voice') !== 'off';
} catch { /* ignore */ }

const sock = connect('/ws/host', {
  onStatus: connBanner,
  onMessage(m) {
    if (m.type === 'state') onState(m.state, setLang(m.lang));
    else if (m.type === 'error') toast(m.message);
    else if (m.type === 'notice') toast(m.message, 7000);
  },
});

async function loadLobbyInfo() {
  announcer.refresh();
  try {
    [joinInfo, readiness] = await Promise.all([fetch('/api/join-info').then((r) => r.json()), fetch('/api/check').then((r) => r.json())]);
    if (state?.phase === 'lobby') render(true);
  } catch { /* server restarting */ }
}
loadLobbyInfo();

function onState(s, langChanged) {
  prev = state;
  state = s;
  document.title = `Baby Face-Off · ${t('c_title')}`;
  const q = s.question;
  if (s.phase === 'question' && q) deadline = makeDeadline(q.remainingMs);
  if (s.phase === 'intro' && q) introDeadline = makeDeadline(q.introRemainingMs);
  // sounds on transitions
  if (prev && prev.phase !== s.phase) {
    phaseChangedAt = performance.now();
    if (s.phase === 'intro') { sound.go(); announcer.refresh().finally(() => announcer.say(q.text)); }
    if (s.phase === 'reveal') {
      (q.distribution[q.correct] > 0 ? sound.reveal() : sound.sad());
      announcer.say(q.reveal?.text);
    }
    if (s.phase === 'lobby') { announcer.stop(); loadLobbyInfo(); }
  }
  if (prev && s.phase === 'question' && prev.phase === 'question' && q.answeredCount > prev.question.answeredCount) sound.blip();
  if (prev && s.phase === 'lobby' && s.players.length > prev.players.length) sound.join();
  render(langChanged);
}

function render(force) {
  const key = `${state.phase}|${state.question?.index ?? ''}`;
  if (force || key !== viewKey) {
    viewKey = key;
    timers.splice(0).forEach(clearTimeout);
    const views = { lobby: lobbyView, intro: introView, question: questionView, reveal: revealView, leaderboard: leaderboardView, final: finalView };
    stage.replaceChildren(...[].concat(views[state.phase]()));
  }
  update();
  renderControls();
}

/** Patch the live bits without rebuilding the whole view. */
function update() {
  const s = state;
  const players = stage.querySelector('.players');
  if (players) players.replaceChildren(...lobbyPlayers());
  const count = stage.querySelector('[data-count]');
  if (count) count.textContent = t.n('players', s.players.length);
  const start = document.querySelector('[data-start]');
  if (start) start.disabled = !s.players.length;
  const ans = stage.querySelector('.answered .n');
  if (ans && s.question) ans.textContent = `${s.question.answeredCount}/${s.players.filter((p) => p.connected || p.answered).length}`;
  const board = stage.querySelector('.board ol');
  if (board) board.replaceChildren(...boardRows());
}

// ---------------- controls ----------------
function primaryAction() {
  const p = state?.phase;
  if (p === 'lobby') return state.players.length ? { label: t('c_start'), run: () => sock.send({ type: 'start' }), start: true } : { label: t('c_wait_players'), disabled: true, start: true };
  if (p === 'intro') return { label: t('c_go'), run: next };
  if (p === 'question') return { label: t('c_stop'), run: next };
  if (p === 'reveal') return { label: state.question.index + 1 >= state.question.total ? t('c_final') : state.question.boardNext ? t('c_scoreboard') : t('c_next'), run: next };
  if (p === 'leaderboard') return { label: t('c_next'), run: next };
  if (p === 'final') return { label: t('c_again'), run: () => confirm(t('c_again_confirm')) && sock.send({ type: 'lobby' }) };
  return null;
}
function next() { sock.send({ type: 'next' }); }

function renderControls() {
  const a = primaryAction();
  const inGame = ['intro', 'question', 'reveal', 'leaderboard'].includes(state.phase);
  controls.replaceChildren(...[
    h('a', { class: 'btn small', href: '/host', target: 'bfo-setup' }, t('c_setup')),
    h('button', { class: 'btn small', onclick: toggleSound }, sound.on ? t('c_sound_on') : t('c_sound_off')),
    h('button', { class: 'btn small', 'data-voice': '', onclick: toggleVoice }, announcer.on ? t('c_voice_on') : t('c_voice_off')),
    h('button', { class: 'btn small', onclick: fullscreen }, t('c_fullscreen')),
    inGame && h('button', { class: 'btn small danger', onclick: () => confirm(t('c_end_confirm')) && sock.send({ type: 'finish' }) }, t('c_end')),
    h('span', { class: 'spacer' }),
    h('span', { class: 'hint' }, t('c_hint')),
    a && h('button', { class: 'btn primary', 'data-start': a.start ? '' : null, disabled: a.disabled, onclick: () => { sound.unlock(); a.run?.(); } }, a.label),
  ].filter(Boolean));
}
function toggleSound() {
  sound.on = !sound.on;
  sound.unlock();
  try { localStorage.setItem('bfo-sound', sound.on ? 'on' : 'off'); } catch { /* ignore */ }
  renderControls();
}
function toggleVoice() {
  announcer.on = !announcer.on;
  if (!announcer.on) announcer.stop();
  else if (!announcer.available()) toast(t('c_no_voice'), 9000);
  else announcer.say(state.question?.text || t('q_kid')); // a sample, so the host hears it works
  try { localStorage.setItem('bfo-voice', announcer.on ? 'on' : 'off'); } catch { /* ignore */ }
  renderControls();
}
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select')) return;
  if ([' ', 'Enter', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    // A held key or a double press must not run through several steps: that would close a question nobody answered.
    if (e.repeat || performance.now() - phaseChangedAt < 500) return;
    sound.unlock();
    const a = primaryAction();
    if (a && !a.disabled && state.phase !== 'final') a.run();
  } else if (e.key === 'f') fullscreen();
  else if (e.key === 'm') toggleSound();
  else if (e.key === 'v') toggleVoice();
});
document.addEventListener('pointerdown', () => sound.unlock(), { once: true });
let idleTimer;
document.addEventListener('mousemove', () => {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => document.body.classList.add('idle'), 4000);
});

// ---------------- lobby ----------------
function lobbyView() {
  const title = joinInfo?.title || 'Baby Face-Off';
  const [first, ...rest] = title.split(' ');
  return h('div', { class: 'lobby' },
    h('div', { class: 'card joinbox' },
      h('div', { style: { fontSize: '1.6rem', fontWeight: 900 } }, t('c_scan')),
      h('div', { class: 'qr' }),
      h('div', { class: 'muted', style: { fontWeight: 700 } }, t('c_or_open')),
      h('div', { class: 'url' }, joinInfo?.url || '…'),
      h('div', { class: 'muted', style: { fontSize: '1rem' } }, t('c_same_wifi'))),
    h('div', { class: 'lobby-right' },
      h('div', { class: 'logo lobby-title' }, first, rest.length ? [' ', h('span', null, rest.join(' '))] : null),
      readiness && h('div', { class: `readiness${readiness.playable ? '' : ' warn'}` },
        readiness.playable ? t('c_ready', { n: readiness.playable }) : t('c_none_ready'),
        readiness.warnings.length ? t('c_need_fixing', { n: readiness.warnings.length }) : ''),
      h('div', { class: 'waiting', 'data-count': '' }),
      h('div', { class: 'players' }),
      h('div', { class: 'muted', style: { fontWeight: 700 } }, t('c_click_remove'))),
  );
}
// QR goes in after render: it's trusted SVG from our own server
const qrObserver = new MutationObserver(() => {
  const box = stage.querySelector('.qr');
  if (box && joinInfo?.qr && !box.firstChild) box.innerHTML = joinInfo.qr;
});
qrObserver.observe(stage, { childList: true, subtree: true });

function lobbyPlayers() {
  if (!state.players.length) return [h('div', { class: 'waiting' }, t('c_first_guest'))];
  return state.players.slice().reverse().map((p) => h('div', {
    class: `pchip${p.connected ? '' : ' off'}`, title: t('c_click_remove_title'),
    onclick: () => confirm(t('c_remove_confirm', { name: p.name })) && sock.send({ type: 'kick', id: p.id }),
  }, h('span', { class: 'a' }, p.avatar), p.name));
}

// ---------------- intro ----------------
function introView() {
  const q = state.question;
  const bar = h('div');
  const total = q.introRemainingMs || 1;
  const loop = () => {
    if (!bar.isConnected) return;
    bar.style.transform = `scaleX(${msLeft(introDeadline) / total})`;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return h('div', { class: 'intro' },
    h('span', { class: 'badge' }, t('question_of', { i: q.index + 1, n: q.total })),
    q.double && h('span', { class: 'badge double', style: { fontSize: '2.2rem' } }, t('double_points')),
    h('h1', null, q.text),
    h('div', { class: 'introbar' }, bar));
}

// ---------------- question ----------------
function optStyle(o) {
  return o.color ? { '--opt': o.color } : null;
}

function tiles(q, revealed) {
  const total = Math.max(1, q.distribution ? q.distribution.reduce((a, b) => a + b, 0) : 0);
  return h('div', { class: `tiles${q.options.length > 4 ? ' many' : ''}`, style: { '--n': q.options.length } }, q.options.map((o, i) => {
    const win = revealed && i === q.correct;
    return h('div', { class: `tile opt${i}${revealed ? (win ? ' win' : ' dim') : ''}`, style: optStyle(o) },
      h('span', { class: 'letter' }, LETTERS[i]),
      o.image && revealed && h('img', { class: 'thumb', src: o.image, alt: '' }),
      h('span', { class: 'lab' }, o.label || t('photo_letter', { letter: LETTERS[i] })),
      revealed && h('span', { class: 'cnt num' }, win ? '✓ ' : '', q.distribution[i]),
      revealed && h('div', { class: 'bar', style: { width: `${(q.distribution[i] / total) * 100}%` } }));
  }));
}

function picks(q, revealed) {
  return h('div', { class: 'picks', style: { '--n': q.options.length } }, q.options.map((o, i) =>
    h('div', { class: `pick opt${i}${revealed ? (i === q.correct ? ' win' : ' dim') : ''}`, style: optStyle(o) },
      h('span', { class: 'letter' }, LETTERS[i]),
      h('img', { src: o.image, alt: t('photo_letter', { letter: LETTERS[i] }) }))));
}

/** Two photos side by side ("Same baby, or two different?"); names only once the answer is out. */
function pair(items) {
  return h('div', { class: `thennow${items[0].name ? '' : ' still'}` }, items.map((it) =>
    h('figure', null, h('img', { src: it.image, alt: '' }), it.name && h('figcaption', null, it.name))));
}

/** One photo; in a blurry round it sharpens while the clock runs. */
function photo(q) {
  const img = h('img', { src: q.image, alt: '', class: q.blur ? 'blurry' : '' });
  if (q.blur) {
    const loop = () => {
      blurPhoto(img, deadline, q.timeLimit * 1000);
      if (img.isConnected && state.phase === 'question') requestAnimationFrame(loop);
    };
    loop();
    requestAnimationFrame(loop);
  }
  return img;
}

function clock(q) {
  const R = 44;
  const C = 2 * Math.PI * R;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.innerHTML = `<circle cx="50" cy="50" r="${R}" fill="#fffdf8" stroke="#221d33" stroke-width="6"/><circle class="ring" cx="50" cy="50" r="${R}" fill="none" stroke="#ff7aa8" stroke-width="10" stroke-linecap="round" stroke-dasharray="${C}"/>`;
  const n = h('div', { class: 'n num' });
  const box = h('div', { class: 'clock' }, svg, n);
  const arc = svg.querySelector('.ring');
  lastTickSecond = -1;
  const loop = () => {
    if (!box.isConnected || state.phase !== 'question') return;
    const left = msLeft(deadline);
    const sec = Math.ceil(left / 1000);
    n.textContent = sec;
    arc.setAttribute('stroke-dashoffset', String(C * (1 - left / (q.timeLimit * 1000))));
    box.classList.toggle('hurry', sec <= 5);
    if (sec !== lastTickSecond) {
      if (sec <= 5 && sec > 0) sound.tick();
      if (sec === 0 && lastTickSecond > 0) sound.timeUp();
      lastTickSecond = sec;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return box;
}

function questionView() {
  const q = state.question;
  const media = q.kind === 'pick' ? picks(q, false)
    : q.images ? pair(q.images.map((image) => ({ image })))
    : q.image ? photo(q) : h('div', { class: 'nophoto' }, '❓');
  return [
    h('div', { class: 'qtop' },
      h('span', { class: 'badge' }, `${q.index + 1} / ${q.total}`),
      h('h1', null, q.text),
      q.blur && h('span', { class: 'badge blurbadge' }, t('c_blurry')),
      q.double && h('span', { class: 'badge double' }, t('double_points'))),
    h('div', { class: 'qmid' },
      h('div', { class: 'side-left' }, clock(q), h('div', { class: 'answered' }, h('span', { class: 'n num' }), t('c_answers'))),
      q.images ? media : h('div', { class: 'media' }, media),
      scoreboard()),
    tiles(q, false),
  ];
}

function scoreboard() {
  return h('div', { class: 'card board' }, h('h3', null, h('span', null, t('c_scores')), h('span', { class: 'muted' }, state.phase === 'question' ? t('c_locked_key') : '')), h('ol'));
}
function boardRows() {
  const showDelta = state.phase === 'reveal';
  return state.players.slice(0, 16).map((p) => h('li', { class: p.connected ? '' : 'off' },
    h('span', { class: 'rk num' }, p.rank),
    h('span', null, p.avatar),
    h('span', { class: 'nm' }, p.name),
    p.streak >= 2 && h('span', { class: 'fire', title: t('in_a_row', { n: p.streak }) }, '🔥'),
    state.phase === 'question' && p.answered && h('span', { class: 'ok' }, '✓'),
    showDelta && p.last && p.last.delta !== 0 && h('span', { class: `dl num${p.last.delta < 0 ? ' neg' : ''}` }, p.last.delta > 0 ? `+${fmt(p.last.delta)}` : `−${fmt(-p.last.delta)}`),
    h('span', { class: 'num' }, fmt(p.score))))
    .concat(state.players.length > 16 ? [h('li', { class: 'muted' }, t('c_more', { n: state.players.length - 16 }))] : []);
}

// ---------------- reveal ----------------
function revealView() {
  const q = state.question;
  const r = q.reveal || {};
  let main;
  if (r.after) {
    main = h('div', { class: 'thennow' },
      h('figure', null, h('img', { src: r.before || q.options[q.correct].image || q.image, alt: '' }), h('figcaption', null, t('c_then'))),
      h('div', { class: 'arrow' }, '→'),
      h('figure', null, h('img', { src: r.after, alt: '' }), h('figcaption', null, t('c_now'))));
  } else if (r.pair) {
    main = pair(r.pair);
  } else if (q.kind === 'pick') {
    main = picks(q, true);
  } else {
    main = h('div', { class: 'media' }, q.image ? h('img', { src: q.image, alt: '' }) : h('div', { class: 'nophoto' }, '🎉'));
  }
  const f = q.fastest;
  return [
    h('div', { class: 'qtop' }, h('span', { class: 'badge' }, `${q.index + 1} / ${q.total}`), h('h1', null, q.text)),
    h('div', { class: 'qmid', style: { gridTemplateColumns: '1fr 22rem' } },
      h('div', { class: 'revealcol' },
        main,
        h('p', { class: 'revealtext' }, r.text),
        h('div', { class: 'fastest' }, f ? t('c_fastest', { who: `${f.avatar} ${f.name}`, s: t.dec(f.ms / 1000) }) : t('c_nobody'))),
      scoreboard()),
    tiles(q, true),
  ];
}

// ---------------- leaderboard ----------------
function leaderboardView() {
  const list = state.players;
  const compact = list.length > 12;
  const shown = list.slice(0, 24);
  const rows = Math.ceil(shown.length / (shown.length > 8 ? 2 : 1));
  const grid = h('div', { class: 'lbgrid', style: { gridTemplateRows: `repeat(${rows}, auto)` } });
  // FLIP: lay out in the previous order, measure, then move to the new order
  const byPrev = shown.slice().sort((a, b) => (a.prevRank || 99) - (b.prevRank || 99) || a.rank - b.rank);
  const rowsById = new Map(shown.map((p) => [p.id, lbRow(p, compact)]));
  grid.append(...byPrev.map((p) => rowsById.get(p.id)));
  const wrap = h('div', { class: 'lb' }, h('h1', null, t('c_board')), grid,
    list.length > 24 && h('div', { class: 'muted', style: { fontWeight: 800 } }, t('c_more_phone', { n: list.length - 24 })));
  requestAnimationFrame(() => {
    const first = new Map([...rowsById].map(([id, el]) => [id, el.getBoundingClientRect()]));
    grid.replaceChildren(...shown.map((p) => rowsById.get(p.id)));
    for (const [id, el] of rowsById) {
      const a = first.get(id);
      const b = el.getBoundingClientRect();
      const dx = a.left - b.left;
      const dy = a.top - b.top;
      if (!dx && !dy) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 900, delay: 500, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'backwards' });
    }
    // count scores up
    for (const p of shown) {
      const el = rowsById.get(p.id).querySelector('.sc');
      const from = Math.max(0, p.score - (p.last?.delta || 0));
      const t0 = performance.now() + 400;
      const step = (now) => {
        const t = Math.min(1, Math.max(0, (now - t0) / 1000));
        el.textContent = fmt(from + (p.score - from) * (1 - (1 - t) ** 3));
        if (t < 1 && el.isConnected) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
  });
  return wrap;
}
function lbRow(p, compact) {
  const moved = p.prevRank ? p.prevRank - p.rank : 0;
  return h('div', { class: `lbrow${p.rank <= 3 ? ` top${p.rank}` : ''}${compact ? ' compact' : ''}` },
    h('span', { class: 'rk num' }, p.rank),
    h('span', { class: `mv${moved > 0 ? ' up' : moved < 0 ? ' down' : ''}` }, moved > 0 ? `▲${moved}` : moved < 0 ? `▼${-moved}` : ''),
    h('span', null, p.avatar),
    h('span', { class: 'nm' }, p.name),
    p.streak >= 2 && h('span', { class: 'fire' }, `🔥${p.streak}`),
    p.last?.delta ? h('span', { class: `dl num${p.last.delta < 0 ? ' neg' : ''}` }, p.last.delta > 0 ? `+${fmt(p.last.delta)}` : `−${fmt(-p.last.delta)}`) : null,
    h('span', { class: 'sc num' }, fmt(p.score)));
}

// ---------------- final ----------------
function finalView() {
  const top = state.players.slice(0, 3);
  const step = (p, place) => p && h('div', { class: `step p${place}` },
    h('div', { class: 'av' }, p.avatar), h('div', { class: 'nm' }, p.name), h('div', { class: 'sc num' }, t('c_pts', { n: fmt(p.score) })),
    h('div', { class: 'block' }, ['🥇', '🥈', '🥉'][place - 1]));
  const steps = { 1: step(top[0], 1), 2: step(top[1], 2), 3: step(top[2], 3) };
  const awards = h('div', { class: 'awards' }, (state.awards || []).map((a) =>
    h('div', { class: 'card award' }, h('span', { class: 'a' }, a.avatar), h('div', null, h('b', null, `${a.title}: ${a.name}`), h('span', null, a.detail)))));
  const at = (ms, fn) => timers.push(setTimeout(fn, ms));
  at(400, () => sound.drum(10));
  at(1200, () => steps[3]?.classList.add('show'));
  at(2400, () => sound.drum(10));
  at(3200, () => steps[2]?.classList.add('show'));
  at(4200, () => sound.drum(22));
  at(6000, () => { steps[1]?.classList.add('show'); sound.fanfare(); confetti(6000); });
  // a ready-made voice cannot know the guests' names: it says "And the winner is…" and the screen shows who
  at(6900, () => top[0] && announcer.say(announcer.hasPack() ? t('c_winner') : t('v_winner', { name: top[0].name })));
  at(7500, () => awards.classList.add('show'));
  return h('div', { class: 'final' },
    h('h1', null, t('c_winner')),
    h('div', { class: 'podium' }, steps[2], steps[1], steps[3]),
    awards);
}
