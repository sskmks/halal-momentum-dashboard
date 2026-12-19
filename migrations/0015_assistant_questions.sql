-- "Ask MTS" helper log (Dec 19): every question + answer + status
-- (answered | refused), so unanswered/refused questions can be
-- reviewed and the info sheet improved. Only the typed text is
-- stored — no IP, account or personal data. The Worker also
-- CREATE TABLE IF NOT EXISTS at runtime, so the chat works even
-- before this migration runs.
CREATE TABLE IF NOT EXISTS assistant_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS assistant_questions_status_idx
  ON assistant_questions (status, created_at);
