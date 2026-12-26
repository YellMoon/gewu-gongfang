BEGIN;
CREATE TABLE IF NOT EXISTS business.study_accounts (
  tenant_id text NOT NULL,
  subject text NOT NULL,
  student_id text,
  login text,
  nickname text,
  credential text,
  must_change boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  session_digest text,
  expires_at timestamptz,
  revision bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, subject),
  UNIQUE (tenant_id, login),
  CHECK ((subject = 'owner' AND student_id IS NULL AND login IS NULL AND NOT must_change)
    OR (student_id IS NOT NULL AND subject = 'student:' || student_id AND credential IS NOT NULL
      AND login IS NOT NULL AND login ~ '^GW[0-9]{10}$')),
  CHECK (nickname IS NULL OR (nickname !~* '^gw[0-9]{10}$' AND nickname !~ '^[0-9]+$'))
);
CREATE UNIQUE INDEX IF NOT EXISTS study_nicknames ON business.study_accounts (tenant_id, lower(nickname));
CREATE UNIQUE INDEX IF NOT EXISTS study_sessions ON business.study_accounts (tenant_id, session_digest) WHERE session_digest IS NOT NULL;

CREATE TABLE IF NOT EXISTS business.study_questions (
  tenant_id text NOT NULL,
  question_id text NOT NULL,
  shared boolean NOT NULL DEFAULT false,
  shared_version timestamptz,
  video_key text CHECK (video_key ~ '^[0-9a-f]{64}$'),
  video_bytes bigint,
  video_chunks jsonb,
  PRIMARY KEY (tenant_id,question_id),
  CHECK (NOT shared OR shared_version IS NOT NULL),
  CHECK ((video_key IS NULL AND video_bytes IS NULL AND video_chunks IS NULL)
    OR (video_key IS NOT NULL AND video_bytes IS NOT NULL AND video_bytes BETWEEN 1 AND 94371840
        AND video_chunks IS NOT NULL AND jsonb_typeof(video_chunks)='array' AND jsonb_array_length(video_chunks) BETWEEN 1 AND 90))
);
CREATE TABLE IF NOT EXISTS business.study_video_chunks (
  tenant_id text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 4194304),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,sha256)
);
REVOKE ALL ON business.study_accounts, business.study_questions, business.study_video_chunks FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON business.study_accounts, business.study_questions TO gewu_cloud_schedule_reader;
GRANT SELECT, INSERT ON business.study_video_chunks TO gewu_cloud_schedule_reader;
COMMIT;
