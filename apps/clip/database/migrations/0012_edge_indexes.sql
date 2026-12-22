CREATE INDEX debug_files_by_object ON debug_files(project_id, file_type, object_name, uploaded_at DESC);
CREATE INDEX debug_files_by_type ON debug_files(project_id, file_type, uploaded_at DESC);
CREATE INDEX debug_files_by_debug_id ON debug_files(project_id, debug_id_norm);
DROP INDEX IF EXISTS idx_debug_files_project_norm;

UPDATE project_settings
SET last_symbol_uploaded_at = (
  SELECT MAX(uploaded_at) FROM debug_files WHERE project_id = project_settings.project_id
)
WHERE last_symbol_uploaded_at = 0
  AND EXISTS (SELECT 1 FROM debug_files WHERE project_id = project_settings.project_id);
