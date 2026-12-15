ALTER TABLE invitations
ADD COLUMN email_delivery_status TEXT
CHECK (email_delivery_status IS NULL OR email_delivery_status IN ('queued', 'sending', 'retrying', 'sent', 'failed'));

ALTER TABLE invitations
ADD COLUMN email_delivery_updated_at INTEGER;

ALTER TABLE invitations
ADD COLUMN email_delivery_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE invitations
ADD COLUMN email_sent_at INTEGER;

UPDATE invitations
SET email_delivery_status = CASE WHEN target_email IS NULL THEN NULL ELSE 'sent' END,
    email_delivery_updated_at = CASE WHEN target_email IS NULL THEN NULL ELSE created_at END,
    email_sent_at = CASE WHEN target_email IS NULL THEN NULL ELSE created_at END;

CREATE INDEX invitations_email_delivery_idx
ON invitations(email_delivery_status, email_delivery_updated_at);
