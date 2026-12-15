-- メールアドレスを元に戻されたあと、変更後のアドレスの持ち主が、登録済みのパスキーで本人確認して変更後のアドレスに戻し直す。
-- 変更前のアドレスが第三者の手に渡っていると、その人が「元に戻す」でアカウントを取り返せてしまうため。
-- 戻し直すリンクは、元に戻したときに変更後のアドレスへ送る（restore_token_hash）。戻し直した変更は、もう元に戻せない（restored_at）。
-- reverted_from_email: 元に戻したときに外したアドレス（戻し直すリンクの送り先で、戻し直すとこのアドレスになる）。
ALTER TABLE email_change_requests ADD COLUMN reverted_from_email TEXT COLLATE NOCASE;
ALTER TABLE email_change_requests ADD COLUMN restore_token_hash TEXT;
ALTER TABLE email_change_requests ADD COLUMN restored_at INTEGER;

CREATE UNIQUE INDEX email_change_requests_restore_token_unique
ON email_change_requests(restore_token_hash)
WHERE restore_token_hash IS NOT NULL;

-- 本人確認の方法。メールの確認コード（email_code）はパスキーの追加にだけ使える。
-- この移行より前の許可は、どれも登録済みのパスキーで本人確認したもの。
ALTER TABLE sensitive_action_authorizations ADD COLUMN method TEXT NOT NULL DEFAULT 'passkey'
  CHECK (method IN ('passkey', 'email_code'));

-- パスキーの追加の途中（登録の画面を開いてから作成するまで）に、本人確認の方法を持ち回る。ログインの challenge では NULL。
ALTER TABLE auth_challenges ADD COLUMN reauthentication_method TEXT
  CHECK (reauthentication_method IN ('passkey', 'email_code'));

-- メールの確認コードで追加したパスキー。一覧で見分けられるようにし、登録済みのパスキーで次にログインしたときに確かめてもらう。
-- この移行より前のパスキーは、確認コードで追加できる前に作ったもの。
ALTER TABLE passkeys ADD COLUMN added_with_email_code INTEGER NOT NULL DEFAULT 0
  CHECK (added_with_email_code IN (0, 1));
ALTER TABLE passkeys ADD COLUMN email_code_reviewed_at INTEGER;

-- パスキーでログインしたときの、使ったパスキー。確認コードで追加したパスキーの確認を、それ以外のパスキーでログインした人に限るために使う。
-- パスキーを削除しても、ログインの記録は残す（参照は張らない）。
ALTER TABLE sessions ADD COLUMN passkey_credential_id TEXT;
