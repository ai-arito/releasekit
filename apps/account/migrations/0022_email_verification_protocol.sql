PRAGMA foreign_keys = ON;

CREATE TABLE signup_requests_next (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  display_name TEXT NOT NULL,
  verification_token_hash TEXT UNIQUE,
  signup_session_hash TEXT UNIQUE,
  challenge TEXT,
  webauthn_user_id TEXT NOT NULL,
  invitation_token TEXT,
  email_verified_at INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  email_delivery_status TEXT NOT NULL DEFAULT 'sent'
    CHECK (email_delivery_status IN ('queued', 'sending', 'retrying', 'sent', 'failed', 'not_required')),
  email_delivery_updated_at INTEGER,
  email_delivery_attempts INTEGER NOT NULL DEFAULT 0,
  email_sent_at INTEGER,
  verification_method TEXT NOT NULL DEFAULT 'email_link'
    CHECK (verification_method IN ('email_link', 'evp')),
  CHECK (
    (verification_method = 'evp'
      AND verification_token_hash IS NULL
      AND signup_session_hash IS NOT NULL
      AND email_verified_at IS NOT NULL
      AND email_delivery_status = 'not_required')
    OR
    (verification_method = 'email_link' AND email_delivery_status != 'not_required')
  )
);

INSERT INTO signup_requests_next (
  id, email, display_name, verification_token_hash, signup_session_hash, challenge,
  webauthn_user_id, invitation_token, email_verified_at, created_at, expires_at,
  consumed_at, email_delivery_status, email_delivery_updated_at,
  email_delivery_attempts, email_sent_at, verification_method
)
SELECT
  id, email, display_name, verification_token_hash, signup_session_hash, challenge,
  webauthn_user_id, invitation_token, email_verified_at, created_at, expires_at,
  consumed_at, email_delivery_status, email_delivery_updated_at,
  email_delivery_attempts, email_sent_at, 'email_link'
FROM signup_requests;

DROP TABLE signup_requests;
ALTER TABLE signup_requests_next RENAME TO signup_requests;

CREATE INDEX signup_requests_email_idx
ON signup_requests(email, expires_at);

CREATE INDEX signup_requests_email_delivery_idx
ON signup_requests(email_delivery_status, email_delivery_updated_at);

CREATE TABLE email_verification_challenges (
  id_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE INDEX email_verification_challenges_expiry_idx
ON email_verification_challenges(expires_at, consumed_at);
