ALTER TABLE changelog_outputs
ADD COLUMN li1_link_id TEXT CHECK (li1_link_id IS NULL OR length(li1_link_id) = 36);

ALTER TABLE changelog_outputs
ADD COLUMN li1_url TEXT CHECK (
  (li1_link_id IS NULL AND li1_url IS NULL)
  OR (li1_link_id IS NOT NULL AND li1_url GLOB 'https://links.releasekit.example.com/*')
);
