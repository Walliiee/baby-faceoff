import { h, toast, LETTERS, t, setLang } from '/common.js';
import { LANGS, friendAnswers } from '/i18n.js';
import { POINTS, LIMITS, KID_COLORS } from '/rules.js';

const app = document.getElementById('app');
const savedEl = document.getElementById('saved');
let cfg = null;
let check = { playable: 0, warnings: [], bad: [], duplicates: [] };
let joinInfo = null;
let openEditor = null;
let uploading = 0;
let saveTimer;

const uid = () => Math.random().toString(36).slice(2, 12);
const url = (f) => `/uploads/${f}`;
const photoById = (id) => cfg.photos.find((p) => p.id === id);
const kidById = (id) => cfg.kids.find((k) => k.id === id);
/** Who is in a photo: no kid yet, one kid, two kids, or (p.friend) a friend who is none of them. */
const kidsIn = (p) => (p.friend ? [] : [...new Set([p.kidId, p.kidId2])].map(kidById).filter(Boolean));
const isTagged = (p) => p.friend || kidsIn(p).length > 0;
const isDupe = (p) => (check.duplicates || []).includes(p.id); // the same picture as an earlier photo
const photosOf = (k) => cfg.photos.filter((p) => !p.after && kidsIn(p).includes(k)); // the kid's baby photos
const aftersOf = (k) => cfg.photos.filter((p) => p.after && kidsIn(p)[0] === k);     // and pictures of them as they look now
/** The name as the game will show it: an empty box counts as "Kid N", same as on the server. */
const kidName = (k) => k.name.trim() || t('kid_n', { n: cfg.kids.indexOf(k) + 1 });

// The big screen's Setup button reuses this tab instead of opening another copy.
window.name = 'bfo-setup';

// Text that repeats something typed elsewhere on the page (a kid's name on the photo tags,
// a question's text in the list). render() rebuilds the page; while you type, only these
// are refreshed, so every section stays in step and the cursor stays where it is.
let liveTexts = [];
function live(fn, tag = 'span', attrs = null) {
  const el = h(tag, attrs, fn());
  liveTexts.push([el, fn]);
  return el;
}
function refreshLive() {
  for (const [el, fn] of liveTexts) {
    const text = fn();
    if (el.textContent !== text) el.textContent = text;
  }
}

async function load() {
  cfg = await fetch('/api/config').then((r) => r.json());
  setLang(cfg.settings.lang);
  joinInfo = await fetch('/api/join-info').then((r) => r.json()).catch(() => null);
  await refreshCheck();
  await refreshVoice();
  render();
}

let changes = 0;
let sending = Promise.resolve();
function save({ rerender = true } = {}) {
  changes++;
  savedEl.textContent = t('s_saving');
  clearTimeout(saveTimer);
  // one request at a time, so each save carries the revision the previous one got back
  saveTimer = setTimeout(() => { sending = sending.then(() => send(rerender)); }, rerender ? 150 : 600);
  if (rerender) render(); else refreshLive();
}
async function send(rerender) {
  const upTo = changes;
  try {
    const res = await fetch('/api/config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cfg) });
    const body = await res.json();
    if (res.status === 409) return await outOfDate();
    if (!res.ok) throw new Error(body.error);
    // keep the local copy: replacing it with the response would drop anything typed while the request was in flight
    cfg.rev = body.rev;
    if (upTo === changes) savedEl.textContent = t('s_saved');
    await refreshCheck();
    await refreshVoice(); // a new name means new sentences for the announcer
    if (rerender) render(); else { renderReady(); refreshWarnings(); renderVoice(); }
  } catch (e) {
    savedEl.textContent = t('s_not_saved');
    toast(t('s_could_not_save', { msg: e.message }));
  }
}
/** The quiz was changed somewhere else (another setup tab). Show that version rather than overwrite it. */
async function outOfDate() {
  clearTimeout(saveTimer);
  cfg = await fetch('/api/config').then((r) => r.json());
  setLang(cfg.settings.lang);
  await refreshCheck();
  render();
  savedEl.textContent = t('s_reloaded');
  toast(t('s_out_of_date'), 9000);
}

async function refreshCheck() {
  check = await fetch('/api/check').then((r) => r.json()).catch(() => check);
}

// ---------------- image upload (resized in the browser) ----------------
async function toJpeg(file, max = 1600) {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bmp = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(t('s_heic', { file: file.name })));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = bmp.width;
  const hgt = bmp.height;
  const scale = Math.min(1, max / Math.max(w, hgt));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale);
  c.height = Math.round(hgt * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.86));
}
/** Uploads a picture and returns its file name. `seen` is set when the server already had the very same picture. */
async function upload(file, seen = {}) {
  const blob = await toJpeg(file);
  const res = await fetch('/api/upload', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  seen.before = !!body.duplicate;
  return body.file;
}
/** Is this uploaded file already somewhere in the quiz? */
const inQuiz = (file) => cfg.photos.some((p) => p.file === file) || cfg.kids.some((k) => k.nowPhoto === file);
function pickFiles({ multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept: 'image/*', multiple });
    input.addEventListener('change', () => resolve([...input.files]));
    input.click();
  });
}
async function addPhotos(files) {
  files = files.filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
  if (!files.length) return;
  uploading += files.length;
  render();
  let skipped = 0;
  for (const f of files) {
    try {
      const seen = {};
      const file = await upload(f, seen);
      if (seen.before && inQuiz(file)) skipped++; // the same picture is already here: do not add it twice
      else cfg.photos.push({ id: uid(), file, kidId: null });
    } catch (e) {
      toast(e.message, 6000);
    }
    uploading--;
    save();
  }
  if (skipped) toast(t('s_already', { n: skipped }), 6000);
}

// ---------------- question generation ----------------
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
// The photo rounds "Make questions from photos" can build, besides one "Who is this baby?" per photo.
const ROUNDS = ['pick', 'odd', 'same', 'blur']; // labels: s_r_<key>, hints: s_r_<key>_d
const rounds = { pick: true, odd: true, same: true, blur: true };

// How many questions "Make questions from photos" should make. Remembered on this computer.
const COUNT = { min: 8, max: 60, standard: 20 };
let howMany = COUNT.standard;
try { howMany = Number(localStorage.getItem('bfo-count')) || COUNT.standard; } catch { /* ignore */ }
function setHowMany(n) {
  howMany = Math.min(COUNT.max, Math.max(COUNT.min, Math.round(Number(n)) || COUNT.standard));
  try { localStorage.setItem('bfo-count', String(howMany)); } catch { /* ignore */ }
  return howMany;
}

/**
 * Makes `howMany` questions from the photos. Not every photo is used, but every kind of round
 * that the photos allow is in the game at least once, and the kids get about equally many photos.
 */
function generate() {
  const pics = cfg.photos.filter((p) => !isDupe(p) && !p.after); // a picture uploaded twice is asked about once; an after-picture never
  const solo = pics.filter((p) => kidsIn(p).length === 1); // exactly one kid: these can go in any round
  const duos = cfg.kids.length >= 3 ? pics.filter((p) => kidsIn(p).length === 2) : [];
  const friends = pics.filter((p) => p.friend);
  if (!solo.length && !duos.length && !friends.length) return toast(t('s_tag_first'));
  const custom = cfg.questions.filter((q) => q.type === 'custom');
  if (cfg.questions.length && !confirm(t('s_replace_confirm'))) return;

  const of = (k) => shuffle(solo.filter((p) => kidsIn(p)[0] === k)); // a kid's photos, in a new random order each time
  const kids = shuffle(cfg.kids.filter((k) => of(k).length));
  // one photo of each kid in turn, so a short quiz does not end up being all about one of them
  const lists = kids.map(of);
  const turns = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) turns.push(l[i]);

  // every kind of round as a pile of ready questions; "who" and "blur" share the pile of single-kid photos
  const one = (type, q) => ({ id: uid(), type, ...q });
  const pile = { who: turns, blur: rounds.blur ? turns : [], duo: shuffle(duos.slice()), friend: shuffle(friends.slice()), pick: [], odd: [], same: [] };
  // "Which baby is X?" shows one photo each of X and up to three of the others
  const rivals = (k) => [k, ...shuffle(kids.filter((o) => o !== k)).slice(0, LIMITS.photoAnswers - 1)];
  if (rounds.pick && kids.length >= 2) for (const k of kids) pile.pick.push(one('pick', { kidId: k.id, photoIds: shuffle(rivals(k).map((o) => of(o)[0].id)) }));
  if (rounds.odd) {
    for (const k of kids) {
      const mine = of(k).slice(0, 3);
      const others = shuffle(solo.filter((p) => kidsIn(p)[0] !== k));
      if (mine.length >= 2 && others.length) pile.odd.push(one('odd', { kidId: k.id, photoIds: shuffle([...mine, others[0]]).map((p) => p.id) }));
    }
  }
  if (rounds.same) {
    // "same baby" and "two different" take turns, so neither answer is a safe guess
    const same = shuffle(kids.filter((k) => of(k).length >= 2)).slice(0, 2).map((k) => of(k).slice(0, 2));
    const pairs = kids.flatMap((a, i) => kids.slice(i + 1).map((b) => [a, b]));
    const different = shuffle(pairs).slice(0, 2).map(([a, b]) => shuffle([of(a)[0], of(b)[0]]));
    for (let i = 0; i < 2; i++) for (const ps of [different[i], same[i]]) if (ps) pile.same.push(one('same', { photoIds: ps.map((p) => p.id) }));
  }
  const kindOf = new Map(); // question -> which kind of round it is, for putting them in a good order
  const take = (kind) => {
    const next = pile[kind].shift();
    if (!next) return null;
    made[kind]++;
    const q = ['pick', 'odd', 'same'].includes(kind) ? next : one('kid', { photoId: next.id, blur: kind === 'blur' });
    kindOf.set(q, kind);
    return q;
  };

  // first one of every kind, then keep going round (who-is-it three times per round) until there are enough
  const made = { who: 0, blur: 0, duo: 0, friend: 0, pick: 0, odd: 0, same: 0 };
  const chosen = [];
  const order = [...Object.keys(pile), 'who', 'blur', 'pick', 'who', 'odd', 'same', 'who', 'duo', 'friend'];
  for (let i = 0, misses = 0; chosen.length < howMany && misses < 9; i++) {
    const q = take(i < order.length ? order[i] : order[7 + ((i - order.length) % 9)]);
    if (q) { chosen.push(q); misses = 0; } else misses++;
  }

  cfg.questions = arrange(chosen, kindOf).concat(custom);
  cfg.questions.forEach((q) => { q.double = false; });
  cfg.questions[cfg.questions.length - 1].double = true;
  save();

  const parts = [t('s_p_who', { n: made.who + made.blur }) + (made.blur ? t('s_p_blurry', { n: made.blur }) : ''),
    made.duo && t('s_p_duo', { n: made.duo }), made.friend && t('s_p_friend', { n: made.friend }),
    made.pick && t('s_p_pick', { n: made.pick }), made.odd && t('s_p_odd', { n: made.odd }), made.same && t('s_p_same', { n: made.same }),
    custom.length && t('s_p_own', { n: custom.length })].filter(Boolean);
  const none = ROUNDS.filter((key) => rounds[key] && !made[key]).map((key) => t(`s_r_${key}`));
  toast(t('s_made', { n: cfg.questions.length, parts: parts.join(', ') })
    + (chosen.length < howMany ? t('s_made_short', { n: chosen.length, wanted: howMany }) : '')
    + (none.length ? t('s_not_enough', { list: none.join(', ') }) : ''), 10000);
}

/**
 * Puts the questions in playing order: never the same picture in two questions in a row, and as far
 * as the mix allows never the same kind of round twice in a row. Starts with a plain "who is it".
 */
function arrange(questions, kindOf) {
  const picsOf = (q) => (q.photoId ? [q.photoId] : q.photoIds || []);
  const shares = (a, b) => picsOf(a).some((id) => picsOf(b).includes(id));
  const left = shuffle(questions.slice());
  const out = [];
  while (left.length) {
    const prev = out.at(-1);
    const before = out.at(-2);
    const waiting = (kind) => left.filter((q) => kindOf.get(q) === kind).length;
    const score = (q) => {
      const kind = kindOf.get(q);
      return waiting(kind) // the kind there is most of goes first, or it piles up at the end
        + (!prev && kind === 'who' ? 500 : 0)
        + (prev && shares(q, prev) ? -1000 : 0)
        + (prev && kind === kindOf.get(prev) ? -100 : 0)
        + (before && shares(q, before) ? -50 : 0)
        + (before && kind === kindOf.get(before) ? -10 : 0);
    };
    const best = left.reduce((a, b) => (score(b) > score(a) ? b : a));
    out.push(left.splice(left.indexOf(best), 1)[0]);
  }
  return out;
}

// ---------------- render ----------------
function render() {
  if (!cfg) return;
  const y = scrollY;
  const focused = document.activeElement?.dataset?.focusKey;
  liveTexts = [];
  renderTop();
  app.replaceChildren(titleSection(), photosSection(), kidsSection(), questionsSection(), settingsSection(), voiceSection(), readySection());
  scrollTo(0, y);
  if (focused) app.querySelector(`[data-focus-key="${focused}"]`)?.focus();
}

/** The bar at the top: page name, language switch, link to the big screen. */
function renderTop() {
  document.title = `${cfg.title} · ${t('s_setup')}`;
  document.getElementById('pagename').textContent = t('s_setup');
  document.getElementById('openscreen').textContent = t('s_open_screen');
  document.getElementById('langs').replaceChildren(...Object.entries(LANGS).map(([code, name]) =>
    h('button', { class: code === t.lang ? 'on' : '', title: t('s_language'), 'aria-pressed': String(code === t.lang),
      onclick: () => { if (code === t.lang) return; cfg.settings.lang = code; setLang(code); save(); } }, name)));
}

function section(step, title, sub, ...body) {
  return h('section', { class: 'card' }, h('h2', null, h('span', { class: 'step' }, step), title), sub && h('p', { class: 'muted' }, sub), ...body);
}

function titleSection() {
  return section('1', t('s_title_h'), t('s_title_sub'),
    h('input', { type: 'text', value: cfg.title, maxlength: 60, style: { fontSize: '20px', width: 'min(100%, 420px)' }, 'data-focus-key': 'title',
      oninput: (e) => { cfg.title = e.target.value; save({ rerender: false }); } }));
}

// Step 3: who the kids are. Name them, give each a photo from today (picked from the uploads
// of step 2), and say who is in each baby photo.
let nowPickerFor = null; // id of the kid whose "now" photo is being picked
let photoFilter = 'all'; // which photos the grid shows: 'all', a kid's id, 'friend' or 'untagged'
/** Photos in groups: the ones without a name first, then kid by kid, then friends. `first` puts one kid's photos at the front. */
function byGroup(photos, first = null) {
  const rank = (p) => (!isTagged(p) ? -2 : first && kidsIn(p).includes(first) ? -1 : p.friend ? cfg.kids.length : cfg.kids.indexOf(kidsIn(p)[0]) + (kidsIn(p).length > 1 ? 0.5 : p.after ? 0.7 : 0));
  return photos.slice().sort((a, b) => rank(a) - rank(b));
}
const inFilter = (p) => photoFilter === 'all' || (photoFilter === 'untagged' ? !isTagged(p) : photoFilter === 'friend' ? !!p.friend : photoFilter === 'after' ? !!p.after : kidsIn(p).some((k) => k.id === photoFilter));
function kidsSection() {
  const untagged = cfg.photos.filter((p) => !isTagged(p)).length;
  const friendCount = cfg.photos.filter((p) => p.friend).length;
  const afterCount = cfg.photos.filter((p) => p.after).length;
  if (photoFilter !== 'all' && !cfg.photos.some(inFilter)) photoFilter = 'all'; // an emptied group (the last photo got a name) shows everything again
  const sorted = byGroup(cfg.photos).filter(inFilter);
  const show = (what) => ({ class: `badge pickgroup${photoFilter === what ? ' on' : ''}`, title: t('s_filter_title'), onclick: () => { photoFilter = photoFilter === what ? 'all' : what; render(); } });
  const picking = kidById(nowPickerFor);
  return section('3', t('s_kids_h'), t('s_kids_sub'),
    h('div', { class: 'kids' }, cfg.kids.map((k, i) => h('div', { class: 'card kid', style: { '--kid': k.color } },
      h('div', { class: 'row', style: { flexWrap: 'nowrap' } },
        h('input', { type: 'text', value: k.name, maxlength: 30, 'data-focus-key': `kid-${k.id}`,
          oninput: (e) => { k.name = e.target.value; save({ rerender: false }); },
          onchange: (e) => { if (!k.name.trim()) { k.name = e.target.value = kidName(k); save({ rerender: false }); } } }),
        h('input', { type: 'color', value: k.color, title: t('s_colour'), onchange: (e) => { k.color = e.target.value; save(); } })),
      h('div', { class: `nowpic${k.nowPhoto ? ' has' : ''}${nowPickerFor === k.id ? ' picking' : ''}`,
        onclick: () => { nowPickerFor = nowPickerFor === k.id ? null : k.id; render(); } },
      k.nowPhoto ? h('img', { src: url(k.nowPhoto), alt: t('s_now_alt', { name: kidName(k) }) }) : t('s_add_now')),
      h('div', { class: 'row' },
        h('span', { class: 'muted', style: { fontWeight: 700, flex: 1 } }, t.n('s_baby_photos', photosOf(k).length) + (aftersOf(k).length ? ` · ${aftersOf(k).length} ${t('s_after').toLowerCase()}` : '')),
        k.nowPhoto && h('button', { class: 'btn small', onclick: () => setNowPhoto(k, null) }, t('s_remove_photo')),
        cfg.kids.length > 2 && h('button', { class: 'btn small danger', onclick: () => removeKid(i) }, t('s_remove'))),
    ))),
    picking && nowPicker(picking),
    cfg.kids.length < LIMITS.kids && h('div', { class: 'row', style: { marginTop: '14px' } },
      h('button', { class: 'btn small', onclick: addKid }, t('s_add_kid'))),
    h('h3', { class: 'tagh' }, t('s_tag_h')),
    h('p', { class: 'muted', style: { margin: '2px 0 0' } }, cfg.photos.length ? t('s_tag_sub') + t('s_after_hint') : t('s_tag_empty')),
    cfg.photos.length > 0 && h('div', { class: 'counts' },
      cfg.kids.map((k) => live(() => `${kidName(k)}: ${photosOf(k).length}`, 'button', { ...show(k.id), style: { '--kid': k.color } })),
      friendCount > 0 && h('button', { ...show('friend'), style: { '--kid': 'var(--ink-2)' } }, `${t('s_friend')}: ${friendCount}`),
      afterCount > 0 && h('button', { ...show('after'), style: { '--kid': 'var(--good)' } }, `${t('s_after')}: ${afterCount}`),
      untagged > 0 && h('button', { ...show('untagged'), style: { '--kid': 'var(--bad)', color: photoFilter === 'untagged' ? '#fff' : 'var(--bad)' } }, t('s_untagged', { n: untagged })),
      h('button', { ...show('all'), style: { '--kid': 'var(--ink)' } }, t('s_show_all', { n: cfg.photos.length }))),
    h('div', { class: 'photos' }, sorted.map((p) => h('div', { class: `photo${isTagged(p) ? '' : ' untagged'}${isDupe(p) ? ' dupe' : ''}${p.after ? ' after' : ''}` },
      h('img', { src: url(p.file), alt: '', loading: 'lazy' }),
      isDupe(p) && h('span', { class: 'dupetag', title: t('s_dupe_d') }, t('s_dupe')),
      h('button', { class: 'del', title: t('s_delete_photo'), onclick: () => deletePhoto(p) }, '×'),
      h('div', { class: 'tags' },
        cfg.kids.map((k) => live(() => kidName(k), 'button', {
          class: kidsIn(p).includes(k) ? 'on' : '', style: { '--kid': k.color }, onclick: () => toggleKid(p, k),
        })),
        h('button', { class: `friend${p.friend ? ' on' : ''}`, onclick: () => toggleFriend(p) }, t('s_friend')),
        h('button', { class: `afterbtn${p.after ? ' on' : ''}`, title: t('s_after_d'), onclick: () => toggleAfter(p) }, t('s_after'))),
      p.friend && h('div', { class: 'friendbox' },
        h('input', { type: 'text', value: p.friendName || '', maxlength: 30, placeholder: t('s_friend_name'), 'data-focus-key': `fn-${p.id}`,
          oninput: (e) => { p.friendName = e.target.value; save({ rerender: false }); } }),
        h('input', { type: 'text', value: p.decoys || '', maxlength: 120, placeholder: t('s_friend_decoys'), title: t('s_friend_decoys'), 'data-focus-key': `fd-${p.id}`,
          oninput: (e) => { p.decoys = e.target.value; save({ rerender: false }); } }))))));
}
/** Tap a kid on or off. Up to two kids can be in one photo; a third tap replaces the second. */
function toggleKid(p, k) {
  let who = kidsIn(p);
  if (who.includes(k)) who = who.filter((x) => x !== k);
  else if (who.length < 2) who.push(k);
  else who[1] = k;
  Object.assign(p, { friend: false, kidId: who[0]?.id || null, kidId2: who[1]?.id || null, after: !!p.after && who.length === 1 });
  save();
}
/** Mark a photo as an after-picture: the kid as they look now. It belongs to exactly one kid. */
function toggleAfter(p) {
  if (!p.after && kidsIn(p).length !== 1) return toast(t('s_after_first'));
  p.after = !p.after;
  save();
}
function toggleFriend(p) {
  Object.assign(p, { friend: !p.friend, kidId: null, kidId2: null, after: false });
  save();
}

/** The uploaded photos, to pick one kid's photo from today. */
function nowPicker(k) {
  const close = () => { nowPickerFor = null; render(); };
  return h('div', { class: 'nowpicker', style: { '--kid': k.color } },
    h('b', null, live(() => t('s_now_pick_h', { name: kidName(k) }))),
    h('span', { class: 'muted' }, t('s_now_pick_sub')),
    cfg.photos.length
      ? h('div', { class: 'choices' }, byGroup(cfg.photos, k).map((p) => h('button', { class: `choice${p.file === k.nowPhoto ? ' on' : ''}`, onclick: () => setNowPhoto(k, p) }, h('img', { src: url(p.file), alt: '', loading: 'lazy' }))))
      : h('span', { class: 'muted' }, t('s_now_none')),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: async () => {
        const [f] = await pickFiles();
        if (!f) return;
        try { setNowPhoto(k, { file: await upload(f) }); } catch (e) { toast(e.message, 6000); }
      } }, t('s_now_upload')),
      h('button', { class: 'btn small', onclick: close }, t('s_cancel'))));
}
/**
 * Make an uploaded photo the kid's photo from today (or clear it with null).
 * A photo picked from the pile stays there: it can still be a baby photo in the questions.
 */
function setNowPhoto(k, p) {
  k.nowPhoto = p ? p.file : null;
  nowPickerFor = null;
  save();
}
function addKid() {
  // first colour no other kid has, so two answer buttons never look the same
  const used = cfg.kids.map((k) => k.color.toLowerCase());
  const color = KID_COLORS.find((c) => !used.includes(c)) || KID_COLORS[cfg.kids.length];
  cfg.kids.push({ id: uid(), name: t('kid_n', { n: cfg.kids.length + 1 }), color, nowPhoto: null });
  save();
}
function removeKid(i) {
  const k = cfg.kids[i];
  if (!confirm(t('s_remove_kid_confirm', { name: kidName(k) }))) return;
  cfg.kids.splice(i, 1);
  cfg.photos.forEach((p) => {
    const who = kidsIn(p).filter((x) => x !== k);
    Object.assign(p, { kidId: who[0]?.id || null, kidId2: who[1]?.id || null, after: !!p.after && who.length === 1 });
  });
  cfg.questions = cfg.questions.filter((q) => !(['pick', 'odd'].includes(q.type) && q.kidId === k.id));
  save();
}

// Step 2: everything goes into one pile. Who is who is said in step 3.
function photosSection() {
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden', onchange: (e) => addPhotos([...e.target.files]) });
  const drop = h('div', { class: 'drop', onclick: () => input.click() },
    t('s_drop'),
    h('div', { class: 'muted', style: { fontWeight: 600, marginTop: '6px' } }, t('s_drop_sub')));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addPhotos([...e.dataTransfer.files]); });
  const total = new Set([...cfg.photos.map((p) => p.file), ...cfg.kids.map((k) => k.nowPhoto).filter(Boolean)]).size;
  return section('2', t('s_photos_h'), t('s_photos_sub'),
    input, drop,
    uploading > 0 && h('p', { class: 'uploading' }, t.n('s_uploading', uploading)),
    total > 0 && h('p', { class: 'uploaded' }, t.n('s_uploaded', total)));
}
function deletePhoto(p) {
  const used = cfg.questions.filter((q) => q.photoId === p.id || (q.photoIds || []).includes(p.id));
  if (!confirm(used.length ? t('s_delete_photo_used', { n: used.length }) : t('s_delete_photo_confirm'))) return;
  cfg.photos = cfg.photos.filter((x) => x !== p);
  cfg.questions = cfg.questions.filter((q) => !used.includes(q));
  save();
}

function questionsSection() {
  return section('4', t('s_q_h'), t('s_q_sub', { q: cfg.settings.kidQuestionText.trim() || t('q_kid') }),
    h('div', { class: 'rounds' }, ROUNDS.map((key) => h('label', { class: 'inline', title: t(`s_r_${key}_d`) },
      h('input', { type: 'checkbox', checked: rounds[key], 'data-round': key, onchange: (e) => { rounds[key] = e.target.checked; } }),
      h('span', null, t(`s_r_${key}`), h('small', null, t(`s_r_${key}_d`)))))),
    h('div', { class: 'row' },
      h('label', { class: 'inline' }, t('s_count'),
        h('input', { type: 'number', id: 'howmany', min: COUNT.min, max: COUNT.max, value: howMany, style: { width: '76px' },
          onchange: (e) => { e.target.value = setHowMany(e.target.value); } })),
      h('button', { class: 'btn primary', id: 'make', onclick: () => { setHowMany(document.getElementById('howmany').value); generate(); } }, t('s_make')),
      h('span', { style: { flex: 1 } }),
      h('button', { class: 'btn small', onclick: addCustom }, t('s_own')),
      cfg.questions.length > 1 && h('button', { class: 'btn small', onclick: () => { shuffle(cfg.questions); save(); } }, t('s_shuffle')),
      cfg.questions.length > 0 && h('button', { class: 'btn small danger', onclick: () => { if (confirm(t('s_clear_confirm'))) { cfg.questions = []; save(); } } }, t('s_clear'))),
    h('ul', { class: `warns${check.warnings.length ? '' : ' hidden'}`, id: 'warns' }, check.warnings.map((w) => h('li', null, w))),
    h('div', { class: 'qlist' }, cfg.questions.map((q, i) => questionRow(q, i))),
    !cfg.questions.length && h('p', { class: 'muted', style: { marginTop: '14px' } }, t('s_no_q')));
}
const isBad = (i) => (check.bad || []).includes(i + 1);
/** After a save made while typing: update the warnings without rebuilding the page. */
function refreshWarnings() {
  const ul = document.getElementById('warns');
  if (!ul) return;
  ul.classList.toggle('hidden', !check.warnings.length);
  ul.replaceChildren(...check.warnings.map((w) => h('li', null, w)));
  app.querySelectorAll('.qlist > .q').forEach((el, i) => el.classList.toggle('bad', isBad(i)));
}
function addCustom() {
  const q = { id: uid(), type: 'custom', text: '', options: ['', '', '', ''], correct: 0 };
  cfg.questions.push(q);
  openEditor = q.id;
  save();
}

function questionRow(q, i) {
  // text and sub are functions: they are re-read while you type a name or a question elsewhere
  let thumbs = [];
  let text;
  let sub;
  if (q.type === 'kid') {
    const p = photoById(q.photoId);
    const who = p ? kidsIn(p) : [];
    thumbs = p ? [p.file] : [];
    const friend = () => p && friendAnswers(p, cfg.photos); // re-read while the name is being typed
    text = () => (friend() ? t('q_friend') : who.length === 2 ? t('q_duo') : cfg.settings.kidQuestionText.trim() || t('q_kid'));
    sub = () => (friend() ? t('s_answer', { x: `${friend().name} (${friend().options.filter((o) => o !== friend().name).join(', ')})` })
      : p?.friend ? t('s_answer', { x: t('s_none_friend') })
      : who.length === 2 ? t('s_answer', { x: t('pair', { a: kidName(who[0]), b: kidName(who[1]) }) })
      : who.length ? t('s_answer', { x: kidName(who[0]) }) : t('s_no_kid'));
  } else if (q.type === 'pick') {
    thumbs = (q.photoIds || []).map(photoById).filter(Boolean).map((p) => p.file);
    const k = kidById(q.kidId);
    text = () => t('q_pick', { name: k ? kidName(k) : '?' });
    sub = () => t('s_pick_sub');
  } else if (q.type === 'odd') {
    thumbs = (q.photoIds || []).map(photoById).filter(Boolean).map((p) => p.file);
    const k = kidById(q.kidId);
    text = () => t('q_odd', { name: k ? kidName(k) : '?' });
    sub = () => t('s_odd_sub');
  } else if (q.type === 'same') {
    const ps = (q.photoIds || []).map(photoById).filter(Boolean);
    const ks = ps.map((p) => (kidsIn(p).length === 1 ? kidsIn(p)[0] : null));
    thumbs = ps.map((p) => p.file);
    text = () => t('q_same');
    sub = () => (ks.length !== 2 || ks.some((k) => !k) ? t('s_same_need')
      : ks[0] === ks[1] ? t('s_same_ans', { name: kidName(ks[0]) }) : t('s_diff_ans', { a: kidName(ks[0]), b: kidName(ks[1]) }));
  } else {
    thumbs = q.image ? [q.image] : [];
    text = () => q.text || t('s_new_q');
    sub = () => (q.options?.[q.correct] ? t('s_answer', { x: q.options[q.correct] }) : t('s_choose_right'));
  }
  const move = (d) => { const j = i + d; if (j < 0 || j >= cfg.questions.length) return; [cfg.questions[i], cfg.questions[j]] = [cfg.questions[j], cfg.questions[i]]; save(); };
  return h('div', { class: `q${isBad(i) ? ' bad' : ''}` },
    h('span', { class: 'n' }, i + 1),
    h('div', { class: 'thumbs' }, thumbs.map((f) => h('img', { src: url(f), alt: '', loading: 'lazy' }))),
    h('div', { class: 'txt' }, live(text), live(sub, 'small')),
    h('div', { class: 'tools' },
      h('select', { title: t('s_seconds'), onchange: (e) => { q.timeLimit = Number(e.target.value) || undefined; save(); } },
        [['', t('s_secs_default', { n: cfg.settings.timeLimit })], ...[5, 10, 15, 20, 30, 45, 60].map((s) => [s, t('s_secs', { n: s })])].map(([v, l]) => h('option', { value: v, selected: String(q.timeLimit || '') === String(v) }, l))),
      q.type === 'kid' && h('label', { class: 'inline', title: t('s_blur_title') },
        h('input', { type: 'checkbox', checked: q.blur, onchange: (e) => { q.blur = e.target.checked; save(); } }), '🌫'),
      h('label', { class: 'inline', title: t('s_double_title') }, h('input', { type: 'checkbox', checked: q.double, onchange: (e) => { q.double = e.target.checked; save(); } }), '2×'),
      q.type === 'custom' && h('button', { class: 'btn small', onclick: () => { openEditor = openEditor === q.id ? null : q.id; render(); } }, openEditor === q.id ? t('s_done') : t('s_edit')),
      h('button', { class: 'btn small ghost', title: t('s_up'), onclick: () => move(-1) }, '↑'),
      h('button', { class: 'btn small ghost', title: t('s_down'), onclick: () => move(1) }, '↓'),
      h('button', { class: 'btn small ghost danger', title: t('s_delete'), onclick: () => { cfg.questions.splice(i, 1); save(); } }, '✕')),
    q.type === 'custom' && openEditor === q.id && customEditor(q));
}

function customEditor(q) {
  q.options = q.options || ['', '', '', ''];
  while (q.options.length < 4) q.options.push('');
  return h('div', { class: 'editor' },
    h('input', { type: 'text', placeholder: t('s_q_ph'), value: q.text || '', maxlength: 160, 'data-focus-key': `qt-${q.id}`,
      oninput: (e) => { q.text = e.target.value; save({ rerender: false }); } }),
    q.options.map((o, j) => h('div', { class: 'optrow' },
      h('span', { class: `letter opt${j}`, style: { background: `var(--o${j})`, color: '#fff' } }, LETTERS[j]),
      h('input', { type: 'text', placeholder: t(j < 2 ? 's_ans_ph' : 's_ans_opt', { letter: LETTERS[j] }), value: o, maxlength: 60, 'data-focus-key': `qo-${q.id}-${j}`,
        oninput: (e) => { q.options[j] = e.target.value; save({ rerender: false }); } }),
      h('label', { class: 'inline' }, h('input', { type: 'radio', name: `c-${q.id}`, checked: q.correct === j, onchange: () => { q.correct = j; save(); } }), t('s_right')))),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: async () => { const [f] = await pickFiles(); if (!f) return; try { q.image = await upload(f); save(); } catch (e) { toast(e.message, 6000); } } }, q.image ? t('s_change_photo') : t('s_photo_opt')),
      q.image && h('button', { class: 'btn small', onclick: () => { q.image = null; save(); } }, t('s_remove_photo')),
      h('label', { class: 'inline' }, t('s_about'), h('select', { onchange: (e) => { q.kidId = e.target.value || null; save(); } },
        h('option', { value: '' }, t('s_nobody')),
        cfg.kids.map((k) => live(() => kidName(k), 'option', { value: k.id, selected: q.kidId === k.id })))),
    ));
}

function settingsSection() {
  const s = cfg.settings;
  const set = (k, v) => { s[k] = v; save(); };
  const addresses = joinInfo?.addresses || [];
  return section('5', t('s_rules_h'), null,
    h('div', { class: 'settings' },
      h('label', null, t('s_secs_per'),
        h('input', { type: 'number', min: 5, max: 120, value: s.timeLimit, onchange: (e) => set('timeLimit', Number(e.target.value) || 20) }),
        h('small', null, t('s_secs_hint', { max: t.fmt(POINTS.max), min: t.fmt(POINTS.min) }))),
      h('label', null, t('s_board_every'),
        h('input', { type: 'number', min: 1, max: 50, value: s.scoreboardEvery, id: 'boardevery', onchange: (e) => set('scoreboardEvery', Math.min(50, Math.max(1, Math.round(Number(e.target.value)) || 5))) }),
        h('small', null, t('s_board_every_d'))),
      h('label', null, t('s_kqt'),
        h('input', { type: 'text', value: s.kidQuestionText, placeholder: t('q_kid'), maxlength: 80, 'data-focus-key': 'kqt', oninput: (e) => { s.kidQuestionText = e.target.value; save({ rerender: false }); } })),
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: s.streaks, onchange: (e) => set('streaks', e.target.checked) }),
        h('span', null, t('s_streak'), h('br'), h('small', null, t('s_streak_d', { step: POINTS.streakStep, cap: POINTS.streakStep * POINTS.streakCap })))),
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: s.jokers, onchange: (e) => set('jokers', e.target.checked) }),
        h('span', null, t('s_jokers'), h('br'), h('small', null, t('s_jokers_d', { penalty: POINTS.doubleDownPenalty })))),
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: s.photosOnPhones, onchange: (e) => set('photosOnPhones', e.target.checked) }),
        h('span', null, t('s_phones'), h('br'), h('small', null, t('s_phones_d')))),
      addresses.length > 1 && h('label', null, t('s_join_addr'),
        h('select', { onchange: (e) => set('joinHost', e.target.value) },
          h('option', { value: '' }, t('s_auto', { addr: addresses[0].address })),
          addresses.map((a) => h('option', { value: a.address, selected: s.joinHost === a.address }, `${a.address} (${a.iface})`))),
        h('small', null, t('s_addr_hint')))));
}

// ---------------- announcer voice (ElevenLabs, optional) ----------------
const voice = { status: null, voices: [], busy: false, note: '', error: '' };
async function voiceApi(pathname, method = 'GET', body) {
  const res = await fetch(pathname, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
async function refreshVoice() {
  try {
    voice.status = await voiceApi('/api/voice');
    if (voice.status.hasKey && !voice.voices.length) voice.voices = (await voiceApi('/api/voice/voices')).voices;
  } catch (e) { voice.error = e.message; }
}
/** Run one voice action, showing progress and what went wrong. */
async function voiceDo(fn) {
  Object.assign(voice, { busy: true, error: '', note: '' });
  renderVoice();
  try { await fn(); } catch (e) { voice.error = t('s_voice_error', { msg: e.message }); }
  voice.busy = false;
  renderVoice();
}
const saveVoiceKey = (key) => voiceDo(async () => {
  voice.status = await voiceApi('/api/voice', 'PUT', { key });
  voice.voices = key ? (await voiceApi('/api/voice/voices')).voices : [];
});
const pickVoice = (id) => voiceDo(async () => {
  voice.status = await voiceApi('/api/voice', 'PUT', { voiceId: id, voiceName: voice.voices.find((v) => v.id === id)?.name || '' });
});
const tryVoice = () => voiceDo(async () => {
  const r = await voiceApi('/api/voice/generate', 'POST', { sample: true });
  if (r.failed) throw new Error(r.failed.error);
  if (r.sample) new Audio(`/voice/${r.sample}`).play();
  voice.status = await voiceApi('/api/voice');
});
const makeVoice = () => voiceDo(async () => {
  // a few sentences per request, so the page can show how far it is
  for (;;) {
    const r = await voiceApi('/api/voice/generate', 'POST', { limit: 4 });
    voice.status = r;
    if (r.failed) throw new Error(r.failed.error);
    if (r.ready >= r.total || !r.made) break;
    voice.note = t('s_voice_working', { ready: r.ready, total: r.total });
    renderVoice();
  }
});
function voiceSection() {
  return h('section', { class: 'card', id: 'voice' }, voiceBody());
}
function voiceBody() {
  const v = voice.status;
  const done = v && v.total > 0 && v.ready >= v.total;
  return [
    h('h2', null, h('span', { class: 'step' }, '6'), t('s_voice_h')),
    h('p', { class: 'muted' }, t('s_voice_sub')),
    !v?.hasKey
      ? h('div', { class: 'row' },
        h('input', { type: 'password', id: 'voicekey', placeholder: t('s_voice_key'), autocomplete: 'off', style: { width: 'min(100%, 380px)' }, 'data-focus-key': 'voicekey' }),
        h('button', { class: 'btn small', disabled: voice.busy, onclick: () => { const k = document.getElementById('voicekey').value.trim(); if (k) saveVoiceKey(k); } }, t('s_voice_save')))
      : h('div', { class: 'row' },
        h('label', { class: 'inline' }, t('s_voice_pick'),
          h('select', { id: 'voicepick', disabled: voice.busy, onchange: (e) => e.target.value && pickVoice(e.target.value) },
            h('option', { value: '' }, t('s_voice_choose')),
            voice.voices.map((x) => h('option', { value: x.id, selected: x.id === v.voiceId }, x.about ? `${x.name} (${x.about})` : x.name)))),
        h('button', { class: 'btn small', disabled: voice.busy || !v.voiceId, onclick: tryVoice }, t('s_voice_sample')),
        h('button', { class: 'btn primary', id: 'makevoice', disabled: voice.busy || !v.voiceId || done, onclick: makeVoice }, t('s_voice_make')),
        h('span', { style: { flex: 1 } }),
        h('button', { class: 'btn small danger', disabled: voice.busy, onclick: () => saveVoiceKey('') }, t('s_voice_forget'))),
    // sentences can also be there without a key: made elsewhere and dropped into data/voice/
    v?.voiceId && (v.hasKey || v.ready > 0) && h('p', { class: done ? 'uploaded' : 'muted', id: 'voicestatus', style: { margin: '12px 0 0', fontWeight: 700 } },
      voice.busy && voice.note ? voice.note : done ? t('s_voice_done', { total: v.total }) : `${t('s_voice_status', { ready: v.ready, total: v.total })} ${t('s_voice_again')}`),
    voice.error && h('p', { id: 'voiceerror', style: { margin: '10px 0 0', fontWeight: 700, color: 'var(--bad)' } }, voice.error),
  ];
}
function renderVoice() {
  const el = document.getElementById('voice');
  if (!el) return;
  const focused = document.activeElement?.id === 'voicekey' ? document.activeElement.value : null;
  el.replaceChildren(...voiceBody().filter(Boolean));
  if (focused != null) { const box = document.getElementById('voicekey'); if (box) { box.value = focused; box.focus(); } }
}

function readySection() {
  return h('section', { class: 'card', id: 'ready' }, readyBody());
}
function readyBody() {
  return h('div', { class: 'ready' },
    h('span', null, check.playable ? t('s_ready', { n: check.playable }) : t('s_not_ready')),
    joinInfo && h('span', { class: 'muted', style: { fontWeight: 700, fontSize: '15px' } }, t('s_guests', { url: joinInfo.url })),
    h('span', { style: { flex: 1 } }),
    h('a', { class: 'btn primary', href: '/screen', target: 'bfo-screen' }, t('s_open_screen')));
}
function renderReady() {
  document.getElementById('ready')?.replaceChildren(readyBody());
}

load().catch((e) => { app.replaceChildren(h('p', null, t('s_could_not_load', { msg: e.message }))); });
