-- サークル・作品の削除を li1・banner・logset へ伝えるための送信待ち行列（outbox）。
-- 削除と同じ batch で1行ずつ入れ、受け手が成功を返すまで再送する。
-- 契約: docs/development/deletion-notification-contract.md
CREATE TABLE service_deletion_notifications (
  service TEXT NOT NULL CHECK (service IN ('li1', 'banner', 'logset')),
  type TEXT NOT NULL CHECK (type IN ('circle.deleted', 'work.deleted')),
  -- circle.deleted ではサークルID、work.deleted では作品ID。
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

CREATE INDEX service_deletion_notifications_pending_idx
ON service_deletion_notifications(next_attempt_at)
WHERE delivered_at IS NULL;

-- この仕組みより前に削除申請されたサークルと、削除された作品の分も送る（デプロイ後の再送Cronで届く）。
INSERT INTO service_deletion_notifications
  (service, type, subject_id, circle_id, work_id, occurred_at, next_attempt_at)
SELECT target.service, 'circle.deleted', circle.id, circle.id, NULL, circle.deletion_requested_at, 0
FROM circles circle
CROSS JOIN (SELECT 'li1' AS service UNION ALL SELECT 'banner' UNION ALL SELECT 'logset') target
WHERE circle.status = 'deletion_requested' AND circle.deletion_requested_at IS NOT NULL;

INSERT INTO service_deletion_notifications
  (service, type, subject_id, circle_id, work_id, occurred_at, next_attempt_at)
SELECT target.service, 'work.deleted', work.id, work.circle_id, work.id, work.deleted_at, 0
FROM works work
JOIN circles circle ON circle.id = work.circle_id AND circle.status = 'active'
CROSS JOIN (SELECT 'banner' AS service UNION ALL SELECT 'logset') target
WHERE work.status = 'deleted' AND work.deleted_at IS NOT NULL;
