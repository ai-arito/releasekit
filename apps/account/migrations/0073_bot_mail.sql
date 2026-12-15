CREATE TABLE IF NOT EXISTS bot_mail_messages (
  id TEXT PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  envelope_from TEXT NOT NULL,
  envelope_to TEXT NOT NULL,
  from_header TEXT NOT NULL,
  to_header TEXT NOT NULL,
  reply_to TEXT,
  subject TEXT NOT NULL,
  message_id TEXT,
  in_reply_to TEXT,
  references_header TEXT,
  text_body TEXT,
  html_body TEXT,
  raw_size INTEGER NOT NULL DEFAULT 0,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bot_mail_messages_created_at
  ON bot_mail_messages (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_bot_mail_messages_direction_created_at
  ON bot_mail_messages (direction, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_bot_mail_messages_envelope_to
  ON bot_mail_messages (envelope_to, created_at DESC);
