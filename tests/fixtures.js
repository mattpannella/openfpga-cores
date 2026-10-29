export const QUESTIONS = [
  { key: 'maintenance', weight: 0.4, choices: [{ key: 'active', score: 1 }, { key: 'occasional', score: 0.5 }, { key: 'abandoned', score: 0 }] },
  { key: 'recommend', weight: 0.6, choices: [{ key: 'yes', score: 1 }, { key: 'no', score: 0 }] },
  { key: 'ai_generated', weight: 0, choices: [{ key: 'yes', score: null }, { key: 'no', score: null }] },
];
