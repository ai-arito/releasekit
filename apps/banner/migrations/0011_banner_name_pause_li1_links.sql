-- 管理名（任意・公開JSONには出さない）と、期間とは別に公開を止める一時停止をバナーに持たせる。
ALTER TABLE banners ADD COLUMN name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 50);
ALTER TABLE banners ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1));

-- 作品×言語ごとに発行したli1固定URL。画面を開き直しても表示し、同じ作品×言語では新しく発行しない。
CREATE TABLE public_json_li1_links (
  work_id TEXT NOT NULL,
  locale TEXT NOT NULL,
  circle_id TEXT NOT NULL,
  link_id TEXT NOT NULL,
  code TEXT NOT NULL,
  fixed_url TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (work_id, locale)
);

CREATE INDEX public_json_li1_links_circle_idx ON public_json_li1_links(circle_id);
