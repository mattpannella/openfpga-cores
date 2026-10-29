-- Migration number: 0002 	 2026-10-29

INSERT INTO questions (id, key, label, prompt, weight, sort_order, is_active, created_at, updated_at) VALUES
  (1, 'maintenance',  'Maintenance',  'Is this core still being maintained?',          0.4, 10, 1, unixepoch(), unixepoch()),
  (2, 'recommend',    'Recommend',    'Would you recommend this core?',                0.6, 20, 1, unixepoch(), unixepoch()),
  (3, 'ai_generated', 'AI-generated', 'Does this core look AI-generated or low effort?', 0,  30, 1, unixepoch(), unixepoch());

INSERT INTO question_choices (question_id, key, label, score, sort_order, is_active, created_at, updated_at) VALUES
  (1, 'active',     'Actively maintained', 1.0,  10, 1, unixepoch(), unixepoch()),
  (1, 'occasional', 'Occasional updates',  0.5,  20, 1, unixepoch(), unixepoch()),
  (1, 'abandoned',  'Abandoned',           0.0,  30, 1, unixepoch(), unixepoch()),
  (2, 'yes',        'Yes',                 1.0,  10, 1, unixepoch(), unixepoch()),
  (2, 'no',         'No',                  0.0,  20, 1, unixepoch(), unixepoch()),
  (3, 'yes',        'Yes',                 NULL, 10, 1, unixepoch(), unixepoch()),
  (3, 'no',         'No',                  NULL, 20, 1, unixepoch(), unixepoch());
