-- 削除済みの作成者の帰属だけを消し、共有連携と他メンバーの権限を保持する。
-- 親テーブルをDROPせず、既存の作成者IDを新しいnullable外部キー列へ移す。
ALTER TABLE circle_integrations
ADD COLUMN created_by_nullable TEXT REFERENCES users(id) ON DELETE SET NULL;

UPDATE circle_integrations SET created_by_nullable = created_by;

ALTER TABLE circle_integrations DROP COLUMN created_by;
ALTER TABLE circle_integrations RENAME COLUMN created_by_nullable TO created_by;
