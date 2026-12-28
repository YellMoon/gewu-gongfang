BEGIN;

-- The task retains the original Word identity. Each encrypted storage object still fits the 64 MiB relay contract.
ALTER TABLE business.question_import_tasks
  DROP CONSTRAINT question_import_tasks_source_size_bytes_check,
  ADD CONSTRAINT question_import_tasks_source_size_bytes_check CHECK (
    source_size_bytes BETWEEN 1 AND 67108864 OR
    (processing_location='desktop' AND source_type='lecture' AND source_file_name ~* '\.docx$'
      AND metadata_json ? 'sourceArchive' AND source_size_bytes BETWEEN 67108865 AND 134217728)
  );

-- A NULL item_index means a source part. It belongs to the import task, never to a question.
ALTER TABLE business.question_import_media_objects
  ALTER COLUMN item_index DROP NOT NULL,
  ADD CONSTRAINT question_import_source_part_check CHECK (
    item_index IS NOT NULL OR
    (mime_type='application/vnd.gewu.word-part' AND asset_index BETWEEN 0 AND 63 AND expected_bytes <= 2097152)
  );
CREATE UNIQUE INDEX question_import_source_part_idx
  ON business.question_import_media_objects(import_task_id,asset_index) WHERE item_index IS NULL;

CREATE UNIQUE INDEX question_import_pending_archive_idx
  ON business.question_import_tasks(tenant_id,account_id,request_hash)
  WHERE processing_location='desktop' AND metadata_json ? 'sourceArchive'
    AND status IN ('awaiting_source_storage','candidates_ready');

COMMIT;
