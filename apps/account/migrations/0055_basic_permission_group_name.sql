-- サークルを作ったときに用意する標準の権限グループの名前を「メンバー」から「基本」に変える。
-- 役割の「メンバー」と同じ名前で見分けにくかったため。名前を変えていないグループだけを対象にし、
-- 同じサークルにすでに「基本」という名前のグループがあるときは、名前が重なるので変えない。

UPDATE permission_groups
SET name = '基本'
WHERE is_system = 1
  AND name = 'メンバー'
  AND NOT EXISTS (
    SELECT 1 FROM permission_groups other
    WHERE other.circle_id = permission_groups.circle_id AND other.name = '基本'
  );
