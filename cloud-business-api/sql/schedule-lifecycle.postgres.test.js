'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createDisposablePg17Runtime, withVNextPg17SyntheticQuery } = require('../../shared/vnext-pg17/disposableRuntime');
const { createVNextPg17CatalogBoundary } = require('../../shared/vnext-pg17/catalogAssertion');
const { createBusinessFoundationCatalogBoundary } = require('../../shared/vnext-pg17/businessFoundationCatalogAssertion');

const SQL = fs.readFileSync(path.join(__dirname, '20260824-schedule-lifecycle.sql'), 'utf8');
const APPLY = Object.freeze({ appliedAt: '2026-08-24T00:00:00.000Z', appliedBy: 'schedule-lifecycle-test' });

(async () => {
  const runtime = createDisposablePg17Runtime();
  await runtime.start();
  const handle = await runtime.createIsolatedHandle();
  try {
    await createVNextPg17CatalogBoundary(runtime).apply(handle, APPLY);
    await createBusinessFoundationCatalogBoundary(runtime).apply(handle, APPLY);
    await withVNextPg17SyntheticQuery(handle, 'fixture-provisioner', facade => facade.query(SQL));
    await withVNextPg17SyntheticQuery(handle, 'fixture-provisioner', async facade => {
      await facade.query("INSERT INTO business.tenants(id,name,legacy_deleted,created_at,updated_at) VALUES ('tenant-1','Tenant',false,transaction_timestamp(),transaction_timestamp())");
      await facade.query("INSERT INTO business.teachers(id,tenant_id,name,legacy_deleted,created_at,updated_at) VALUES ('teacher-1','tenant-1','Teacher',false,transaction_timestamp(),transaction_timestamp())");
      await facade.query("INSERT INTO business.students(id,tenant_id,name,legacy_is_institution_student,legacy_deleted,created_at,updated_at) VALUES ('student-1','tenant-1','Student',false,false,transaction_timestamp(),transaction_timestamp())");
      await facade.query("INSERT INTO business.courses(id,tenant_id,name,display_name,course_type,legacy_source_type,price_tuition,price_teacher,billing_unit,teacher_fee_mode,teacher_id,legacy_active,legacy_deleted,created_at,updated_at) VALUES ('course-1','tenant-1','Course','Course',1,1,100,50,1,1,'teacher-1',true,false,transaction_timestamp(),transaction_timestamp())");
    });
    await withVNextPg17SyntheticQuery(handle, 'fixture-provisioner', async facade => {
      // The base lifecycle fixture predates the schedule financial snapshot migration.
      await facade.query('ALTER TABLE business.schedules ADD COLUMN IF NOT EXISTS teacher_id text');
      await facade.query(fs.readFileSync(path.join(__dirname, '20261231-schedule-time-conflict.sql'), 'utf8'));
      await facade.query("INSERT INTO business.teachers(id,tenant_id,name,legacy_deleted,created_at,updated_at) VALUES ('teacher-2','tenant-1','Other',false,now(),now())");
      await facade.query("INSERT INTO business.courses(id,tenant_id,name,display_name,course_type,legacy_source_type,price_tuition,price_teacher,billing_unit,teacher_fee_mode,teacher_id,legacy_active,legacy_deleted,created_at,updated_at) VALUES ('course-2','tenant-1','Other','Other',1,1,100,50,1,1,'teacher-2',true,false,now(),now())");
    });
    let createdAt;
    await withVNextPg17SyntheticQuery(handle, 'writer', async facade => {
      await assert.rejects(
        () => facade.query(
          'SELECT * FROM business.vnext_create_schedule_record_v1($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)',
          ['tenant-1', 'bad-schedule', 'missing-course', '2026-08-25T01:00:00.000Z', '2026-08-25T02:00:00.000Z', null, 1, null, 1, 0, 0, null, '[]'],
        ),
        error => error?.code === '23503',
      );
      const created = await facade.query(
        'SELECT * FROM business.vnext_create_schedule_record_v1($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)',
        ['tenant-1', 'schedule-1', 'course-1', '2026-08-25T01:00:00.000Z', '2026-08-25T02:00:00.000Z', null, 1, 'Room', 1, 100, 50, null, JSON.stringify([{ student_id: 'student-1', attendance_status: 1, tuition: 100, teacher_fee: 50 }])],
      );
      assert.strictEqual(created.rows.length, 1);
      createdAt = created.rows[0].updated_at.toISOString();
      const create = (id, course, start, end, status = 1) => facade.query(
        'SELECT * FROM business.vnext_create_schedule_record_v1($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)',
        ['tenant-1', id, course, '2026-08-25T' + start + 'Z', '2026-08-25T' + end + 'Z', null, status, null, 1, 0, 0, null, '[]']);
      await assert.rejects(create('blocked', 'course-1', '01:59', '03:00'), { code: '23P01' });
      await create('adjacent', 'course-1', '02:00', '03:00');
      await create('parallel', 'course-2', '01:00', '02:00');
      await create('leave', 'course-1', '01:00', '02:00', 4);
      await create('cancel', 'course-1', '01:00', '02:00', 3);
      await withVNextPg17SyntheticQuery(handle, 'fixture-provisioner', async db => {
        for (const statement of [
          "UPDATE business.schedules SET status=1 WHERE id='leave'",
          "UPDATE business.schedules SET status=1 WHERE id='cancel'",
          "UPDATE business.schedules SET teacher_id='teacher-1' WHERE id='parallel'",
          "UPDATE business.courses SET teacher_id='teacher-1' WHERE id='course-2'",
          "UPDATE business.schedules SET start_at='2026-08-25T01:59:00Z' WHERE id='adjacent'",
        ]) await assert.rejects(db.query(statement), { code: '23P01' });
        await db.query("UPDATE business.schedules SET legacy_deleted=true WHERE id='parallel'");
        await db.query("UPDATE business.schedules SET teacher_id='teacher-1' WHERE id='parallel'");
        await assert.rejects(db.query("UPDATE business.schedules SET legacy_deleted=false WHERE id='parallel'"), { code: '23P01' });
        await db.query("BEGIN; UPDATE business.schedules SET legacy_deleted=false WHERE id='parallel'; UPDATE business.schedules SET start_at='2026-08-25T04:00Z',end_at='2026-08-25T05:00Z' WHERE id='parallel'; COMMIT;");
      });
      // Two separate transactions see an empty slot before either commits.
      await withVNextPg17SyntheticQuery(handle, 'writer', async other => {
        await facade.query('BEGIN');
        await other.query('BEGIN');
        await create('concurrent-a', 'course-1', '06:00', '07:00');
        await other.query(
          'SELECT * FROM business.vnext_create_schedule_record_v1($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)',
          ['tenant-1', 'concurrent-b', 'course-1', '2026-08-25T06:59Z', '2026-08-25T08:00Z', null, 1, null, 1, 0, 0, null, '[]']);
        const results = await Promise.allSettled([facade.query('COMMIT'), other.query('COMMIT')]);
        assert.strictEqual(results.filter(row => row.status === 'fulfilled').length, 1);
        assert.strictEqual(results.find(row => row.status === 'rejected').reason.code, '23P01');
      });
      const staleDelete = await facade.query('SELECT * FROM business.vnext_soft_delete_schedule($1,$2,$3::timestamptz)', ['tenant-1', 'schedule-1', '2026-08-24T00:00:00.000Z']);
      assert.deepStrictEqual(staleDelete.rows, []);
      const removed = await facade.query('SELECT * FROM business.vnext_soft_delete_schedule($1,$2,$3::timestamptz)', ['tenant-1', 'schedule-1', createdAt]);
      assert.strictEqual(removed.rows.length, 1);
      await assert.rejects(() => facade.query("DELETE FROM business.schedules WHERE id='schedule-1'"), error => error?.code === '42501');
    });
    await withVNextPg17SyntheticQuery(handle, 'fixture-provisioner', async facade => {
      const schedule = await facade.query("SELECT legacy_deleted FROM business.schedules WHERE id='schedule-1'");
      assert.deepStrictEqual(schedule.rows, [{ legacy_deleted: true }]);
      const override = await facade.query("SELECT attendance_status,tuition,teacher_fee FROM business.schedule_student_overrides WHERE schedule_id='schedule-1'");
      assert.deepStrictEqual(override.rows.map(row => ({ attendanceStatus: row.attendance_status, tuition: Number(row.tuition), teacherFee: Number(row.teacher_fee) })), [{ attendanceStatus: 1, tuition: 100, teacherFee: 50 }]);
    });
    await withVNextPg17SyntheticQuery(handle, 'verifier', async facade => {
      await assert.rejects(
        () => facade.query('SELECT * FROM business.vnext_soft_delete_schedule($1,$2,$3::timestamptz)', ['tenant-1', 'schedule-1', createdAt]),
        error => error?.code === '42501',
      );
    });
  } finally {
    await runtime.disposeHandle(handle).catch(() => {});
    await runtime.stop().catch(() => {});
  }
  console.log('schedule lifecycle PostgreSQL checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
