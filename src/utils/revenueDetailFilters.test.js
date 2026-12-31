const assert = require('assert');

(async () => {
const {
  buildTeacherDetailsFromStudentDetails,
  filterStudentDetailsForRevenue,
} = await import('./revenueDetailFilters.mjs');

const rows = [
  {
    key: 'mixed-self',
    scheduleId: 'schedule-mixed',
    studentId: 'student-self',
    studentName: '自有学生',
    teacherId: 'teacher-a',
    teacherName: '张老师',
    date: '2026-06-13',
    timeRange: '09:00-11:00',
    startTime: '2026-06-13 09:00',
    endTime: '2026-06-13 11:00',
    courseId: 'course-mixed',
    courseName: '混合班',
    courseType: 3,
    courseTypeName: '小组课',
    sourceType: 3,
    sourceTypeName: '混合班',
    institutionId: 'course-inst',
    durationHours: 2,
    billingUnit: 1,
    billingUnitName: '小时',
    tuitionUnitPrice: 150,
    tuitionTotal: 300,
    teacherFeeUnitPrice: 60,
    teacherFeeTotal: 120,
    teacherFeeMode: 2,
    teacherFeeModeName: '按学生',
    pricingSource: 'schedule',
  },
  {
    key: 'mixed-inst-a',
    scheduleId: 'schedule-mixed',
    studentId: 'student-inst-a',
    studentName: '机构A学生',
    teacherId: 'teacher-a',
    teacherName: '张老师',
    date: '2026-06-13',
    timeRange: '09:00-11:00',
    startTime: '2026-06-13 09:00',
    endTime: '2026-06-13 11:00',
    courseId: 'course-mixed',
    courseName: '混合班',
    courseType: 3,
    courseTypeName: '小组课',
    sourceType: 3,
    sourceTypeName: '混合班',
    institutionId: 'course-inst',
    durationHours: 2,
    billingUnit: 1,
    billingUnitName: '小时',
    tuitionUnitPrice: 200,
    tuitionTotal: 400,
    teacherFeeUnitPrice: 80,
    teacherFeeTotal: 160,
    teacherFeeMode: 2,
    teacherFeeModeName: '按学生',
    pricingSource: 'schedule',
  },
  {
    key: 'mixed-inst-b',
    scheduleId: 'schedule-mixed',
    studentId: 'student-inst-b',
    studentName: '机构B学生',
    teacherId: 'teacher-a',
    teacherName: '张老师',
    date: '2026-06-13',
    timeRange: '09:00-11:00',
    startTime: '2026-06-13 09:00',
    endTime: '2026-06-13 11:00',
    courseId: 'course-mixed',
    courseName: '混合班',
    courseType: 3,
    courseTypeName: '小组课',
    sourceType: 3,
    sourceTypeName: '混合班',
    institutionId: 'course-inst',
    durationHours: 2,
    billingUnit: 1,
    billingUnitName: '小时',
    tuitionUnitPrice: 220,
    tuitionTotal: 440,
    teacherFeeUnitPrice: 90,
    teacherFeeTotal: 180,
    teacherFeeMode: 2,
    teacherFeeModeName: '按学生',
    pricingSource: 'schedule',
  },
  {
    key: 'group-inst-self',
    scheduleId: 'schedule-group-self',
    studentId: 'student-self',
    studentName: '自有学生',
    teacherId: 'teacher-a',
    teacherName: '张老师',
    date: '2026-06-13',
    timeRange: '11:00-13:00',
    startTime: '2026-06-13 11:00',
    endTime: '2026-06-13 13:00',
    courseId: 'course-group-inst',
    courseName: '机构小组课',
    courseType: 3,
    courseTypeName: '小组课',
    sourceType: 2,
    sourceTypeName: '机构排课',
    institutionId: 'inst-a',
    durationHours: 2,
    billingUnit: 1,
    billingUnitName: '小时',
    tuitionUnitPrice: 300,
    tuitionTotal: 600,
    teacherFeeUnitPrice: 100,
    teacherFeeTotal: 200,
    teacherFeeMode: 2,
    teacherFeeModeName: '按学生',
    pricingSource: 'schedule',
  },
  {
    key: 'one-on-one-inst-self',
    scheduleId: 'schedule-one-on-one',
    studentId: 'student-self',
    studentName: '自有学生',
    teacherId: 'teacher-a',
    teacherName: '张老师',
    date: '2026-06-13',
    timeRange: '13:00-15:00',
    startTime: '2026-06-13 13:00',
    endTime: '2026-06-13 15:00',
    courseId: 'course-one-on-one-inst',
    courseName: '机构一对一',
    courseType: 1,
    courseTypeName: '一对一',
    sourceType: 2,
    sourceTypeName: '机构排课',
    institutionId: 'inst-a',
    durationHours: 2,
    billingUnit: 1,
    billingUnitName: '小时',
    tuitionUnitPrice: 300,
    tuitionTotal: 600,
    teacherFeeUnitPrice: 120,
    teacherFeeTotal: 240,
    teacherFeeMode: 1,
    teacherFeeModeName: '按课次',
    pricingSource: 'schedule',
  },
  {
    key: 'pure-inst-a',
    scheduleId: 'schedule-pure',
    studentId: '__institution_unbound__',
    studentName: '机构排课',
    teacherId: 'teacher-a',
    teacherName: '张老师',
    date: '2026-06-14',
    timeRange: '14:00-16:00',
    startTime: '2026-06-14 14:00',
    endTime: '2026-06-14 16:00',
    courseId: 'course-pure',
    courseName: '纯机构课',
    courseType: 4,
    courseTypeName: '大班课',
    sourceType: 2,
    sourceTypeName: '机构排课',
    institutionId: 'inst-a',
    durationHours: 2,
    billingUnit: 1,
    billingUnitName: '小时',
    tuitionUnitPrice: 250,
    tuitionTotal: 500,
    teacherFeeUnitPrice: 100,
    teacherFeeTotal: 200,
    teacherFeeMode: 1,
    teacherFeeModeName: '按课次',
    pricingSource: 'institution',
  },
];

const students = [
  { id: 'student-self', source_type: 1 },
  { id: 'student-inst-a', source_type: 2, institution_id: 'inst-a' },
  { id: 'student-inst-b', source_type: 2, institution_id: 'inst-b' },
];

const filtered = filterStudentDetailsForRevenue(rows, students, { institutionId: 'inst-a' });

assert.deepStrictEqual(filtered.map(row => row.key), ['mixed-inst-a', 'one-on-one-inst-self', 'pure-inst-a']);
assert.strictEqual(filtered.reduce((sum, row) => sum + row.tuitionTotal, 0), 1500);
assert.strictEqual(filtered.reduce((sum, row) => sum + row.teacherFeeTotal, 0), 600);

// One 80-minute class with two selected students and a 40-minute default.
const double = {scheduleId:'double',teacherId:'teacher-a',durationMinutes:80,durationHours:80/60,
  billingUnit:2,sessionCount:2,teacherFeeTotal:60};
const rebuilt = buildTeacherDetailsFromStudentDetails([
  {...double,studentId:'a'}, {...double,studentId:'b'},
]);
assert.strictEqual(rebuilt.length,1);
assert.strictEqual(rebuilt[0].studentCount,2);
assert.strictEqual(rebuilt[0].sessionCount,2);
assert.strictEqual(rebuilt[0].teacherFeeTotal,120);
assert.strictEqual(rebuilt[0].feeUnitPrice,60);
const hourly = buildTeacherDetailsFromStudentDetails([{...double,billingUnit:1,teacherFeeTotal:80}])[0];
assert.strictEqual(hourly.sessionCount,2);
assert.strictEqual(hourly.feeUnitPrice,60);
const half = buildTeacherDetailsFromStudentDetails([{...double,sessionCount:0.5,teacherFeeTotal:30}])[0];
assert.strictEqual(half.feeUnitPrice,60);
const teacherDetails = buildTeacherDetailsFromStudentDetails(filtered);
assert.strictEqual(teacherDetails.length, 3);
assert.deepStrictEqual(
  teacherDetails.map(row => ({
    scheduleId: row.scheduleId,
    studentNames: row.studentNames,
    studentCount: row.studentCount,
    durationHours: row.durationHours,
    teacherFeeTotal: row.teacherFeeTotal,
  })),
  [
    {
      scheduleId: 'schedule-mixed',
      studentNames: '机构A学生',
      studentCount: 1,
      durationHours: 2,
      teacherFeeTotal: 160,
    },
    {
      scheduleId: 'schedule-one-on-one',
      studentNames: '自有学生',
      studentCount: 1,
      durationHours: 2,
      teacherFeeTotal: 240,
    },
    {
      scheduleId: 'schedule-pure',
      studentNames: '机构排课',
      studentCount: 0,
      durationHours: 2,
      teacherFeeTotal: 200,
    },
  ]
);

const academicFiltered = filterStudentDetailsForRevenue([
  { key: 'spring-math', studentId: 'student-self', teacherId: 'teacher-a', courseYear: 2026, semester: '春学期', courseName: '数学提高' },
  { key: 'autumn-math', studentId: 'student-self', teacherId: 'teacher-a', courseYear: 2026, semester: '秋学期', courseName: '数学提高' },
  { key: 'spring-physics', studentId: 'student-self', teacherId: 'teacher-b', courseYear: 2027, semester: '春学期', courseName: '物理竞赛' },
], students, {
  year: 2026,
  semester: '春学期',
  courseName: '数学提高',
});
assert.deepStrictEqual(academicFiltered.map(row => row.key), ['spring-math']);

const courseIdFiltered = filterStudentDetailsForRevenue(rows, students, { courseId: 'course-mixed' });
assert.deepStrictEqual(courseIdFiltered.map(row => row.key), ['mixed-self', 'mixed-inst-a', 'mixed-inst-b']);

console.log('revenueDetailFilters tests passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
