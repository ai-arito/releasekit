ALTER TABLE circle_integrations
ADD COLUMN privacy_policy_url TEXT
CHECK (privacy_policy_url IS NULL OR privacy_policy_url LIKE 'https://%');

ALTER TABLE circle_integrations
ADD COLUMN terms_of_service_url TEXT
CHECK (terms_of_service_url IS NULL OR terms_of_service_url LIKE 'https://%');
