ALTER TABLE signup_requests
ADD COLUMN email_delivery_status TEXT NOT NULL DEFAULT 'sent'
CHECK (email_delivery_status IN ('queued', 'sending', 'retrying', 'sent', 'failed'));

ALTER TABLE signup_requests
ADD COLUMN email_delivery_updated_at INTEGER;

ALTER TABLE signup_requests
ADD COLUMN email_delivery_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE signup_requests
ADD COLUMN email_sent_at INTEGER;

UPDATE signup_requests
SET email_delivery_updated_at = created_at,
    email_sent_at = created_at
WHERE email_delivery_updated_at IS NULL;

CREATE INDEX signup_requests_email_delivery_idx
ON signup_requests(email_delivery_status, email_delivery_updated_at);
