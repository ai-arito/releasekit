-- サークル・作品の削除通知 outbox の対象に clip を追加する。
-- 契約: docs/development/deletion-notification-contract.md
CREATE TABLE service_deletion_notifications_new (
  service TEXT NOT NULL CHECK (service IN ('li1', 'banner', 'logset', 'clip')),
  type TEXT NOT NULL CHECK (type IN ('circle.deleted', 'work.deleted')),
  subject_id TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  work_id TEXT,
  occurred_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_attempt_at INTEGER,
  last_error TEXT,
  delivered_at INTEGER,
  PRIMARY KEY (service, type, subject_id),
  CHECK (
    (type = 'circle.deleted' AND work_id IS NULL AND subject_id = circle_id)
    OR (type = 'work.deleted' AND work_id IS NOT NULL AND subject_id = work_id)
  )
);

INSERT INTO service_deletion_notifications_new
  (service, type, subject_id, circle_id, work_id, occurred_at, attempts, next_attempt_at, last_attempt_at, last_error, delivered_at)
SELECT
  service, type, subject_id, circle_id, work_id, occurred_at, attempts, next_attempt_at, last_attempt_at, last_error, delivered_at
FROM service_deletion_notifications;

DROP TABLE service_deletion_notifications;
ALTER TABLE service_deletion_notifications_new RENAME TO service_deletion_notifications;

CREATE INDEX service_deletion_notifications_pending_idx
ON service_deletion_notifications(next_attempt_at)
WHERE delivered_at IS NULL;

-- このマイグレーション適用前に削除申請されたサークルと、削除された作品（親サークル活動中）の分も clip へ送る。
INSERT OR IGNORE INTO service_deletion_notifications
  (service, type, subject_id, circle_id, work_id, occurred_at, next_attempt_at)
SELECT 'clip', 'circle.deleted', circle.id, circle.id, NULL, circle.deletion_requested_at, 0
FROM circles circle
WHERE circle.status = 'deletion_requested' AND circle.deletion_requested_at IS NOT NULL;

INSERT OR IGNORE INTO service_deletion_notifications
  (service, type, subject_id, circle_id, work_id, occurred_at, next_attempt_at)
SELECT 'clip', 'work.deleted', work.id, work.circle_id, work.id, work.deleted_at, 0
FROM works work
JOIN circles circle ON circle.id = work.circle_id AND circle.status = 'active'
WHERE work.status = 'deleted' AND work.deleted_at IS NOT NULL;
