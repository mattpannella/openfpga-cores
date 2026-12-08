-- Migration number: 0004 	 2026-12-08
-- Play reports from updaters: the latest core and game per reporter and platform.

CREATE TABLE reporters (
  reporter     TEXT    PRIMARY KEY,               -- same salted address hash as votes.voter
  reported_at  INTEGER NOT NULL,                  -- last accepted report
  created_at   INTEGER NOT NULL
);

CREATE TABLE plays (
  reporter     TEXT    NOT NULL,
  platform_id  TEXT    NOT NULL,                  -- from the core list, never from the client
  core_id      TEXT    NOT NULL,
  core_version TEXT    NOT NULL DEFAULT '',
  game         TEXT    NOT NULL DEFAULT '',       -- file base name as reported
  played_at    INTEGER,                           -- as reported; NULL when the updater can't tell
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (reporter, platform_id)
);

CREATE INDEX plays_core_id_idx ON plays (core_id);
