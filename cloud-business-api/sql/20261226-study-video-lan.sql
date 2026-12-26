BEGIN;

ALTER TABLE business.study_questions
  ADD COLUMN IF NOT EXISTS video_scope text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS video_revision bigint NOT NULL DEFAULT 0;

-- The original manifest check was anonymous. Drop only the check that
-- included the legacy size limit, leaving sharing and SHA checks intact.
DO $migration$
DECLARE old_check name;
BEGIN
  SELECT conname INTO old_check FROM pg_constraint
    WHERE conrelid='business.study_questions'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%94371840%'
      AND pg_get_constraintdef(oid) LIKE '%video_chunks%'
      AND conname <> 'study_video_manifest';
  IF old_check IS NOT NULL THEN
    EXECUTE format('ALTER TABLE business.study_questions DROP CONSTRAINT %I', old_check);
  END IF;
END
$migration$;
ALTER TABLE business.study_questions DROP CONSTRAINT IF EXISTS study_video_manifest;
ALTER TABLE business.study_questions ADD CONSTRAINT study_video_manifest CHECK (
  video_scope IN ('legacy','lan') AND video_revision >= 0 AND
  ((video_key IS NULL AND video_bytes IS NULL AND video_chunks IS NULL)
    OR (video_key IS NOT NULL AND video_bytes IS NOT NULL AND video_bytes >= 1
        AND video_chunks IS NOT NULL AND jsonb_typeof(video_chunks)='array'
        AND ((video_scope='legacy' AND video_bytes <= 94371840 AND jsonb_array_length(video_chunks) BETWEEN 1 AND 90)
          OR (video_scope='lan' AND video_bytes <= 53687091200
              AND jsonb_array_length(video_chunks) = (video_bytes + 2097151) / 2097152))))
);

-- LAN objects live under a different NAS prefix. Identical content stored in
-- both namespaces consumes space twice. Keep the old ledger intact.
CREATE TABLE IF NOT EXISTS business.study_video_lan_chunks (
  tenant_id text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 2097152),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,sha256)
);
REVOKE ALL ON business.study_video_lan_chunks FROM PUBLIC;
GRANT SELECT, INSERT ON business.study_video_lan_chunks TO gewu_cloud_schedule_reader;

-- One database call for the complete manifest. Serialize the check and
-- reservation across both upload paths, including concurrent API processes.
CREATE OR REPLACE FUNCTION business.reserve_study_video(
  tenant text, scope text, items jsonb, byte_limit bigint
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER AS $reserve$
DECLARE
  used_bytes bigint;
  used_count bigint;
  additional_bytes bigint;
  additional_count bigint;
  lengths_match boolean;
BEGIN
  IF scope NOT IN ('legacy','lan') OR byte_limit IS NULL OR byte_limit < 0 THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('study-video'),hashtext(tenant));
  WITH stored AS MATERIALIZED (
    SELECT 'legacy' AS area,sha256,bytes FROM business.study_video_chunks WHERE tenant_id=tenant
    UNION ALL
    SELECT 'lan',sha256,bytes FROM business.study_video_lan_chunks WHERE tenant_id=tenant
  ), requested AS (
    SELECT key AS digest,value::integer AS size FROM jsonb_each_text(items)
  )
  SELECT (SELECT coalesce(sum(bytes),0) FROM stored),(SELECT count(*) FROM stored),
         coalesce(sum(r.size) FILTER (WHERE s.sha256 IS NULL),0),
         count(*) FILTER (WHERE s.sha256 IS NULL),bool_and(s.sha256 IS NULL OR s.bytes=r.size)
    INTO used_bytes,used_count,additional_bytes,additional_count,lengths_match
    FROM requested r LEFT JOIN stored s ON s.area=scope AND s.sha256=r.digest;
  IF lengths_match IS NOT TRUE OR used_bytes+additional_bytes > least(byte_limit,53687091200)
     OR used_count+additional_count > 100000 THEN RETURN false; END IF;
  IF scope='lan' THEN
    INSERT INTO business.study_video_lan_chunks (tenant_id,sha256,bytes)
      SELECT tenant,key,value::integer FROM jsonb_each_text(items) ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO business.study_video_chunks (tenant_id,sha256,bytes)
      SELECT tenant,key,value::integer FROM jsonb_each_text(items) ON CONFLICT DO NOTHING;
  END IF;
  RETURN true;
END
$reserve$;
REVOKE ALL ON FUNCTION business.reserve_study_video(text,text,jsonb,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION business.reserve_study_video(text,text,jsonb,bigint) TO gewu_cloud_schedule_reader;
COMMIT;
