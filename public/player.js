import { POINTS } from '/rules.js';
import { h, connect, toast, connBanner, fmt, ordinal, LETTERS, makeDeadline, msLeft, blurPhoto, t, setLang } from '/common.js';

const AVATARS = ['🦊', '🐼', '🐸', '🦁', '🐙', '🦄', '🐝', '🐧', '🐯', '🐨', '🐵', '🦖', '🐳', '🦉', '🐞', '🐰', '🐷', '🐶', '🐱', '🦒'];
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};

const app = document.getElementById('app');
let joined = false;
let kicked = false;
let state = null;
let lastKey = '';
let deadline = 0;
let joinError = '';
let pickedAvatar = store.get('bfo-avatar') || AVATARS[Math.floor(Math.random() * AVATARS.length)];
let lastVibrated = '';

const sock = connect('/ws', {
  onOpen: () => sock.send({ type: 'hello', token: store.get('bfo-token') }),
  onStatus: connBanner,
  onMessage(m) {
    if (m.type === 'needJoin') { setLang(m.lang); joined = false; state = null; render(true); }
    else if (m.type === 'lang') { if (setLang(m.lang)) render(true); }
    else if (m.type === 'joined') { joined = true; kicked = false; store.set('bfo-token', m.token); }
    else if (m.type === 'joinError') { joinError = m.message; render(true); }
    else if (m.type === 'kicked') { joined = false; kicked = true; state = null; store.del('bfo-token'); render(true); }
    else if (m.type === 'error') toast(m.message);
    else if (m.type === 'state') {
      state = m.state;
      if (state.question && state.phase === 'question') deadline = makeDeadline(state.question.remainingMs);
      render(setLang(m.lang));
    }
  },
});

function render(force) {
  if (!joined || !state) {
    if (force || lastKey !== 'join') { lastKey = 'join'; app.replaceChildren(kicked ? kickedView() : joinView()); }
    return;
  }
  const q = state.question;
  const key = [state.phase, q?.index, q?.answered, q?.removed?.join(), q?.doubleDown, state.phase === 'lobby' ? state.playerCount : '', state.me.rank, state.me.score].join('|');
  if (!force && key === lastKey) return;
  lastKey = key;
  const views = { lobby: lobbyView, intro: introView, question: questionView, reveal: revealView, leaderboard: boardView, final: finalView };
  app.replaceChildren(header(), h('main', null, (views[state.phase] || lobbyView)()));
}

function header() {
  const me = state.me;
  return h('header', { class: 'me' },
    h('span', { class: 'av' }, me.avatar),
    h('span', { class: 'name' }, me.name),
    h('div', null,
      h('div', { class: 'score num' }, fmt(me.score)),
      state.phase !== 'lobby' && h('div', { class: 'rank' }, t('p_rank_of', { ord: ordinal(me.rank), rank: me.rank, n: state.playerCount }))));
}

function joinView() {
  const name = h('input', { class: 'field', maxlength: 20, placeholder: t('p_name'), autocomplete: 'nickname', enterkeyhint: 'go', value: store.get('bfo-name') || '' });
  const grid = h('div', { class: 'avatars' }, AVATARS.map((a) =>
    h('button', { class: a === pickedAvatar ? 'sel' : '', 'aria-label': t('p_avatar', { a }), onclick: (e) => {
      pickedAvatar = a;
      grid.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b === e.currentTarget));
    } }, a)));
  const go = () => {
    const n = name.value.trim();
    if (!n) return name.focus();
    joinError = '';
    store.set('bfo-name', n);
    store.set('bfo-avatar', pickedAvatar);
    sock.send({ type: 'join', name: n, avatar: pickedAvatar });
  };
  name.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  return h('main', null, h('div', { class: 'center' },
    h('div', { class: 'logo' }, 'Baby', h('br'), h('span', null, 'Face-Off')),
    h('p', { class: 'muted', style: { margin: 0 } }, t('p_tagline')),
    name,
    joinError && h('p', { style: { color: 'var(--bad)', fontWeight: 800, margin: 0 } }, joinError),
    h('p', { style: { margin: '4px 0 0', fontWeight: 800 } }, t('p_pick_avatar')),
    grid,
    h('button', { class: 'btn primary bigbtn', 'data-join': '', onclick: go }, t('p_play'))));
}

function kickedView() {
  return h('main', null, h('div', { class: 'center' },
    h('h1', null, t('p_kicked')),
    h('p', { class: 'muted' }, t('p_kicked_d')),
    h('button', { class: 'btn primary bigbtn', onclick: () => { kicked = false; render(true); } }, t('p_join_again'))));
}

function lobbyView() {
  const av = h('div', { class: 'bigav', title: t('p_tap_me'), onclick: () => { av.classList.remove('wiggle'); void av.offsetWidth; av.classList.add('wiggle'); } }, state.me.avatar);
  return h('div', { class: 'center' },
    av,
    h('h1', { 'data-in': '' }, t('p_in')),
    h('p', { class: 'muted', style: { fontSize: '18px', margin: 0 } }, t('p_watch')),
    h('span', { class: 'badge' }, t.n('p_so_far', state.playerCount)));
}

function introView() {
  const q = state.question;
  return h('div', { class: 'center' },
    h('span', { class: 'badge' }, t('question_of', { i: q.index + 1, n: q.total })),
    q.double && h('span', { class: 'badge double' }, t('double_points')),
    h('h1', null, q.text),
    h('p', { class: 'muted', style: { fontSize: '20px', fontWeight: 800 } }, t('p_get_ready')));
}

function questionView() {
  const q = state.question;
  const me = state.me;
  if (q.answered) {
    const o = q.options[q.myChoice];
    return h('div', { class: 'center' },
      h('div', { class: `ans opt${q.myChoice}`, style: { width: '60%', minHeight: '140px', pointerEvents: 'none', '--opt': o.color } },
        h('span', { class: 'letter' }, LETTERS[q.myChoice]), o.label && h('span', null, o.label), o.image && h('img', { src: o.image, alt: '' })),
      h('h2', { 'data-locked': '' }, t('p_locked')),
      q.doubleDown && h('span', { class: 'badge double' }, t('p_double_on')),
      h('p', { class: 'muted', style: { margin: 0 } }, t('p_waiting')));
  }
  const bar = h('div');
  const qimg = q.image && h('img', { class: `qimg${q.blur ? ' blurry' : ''}`, src: q.image, alt: '' });
  const tick = () => {
    if (q.blur && qimg) blurPhoto(qimg, deadline, q.timeLimit * 1000);
    if (!bar.isConnected) return;
    bar.style.transform = `scaleX(${msLeft(deadline) / (q.timeLimit * 1000)})`;
    requestAnimationFrame(tick);
  };
  tick();
  requestAnimationFrame(tick);
  const noPhotos = !q.image && !q.images && !q.options.some((o) => o.image);
  const answers = h('div', { class: `answers n${q.options.length}${noPhotos ? ' big' : ''}` }, q.options.map((o, i) => {
    const style = o.color ? { '--opt': o.color } : null;
    return h('button', {
      class: `ans opt${i}${q.removed.includes(i) ? ' removed' : ''}`, style,
      onclick: () => { navigator.vibrate?.(20); sock.send({ type: 'answer', choice: i }); },
    }, h('span', { class: 'letter' }, LETTERS[i]), o.image && h('img', { src: o.image, alt: t('photo_letter', { letter: LETTERS[i] }) }), o.label && h('span', null, o.label));
  }));
  const jokers = state.jokersOn && h('div', { class: 'jokers' },
    h('button', { class: 'btn small', 'data-joker': 'fifty', disabled: !me.jokers.fifty || q.options.length < 3, onclick: () => sock.send({ type: 'joker', kind: 'fifty' }) }, me.jokers.fifty ? t('p_fifty') : t('p_fifty_used')),
    h('button', { class: `btn small${q.doubleDown ? ' on' : ''}`, 'data-joker': 'double', disabled: !me.jokers.double, onclick: () => {
      if (confirm(t('p_double_confirm', { penalty: POINTS.doubleDownPenalty }))) sock.send({ type: 'joker', kind: 'double' });
    } }, q.doubleDown ? t('p_doubled') : me.jokers.double ? t('p_double') : t('p_double_used')));
  return [
    h('div', { class: 'qhead' }, h('span', null, `${q.index + 1}/${q.total}`), q.blur && h('span', { class: 'badge' }, t('p_blurry')), q.double && h('span', { class: 'badge double' }, t('double_points')), me.streak >= 2 && h('span', null, h('span', { class: 'fire' }, '🔥'), ` ${me.streak}`)),
    h('div', { class: 'timer' }, bar),
    h('div', { class: 'qtext' }, q.text),
    qimg,
    q.images && h('div', { class: 'pairimgs' }, q.images.map((src) => h('img', { src, alt: '' }))),
    answers,
    jokers,
  ];
}

function revealView() {
  const r = state.result;
  const q = state.question;
  const key = `${q.index}`;
  if (r && lastVibrated !== key) { lastVibrated = key; navigator.vibrate?.(r.correct ? [40, 60, 40] : 200); }
  const correctOpt = q.options[q.correct];
  const answerName = correctOpt.label || t('photo_letter', { letter: LETTERS[q.correct] });
  const b = r?.breakdown || {};
  const delta = r?.delta || 0; // no result yet for a guest who joined after the question closed
  const kind = !r?.answered ? 'none' : r.correct ? 'good' : 'bad';
  return [
    h('div', { class: `result ${kind}` },
      h('div', { class: 'big' }, kind === 'good' ? t('p_correct') : kind === 'bad' ? t('p_wrong') : r ? t('p_time_up') : t('p_missed')),
      kind !== 'good' && h('div', { style: { marginTop: '8px', fontSize: '18px', fontWeight: 700 } }, t('p_answer', { x: answerName })),
      h('div', { class: 'pts num' }, delta >= 0 ? `+${fmt(delta)}` : `−${fmt(-delta)}`),
      h('div', { class: 'chips' },
        b.speed > 0 && h('span', { class: 'badge' }, t('p_chip_speed', { n: fmt(b.speed) })),
        b.double && r.correct && h('span', { class: 'badge' }, t('p_chip_2x')),
        b.doubleDown && h('span', { class: 'badge' }, r.correct ? t('p_chip_doubled') : `🎲 −${POINTS.doubleDownPenalty}`),
        b.streak > 0 && h('span', { class: 'badge' }, t('p_chip_streak', { n: b.streak })),
        b.fastest > 0 && h('span', { class: 'badge' }, t('p_chip_fastest', { n: b.fastest })))),
    rankCard(),
  ];
}

function rankCard() {
  const me = state.me;
  const moved = state.prevRank && state.prevRank !== me.rank ? state.prevRank - me.rank : 0;
  return h('div', { class: 'card rankcard' },
    h('div', { class: 'muted', style: { fontWeight: 800 } }, t('p_place')),
    h('div', { class: 'r' }, ordinal(me.rank)),
    moved > 0 && h('div', { class: 'move-up', style: { fontWeight: 800 } }, t('p_up', { n: moved })),
    moved < 0 && h('div', { class: 'move-down', style: { fontWeight: 800 } }, t('p_down', { n: -moved })),
    me.streak >= 2 && h('div', { style: { fontWeight: 800, marginTop: '6px' } }, h('span', { class: 'fire' }, '🔥'), ` ${t('in_a_row', { n: me.streak })}`),
    h('div', { style: { marginTop: '8px', fontWeight: 700 } }, state.ahead
      ? t('p_behind', { gap: fmt(state.ahead.gap), who: `${state.ahead.avatar} ${state.ahead.name}` })
      : me.rank === 1 ? t('p_lead') : ''));
}

function boardView() {
  return h('div', { class: 'center' }, rankCard(), h('p', { class: 'muted' }, t('p_next_soon')));
}

function finalView() {
  const me = state.me;
  const medal = ['🥇', '🥈', '🥉'][me.rank - 1];
  if (lastVibrated !== 'final') { lastVibrated = 'final'; if (medal) navigator.vibrate?.([60, 40, 60, 40, 120]); }
  return h('div', { class: 'center' },
    h('div', { class: 'bigav' }, medal || me.avatar),
    h('h1', null, t(medal ? 'p_came' : 'p_finished', { ord: ordinal(me.rank), rank: me.rank })),
    h('div', { style: { fontSize: '22px', fontWeight: 900 } }, t('p_points', { n: fmt(me.score) })),
    h('div', { class: 'podium-mini' }, (state.podium || []).map((p) =>
      h('div', { class: 'card' }, h('span', null, ['🥇', '🥈', '🥉'][p.rank - 1] || p.rank), h('span', null, `${p.avatar} ${p.name}`), h('span', { class: 's num' }, fmt(p.score))))),
    h('p', { class: 'muted' }, t('p_thanks')));
}

render(true);
