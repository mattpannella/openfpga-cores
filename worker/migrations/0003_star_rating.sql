-- Migration number: 0003 	 2026-12-08
-- One 1-5 star rating replaces the three questions; their votes stay, unscored and hidden.

UPDATE questions SET is_active = 0, updated_at = unixepoch() WHERE key IN ('maintenance', 'recommend', 'ai_generated');

INSERT INTO questions (id, key, label, prompt, weight, sort_order, is_active, created_at, updated_at) VALUES
  (4, 'rating', 'Your rating', 'How would you rate this core?', 1, 40, 1, unixepoch(), unixepoch());

INSERT INTO question_choices (question_id, key, label, score, sort_order, is_active, created_at, updated_at) VALUES
  (4, '1', '1 star',  1, 10, 1, unixepoch(), unixepoch()),
  (4, '2', '2 stars', 2, 20, 1, unixepoch(), unixepoch()),
  (4, '3', '3 stars', 3, 30, 1, unixepoch(), unixepoch()),
  (4, '4', '4 stars', 4, 40, 1, unixepoch(), unixepoch()),
  (4, '5', '5 stars', 5, 50, 1, unixepoch(), unixepoch());
