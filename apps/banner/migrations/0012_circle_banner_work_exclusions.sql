ALTER TABLE banners ADD COLUMN excluded_work_ids_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(excluded_work_ids_json) AND json_type(excluded_work_ids_json) = 'array'
    AND (scope = 'circle' OR excluded_work_ids_json = '[]'));
