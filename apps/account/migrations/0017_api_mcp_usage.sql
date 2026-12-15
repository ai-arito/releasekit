ALTER TABLE circle_entitlements
RENAME COLUMN monthly_integration_request_limit TO monthly_api_mcp_request_limit;

CREATE TABLE circle_api_mcp_usage (
  circle_id TEXT NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'integration')),
  actor_id TEXT NOT NULL,
  transport TEXT NOT NULL CHECK (transport IN ('integration_api', 'remote_mcp')),
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (circle_id, period, actor_kind, actor_id, transport)
);

CREATE INDEX circle_api_mcp_usage_period_idx
ON circle_api_mcp_usage(circle_id, period, request_count DESC);

INSERT INTO circle_api_mcp_usage (
  circle_id,
  period,
  actor_kind,
  actor_id,
  transport,
  request_count
)
SELECT
  integration.circle_id,
  usage.period,
  'integration',
  usage.integration_id,
  'integration_api',
  usage.request_count
FROM circle_integration_usage usage
JOIN circle_integrations integration ON integration.id = usage.integration_id;

DROP TABLE circle_integration_usage;
