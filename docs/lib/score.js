// SPDX-License-Identifier: MIT
// Shared by the page and the worker so both show the same number.

export const MIN_VOTERS = 3;
export const PRIOR = 60;
export const K = 5;   // pseudo-voters pulling a score toward PRIOR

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

export function rawScore(questions, tally = {}) {
  let sum = 0, weights = 0;
  for (const question of questions) {
    if (!(question.weight > 0)) continue;
    const mean = questionMean(question, tally[question.key]);
    if (mean == null) continue;
    sum += question.weight * mean;
    weights += question.weight;
  }
  return weights ? (100 * sum) / weights : null;
}

export function shrink(raw, n) {
  return Math.round((n * raw + K * PRIOR) / (n + K));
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
  const score = raw == null || n < MIN_VOTERS ? null : shrink(raw, n);
  return { n, score, questions: breakdown };
}

export function scoreAll(questions, votes = {}) {
  const out = {};
  for (const [coreId, entry] of Object.entries(votes)) {
    out[coreId] = scoreCore(questions, entry.tally, entry.n);
  }
  return out;
}

export function majority(scored, questionKey, choiceKey) {
  const entry = scored?.questions?.[questionKey];
  if (!entry || entry.total < MIN_VOTERS) return false;
  const top = Math.max(...Object.entries(entry).filter(([k]) => k !== 'total').map(([, v]) => v));
  return entry[choiceKey] === top && top > 0;
}
