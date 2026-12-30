BEGIN;
SET LOCAL ROLE vnext_pg17_business_owner;

-- Check the final row. Restoring a deleted lesson first clears its tombstone
-- and only then writes the requested time within the same transaction.
CREATE FUNCTION business.vnext_guard_schedule_time() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target_schedule text;
  reassigned_course text;
  previous_teacher text;
  next_teacher text;
BEGIN
  IF TG_TABLE_NAME = 'courses' THEN
    IF NEW.teacher_id IS NOT DISTINCT FROM OLD.teacher_id THEN RETURN NULL; END IF;
    reassigned_course := NEW.id;
  ELSE
    IF NEW.legacy_deleted OR NEW.status IN (3,4) THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' AND NOT OLD.legacy_deleted AND OLD.status NOT IN (3,4)
       AND (OLD.tenant_id, OLD.start_at, OLD.end_at) IS NOT DISTINCT FROM
           (NEW.tenant_id, NEW.start_at, NEW.end_at) THEN
      -- Attendance and fee edits on historical lessons must remain possible.
      previous_teacher := COALESCE(OLD.teacher_id, (SELECT teacher_id FROM business.courses
        WHERE tenant_id = OLD.tenant_id AND id = OLD.course_id));
      next_teacher := COALESCE(NEW.teacher_id, (SELECT teacher_id FROM business.courses
        WHERE tenant_id = NEW.tenant_id AND id = NEW.course_id));
      IF previous_teacher IS NOT DISTINCT FROM next_teacher THEN RETURN NULL; END IF;
    END IF;
    target_schedule := NEW.id;
  END IF;
  -- Serialize the short final check across teachers so concurrent course
  -- reassignments and lesson writes cannot both reserve the same time.
  PERFORM pg_advisory_xact_lock(hashtextextended('schedule-time:' || NEW.tenant_id, 0));
  IF EXISTS (
    SELECT 1 FROM business.schedules current_lesson
    JOIN business.schedules other ON other.tenant_id = current_lesson.tenant_id
      AND other.id <> current_lesson.id
      AND other.start_at < current_lesson.end_at
      AND other.end_at > current_lesson.start_at
    JOIN business.courses c ON c.tenant_id = current_lesson.tenant_id AND c.id = current_lesson.course_id
    JOIN business.courses other_course ON other_course.tenant_id = other.tenant_id AND other_course.id = other.course_id
    WHERE current_lesson.tenant_id = NEW.tenant_id
      AND (current_lesson.id = target_schedule OR
           (current_lesson.course_id = reassigned_course AND current_lesson.teacher_id IS NULL))
      AND COALESCE(current_lesson.teacher_id, c.teacher_id) = COALESCE(other.teacher_id, other_course.teacher_id)
      AND NOT current_lesson.legacy_deleted AND current_lesson.status NOT IN (3,4)
      AND NOT other.legacy_deleted AND other.status NOT IN (3,4)
  ) THEN
    RAISE EXCEPTION 'VNEXT_SCHEDULE_TIME_CONFLICT' USING ERRCODE = '23P01';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION business.vnext_guard_schedule_time() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER vnext_schedule_time_conflict
  AFTER INSERT OR UPDATE OF start_at, end_at, status, legacy_deleted, tenant_id, teacher_id, course_id ON business.schedules
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION business.vnext_guard_schedule_time();
CREATE CONSTRAINT TRIGGER vnext_course_teacher_time_conflict
  AFTER UPDATE OF teacher_id ON business.courses
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION business.vnext_guard_schedule_time();
COMMIT;
