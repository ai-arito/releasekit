CREATE UNIQUE INDEX external_identities_user_provider_unique
ON external_identities(user_id, provider);
