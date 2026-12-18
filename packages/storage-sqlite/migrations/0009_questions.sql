-- SPDX-License-Identifier: AGPL-3.0-or-later
-- 0009_questions: audience questions (ADR-027). Rows are deleted when a page ends or expires; `author` and
-- `participant` are random per-page ids, not personal data. No IP address is stored.

CREATE TABLE qa_session (
  workspace_id     TEXT    NOT NULL DEFAULT 'default',
  id               TEXT    NOT NULL,
  code             TEXT    NOT NULL,
  deck_id          TEXT,             -- optional link; no foreign key, a trashed deck keeps its page
  title            TEXT    NOT NULL DEFAULT '',
  accepting        INTEGER NOT NULL DEFAULT 1,
  review           INTEGER NOT NULL DEFAULT 0,
  screen           TEXT    NOT NULL DEFAULT 'none' CHECK (screen IN ('none', 'code', 'question')),
  screen_question  TEXT,
  created_at       INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  idle_ms          INTEGER NOT NULL,
  hard_expires_at  INTEGER NOT NULL,
  version          INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, id)
);

CREATE UNIQUE INDEX qa_session_by_code ON qa_session (code);

CREATE TABLE qa_question (
  workspace_id TEXT    NOT NULL DEFAULT 'default',
  id           TEXT    NOT NULL,
  session_id   TEXT    NOT NULL,
  author       TEXT    NOT NULL,
  name         TEXT,
  text         TEXT    NOT NULL,
  text_key     TEXT    NOT NULL,
  status       TEXT    NOT NULL CHECK (status IN ('visible', 'held', 'hidden')),
  answered_at  INTEGER,
  votes        INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, session_id) REFERENCES qa_session (workspace_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX qa_question_dedupe ON qa_question (workspace_id, session_id, text_key);

CREATE TABLE qa_vote (
  workspace_id TEXT    NOT NULL DEFAULT 'default',
  question_id  TEXT    NOT NULL,
  participant  TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, question_id, participant),
  FOREIGN KEY (workspace_id, question_id) REFERENCES qa_question (workspace_id, id) ON DELETE CASCADE
);
