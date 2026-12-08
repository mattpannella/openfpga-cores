// SPDX-License-Identifier: MIT
// Shared by the page and the worker so both show the same number.

// Mean of a question's scored answers.
export function questionMean(question, counts = {}) {
  let sum = 0, total = 0;
  for (const choice of question.choices) {
    if (choice.score == null) continue;
    const n = Number(counts[choice.key]) || 0;
    sum += n * choice.score;
    total += n;
  }
  return total ? sum / total : null;
}

// Weighted mean of the scored questions' means; with only the star rating, the average rating.
export function rawScore(questions, tally = {}) {
  let sum = 0, weights = 0;
  for (const question of questions) {
    if (!(question.weight > 0)) continue;
    const mean = questionMean(question, tally[question.key]);
    if (mean == null) continue;
    sum += question.weight * mean;
    weights += question.weight;
  }
  return weights ? sum / weights : null;
}

export function scoreCore(questions, tally = {}, n = 0) {
  const raw = rawScore(questions, tally);
  const breakdown = {};
  for (const question of questions) {
    const counts = tally[question.key] || {};
    const entry = { total: 0 };
    for (const choice of question.choices) {
      entry[choice.key] = Number(counts[choice.key]) || 0;
      entry.total += entry[choice.key];
    }
    breakdown[question.key] = entry;
  }
  // ponytail: a plain average, so one 5-star rating tops the score sort; add a minimum count or a prior if that gets gamed.
  const score = raw == null ? null : Math.round(raw * 10) / 10;
  return { n, score, questions: breakdown };
}

export function scoreAll(questions, votes = {}) {
  const out = {};
  for (const [coreId, entry] of Object.entries(votes)) {
    out[coreId] = scoreCore(questions, entry.tally, entry.n);
  }
  return out;
}
