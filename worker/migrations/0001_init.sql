-- Migration number: 0001 	 2026-10-29

CREATE TABLE questions (
  id          INTEGER PRIMARY KEY,
  key         TEXT    NOT NULL UNIQUE,
  label       TEXT    NOT NULL,
  prompt      TEXT    NOT NULL,
  weight      REAL    NOT NULL DEFAULT 0,         -- 0 = shown but not scored
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE question_choices (
  id          INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  key         TEXT    NOT NULL,
  label       TEXT    NOT NULL,
  score       REAL,                               -- on the question's own scale (rating: 1..5); NULL = unscored
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (question_id, key),
  UNIQUE (question_id, id)
);

CREATE TABLE votes (
  id           INTEGER PRIMARY KEY,
  voter        TEXT    NOT NULL,                  -- sha256(SALT|client IP)
  core_id      TEXT    NOT NULL,
  question_id  INTEGER NOT NULL REFERENCES questions(id),
  choice_id    INTEGER NOT NULL,
  core_version TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (voter, core_id, question_id),
  FOREIGN KEY (question_id, choice_id) REFERENCES question_choices (question_id, id)
);

CREATE INDEX votes_core_id_question_id_idx ON votes (core_id, question_id, choice_id);

-- Rate limiting counts writes, not vote rows: re-voting upserts the same row.
CREATE TABLE vote_events (
  id          INTEGER PRIMARY KEY,
  voter       TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX vote_events_voter_created_at_idx ON vote_events (voter, created_at);
