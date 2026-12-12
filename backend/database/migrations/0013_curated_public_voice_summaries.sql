BEGIN;
ALTER TABLE concerns ADD COLUMN public_summary TEXT CHECK (public_summary IS NULL OR length(trim(public_summary)) BETWEEN 10 AND 600);
DROP VIEW public_concern_summary;
CREATE VIEW public_concern_summary WITH (security_barrier = true) AS
SELECT id,theme,public_summary AS title,county,status,created_at,urgency
FROM concerns
WHERE is_public=true
  AND public_summary IS NOT NULL
  AND status<>'referred_to_safeguarding'
  AND theme<>'protection';
COMMIT;