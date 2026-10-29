import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreCore, scoreAll, rawScore, majority, MIN_VOTERS } from '../docs/lib/score.js';
import { QUESTIONS } from './fixtures.js';

const unanimous = (n) => ({ maintenance: { active: n }, recommend: { yes: n } });

test('no score below MIN_VOTERS', () => {
  assert.equal(scoreCore(QUESTIONS, unanimous(1), 1).score, null);
  assert.equal(scoreCore(QUESTIONS, unanimous(2), 2).score, null);
  assert.equal(MIN_VOTERS, 3);
});

test('shrinks toward the prior with few voters', () => {
  assert.equal(scoreCore(QUESTIONS, unanimous(3), 3).score, 75);
  assert.equal(scoreCore(QUESTIONS, unanimous(10), 10).score, 87);
  assert.equal(scoreCore(QUESTIONS, { maintenance: { abandoned: 3 }, recommend: { no: 3 } }, 3).score, 38);
});

test('weights renormalise when a scored question has no votes', () => {
  assert.equal(rawScore(QUESTIONS, { recommend: { yes: 2, no: 2 } }), 50);
  assert.equal(rawScore(QUESTIONS, { maintenance: { occasional: 4 } }), 50);
  assert.equal(rawScore(QUESTIONS, { maintenance: { active: 1 }, recommend: { no: 1 } }), 40);
});

test('unscored questions and choices never move the score', () => {
  assert.equal(rawScore(QUESTIONS, { ai_generated: { yes: 50 } }), null);
  const s = scoreCore(QUESTIONS, { ...unanimous(3), ai_generated: { yes: 3 } }, 3);
  assert.equal(s.score, 75);
  assert.deepEqual(s.questions.ai_generated, { yes: 3, no: 0, total: 3 });
});

test('breakdown lists every active choice with a count', () => {
  const s = scoreCore(QUESTIONS, { recommend: { yes: 1 } }, 1);
  assert.deepEqual(s.questions.maintenance, { active: 0, occasional: 0, abandoned: 0, total: 0 });
  assert.deepEqual(s.questions.recommend, { yes: 1, no: 0, total: 1 });
  assert.equal(s.n, 1);
});

test('scoreAll maps the /votes shape', () => {
  const out = scoreAll(QUESTIONS, { 'a.B': { n: 3, tally: unanimous(3) }, 'c.D': { n: 0, tally: {} } });
  assert.equal(out['a.B'].score, 75);
  assert.equal(out['c.D'].score, null);
});

test('majority needs MIN_VOTERS answers and a plurality', () => {
  const two = scoreCore(QUESTIONS, { ai_generated: { yes: 2 } }, 2);
  assert.equal(majority(two, 'ai_generated', 'yes'), false);
  const split = scoreCore(QUESTIONS, { ai_generated: { yes: 2, no: 3 } }, 5);
  assert.equal(majority(split, 'ai_generated', 'yes'), false);
  assert.equal(majority(split, 'ai_generated', 'no'), true);
  assert.equal(majority(undefined, 'ai_generated', 'yes'), false);
});
