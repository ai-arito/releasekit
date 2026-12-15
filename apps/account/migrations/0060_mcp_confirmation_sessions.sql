-- Legacy MCP sessions and single-use operation claims share the existing account DB.
-- No OAuth bearer token is retained. Payloads are chunked below D1's row limit.
CREATE TABLE mcp_sessions (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  protocol_version TEXT NOT NULL,
  initialize_resource TEXT NOT NULL,
  initialized INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  request_count INTEGER NOT NULL DEFAULT 0,
  request_bytes INTEGER NOT NULL DEFAULT 0,
  admission_nonce TEXT
);
CREATE INDEX mcp_sessions_expiry ON mcp_sessions(expires_at);

CREATE TABLE mcp_streams (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES mcp_sessions(id) ON DELETE CASCADE,
  event_sequence INTEGER NOT NULL DEFAULT 0,
  reader_nonce TEXT,
  reader_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE mcp_operations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES mcp_sessions(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL,
  request_id TEXT NOT NULL,
  method TEXT NOT NULL,
  params_hash TEXT NOT NULL,
  params_resource TEXT,
  stream_id TEXT NOT NULL REFERENCES mcp_streams(id),
  state TEXT NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  round INTEGER NOT NULL DEFAULT 0,
  server_request_id TEXT UNIQUE,
  input_key TEXT,
  input_json TEXT,
  claim_nonce TEXT,
  append_nonce TEXT,
  approved_reader_nonce TEXT,
  generated_result INTEGER NOT NULL DEFAULT 0,
  reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK(reserved_bytes>=0),
  deadline INTEGER NOT NULL,
  event_sequence INTEGER NOT NULL DEFAULT 0,
  UNIQUE(session_id, request_key)
);
CREATE INDEX mcp_operations_stream ON mcp_operations(stream_id);
CREATE INDEX mcp_operations_deadline ON mcp_operations(state, deadline);

CREATE TABLE mcp_payload_chunks (
  session_id TEXT NOT NULL REFERENCES mcp_sessions(id) ON DELETE CASCADE,
  resource TEXT NOT NULL,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY(session_id, resource, part)
);

CREATE TABLE mcp_events (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES mcp_operations(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  resource TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  payload_parts INTEGER NOT NULL,
  payload_bytes INTEGER NOT NULL,
  terminal INTEGER NOT NULL,
  UNIQUE(operation_id, sequence)
);

-- Cleanup is driven by expired/inactive sessions and terminal argument resources,
-- instead of scanning every active payload chunk.
CREATE INDEX mcp_sessions_inactive_cleanup ON mcp_sessions(id) WHERE active=0;
CREATE INDEX mcp_sessions_absolute_cleanup ON mcp_sessions(absolute_expires_at);
CREATE INDEX mcp_operations_terminal_params_cleanup ON mcp_operations(state,session_id,params_resource)
WHERE params_resource IS NOT NULL AND state IN('complete','unknown','expired','cancelled');

-- Shared logical retention budget: actual UTF-8 text, indexed copies, and a
-- conservative 4-KiB page per row/index. Internal bounded nonce/state slots
-- are charged at maximum width, so touch/claim/lease writes have zero delta.
-- 256 KiB reserves schema/index/ledger overhead; not a physical/WAL/backup cap.
CREATE TABLE mcp_storage_budget (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  used_bytes INTEGER NOT NULL CHECK(used_bytes>=262144 AND used_bytes<=limit_bytes),
  limit_bytes INTEGER NOT NULL CHECK(limit_bytes=134217728)
);
INSERT INTO mcp_storage_budget(singleton,used_bytes,limit_bytes) VALUES(1,262144,134217728);

CREATE TRIGGER mcp_sessions_budget_insert AFTER INSERT ON mcp_sessions
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(20516 + 3*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.initialize_resource,'') AS BLOB)))
  WHERE singleton=1 AND used_bytes+(20516 + 3*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.initialize_resource,'') AS BLOB)))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_sessions_budget_update AFTER UPDATE ON mcp_sessions WHEN (20516 + 3*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.initialize_resource,'') AS BLOB)))!=(20516 + 3*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.initialize_resource,'') AS BLOB)))
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+((20516 + 3*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.initialize_resource,'') AS BLOB)))-(20516 + 3*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.initialize_resource,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+((20516 + 3*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.initialize_resource,'') AS BLOB)))-(20516 + 3*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.initialize_resource,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_sessions_budget_delete AFTER DELETE ON mcp_sessions
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(-(20516 + 3*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.initialize_resource,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+(-(20516 + 3*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.owner_hash,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.protocol_version,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.initialize_resource,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_streams_budget_insert AFTER INSERT ON mcp_streams
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(8228 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)))
  WHERE singleton=1 AND used_bytes+(8228 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_streams_budget_update AFTER UPDATE ON mcp_streams WHEN (8228 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)))!=(8228 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)))
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+((8228 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)))-(8228 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.session_id,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+((8228 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)))-(8228 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.session_id,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_streams_budget_delete AFTER DELETE ON mcp_streams
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(-(8228 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.session_id,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+(-(8228 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.session_id,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_operations_budget_insert AFTER INSERT ON mcp_operations
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(28876 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 3*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.method,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_json,'') AS BLOB)) + NEW.reserved_bytes)
  WHERE singleton=1 AND used_bytes+(28876 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 3*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.method,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_json,'') AS BLOB)) + NEW.reserved_bytes)<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_operations_budget_update AFTER UPDATE ON mcp_operations WHEN (28876 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 3*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.method,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_json,'') AS BLOB)) + NEW.reserved_bytes)!=(28876 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 3*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.method,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_json,'') AS BLOB)) + OLD.reserved_bytes)
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+((28876 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 3*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.method,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_json,'') AS BLOB)) + NEW.reserved_bytes)-(28876 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 3*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.method,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_json,'') AS BLOB)) + OLD.reserved_bytes))
  WHERE singleton=1 AND used_bytes+((28876 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 3*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.method,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.input_json,'') AS BLOB)) + NEW.reserved_bytes)-(28876 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 3*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.method,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_json,'') AS BLOB)) + OLD.reserved_bytes))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_operations_budget_delete AFTER DELETE ON mcp_operations
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(-(28876 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 3*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.method,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_json,'') AS BLOB)) + OLD.reserved_bytes))
  WHERE singleton=1 AND used_bytes+(-(28876 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 3*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.request_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.method,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.params_hash,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.params_resource,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.stream_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.server_request_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_key,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.input_json,'') AS BLOB)) + OLD.reserved_bytes))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_payload_chunks_budget_insert AFTER INSERT ON mcp_payload_chunks
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(8192 + 2*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.data,'') AS BLOB)))
  WHERE singleton=1 AND used_bytes+(8192 + 2*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.data,'') AS BLOB)))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_payload_chunks_budget_update AFTER UPDATE ON mcp_payload_chunks WHEN (8192 + 2*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.data,'') AS BLOB)))!=(8192 + 2*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.data,'') AS BLOB)))
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+((8192 + 2*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.data,'') AS BLOB)))-(8192 + 2*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.data,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+((8192 + 2*length(CAST(COALESCE(NEW.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.data,'') AS BLOB)))-(8192 + 2*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.data,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_payload_chunks_budget_delete AFTER DELETE ON mcp_payload_chunks
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(-(8192 + 2*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.data,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+(-(8192 + 2*length(CAST(COALESCE(OLD.session_id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.data,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_events_budget_insert AFTER INSERT ON mcp_events
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(12288 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.payload_hash,'') AS BLOB)))
  WHERE singleton=1 AND used_bytes+(12288 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.payload_hash,'') AS BLOB)))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_events_budget_update AFTER UPDATE ON mcp_events WHEN (12288 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.payload_hash,'') AS BLOB)))!=(12288 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.payload_hash,'') AS BLOB)))
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+((12288 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.payload_hash,'') AS BLOB)))-(12288 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.payload_hash,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+((12288 + 2*length(CAST(COALESCE(NEW.id,'') AS BLOB)) + 2*length(CAST(COALESCE(NEW.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(NEW.payload_hash,'') AS BLOB)))-(12288 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.payload_hash,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;

CREATE TRIGGER mcp_events_budget_delete AFTER DELETE ON mcp_events
BEGIN
  UPDATE mcp_storage_budget SET used_bytes=used_bytes+(-(12288 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.payload_hash,'') AS BLOB))))
  WHERE singleton=1 AND used_bytes+(-(12288 + 2*length(CAST(COALESCE(OLD.id,'') AS BLOB)) + 2*length(CAST(COALESCE(OLD.operation_id,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.resource,'') AS BLOB)) + 1*length(CAST(COALESCE(OLD.payload_hash,'') AS BLOB))))<=limit_bytes;
  SELECT CASE WHEN changes()!=1 THEN RAISE(ABORT,'MCP_RETAINED_STORAGE_FULL') END;
END;
