-- SPDX-License-Identifier: AGPL-3.0-or-later
-- 0011_quiz_phones: whether players' phones get the text of the questions (ADR-028). Off: only the answer buttons.

ALTER TABLE quiz_session ADD COLUMN show_on_phones INTEGER NOT NULL DEFAULT 0;
