-- メンバーの参加・退出と招待を結び付ける。
-- 1. 参加したとき: そのサークルで同じ人（メールアドレス）宛ての、ほかの招待を無効化する。
--    どの招待で参加するかで権限グループが変わったり、参加後に別の招待が残ったりしないようにする。
-- 2. 外されたとき・退出したとき: その人宛ての招待を無効化し、退出した日時を残す。
--    宛先のないリンク招待は、ほかの人も使うので無効化しない。代わりに、退出より前に作られた招待では
--    その人が参加できないようにする（もう一度参加するには、新しい招待が必要）。
-- 3. 招待メールを送り直したとき: 前のURLを「送り直し済み」と案内できるよう、古いトークンを残す。

CREATE TABLE circle_member_departures (
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  departed_at INTEGER NOT NULL,
  PRIMARY KEY (circle_id, user_id)
);

CREATE TABLE invitation_replaced_tokens (
  token_hash TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
  replaced_at INTEGER NOT NULL
);

CREATE INDEX invitation_replaced_tokens_invitation_idx ON invitation_replaced_tokens(invitation_id);

CREATE INDEX invitations_circle_target_email_idx ON invitations(circle_id, target_email);

CREATE TRIGGER circle_members_revoke_invitations_on_join
AFTER INSERT ON circle_members
BEGIN
  UPDATE invitations
  SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE circle_id = NEW.circle_id
    AND revoked_at IS NULL
    AND target_email = (SELECT email FROM users WHERE id = NEW.user_id)
    AND NOT EXISTS (
      SELECT 1 FROM invitation_redemptions redemption
      WHERE redemption.invitation_id = invitations.id AND redemption.user_id = NEW.user_id
    );
END;

-- サークルやアカウントの削除で消えるときは、退出として扱わない。
-- D1 のマイグレーションで適用できるよう、トリガーの中身は1文ずつにする。
CREATE TRIGGER circle_members_record_departure
AFTER DELETE ON circle_members
WHEN EXISTS (SELECT 1 FROM circles WHERE id = OLD.circle_id AND status = 'active')
  AND EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND status = 'active')
BEGIN
  INSERT OR REPLACE INTO circle_member_departures (circle_id, user_id, departed_at)
  VALUES (OLD.circle_id, OLD.user_id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

CREATE TRIGGER circle_members_revoke_invitations_on_departure
AFTER DELETE ON circle_members
WHEN EXISTS (SELECT 1 FROM circles WHERE id = OLD.circle_id AND status = 'active')
  AND EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id AND status = 'active')
BEGIN
  UPDATE invitations
  SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE circle_id = OLD.circle_id
    AND revoked_at IS NULL
    AND (max_uses IS NULL OR use_count < max_uses)
    AND target_email = (SELECT email FROM users WHERE id = OLD.user_id);
END;

CREATE TRIGGER invitation_redemptions_not_before_departure
BEFORE INSERT ON invitation_redemptions
WHEN EXISTS (
  SELECT 1
  FROM invitations invitation
  JOIN circle_member_departures departure
    ON departure.circle_id = invitation.circle_id AND departure.user_id = NEW.user_id
  WHERE invitation.id = NEW.invitation_id AND invitation.created_at <= departure.departed_at
)
BEGIN
  SELECT RAISE(ABORT, 'INVITATION_CREATED_BEFORE_DEPARTURE');
END;

CREATE TRIGGER invitations_keep_replaced_token
AFTER UPDATE OF token_hash ON invitations
WHEN OLD.token_hash <> NEW.token_hash
BEGIN
  INSERT INTO invitation_replaced_tokens (token_hash, invitation_id, replaced_at)
  VALUES (OLD.token_hash, OLD.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- すでにメンバーになっている人宛てに残っている招待を無効化する（その人が使った招待はそのまま）。
UPDATE invitations
SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE revoked_at IS NULL
  AND target_email IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM circle_members member
    JOIN users member_user ON member_user.id = member.user_id
    WHERE member.circle_id = invitations.circle_id
      AND member_user.email = invitations.target_email
      AND NOT EXISTS (
        SELECT 1 FROM invitation_redemptions redemption
        WHERE redemption.invitation_id = invitations.id AND redemption.user_id = member.user_id
      )
  );

-- このマイグレーションより前に外された・退出した人も、監査ログから退出日時を残し、その人宛ての招待を無効化する。
-- いまもメンバーの人（あとで参加し直した人）は対象にしない。
INSERT OR REPLACE INTO circle_member_departures (circle_id, user_id, departed_at)
SELECT log.circle_id, log.target_id, MAX(log.created_at)
FROM audit_logs log
JOIN circles circle ON circle.id = log.circle_id
JOIN users departed_user ON departed_user.id = log.target_id
WHERE log.action IN ('member.removed', 'member.left')
  AND log.target_type = 'user'
  AND NOT EXISTS (
    SELECT 1 FROM circle_members member
    WHERE member.circle_id = log.circle_id AND member.user_id = log.target_id
  )
GROUP BY log.circle_id, log.target_id;

UPDATE invitations
SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE revoked_at IS NULL
  AND target_email IS NOT NULL
  AND (max_uses IS NULL OR use_count < max_uses)
  AND EXISTS (
    SELECT 1
    FROM circle_member_departures departure
    JOIN users departed_user ON departed_user.id = departure.user_id
    WHERE departure.circle_id = invitations.circle_id
      AND departed_user.email = invitations.target_email
      AND invitations.created_at <= departure.departed_at
  );

-- 同じ人宛ての有効な招待が複数残っているときは、いちばん新しい1件だけを残す。
-- どの招待で参加するかによって、付く権限グループが変わらないようにするため。
UPDATE invitations
SET revoked_at = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE revoked_at IS NULL
  AND target_email IS NOT NULL
  AND (expires_at IS NULL OR expires_at > unixepoch() * 1000)
  AND (max_uses IS NULL OR use_count < max_uses)
  AND EXISTS (
    SELECT 1 FROM invitations newer
    WHERE newer.circle_id = invitations.circle_id
      AND newer.target_email = invitations.target_email
      AND newer.revoked_at IS NULL
      AND (newer.expires_at IS NULL OR newer.expires_at > unixepoch() * 1000)
      AND (newer.max_uses IS NULL OR newer.use_count < newer.max_uses)
      AND (newer.created_at > invitations.created_at
        OR (newer.created_at = invitations.created_at AND newer.id > invitations.id))
  );
