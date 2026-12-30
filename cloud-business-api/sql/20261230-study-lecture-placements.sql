BEGIN;

-- Preserve historical references. Multiple documents may point to one
-- question, and revised editions may reuse numbers for other questions.
CREATE TABLE business.study_lecture_placements (
  tenant_id text COLLATE "C" NOT NULL,
  question_id text COLLATE "C" NOT NULL,
  lecture text COLLATE "C" NOT NULL CHECK (
    char_length(lecture) BETWEEN 1 AND 240 AND lecture=btrim(lecture)
    AND lecture !~ '[[:cntrl:]/\\]'
  ),
  kind text NOT NULL CHECK (kind IN ('example','exercise','unindexed')),
  question_number integer,
  group_number integer NOT NULL CHECK (group_number BETWEEN 1 AND 500),
  recorded_by text NOT NULL CHECK (btrim(recorded_by)<>''),
  recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
  content_version timestamptz NOT NULL,
  CHECK ((kind='unindexed' AND question_number IS NULL)
      OR (kind<>'unindexed' AND question_number IS NOT NULL AND question_number BETWEEN 1 AND 99999)),
  FOREIGN KEY (tenant_id,question_id) REFERENCES business.questions(tenant_id,id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  UNIQUE NULLS NOT DISTINCT (tenant_id,question_id,lecture,kind,question_number,group_number)
);
REVOKE ALL ON business.study_lecture_placements FROM PUBLIC;
GRANT SELECT,INSERT ON business.study_lecture_placements TO gewu_cloud_schedule_reader;
COMMIT;
