// The game's limits and point values, in one place: the server uses them and the pages quote them.
export const LIMITS = {
  kids: 6,
  answers: 4,       // most answers a question can have: with more kids, the right one plus others drawn at random
  photoAnswers: 4,  // most photos shown as answers at once
};
export const KID_COLORS = ['#e8573f', '#1f9e89', '#e0a100', '#7b4fd6', '#2f7fd6', '#d6457f'];

export const POINTS = {
  max: 1000,            // right answer, given at once
  min: 250,             // right answer, given as the time runs out
  streakStep: 50,       // per right answer in a row after the first
  streakCap: 4,         // so a streak adds at most +200
  fastest: 50,          // the quickest right answer of the round
  doubleDownPenalty: 300,
};
