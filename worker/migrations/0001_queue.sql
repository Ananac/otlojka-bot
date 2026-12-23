CREATE TABLE posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  update_id INTEGER UNIQUE NOT NULL,
  author INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('photo','video','animation','document')),
  file_id TEXT NOT NULL,
  caption TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK(status IN ('queued','sending','sent','failed','uncertain','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  sent_at INTEGER,
  channel_message_id INTEGER,
  error_code INTEGER
);
CREATE INDEX queue_order ON posts(status,id);
CREATE INDEX last_sent ON posts(sent_at DESC);
CREATE UNIQUE INDEX single_sender ON posts(status) WHERE status='sending';

CREATE TABLE confirmations (
  admin INTEGER PRIMARY KEY,
  expires INTEGER NOT NULL,
  through_id INTEGER NOT NULL
);
CREATE TABLE commands (update_id INTEGER PRIMARY KEY, nonce TEXT NOT NULL);

