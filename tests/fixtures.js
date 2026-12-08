export const QUESTIONS = [
  { key: 'rating', weight: 1, choices: [1, 2, 3, 4, 5].map((n) => ({ key: String(n), score: n })) },
];
