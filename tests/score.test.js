import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreCore, scoreAll, rawScore } from '../docs/lib/score.js';
import { QUESTIONS } from './fixtures.js';

test('score is the average rating, one decimal', () => {
  assert.equal(scoreCore(QUESTIONS, { rating: { 5: 1 } }, 1).score, 5);
  assert.equal(scoreCore(QUESTIONS, { rating: { 5: 2, 4: 1 } }, 3).score, 4.7);
  assert.equal(scoreCore(QUESTIONS, { rating: { 1: 1, 2: 1 } }, 2).score, 1.5);
});

test('no ratings, no score', () => {
  assert.equal(scoreCore(QUESTIONS, {}, 0).score, null);
  assert.equal(rawScore(QUESTIONS, { rating: {} }), null);
});

test('unscored questions and choices never move the score', () => {
  const questions = [...QUESTIONS, { key: 'flag', weight: 0, choices: [{ key: 'yes', score: null }] }];
  const s = scoreCore(questions, { rating: { 3: 2 }, flag: { yes: 9 } }, 2);
  assert.equal(s.score, 3);
  assert.deepEqual(s.questions.flag, { yes: 9, total: 9 });
});

test('breakdown lists every star with a count', () => {
  const s = scoreCore(QUESTIONS, { rating: { 4: 2 } }, 2);
  assert.deepEqual(s.questions.rating, { 1: 0, 2: 0, 3: 0, 4: 2, 5: 0, total: 2 });
  assert.equal(s.n, 2);
});

test('scoreAll maps the /votes shape', () => {
  const out = scoreAll(QUESTIONS, { 'a.B': { n: 2, tally: { rating: { 5: 1, 4: 1 } } }, 'c.D': { n: 0, tally: {} } });
  assert.equal(out['a.B'].score, 4.5);
  assert.equal(out['c.D'].score, null);
});
