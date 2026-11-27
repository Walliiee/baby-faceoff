import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, resolveQuestions, speedPoints } from '../game.js';

const kids = [{ id: 'a', name: 'Ada' }, { id: 'b', name: 'Ben' }, { id: 'c', name: 'Cy' }];
const photos = [{ id: 'p1', file: 'x1.jpg', kidId: 'a' }, { id: 'p2', file: 'x2.jpg', kidId: 'b' }, { id: 'p3', file: 'x3.jpg', kidId: 'c' }, { id: 'p4', file: 'x4.jpg', kidId: null }];
const config = (questions) => ({ kids, photos, questions, settings: { timeLimit: 20, lang: 'en' } });

function setup(questions, settings = {}) {
  let t = 1_000_000;
  const g = new Game({ now: () => t, lang: () => 'en' });
  const { questions: qs } = resolveQuestions(config(questions));
  const players = ['Ann', 'Bob', 'Cat'].map((n) => g.join(n).player);
  g.start(qs, { introMs: 10, ...settings }, { a: 'Ada', b: 'Ben', c: 'Cy' });
  g.openQuestion();
  return { g, players, advance: (ms) => { t += ms; }, at: () => t };
}

test('speed points run from 1000 down to 250', () => {
  assert.equal(speedPoints(0, 20000), 1000);
  assert.equal(speedPoints(10000, 20000), 625);
  assert.equal(speedPoints(20000, 20000), 250);
  assert.equal(speedPoints(99999, 20000), 250);
});

test('resolve builds kid, pick and custom questions and skips broken ones', () => {
  const { questions, warnings } = resolveQuestions(config([
    { id: 'q1', type: 'kid', photoId: 'p2' },
    { id: 'q2', type: 'kid', photoId: 'p4' },
    { id: 'q3', type: 'pick', kidId: 'c', photoIds: ['p1', 'p3', 'p2'] },
    { id: 'q4', type: 'pick', kidId: 'c', photoIds: ['p1', 'p2'] },
    { id: 'q5', type: 'custom', text: 'Who cried most?', options: ['Ada', '', 'Cy', ''], correct: 2 },
    { id: 'q6', type: 'custom', text: 'Bad', options: ['x', '', 'y'], correct: 1 },
  ]));
  assert.deepEqual(questions.map((q) => q.id), ['q1', 'q3', 'q5']);
  assert.equal(warnings.length, 3);
  assert.equal(questions[0].correct, 1);
  assert.deepEqual(questions[0].options.map((o) => o.label), ['Ada', 'Ben', 'Cy']);
  assert.equal(questions[1].correct, 1);
  assert.deepEqual(questions[2].options.map((o) => o.label), ['Ada', 'Cy']);
  assert.equal(questions[2].correct, 1);
});

test('scoring: speed, streak, fastest, double question, double down, floor at zero', () => {
  const qs = [
    { id: 'q1', type: 'kid', photoId: 'p1' },
    { id: 'q2', type: 'kid', photoId: 'p2', double: true },
    { id: 'q3', type: 'kid', photoId: 'p3' },
  ];
  const { g, players: [ann, bob, cat], advance } = setup(qs);
  // Q1: Ann right at 0s, Bob right at 10s, Cat wrong
  g.answer(ann.id, 0); advance(10000); g.answer(bob.id, 0); g.answer(cat.id, 2);
  g.closeQuestion();
  assert.equal(ann.score, 1000 + 50); // fastest bonus
  assert.equal(bob.score, 625);
  assert.equal(cat.score, 0);
  assert.equal(ann.rank, 1); assert.equal(bob.rank, 2); assert.equal(cat.rank, 3);

  // Q2 (double): Ann right instantly with streak 2, Cat doubles down and is wrong (score stays at 0)
  g.next(); g.next(); g.openQuestion();
  assert.ok(g.joker(cat.id, 'double').ok);
  assert.ok(g.joker(cat.id, 'double').error, 'double down only once');
  g.answer(ann.id, 1); g.answer(cat.id, 0);
  advance(20000); g.closeQuestion();
  assert.equal(ann.last.delta, 2000 + 50 + 50); // 2x speed + streak + fastest
  assert.equal(bob.streak, 0);
  assert.equal(cat.score, 0);
  assert.equal(cat.last.breakdown.penalty, 300);

  // Q3: Bob doubles down and is right at 0s
  g.next(); g.next(); g.openQuestion();
  g.joker(bob.id, 'double');
  g.answer(bob.id, 2);
  g.closeQuestion();
  assert.equal(bob.last.delta, 2000 + 50); // doubled speed + fastest, streak reset earlier
  assert.equal(bob.prevRank, 2);
  g.next();
  assert.equal(g.phase, 'final');
  const awards = g.awards();
  assert.ok(awards.find((a) => a.title === 'On fire' && a.name === 'Ann'));
  assert.ok(awards.find((a) => a.title === 'Knows Ben best' && a.name === 'Ann'));
});

test('50/50 removes one wrong answer of three and blocks it', () => {
  const { g, players: [ann] } = setup([{ id: 'q1', type: 'kid', photoId: 'p1' }]);
  assert.ok(g.joker(ann.id, 'fifty').ok);
  const removed = g.round.removed.get(ann.id);
  assert.equal(removed.length, 1);
  assert.notEqual(removed[0], 0);
  assert.ok(g.answer(ann.id, removed[0]).error);
  assert.ok(g.answer(ann.id, 0).ok);
  assert.ok(g.answer(ann.id, 0).error, 'no second answer');
  g.destroy();
});

test('question closes early when every connected player has answered', async () => {
  const { g, players: [ann, bob, cat] } = setup([{ id: 'q1', type: 'kid', photoId: 'p1' }]);
  g.setConnected(cat.id, false);
  g.answer(ann.id, 0); g.answer(bob.id, 1);
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(g.phase, 'reveal');
  g.destroy();
});

test('names must be unique and non-empty; player views hide the answer until reveal', () => {
  const { g, players: [ann] } = setup([{ id: 'q1', type: 'kid', photoId: 'p1' }]);
  assert.ok(g.join('  ').error);
  assert.ok(g.join('ann').error);
  assert.equal(g.playerView(ann.id).question.correct, undefined);
  assert.equal(g.hostView().question.correct, undefined);
  g.closeQuestion();
  assert.equal(g.playerView(ann.id).question.correct, 0);
  g.destroy();
});

test('resolve builds the extra photo rounds: odd one out, same or different, blurry', () => {
  const more = { kids, photos: [...photos, { id: 'p5', file: 'x5.jpg', kidId: 'a' }, { id: 'p6', file: 'x6.jpg', kidId: 'a' }], settings: { timeLimit: 20, lang: 'en' } };
  const { questions, warnings } = resolveQuestions({ ...more, questions: [
    { id: 'o1', type: 'odd', kidId: 'a', photoIds: ['p1', 'p2', 'p5', 'p6'] },   // Ben is the odd one among Adas
    { id: 'o2', type: 'odd', kidId: 'a', photoIds: ['p1', 'p2', 'p3'] },         // two odd ones: broken
    { id: 'o3', type: 'odd', kidId: 'a', photoIds: ['p1', 'p5', 'p4'] },         // odd one is untagged: broken
    { id: 's1', type: 'same', photoIds: ['p1', 'p5'] },
    { id: 's2', type: 'same', photoIds: ['p1', 'p2'] },
    { id: 's3', type: 'same', photoIds: ['p1', 'p4'] },                          // untagged: broken
    { id: 's4', type: 'same', photoIds: ['p1', 'p1'] },                          // same photo twice: broken
    { id: 'b1', type: 'kid', photoId: 'p3', blur: true },
  ] });
  assert.deepEqual(questions.map((q) => q.id), ['o1', 's1', 's2', 'b1']);
  assert.equal(warnings.length, 4);
  const [odd, same, diff, blurry] = questions;
  assert.equal(odd.kind, 'pick');
  assert.equal(odd.text, 'Which baby is NOT Ada?');
  assert.equal(odd.correct, 1);
  assert.equal(odd.options.length, 4);
  assert.equal(odd.reveal.text, "That's Ben!");
  assert.equal(same.kind, 'same');
  assert.deepEqual(same.options.map((o) => o.label), ['Same baby', 'Two different']);
  assert.equal(same.correct, 0);
  assert.equal(same.reveal.text, 'Both are Ada!');
  assert.deepEqual(same.images, ['/uploads/x1.jpg', '/uploads/x5.jpg']);
  assert.equal(diff.correct, 1);
  assert.equal(diff.reveal.text, 'Ada and Ben!');
  assert.deepEqual(diff.reveal.pair.map((p) => p.name), ['Ada', 'Ben']);
  assert.equal(blurry.blur, true);
  assert.equal(blurry.kind, 'kid');

  // the phones get the two photos and the blur flag, but never who is in them before the reveal
  const g = new Game({ now: () => 1 });
  const p = g.join('Ann').player;
  g.start([same, blurry], { introMs: 10 }, {});
  g.openQuestion();
  const v = g.playerView(p.id).question;
  assert.deepEqual(v.images, same.images);
  assert.equal(v.reveal, undefined);
  assert.equal(JSON.stringify(v).includes('Ada'), false);
  g.destroy();
});

test('a photo can show two kids, or a friend who is none of them', () => {
  const pics = [...photos, { id: 'd1', file: 'd1.jpg', kidId: 'a', kidId2: 'c' }, { id: 'f1', file: 'f1.jpg', friend: true }];
  const cfg = (questions, k = kids) => ({ kids: k, photos: pics, questions, settings: { timeLimit: 20, lang: 'en' } });
  const { questions, warnings } = resolveQuestions(cfg([
    { id: 'solo', type: 'kid', photoId: 'p2' },
    { id: 'duo', type: 'kid', photoId: 'd1' },
    { id: 'friend', type: 'kid', photoId: 'f1' },
    { id: 'pick', type: 'pick', kidId: 'a', photoIds: ['p1', 'p2', 'd1'] }, // a two-kid photo makes "which baby is Ada" unfair
    { id: 'same', type: 'same', photoIds: ['p1', 'f1'] },                    // a friend has no name to reveal
  ]));
  assert.deepEqual(questions.map((q) => q.id), ['solo', 'duo', 'friend']);
  assert.equal(warnings.length, 2);
  const [solo, duo, friend] = questions;
  // with a friend in the pile, every "who is this baby" gets the extra answer, or it would give the friend away
  assert.deepEqual(solo.options.map((o) => o.label), ['Ada', 'Ben', 'Cy', 'None of them']);
  assert.equal(solo.correct, 1);
  assert.deepEqual(friend.options.map((o) => o.label), ['Ada', 'Ben', 'Cy', 'None of them']);
  assert.equal(friend.correct, 3);
  assert.equal(friend.reveal.text, "None of them: it's a friend!");
  assert.equal(duo.text, 'Who are these two?');
  assert.deepEqual(duo.options.map((o) => o.label), ['Ada and Ben', 'Ada and Cy', 'Ben and Cy']);
  assert.equal(duo.correct, 1);
  assert.equal(duo.reveal.text, "It's Ada and Cy!");

  // without a friend photo the answers are just the kids
  const plain = resolveQuestions({ kids, photos, questions: [{ id: 'q', type: 'kid', photoId: 'p2' }], settings: { lang: 'en' } });
  assert.deepEqual(plain.questions[0].options.map((o) => o.label), ['Ada', 'Ben', 'Cy']);

  // two kids in the game: one possible pair, so no question
  const two = resolveQuestions(cfg([{ id: 'duo', type: 'kid', photoId: 'd1' }], [kids[0], kids[2]]));
  assert.deepEqual([two.questions.length, two.warnings.length], [0, 1]);
  // five kids: still four answers. The right kid is always among them, in the kids' usual order;
  // with a friend in the pile the fourth answer is "None of them"
  const more = [...kids, { id: 'd', name: 'Dot' }, { id: 'e', name: 'Eli' }];
  const names = more.map((k) => k.name);
  for (let run = 0; run < 20; run++) {
    const five = resolveQuestions(cfg([{ id: 'friend', type: 'kid', photoId: 'f1' }, { id: 'duo', type: 'kid', photoId: 'd1' }, { id: 'solo', type: 'kid', photoId: 'p2' }], more));
    assert.deepEqual(five.questions.map((q) => q.id), ['friend', 'duo', 'solo']);
    const [friend, duo, solo] = five.questions.map((q) => q.options.map((o) => o.label));
    assert.equal(friend.length, 4);
    assert.equal(friend[3], 'None of them');
    assert.equal(five.questions[0].correct, 3);
    assert.equal(solo.length, 4);
    assert.equal(solo[five.questions[2].correct], 'Ben');
    assert.equal(solo[3], 'None of them');
    const kidsShown = solo.slice(0, 3);
    assert.deepEqual(kidsShown, names.filter((n) => kidsShown.includes(n)), 'kids keep their usual order');
    assert.deepEqual(duo, ['Ada and Ben', 'Ada and Cy', 'Ada and Dot', 'Ada and Eli']);
    assert.equal(five.questions[1].correct, 1);
  }
  // without a friend: the right kid plus three of the other four, and over many games every kid shows up as a wrong answer
  const seen = new Set();
  for (let run = 0; run < 60; run++) {
    const q = resolveQuestions({ kids: more, photos, questions: [{ id: 'q', type: 'kid', photoId: 'p2' }], settings: { lang: 'en' } }).questions[0];
    assert.equal(q.options.length, 4);
    assert.equal(q.options[q.correct].label, 'Ben');
    q.options.forEach((o) => seen.add(o.label));
  }
  assert.deepEqual([...seen].sort(), names.slice().sort());
});

test('a named friend with wrong answers becomes "Who\'s that friend?"', () => {
  const pics = [...photos,
    { id: 'f1', file: 'f1.jpg', friend: true, friendName: 'Oscar', decoys: 'Noah, William,  oscar , Noah' },
    { id: 'f2', file: 'f2.jpg', friend: true, friendName: 'Alma' },   // no wrong answers of her own: the other friend's name is one
    { id: 'f3', file: 'f3.jpg', friend: true }];                      // no name: stays the "None of them" trick photo
  const { questions, warnings } = resolveQuestions({ kids, photos: pics, settings: { lang: 'en' }, questions: [
    { id: 'a', type: 'kid', photoId: 'f1' }, { id: 'b', type: 'kid', photoId: 'f2' }, { id: 'c', type: 'kid', photoId: 'f3' }, { id: 'd', type: 'kid', photoId: 'p1' }] });
  assert.equal(warnings.length, 0);
  const [oscar, alma, nameless, kid] = questions;
  assert.equal(oscar.text, "Who's that friend?");
  assert.deepEqual(oscar.options.map((o) => o.label), ['Alma', 'Noah', 'Oscar', 'William'], 'own wrong answers first, no doubles, in ABC order');
  assert.equal(oscar.correct, 2);
  assert.equal(oscar.reveal.text, "It's Oscar!");
  assert.deepEqual(alma.options.map((o) => o.label), ['Alma', 'Oscar']);
  assert.equal(alma.correct, 0);
  assert.equal(nameless.options.at(-1).label, 'None of them');
  assert.equal(nameless.correct, 3);
  assert.equal(kid.options.length, 4, 'the trick photo still adds "None of them" to the kid questions');

  // one named friend and nothing to choose between: a trick photo, revealed by name
  const lone = resolveQuestions({ kids, photos: [...photos, { id: 'f', file: 'f.jpg', friend: true, friendName: 'Oscar' }], settings: { lang: 'en' },
    questions: [{ id: 'a', type: 'kid', photoId: 'f' }] }).questions[0];
  assert.equal(lone.text, 'Who is this baby?');
  assert.equal(lone.reveal.text, "None of them: it's Oscar!");
});

test('the full scoreboard only comes up every few questions', () => {
  const five = Array.from({ length: 7 }, (_, i) => ({ id: `q${i}`, type: 'kid', photoId: 'p1' }));
  const play = (settings) => {
    const g = new Game({ now: () => 1, lang: () => 'en' });
    g.join('Ann');
    g.start(resolveQuestions(config(five)).questions, { introMs: 10, ...settings }, {});
    const boards = [];
    for (let guard = 0; g.phase !== 'final' && guard < 100; guard++) {
      if (g.phase === 'leaderboard') boards.push(g.qIndex + 1);
      if (g.phase === 'reveal') assert.equal(g.hostView().question.boardNext, (g.qIndex + 1) % (settings.scoreboardEvery ?? 5) === 0 && g.qIndex < 6);
      g.next();
    }
    g.destroy();
    return boards;
  };
  assert.deepEqual(play({}), [5], 'by default after question 5; the podium follows question 7');
  assert.deepEqual(play({ scoreboardEvery: 1 }), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(play({ scoreboardEvery: 3 }), [3, 6]);
});

test('a photo tagged "after" is never a question; it is the Now picture when that kid is revealed', () => {
  const ks = [{ id: 'a', name: 'Ada', nowPhoto: 'profile.jpg' }, { id: 'b', name: 'Ben', nowPhoto: 'benprofile.jpg' }, { id: 'c', name: 'Cy' }];
  const pics = [
    { id: 'p1', file: 'a1.jpg', kidId: 'a' }, { id: 'p2', file: 'a2.jpg', kidId: 'a' }, { id: 'p3', file: 'b1.jpg', kidId: 'b' }, { id: 'p4', file: 'c1.jpg', kidId: 'c' },
    { id: 'n1', file: 'a-now1.jpg', kidId: 'a', after: true }, { id: 'n2', file: 'a-now2.jpg', kidId: 'a', after: true }];
  const { questions, warnings } = resolveQuestions({ kids: ks, photos: pics, settings: { lang: 'en' }, questions: [
    { id: 'q1', type: 'kid', photoId: 'p1' }, { id: 'q2', type: 'kid', photoId: 'p2' }, { id: 'q3', type: 'kid', photoId: 'p3' }, { id: 'q4', type: 'kid', photoId: 'p4' },
    { id: 'bad1', type: 'kid', photoId: 'n1' },                                  // an after-picture asked about
    { id: 'bad2', type: 'pick', kidId: 'a', photoIds: ['n1', 'p3', 'p4'] },      // or offered as a baby photo
    { id: 'q5', type: 'pick', kidId: 'a', photoIds: ['p1', 'p3', 'p4'] }] });
  assert.deepEqual(questions.map((q) => q.id), ['q1', 'q2', 'q3', 'q4', 'q5']);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /after-picture/);
  const now = Object.fromEntries(questions.map((q) => [q.id, q.reveal.after]));
  assert.deepEqual(new Set([now.q1, now.q2]), new Set(['/uploads/a-now1.jpg', '/uploads/a-now2.jpg']), 'Ada\'s two after-pictures take turns');
  assert.equal(now.q3, '/uploads/benprofile.jpg', 'no after-picture: the picture on the kid\'s card is used');
  assert.equal(now.q4, null, 'nothing to show: the baby photo stays on its own');
  assert.match(now.q5, /a-now[12]\.jpg$/);
});
