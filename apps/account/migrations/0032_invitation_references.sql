-- 登録やログインの途中で持ち回る招待を、招待トークンそのものではなく招待のIDで保存する。
-- 既存の行に入っている招待トークンは、ハッシュも計算できないため引き継がずに消す。
-- 登録途中（30分以内）の人は、登録後に招待リンクを開き直せば参加できる。
-- 外部サービスでのログイン途中（10分以内）の人は、ログイン後に招待リンクを開き直せば参加できる。
ALTER TABLE signup_requests
ADD COLUMN invitation_id TEXT REFERENCES invitations(id) ON DELETE SET NULL;

ALTER TABLE signup_requests DROP COLUMN invitation_token;

ALTER TABLE oauth_flows
ADD COLUMN invitation_id TEXT REFERENCES invitations(id) ON DELETE SET NULL;

ALTER TABLE oauth_flows DROP COLUMN invitation_token;

-- 招待リンクから登録・ログインしたセッションが、どの招待の続きかを覚えておく。
-- 招待を受けるとNULLに戻す。
ALTER TABLE sessions
ADD COLUMN pending_invitation_id TEXT REFERENCES invitations(id) ON DELETE SET NULL;
