CREATE INDEX banners_active_scope ON banners(circle_id, scope, work_id, priority, created_at DESC, id DESC) WHERE paused = 0;
CREATE INDEX work_language_settings_circle_work ON work_language_settings(circle_id, work_id);
CREATE INDEX cache_purges_requested ON cache_purges(requested_at);
