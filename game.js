// Game engine: players, rounds, scoring, jokers, awards. No I/O here.
import crypto from 'node:crypto';
import { makeT, DEFAULT_LANG, friendAnswers } from './public/i18n.js';
import { POINTS, LIMITS } from './public/rules.js';

export const AVATARS = ['🦊', '🐼', '🐸', '🦁', '🐙', '🦄', '🐝', '🐧', '🐯', '🐨', '🐵', '🦖', '🐳', '🦉', '🐞', '🐰', '🐷', '🐶', '🐱', '🦒'];

export { POINTS };

export const DEFAULT_SETTINGS = {
  timeLimit: 20,
  introMs: 3000,
  jokers: true,
  streaks: true,
  photosOnPhones: true,
  scoreboardEvery: 5, // the full-screen scoreboard comes up after every 5th question; the scores at the side are always there
};

const id = () => crypto.randomBytes(6).toString('hex');
const clampInt = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(n) || 0)));

export function speedPoints(ms, limitMs) {
  const t = Math.min(Math.max(ms / limitMs, 0), 1);
  return Math.round(POINTS.max - (POINTS.max - POINTS.min) * t);
}

/** Turn the saved question list into playable questions. Invalid ones are skipped with a warning. */
export function resolveQuestions(config) {
  const kids = new Map(config.kids.map((k) => [k.id, k]));
  const photos = new Map(config.photos.map((p) => [p.id, p]));
  const url = (f) => (f ? `/uploads/${f}` : null);
  /**
   * The "Now" picture for a kid: one of the photos tagged as after-pictures of that kid (they take
   * turns), else the picture on the kid's card. Never the very photo the question shows.
   */
  let turn = 0;
  const nowOf = (kid, p) => {
    const afters = config.photos.filter((x) => x.after && !x.friend && x.kidId === kid.id && !x.kidId2 && x.file !== p.file);
    if (afters.length) return url(afters[turn++ % afters.length].file);
    return kid.nowPhoto && kid.nowPhoto !== p.file ? url(kid.nowPhoto) : null;
  };
  const settings = { ...DEFAULT_SETTINGS, ...config.settings };
  const t = makeT(settings.lang);
  const kidsIn = (p) => [...new Set([p.kidId, p.kidId2])].map((kid) => kids.get(kid)).filter(Boolean);
  const solo = (p) => p && !p.friend && !p.after && kidsIn(p).length === 1; // the photo rounds need to know exactly who it is
  const asFriend = (p) => friendAnswers(p, config.photos); // "Who's that friend?", when there are names to choose between
  const friends = config.photos.some((p) => p.friend && !asFriend(p)); // then "None of them" is one of the answers
  const out = [];
  const warnings = []; // one sentence per broken question, in the game's language
  const bad = [];      // their numbers, for the setup page

  config.questions.forEach((q, i) => {
    const n = i + 1;
    const warn = (key, vars) => { bad.push(n); warnings.push(t('w_prefix', { n }) + t(key, vars)); };
    const base = { id: q.id, double: !!q.double, timeLimit: clampInt(q.timeLimit || settings.timeLimit, 5, 120) };
    if (q.type === 'kid') {
      // one photo, "who is it?": one of the kids, two of them together, or a friend who is none of them
      const p = photos.get(q.photoId);
      const who = p && !p.friend ? kidsIn(p) : [];
      if (!p || (!who.length && !p.friend)) return warn('w_kid_photo');
      if (p.after) return warn('w_after');
      if (config.kids.length < 2) return warn('w_two_kids');
      const common = { ...base, kind: 'kid', blur: !!q.blur, image: url(p.file) };
      const friend = asFriend(p);
      if (friend) {
        out.push({
          ...common,
          text: t('q_friend'),
          options: friend.options.map((label) => ({ label })),
          correct: friend.correct,
          kidId: null,
          reveal: { text: t('r_kid', { name: friend.name }), before: url(p.file), after: null },
        });
      } else if (who.length === 2) {
        if (config.kids.length < 3) return warn('w_duo_kids');
        const all = config.kids.flatMap((x, i) => config.kids.slice(i + 1).map((y) => [x, y]));
        const right = all.find((pair) => pair.includes(who[0]) && pair.includes(who[1]));
        // at most four answers: the right pair plus three others, the ones that share a kid with it first
        // (those are the tempting ones), all kept in their usual order
        const others = all.filter((pair) => pair !== right).sort((a, b) => Number(b.some((k) => right.includes(k))) - Number(a.some((k) => right.includes(k)))).slice(0, 3);
        const shown = all.filter((pair) => pair === right || others.includes(pair));
        out.push({
          ...common,
          text: t('q_duo'),
          options: shown.map(([x, y]) => ({ label: t('pair', { a: x.name, b: y.name }) })),
          correct: shown.indexOf(right),
          kidId: null,
          reveal: { text: t('r_duo', { a: right[0].name, b: right[1].name }), before: url(p.file), after: null },
        });
      } else {
        // a friend in the pile adds "None of them" to every question of this kind, or it would give the friend away
        const none = friends ? [{ label: t('opt_none') }] : [];
        const kid = who[0];
        // never more than four answers: the right kid, and others drawn at random to fill up, in the kids' usual order
        const others = shuffle(config.kids.filter((k) => k !== kid)).slice(0, LIMITS.answers - none.length - (kid ? 1 : 0));
        const shown = config.kids.filter((k) => k === kid || others.includes(k));
        out.push({
          ...common,
          text: (settings.kidQuestionText || '').trim() || t('q_kid'),
          options: [...shown.map((k) => ({ label: k.name, color: k.color })), ...none],
          correct: kid ? shown.indexOf(kid) : shown.length,
          kidId: kid ? kid.id : null,
          reveal: kid ? { text: t('r_kid', { name: kid.name }), before: url(p.file), after: nowOf(kid, p) }
            : { text: (p.friendName || '').trim() ? t('r_friend_named', { name: p.friendName.trim() }) : t('r_friend'), before: url(p.file), after: null },
        });
      }
    } else if (q.type === 'pick') {
      const kid = kids.get(q.kidId);
      const ps = (q.photoIds || []).map((pid) => photos.get(pid));
      if (!kid || ps.length < 2 || ps.length > 4 || ps.some((p) => !p)) return warn('w_pick_photos');
      if (!ps.every(solo)) return warn(ps.some((x) => x.after) ? 'w_after' : 'w_solo');
      const matches = ps.filter((p) => kidsIn(p)[0] === kid);
      if (matches.length !== 1) return warn('w_pick_one', { name: kid.name });
      const correct = ps.indexOf(matches[0]);
      out.push({
        ...base, kind: 'pick',
        text: t('q_pick', { name: kid.name }),
        image: null,
        options: ps.map((p) => ({ image: url(p.file) })),
        correct,
        kidId: kid.id,
        reveal: { text: t('r_pick', { name: kid.name }), before: url(ps[correct].file), after: nowOf(kid, ps[correct]) },
      });
    } else if (q.type === 'odd') {
      // 3–4 photos, all of one kid except one: find the one that is somebody else
      const kid = kids.get(q.kidId);
      const ps = (q.photoIds || []).map((pid) => photos.get(pid));
      if (!kid || ps.length < 3 || ps.length > 4 || ps.some((p) => !p)) return warn('w_odd_photos');
      if (!ps.every(solo)) return warn(ps.some((x) => x.after) ? 'w_after' : 'w_solo');
      const others = ps.filter((p) => kidsIn(p)[0] !== kid);
      const other = others.length === 1 ? kidsIn(others[0])[0] : null;
      if (!other) return warn('w_odd_one', { name: kid.name });
      const correct = ps.indexOf(others[0]);
      out.push({
        ...base, kind: 'pick',
        text: t('q_odd', { name: kid.name }),
        image: null,
        options: ps.map((p) => ({ image: url(p.file) })),
        correct,
        kidId: kid.id,
        reveal: { text: t('r_pick', { name: other.name }), before: url(others[0].file), after: nowOf(other, others[0]) },
      });
    } else if (q.type === 'same') {
      // two photos side by side: one kid twice, or two kids
      const ps = (q.photoIds || []).map((pid) => photos.get(pid));
      const ks = ps.map((p) => (solo(p) ? kidsIn(p)[0] : null));
      if (ps.length !== 2 || ks.some((k) => !k) || ps[0] === ps[1]) return warn('w_same');
      const same = ks[0] === ks[1];
      out.push({
        ...base, kind: 'same',
        text: t('q_same'),
        image: null,
        images: ps.map((p) => url(p.file)),
        options: [{ label: t('opt_same') }, { label: t('opt_diff') }],
        correct: same ? 0 : 1,
        kidId: same ? ks[0].id : null,
        reveal: {
          text: same ? t('r_same', { name: ks[0].name }) : t('r_diff', { a: ks[0].name, b: ks[1].name }),
          before: null, after: null,
          pair: ps.map((p, i) => ({ image: url(p.file), name: ks[i].name })),
        },
      });
    } else if (q.type === 'custom') {
      // empty answer boxes are dropped; the correct index follows its answer
      const filled = (q.options || []).map((o, i) => [String(o || '').trim(), i]).filter(([o]) => o);
      const opts = filled.map(([o]) => o);
      const text = String(q.text || '').trim();
      const correct = filled.findIndex(([, i]) => i === Number(q.correct));
      if (!text || opts.length < 2 || opts.length > 4 || correct < 0) {
        return warn('w_custom');
      }
      out.push({
        ...base, kind: 'custom', text,
        image: url(q.image),
        options: opts.map((label) => ({ label })),
        correct,
        kidId: q.kidId && kids.has(q.kidId) ? q.kidId : null,
        reveal: { text: opts[correct], before: null, after: url(q.revealImage) },
      });
    } else {
      warn('w_unknown');
    }
  });
  return { questions: out, warnings, bad };
}

/**
 * Every sentence the announcer may have to say for this quiz, whichever questions get made:
 * the question of every round for every kid, every answer, and the line before the winner.
 */
export function announcerLines(config) {
  const t = makeT(config.settings?.lang);
  const names = config.kids.map((k) => k.name);
  const lines = new Set([(config.settings?.kidQuestionText || '').trim() || t('q_kid'), t('q_duo'), t('q_friend'), t('q_same'), t('r_friend'), t('c_winner')]);
  for (const name of names) for (const key of ['q_pick', 'q_odd', 'r_kid', 'r_pick', 'r_same']) lines.add(t(key, { name }));
  names.forEach((a, i) => names.forEach((b, j) => {
    if (i !== j) lines.add(t('r_diff', { a, b }));
    if (i < j) lines.add(t('r_duo', { a, b }));
  }));
  for (const p of config.photos) {
    const name = p.friend ? String(p.friendName || '').trim() : '';
    if (name) { lines.add(t('r_kid', { name })); lines.add(t('r_friend_named', { name })); }
  }
  for (const q of resolveQuestions(config).questions) { lines.add(q.text); lines.add(q.reveal.text); }
  return [...lines].map((x) => String(x).trim()).filter(Boolean);
}

export class Game {
  constructor({ onChange = () => {}, now = () => Date.now(), lang = () => DEFAULT_LANG } = {}) {
    this.onChange = onChange;
    this.now = now;
    this.lang = lang; // asked every time, so messages follow the language picked in setup
    this.players = new Map();
    this.phase = 'lobby';
    this.questions = [];
    this.qIndex = -1;
    this.round = null;
    this.settings = { ...DEFAULT_SETTINGS };
    this.kidNames = {};
    this.timer = null;
  }

  get t() {
    return makeT(this.lang());
  }

  // ---------- players ----------
  join(rawName, avatar) {
    const name = String(rawName || '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!name) return { error: this.t('e_name') };
    const taken = [...this.players.values()].some((p) => p.name.toLowerCase() === name.toLowerCase());
    if (taken) return { error: this.t('e_taken', { name }) };
    if (this.players.size >= 100) return { error: this.t('e_full') };
    const p = {
      id: id(), token: crypto.randomBytes(16).toString('hex'), name,
      avatar: AVATARS.includes(avatar) ? avatar : AVATARS[this.players.size % AVATARS.length],
      connected: true, joinedAt: this.now(),
    };
    this.resetStats(p);
    this.players.set(p.id, p);
    this.rank();
    this.changed();
    return { player: p };
  }

  resetStats(p) {
    Object.assign(p, {
      score: 0, streak: 0, bestStreak: 0, rank: 0, prevRank: 0, last: null,
      jokers: { fifty: true, double: true },
      correctCount: 0, correctMs: 0, fastestCount: 0, kidCorrect: {},
    });
  }

  byToken(token) {
    return [...this.players.values()].find((p) => p.token === token) || null;
  }

  setConnected(pid, connected) {
    const p = this.players.get(pid);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    this.changed();
    if (!connected) this.maybeCloseEarly();
  }

  kick(pid) {
    if (!this.players.delete(pid)) return false;
    this.round?.answers.delete(pid);
    this.rank();
    this.changed();
    this.maybeCloseEarly();
    return true;
  }

  // ---------- flow ----------
  start(questions, settings = {}, kidNames = {}) {
    if (!questions.length) return { error: this.t('e_no_questions') };
    if (!this.players.size) return { error: this.t('e_no_players') };
    this.questions = questions;
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.kidNames = kidNames;
    for (const p of this.players.values()) this.resetStats(p);
    this.rank();
    this.qIndex = 0;
    this.beginIntro();
    return { ok: true };
  }

  get q() {
    return this.questions[this.qIndex];
  }

  get inGame() {
    return ['intro', 'question', 'reveal', 'leaderboard'].includes(this.phase);
  }

  beginIntro() {
    this.clearTimer();
    this.phase = 'intro';
    this.round = { introEndsAt: this.now() + this.settings.introMs, answers: new Map(), removed: new Map(), doubleDown: new Set() };
    this.timer = setTimeout(() => this.openQuestion(), this.settings.introMs);
    this.changed();
  }

  openQuestion() {
    this.clearTimer();
    this.phase = 'question';
    const r = this.round;
    r.openedAt = this.now();
    r.deadline = r.openedAt + this.q.timeLimit * 1000;
    this.timer = setTimeout(() => this.closeQuestion(), this.q.timeLimit * 1000 + 250);
    this.changed();
  }

  /** The host's one "next" button: advances whatever phase we're in. */
  next() {
    switch (this.phase) {
      case 'intro': return this.openQuestion();
      case 'question': return this.closeQuestion();
      case 'reveal':
        if (this.qIndex >= this.questions.length - 1) return this.finish();
        if (!this.boardDue()) { this.qIndex++; return this.beginIntro(); }
        this.phase = 'leaderboard';
        return this.changed();
      case 'leaderboard':
        this.qIndex++;
        return this.beginIntro();
      default:
    }
  }

  /** Is the full scoreboard shown after the current question? Never after the last one: the podium follows. */
  boardDue() {
    const every = clampInt(this.settings.scoreboardEvery || DEFAULT_SETTINGS.scoreboardEvery, 1, 99);
    return (this.qIndex + 1) % every === 0 && this.qIndex < this.questions.length - 1;
  }

  finish() {
    this.clearTimer();
    if (this.phase === 'question') this.closeQuestion(false);
    this.phase = 'final';
    this.changed();
  }

  backToLobby() {
    this.clearTimer();
    this.phase = 'lobby';
    this.questions = [];
    this.qIndex = -1;
    this.round = null;
    for (const p of this.players.values()) this.resetStats(p);
    this.rank();
    this.changed();
  }

  // ---------- answering ----------
  answer(pid, choice) {
    const p = this.players.get(pid);
    const r = this.round;
    const t = this.t;
    if (!p) return { error: t('e_not_in') };
    if (this.phase !== 'question') return { error: t('e_late') };
    if (r.answers.has(pid)) return { error: t('e_answered') };
    const idx = Number(choice);
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.q.options.length) return { error: t('e_invalid') };
    if ((r.removed.get(pid) || []).includes(idx)) return { error: t('e_removed') };
    const ms = Math.max(0, this.now() - r.openedAt);
    if (this.now() > r.deadline + 500) return { error: t('e_late') };
    r.answers.set(pid, { choice: idx, ms, correct: idx === this.q.correct });
    this.changed();
    this.maybeCloseEarly();
    return { ok: true };
  }

  maybeCloseEarly() {
    if (this.phase !== 'question') return;
    const active = [...this.players.values()].filter((p) => p.connected || this.round.answers.has(p.id));
    if (active.length && active.every((p) => this.round.answers.has(p.id))) {
      // brief pause so the last tap registers on screen before the reveal
      this.clearTimer();
      this.timer = setTimeout(() => this.closeQuestion(), 600);
    }
  }

  joker(pid, kind) {
    const p = this.players.get(pid);
    const r = this.round;
    const t = this.t;
    if (!p || !this.settings.jokers) return { error: t('e_jokers_off') };
    if (this.phase !== 'question') return { error: t('e_joker_phase') };
    if (r.answers.has(pid)) return { error: t('e_answered') };
    if (kind === 'fifty') {
      if (!p.jokers.fifty) return { error: t('e_fifty_used') };
      const n = this.q.options.length;
      if (n < 3) return { error: t('e_fifty_two') };
      const wrong = [...Array(n).keys()].filter((i) => i !== this.q.correct);
      shuffle(wrong);
      r.removed.set(pid, wrong.slice(0, n - 2));
      p.jokers.fifty = false;
    } else if (kind === 'double') {
      if (!p.jokers.double) return { error: t('e_double_used') };
      r.doubleDown.add(pid);
      p.jokers.double = false;
    } else {
      return { error: t('e_joker_unknown') };
    }
    this.changed();
    return { ok: true };
  }

  closeQuestion(notify = true) {
    if (this.phase !== 'question') return;
    this.clearTimer();
    const q = this.q;
    const r = this.round;
    const limitMs = q.timeLimit * 1000;
    let fastest = null;
    for (const [pid, a] of r.answers) if (a.correct && (!fastest || a.ms < fastest.ms)) fastest = { pid, ms: a.ms };
    r.fastest = fastest;

    for (const p of this.players.values()) {
      p.prevRank = p.rank;
      const a = r.answers.get(p.id);
      const doubleDown = r.doubleDown.has(p.id);
      const b = { speed: 0, double: q.double, doubleDown, streak: 0, fastest: 0, penalty: 0 };
      if (a?.correct) {
        p.streak++;
        p.bestStreak = Math.max(p.bestStreak, p.streak);
        b.speed = speedPoints(a.ms, limitMs) * (q.double ? 2 : 1) * (doubleDown ? 2 : 1);
        if (this.settings.streaks) b.streak = Math.min(p.streak - 1, POINTS.streakCap) * POINTS.streakStep;
        if (fastest?.pid === p.id) { b.fastest = POINTS.fastest; p.fastestCount++; }
        p.correctCount++;
        p.correctMs += a.ms;
        if (q.kidId) p.kidCorrect[q.kidId] = (p.kidCorrect[q.kidId] || 0) + 1;
      } else {
        p.streak = 0;
        if (a && doubleDown) b.penalty = POINTS.doubleDownPenalty;
      }
      const delta = b.speed + b.streak + b.fastest - b.penalty;
      const before = p.score;
      p.score = Math.max(0, p.score + delta);
      p.last = { answered: !!a, choice: a ? a.choice : null, correct: !!a?.correct, ms: a ? a.ms : null, delta: p.score - before, breakdown: b, streak: p.streak };
    }
    r.distribution = q.options.map((_, i) => [...r.answers.values()].filter((a) => a.choice === i).length);
    this.rank();
    this.phase = 'reveal';
    if (notify) this.changed();
  }

  // ---------- standings ----------
  rank() {
    const list = this.standings();
    list.forEach((p, i) => {
      p.rank = i > 0 && list[i - 1].score === p.score ? list[i - 1].rank : i + 1;
    });
    return list;
  }

  standings() {
    return [...this.players.values()].sort((a, b) => b.score - a.score || a.joinedAt - b.joinedAt);
  }

  awards() {
    const ps = [...this.players.values()];
    const t = this.t;
    const out = [];
    const best = (score, filter = () => true) => ps.filter(filter).sort((a, b) => score(b) - score(a))[0];
    const streaker = best((p) => p.bestStreak, (p) => p.bestStreak >= 2);
    if (streaker) out.push({ title: t('a_fire'), detail: t('a_fire_d', { n: streaker.bestStreak }), ...pub(streaker) });
    const speedy = best((p) => -p.correctMs / p.correctCount, (p) => p.correctCount > 0);
    if (speedy) out.push({ title: t('a_speed'), detail: t('a_speed_d', { s: t.dec(speedy.correctMs / speedy.correctCount / 1000) }), ...pub(speedy) });
    const finger = best((p) => p.fastestCount, (p) => p.fastestCount > 0);
    if (finger) out.push({ title: t('a_finger'), detail: t('a_finger_d', { n: finger.fastestCount }), ...pub(finger) });
    for (const [kidId, kidName] of Object.entries(this.kidNames)) {
      const total = this.questions.filter((q) => q.kidId === kidId).length;
      if (!total) continue;
      const fan = best((p) => (p.kidCorrect[kidId] || 0) * 1e6 - p.correctMs, (p) => p.kidCorrect[kidId] > 0);
      if (fan) out.push({ title: t('a_knows', { name: kidName }), detail: t('a_knows_d', { n: fan.kidCorrect[kidId], total, name: kidName }), ...pub(fan) });
    }
    return out;
  }

  // ---------- views ----------
  questionView(forHost) {
    const q = this.q;
    const r = this.round;
    if (!q || !['intro', 'question', 'reveal', 'leaderboard'].includes(this.phase)) return null;
    const now = this.now();
    const showPhotos = forHost || this.settings.photosOnPhones;
    const v = {
      index: this.qIndex, total: this.questions.length, kind: q.kind, text: q.text, double: q.double,
      timeLimit: q.timeLimit,
      image: showPhotos ? q.image : null,
      images: showPhotos ? q.images || null : null,
      blur: !!q.blur,
      options: q.options.map((o) => ({ label: o.label || null, color: o.color || null, image: showPhotos ? o.image || null : null })),
      introRemainingMs: this.phase === 'intro' ? Math.max(0, r.introEndsAt - now) : 0,
      remainingMs: this.phase === 'question' ? Math.max(0, r.deadline - now) : 0,
      answeredCount: r.answers.size,
    };
    if (this.phase === 'reveal' || this.phase === 'leaderboard') {
      v.correct = q.correct;
      v.boardNext = this.boardDue();
      v.distribution = r.distribution;
      v.reveal = forHost || this.settings.photosOnPhones ? q.reveal : { text: q.reveal.text };
      const f = r.fastest && this.players.get(r.fastest.pid);
      v.fastest = f ? { ...pub(f), ms: r.fastest.ms } : null;
    }
    return v;
  }

  hostView() {
    const answered = this.round?.answers;
    return {
      phase: this.phase,
      settings: { jokers: this.settings.jokers, streaks: this.settings.streaks },
      players: this.standings().map((p) => ({
        ...pub(p), score: p.score, rank: p.rank, prevRank: p.prevRank, streak: p.streak, connected: p.connected,
        answered: this.phase === 'question' ? !!answered?.has(p.id) : false,
        last: p.last,
      })),
      question: this.questionView(true),
      awards: this.phase === 'final' ? this.awards() : null,
    };
  }

  playerView(pid) {
    const p = this.players.get(pid);
    if (!p) return null;
    const list = this.standings();
    const v = {
      phase: this.phase,
      playerCount: list.length,
      jokersOn: this.settings.jokers,
      me: { ...pub(p), score: p.score, rank: p.rank, streak: p.streak, jokers: p.jokers },
      question: this.questionView(false),
    };
    const r = this.round;
    if (v.question && r) {
      const a = r.answers.get(pid);
      v.question.answered = !!a;
      v.question.myChoice = a ? a.choice : null;
      v.question.removed = r.removed.get(pid) || [];
      v.question.doubleDown = r.doubleDown.has(pid);
    }
    if (['reveal', 'leaderboard', 'final'].includes(this.phase)) {
      v.result = p.last;
      const ahead = list.filter((o) => o.score > p.score).pop();
      v.ahead = ahead ? { name: ahead.name, avatar: ahead.avatar, gap: ahead.score - p.score } : null;
      v.prevRank = p.prevRank;
    }
    if (this.phase === 'final') v.podium = list.slice(0, 3).map((o) => ({ ...pub(o), score: o.score, rank: o.rank }));
    return v;
  }

  // ---------- misc ----------
  changed() {
    this.onChange();
  }

  clearTimer() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  destroy() {
    this.clearTimer();
  }
}

function pub(p) {
  return { id: p.id, name: p.name, avatar: p.avatar };
}

export function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
