-- SPDX-License-Identifier: AGPL-3.0-or-later
-- 0010_quiz: live quiz (ADR-028). Rows are deleted when a quiz ends or expires; `id` of a player is a random
-- per-quiz id, not personal data. No IP address is stored.

CREATE TABLE quiz_session (
  workspace_id     TEXT    NOT NULL DEFAULT 'default',
  id               TEXT    NOT NULL,
  code             TEXT    NOT NULL,
  title            TEXT    NOT NULL DEFAULT '',
  questions        TEXT    NOT NULL DEFAULT '[]',  -- JSON, validated by the core
  phase            TEXT    NOT NULL DEFAULT 'lobby'
                   CHECK (phase IN ('lobby', 'question', 'reveal', 'scores', 'podium')),
  question_index   INTEGER NOT NULL DEFAULT -1,
  step             INTEGER NOT NULL DEFAULT 0,
  opens_at         INTEGER,
  closes_at        INTEGER,
  created_at       INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  idle_ms          INTEGER NOT NULL,
  hard_expires_at  INTEGER NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, id)
);

CREATE UNIQUE INDEX quiz_session_by_code ON quiz_session (code);

CREATE TABLE quiz_player (
  workspace_id TEXT    NOT NULL DEFAULT 'default',
  session_id   TEXT    NOT NULL,
  id           TEXT    NOT NULL,
  name         TEXT    NOT NULL,
  name_key     TEXT    NOT NULL,
  joined_at    INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, session_id, id),
  FOREIGN KEY (workspace_id, session_id) REFERENCES quiz_session (workspace_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX quiz_player_name ON quiz_player (workspace_id, session_id, name_key);

CREATE TABLE quiz_answer (
  workspace_id   TEXT    NOT NULL DEFAULT 'default',
  session_id     TEXT    NOT NULL,
  question_index INTEGER NOT NULL,
  participant    TEXT    NOT NULL,
  choice         INTEGER NOT NULL,
  ms             INTEGER NOT NULL,
  points         INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, session_id, question_index, participant),
  FOREIGN KEY (workspace_id, session_id, participant)
    REFERENCES quiz_player (workspace_id, session_id, id) ON DELETE CASCADE
);
