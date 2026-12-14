import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  Col,
  Collapse,
  DatePicker,
  Empty,
  Row,
  Segmented,
  Select as AntSelect,
  Space,
  Statistic,
  Tag,
  Typography,
  message,
  Popover,
} from 'antd';
import Table from '../components/NumberedTable';
import { SettingOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { Chart as ChartJS, CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend, ArcElement, LineElement, PointElement, Filler } from 'chart.js';
import { Bar, Line, Pie } from 'react-chartjs-2';
import AutoCloseSelect from '../components/AutoCloseSelect';
import './RevenueStatistics.css';
import StatsPageLayout from '../layout/StatsPageLayout';
import {
  BillingUnit,
  Consumption,
  Course,
  CourseSourceType,
  CourseType,
  Institution,
  Payment,
  RevenueStats,
  Schedule,
  ScheduleStatus,
  Student,
  StudentTuitionStats,
  Teacher,
  TeacherFeeMode,
} from '../types';
import {
  StudentCourseFeeDetail,
  TeacherFeeDetail,
  buildFinancialDetails,
  courseTypeNames,
  sourceTypeNames,
} from '../utils/financialDetails';
import type { RevenueStatisticsContext } from '../navigation/navigationContext';
import { StudentAlertRow, buildStudentFinancialAlerts } from '../utils/todayWorkbenchData';
import { buildSourceStats, addDurationStats, formatDurationSummary, formatDetailDuration } from '../utils/revenueSourceStats';
import {
  buildTeacherDetailsFromStudentDetails,
  filterStudentDetailsForRevenue,
} from '../utils/revenueDetailFilters.mjs';
import {
  applyRevenueDateChange,
  clearRevenueDateRange,
  buildCourseCatalogOptionSources,
  buildRevenueFacetOptions,
  filterRevenueSchedules,
  isDateWithinRevenueRange,
} from '../utils/revenueStatisticsFilters.mjs';
import { readSchedulesFromPrimaryStore } from '../utils/scheduleStorage.mjs';

const Select = AutoCloseSelect as typeof AntSelect;
const { Text } = Typography;

ChartJS.register(CategoryScale, LinearScale, BarElement, Title, Tooltip, Legend, ArcElement, LineElement, PointElement, Filler);

type RevenueDateRange = [dayjs.Dayjs | null, dayjs.Dayjs | null];

const datePresets = [
  { label: '当月', unit: 'month', offset: 0 },
  { label: '上月', unit: 'month', offset: 1 },
  { label: '今年', unit: 'year', offset: 0 },
  { label: '去年', unit: 'year', offset: 1 },
] as const;

const courseTypes = Object.keys(courseTypeNames).map(Number) as CourseType[];
type FeeParty = 'teacher' | 'student';

type ScheduleItem = Schedule & {
  course_name?: string;
  course_type?: CourseType;
};

interface TeacherIncomeSummary {
  teacherId: string;
  teacherName: string;
  total: number;
  courseCount: number;
  studentCount: number;
  durationMinutes: number;
  durationCounts: Record<number, number>;
  hourlyMinutes?: number;
  sessionDurationCounts?: Record<number, number>;
}

interface StudentTuitionSummary extends StudentTuitionStats {
  courseCount: number;
  durationMinutes: number;
  durationCounts: Record<number, number>;
  hourlyMinutes?: number;
  sessionDurationCounts?: Record<number, number>;
  teacherFeeTotal: number;
  byCourseType?: Array<{ type: CourseType; typeName: string; amount: number; percentage: number }>;
}

const roundMoney = (value: number): number => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

const moneyText = (amount: number, color: string = 'green') => (
  <Tag color={color}>¥{roundMoney(amount).toFixed(2)}</Tag>
);

const unitSuffix = (billingUnit: BillingUnit) => (billingUnit === BillingUnit.PER_HOUR ? '/小时' : '/次');

interface RevenueStatisticsProps {
  context?: RevenueStatisticsContext;
}

interface RevenueFilterState {
  dateRange: RevenueDateRange;
  studentId?: string;
  teacherId?: string;
  courseTypes: CourseType[];
  institutionId?: string;
  year?: number;
  semester?: string;
  courseId?: string;
  courseName?: string;
}

interface RevenueStatisticsSnapshot {
  filters: RevenueFilterState;
  stats: RevenueStats | null;
  studentStats: StudentTuitionSummary[];
  teacherIncomeStats: TeacherIncomeSummary[];
  studentDetails: StudentCourseFeeDetail[];
  teacherDetails: TeacherFeeDetail[];
  facetRows: StudentCourseFeeDetail[];
  sourceStats: any[];
  lastRefresh: string;
  allStudents: Student[];
  allTeachers: Teacher[];
  allInstitutions: Institution[];
  courseCatalogOptions: Array<Partial<Course> & { name?: string; display_name?: string }>;
  arrearsRows: StudentAlertRow[];
  closedBalanceRows: StudentAlertRow[];
}

let revenueStatisticsSnapshot: RevenueStatisticsSnapshot | null = null;

const createDefaultRevenueFilters = (): RevenueFilterState => ({
  dateRange: [dayjs().startOf('month'), dayjs().endOf('month')],
  courseTypes: [],
});

const restoreRevenueStatisticsSnapshot = (): RevenueStatisticsSnapshot | null => revenueStatisticsSnapshot;

const saveRevenueStatisticsSnapshot = (snapshot: RevenueStatisticsSnapshot) => {
  revenueStatisticsSnapshot = snapshot;
};

const RevenueStatistics: React.FC<RevenueStatisticsProps> = ({ context }) => {
  const initialSnapshot = restoreRevenueStatisticsSnapshot();
  const initialFilters = initialSnapshot?.filters || createDefaultRevenueFilters();
  const [appliedDateRange, setAppliedDateRange] = useState<RevenueDateRange>(initialFilters.dateRange);
  const [draftDateRange, setDraftDateRange] = useState<RevenueDateRange>(initialFilters.dateRange);
  const [stats, setStats] = useState<RevenueStats | null>(initialSnapshot?.stats || null);
  const [studentStats, setStudentStats] = useState<StudentTuitionSummary[]>(initialSnapshot?.studentStats || []);
  const [teacherIncomeStats, setTeacherIncomeStats] = useState<TeacherIncomeSummary[]>(initialSnapshot?.teacherIncomeStats || []);
  const [studentDetails, setStudentDetails] = useState<StudentCourseFeeDetail[]>(initialSnapshot?.studentDetails || []);
  const [teacherDetails, setTeacherDetails] = useState<TeacherFeeDetail[]>(initialSnapshot?.teacherDetails || []);
  const [facetRows, setFacetRows] = useState<StudentCourseFeeDetail[]>(initialSnapshot?.facetRows || []);
  const [sourceStats, setSourceStats] = useState<any[]>(initialSnapshot?.sourceStats || []);
  const [loading, setLoading] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<string>(initialSnapshot?.lastRefresh || '');
  const [appliedStudentId, setAppliedStudentId] = useState<string | undefined>(initialFilters.studentId);
  const [appliedTeacherId, setAppliedTeacherId] = useState<string | undefined>(initialFilters.teacherId);
  const [appliedCourseTypes, setAppliedCourseTypes] = useState<CourseType[]>(initialFilters.courseTypes);
  const [appliedInstitutionId, setAppliedInstitutionId] = useState<string | undefined>(initialFilters.institutionId);
  const [appliedYear, setAppliedYear] = useState<number | undefined>(initialFilters.year);
  const [appliedSemester, setAppliedSemester] = useState<string | undefined>(initialFilters.semester);
  const [appliedCourseId, setAppliedCourseId] = useState<string | undefined>(initialFilters.courseId);
  const [appliedCourseName, setAppliedCourseName] = useState<string | undefined>(initialFilters.courseName);
  const [draftStudentId, setDraftStudentId] = useState<string | undefined>(initialFilters.studentId);
  const [draftTeacherId, setDraftTeacherId] = useState<string | undefined>(initialFilters.teacherId);
  const [draftCourseTypes, setDraftCourseTypes] = useState<CourseType[]>(initialFilters.courseTypes);
  const [draftInstitutionId, setDraftInstitutionId] = useState<string | undefined>(initialFilters.institutionId);
  const [draftYear, setDraftYear] = useState<number | undefined>(initialFilters.year);
  const [draftSemester, setDraftSemester] = useState<string | undefined>(initialFilters.semester);
  const [draftCourseId, setDraftCourseId] = useState<string | undefined>(initialFilters.courseId);
  const [draftCourseName, setDraftCourseName] = useState<string | undefined>(initialFilters.courseName);
  const [feeParty, setFeeParty] = useState<FeeParty>(
    (initialFilters.institutionId || initialFilters.studentId) && !initialFilters.teacherId ? 'student' : 'teacher'
  );
  const [detailPerson, setDetailPerson] = useState<{ id: string; name: string }>();
  const [detailDisplayMode, setDetailDisplayMode] = useState<'separate' | 'grouped'>('separate');
  const [showGroupedStudentAmounts, setShowGroupedStudentAmounts] = useState(true);
  const [visibleTeacherDetailColumns, setVisibleTeacherDetailColumns] = useState<string[]>([
    'date',
    'timeRange',
    'teacherName',
    'courseName',
    'courseTypeName',
    'studentNames',
    'studentCount',
    'durationMinutes',
    'billingUnitName',
    'feeUnitPrice',
    'teacherFeeModeName',
    'teacherFeeTotal',
  ]);
  const [visibleStudentDetailColumns, setVisibleStudentDetailColumns] = useState<string[]>([
    'date',
    'timeRange',
    'studentName',
    'courseName',
    'courseTypeName',
    'teacherName',
    'durationMinutes',
    'billingUnitName',
    'tuitionUnitPrice',
    'tuitionTotal',
    'teacherFeeUnitPrice',
    'teacherFeeModeName',
    'teacherFeeTotal',
    'pricingSource',
  ]);
  const [allStudents, setAllStudents] = useState<Student[]>(initialSnapshot?.allStudents || []);
  const [allTeachers, setAllTeachers] = useState<Teacher[]>(initialSnapshot?.allTeachers || []);
  const [allInstitutions, setAllInstitutions] = useState<Institution[]>(initialSnapshot?.allInstitutions || []);
  const [courseCatalogOptions, setCourseCatalogOptions] = useState<Array<Partial<Course> & { name?: string; display_name?: string }>>(initialSnapshot?.courseCatalogOptions || []);
  const [contextMode, setContextMode] = useState<RevenueStatisticsContext['mode']>(context?.mode);
  const [arrearsRows, setArrearsRows] = useState<StudentAlertRow[]>(initialSnapshot?.arrearsRows || []);
  const [closedBalanceRows, setClosedBalanceRows] = useState<StudentAlertRow[]>(initialSnapshot?.closedBalanceRows || []);
  const dbService = (window as any).dbService;

  const loadStats = async (filters?: RevenueFilterState) => {
    if (!dbService) {
      console.warn('dbService not available yet');
      return;
    }

    setLoading(true);
    try {
      const activeFilters = filters || {
        dateRange: appliedDateRange,
        studentId: appliedStudentId,
        teacherId: appliedTeacherId,
        courseTypes: appliedCourseTypes,
        institutionId: appliedInstitutionId,
        year: appliedYear,
        semester: appliedSemester,
        courseId: appliedCourseId,
        courseName: appliedCourseName,
      };
      const courses: Course[] = dbService.getAllCourses?.() || [];
      const students: Student[] = dbService.getAllStudents?.() || [];
      const teachers: Teacher[] = dbService.getAllTeachers?.() || [];
      const institutions = dbService.getAllInstitutions?.() || [];
      const payments: Payment[] = dbService.getAllPayments?.() || [];
      const consumptions: Consumption[] = dbService.getAllConsumptions?.() || [];
      const schedules = readSchedulesFromPrimaryStore(dbService, localStorage) as ScheduleItem[];
      const courseMap = new Map(courses.map(course => [course.id, course]));
      const nextCourseCatalogOptions = buildCourseCatalogOptionSources(courses);
      const financialAlerts = buildStudentFinancialAlerts(schedules, courses, students, teachers, payments);

      setAllStudents(students);
      setAllTeachers(teachers);
      setAllInstitutions(institutions);
      setCourseCatalogOptions(nextCourseCatalogOptions);
      setArrearsRows(financialAlerts.arrears);
      setClosedBalanceRows(financialAlerts.closedBalances);

      const facetSchedules = filterRevenueSchedules(schedules, courses, {}, { excludedStatuses: [ScheduleStatus.LEAVE, ScheduleStatus.CANCELLED] });
      const nextFacetRows = buildFinancialDetails(facetSchedules, courses, students, teachers).studentDetails;
      setFacetRows(nextFacetRows);
      const dateScopedSchedules = filterRevenueSchedules(facetSchedules, courses, {
        dateRange: activeFilters.dateRange,
      });

      const validSchedules = filterRevenueSchedules(dateScopedSchedules, courses, activeFilters).filter(schedule => {
        const course = courseMap.get(schedule.course_id);
        const courseType = course?.type || schedule.course_type || CourseType.ONE_ON_ONE;
        const courseName = course?.display_name || schedule.course_name || course?.name || '未知课程';
        if (activeFilters.courseTypes.length > 0 && !activeFilters.courseTypes.includes(courseType)) return false;
        if (activeFilters.year && Number(course?.year) !== Number(activeFilters.year)) return false;
        if (activeFilters.semester && course?.semester !== activeFilters.semester) return false;
        if (activeFilters.courseId && schedule.course_id !== activeFilters.courseId) return false;
        if (activeFilters.courseName && courseName !== activeFilters.courseName) return false;
        return true;
      });

      const details = buildFinancialDetails(validSchedules, courses, students, teachers);
      const allStudentDetails = details.studentDetails;
      const allTeacherDetails = details.teacherDetails;

      const displayedStudentDetails: StudentCourseFeeDetail[] = filterStudentDetailsForRevenue(allStudentDetails, students, {
        studentId: activeFilters.studentId,
        teacherId: activeFilters.teacherId,
        institutionId: activeFilters.institutionId,
        year: activeFilters.year,
        semester: activeFilters.semester,
        courseId: activeFilters.courseId,
        courseName: activeFilters.courseName,
      });
      const shouldRebuildTeacherDetails = Boolean(activeFilters.studentId || activeFilters.institutionId);
      const displayedTeacherDetails: TeacherFeeDetail[] = shouldRebuildTeacherDetails
        ? buildTeacherDetailsFromStudentDetails(displayedStudentDetails)
        : allTeacherDetails.filter(row => {
          if (activeFilters.teacherId && row.teacherId !== activeFilters.teacherId) return false;
          return true;
        });

      const totalTuition = roundMoney(displayedStudentDetails.reduce((sum, row) => sum + row.tuitionTotal, 0));
      const byCourseType = new Map<CourseType, number>();
      const bySourceType = new Map<CourseSourceType, number>();
      const byMonth = new Map<string, number>();
      const byInstitution = new Map<string, number>();

      displayedStudentDetails.forEach(row => {
        byCourseType.set(row.courseType, roundMoney((byCourseType.get(row.courseType) || 0) + row.tuitionTotal));
        if (row.sourceType) {
          bySourceType.set(row.sourceType, roundMoney((bySourceType.get(row.sourceType) || 0) + row.tuitionTotal));
        }
        if (row.institutionId) {
          byInstitution.set(row.institutionId, roundMoney((byInstitution.get(row.institutionId) || 0) + row.tuitionTotal));
        }
        const month = row.date.substring(0, 7);
        byMonth.set(month, roundMoney((byMonth.get(month) || 0) + row.tuitionTotal));
      });

      const result: RevenueStats = {
        total: totalTuition,
        totalSchedules: displayedTeacherDetails.length,
        byCourseType: Array.from(byCourseType.entries()).map(([type, amount]) => ({
          type,
          typeName: courseTypeNames[type] || '未知',
          amount,
          percentage: totalTuition > 0 ? roundMoney((amount / totalTuition) * 100) : 0,
        })),
        bySourceType: Array.from(bySourceType.entries()).map(([sourceType, amount]) => ({
          sourceType,
          sourceName: sourceTypeNames[sourceType] || '未知',
          amount,
          percentage: totalTuition > 0 ? roundMoney((amount / totalTuition) * 100) : 0,
        })),
        byInstitution: Array.from(byInstitution.entries()).map(([institutionId, amount]) => {
          const institution = institutions.find((item: any) => item.id === institutionId);
          return {
            institutionId,
            institutionName: institution?.name || '未知机构',
            amount,
            percentage: totalTuition > 0 ? roundMoney((amount / totalTuition) * 100) : 0,
          };
        }),
        byMonth: Array.from(byMonth.entries())
          .map(([month, amount]) => ({ month, amount }))
          .sort((a, b) => a.month.localeCompare(b.month)),
      };
      setStats(result);

      const teacherMap = new Map<string, TeacherIncomeSummary>();
      displayedTeacherDetails.forEach(row => {
        const current = teacherMap.get(row.teacherId) || {
          teacherId: row.teacherId,
          teacherName: row.teacherName,
          total: 0,
          courseCount: 0,
          studentCount: 0,
          durationMinutes: 0,
          durationCounts: {} as Record<number, number>,
        };
        current.total = roundMoney(current.total + row.teacherFeeTotal);
        current.courseCount += 1;
        current.studentCount += row.studentCount;
        addDurationStats(current, row);
        teacherMap.set(row.teacherId, current);
      });
      setTeacherIncomeStats(Array.from(teacherMap.values()).sort((a, b) => b.total - a.total));

      const studentMap = new Map<string, StudentTuitionSummary & { byCourseTypeMap: Map<CourseType, number> }>();
      displayedStudentDetails.forEach(row => {
        const current = studentMap.get(row.studentId) || {
          studentId: row.studentId,
          studentName: row.studentName,
          total: 0,
          courseCount: 0,
          durationMinutes: 0,
          durationCounts: {} as Record<number, number>,
          teacherFeeTotal: 0,
          byCourseTypeMap: new Map<CourseType, number>(),
        };
        current.total = roundMoney(current.total + row.tuitionTotal);
        current.courseCount += 1;
        addDurationStats(current, row);
        current.teacherFeeTotal = roundMoney(current.teacherFeeTotal + row.teacherFeeTotal);
        current.byCourseTypeMap.set(row.courseType, roundMoney((current.byCourseTypeMap.get(row.courseType) || 0) + row.tuitionTotal));
        studentMap.set(row.studentId, current);
      });

      const studentResult = Array.from(studentMap.values()).map(item => ({
        studentId: item.studentId,
        studentName: item.studentName,
        total: item.total,
        courseCount: item.courseCount,
        durationMinutes: item.durationMinutes,
        durationCounts: item.durationCounts,
        hourlyMinutes: item.hourlyMinutes,
        sessionDurationCounts: item.sessionDurationCounts,
        teacherFeeTotal: item.teacherFeeTotal,
        byCourseType: Array.from(item.byCourseTypeMap.entries()).map(([type, amount]) => ({
          type,
          typeName: courseTypeNames[type] || '未知',
          amount,
          percentage: item.total > 0 ? roundMoney((amount / item.total) * 100) : 0,
        })),
      })).sort((a, b) => b.total - a.total);
      setStudentStats(studentResult);
      setStudentDetails(displayedStudentDetails);
      setTeacherDetails(displayedTeacherDetails);
      const nextSourceStats = buildSourceStats(displayedStudentDetails, students, institutions);
      setSourceStats(nextSourceStats);

      const validPayments = payments.filter(payment => isDateWithinRevenueRange(payment.payment_date, activeFilters.dateRange));
      const validConsumptions = consumptions.filter(item => isDateWithinRevenueRange(item.consumption_date, activeFilters.dateRange));
      console.info('费用统计辅助数据', {
        totalPayment: roundMoney(validPayments.reduce((sum, payment) => sum + payment.amount, 0)),
        totalConsumptionHours: roundMoney(validConsumptions.reduce((sum, item) => sum + item.hours, 0)),
        totalConsumptionAmount: roundMoney(validConsumptions.reduce((sum, item) => sum + item.amount, 0)),
      });

      const nextLastRefresh = new Date().toLocaleTimeString();
      setLastRefresh(nextLastRefresh);
      saveRevenueStatisticsSnapshot({
        filters: activeFilters,
        stats: result,
        studentStats: studentResult,
        teacherIncomeStats: Array.from(teacherMap.values()).sort((a, b) => b.total - a.total),
        studentDetails: displayedStudentDetails,
        teacherDetails: displayedTeacherDetails,
        facetRows: nextFacetRows,
        sourceStats: nextSourceStats,
        lastRefresh: nextLastRefresh,
        allStudents: students,
        allTeachers: teachers,
        allInstitutions: institutions,
        courseCatalogOptions: nextCourseCatalogOptions,
        arrearsRows: financialAlerts.arrears,
        closedBalanceRows: financialAlerts.closedBalances,
      });
      message.success('统计数据已刷新');
    } catch (error) {
      console.error('统计加载失败', error);
      message.error('统计加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!initialSnapshot) {
      loadStats(initialFilters);
    }
  }, []);

  useEffect(() => {
    setContextMode(context?.mode);
  }, [context?.mode]);

  useEffect(() => {
    const refresh = () => { void loadStats(); };
    window.addEventListener('authority-projection-refreshed', refresh);
    return () => window.removeEventListener('authority-projection-refreshed', refresh);
  });

  const applyFilters = () => {
    if (draftDateRange[0] && draftDateRange[1] && draftDateRange[0].isAfter(draftDateRange[1], 'day')) {
      message.warning('统计范围的起始日期不能晚于结束日期');
      return;
    }

    const nextFilters: RevenueFilterState = {
      dateRange: draftDateRange,
      studentId: draftStudentId,
      teacherId: draftTeacherId,
      courseTypes: draftCourseTypes,
      institutionId: draftInstitutionId,
      year: draftYear,
      semester: draftSemester,
      courseId: draftCourseId,
      courseName: draftCourseName,
    };

    setDetailPerson(undefined);
    if (nextFilters.teacherId) setFeeParty('teacher');
    else if (nextFilters.studentId || nextFilters.institutionId) setFeeParty('student');
    setAppliedDateRange(nextFilters.dateRange);
    setAppliedStudentId(nextFilters.studentId);
    setAppliedTeacherId(nextFilters.teacherId);
    setAppliedCourseTypes(nextFilters.courseTypes);
    setAppliedInstitutionId(nextFilters.institutionId);
    setAppliedYear(nextFilters.year);
    setAppliedSemester(nextFilters.semester);
    setAppliedCourseId(nextFilters.courseId);
    setAppliedCourseName(nextFilters.courseName);
    loadStats(nextFilters);
  };

  const draftFiltersForOptions = useMemo(() => ({
    dateRange: draftDateRange,
    studentId: draftStudentId,
    teacherId: draftTeacherId,
    courseTypes: draftCourseTypes,
    institutionId: draftInstitutionId,
    year: draftYear,
    semester: draftSemester,
    courseId: draftCourseId,
    courseName: draftCourseName,
  }), [draftDateRange, draftStudentId, draftTeacherId, draftCourseTypes, draftInstitutionId, draftYear, draftSemester, draftCourseId, draftCourseName]);

  const filterOptions = useMemo(() => buildRevenueFacetOptions(
    facetRows,
    allStudents,
    allTeachers,
    allInstitutions,
    draftFiltersForOptions,
    courseCatalogOptions
  ), [facetRows, allStudents, allTeachers, allInstitutions, draftFiltersForOptions, courseCatalogOptions]);

  const totalTeacherFee = roundMoney(teacherIncomeStats.reduce((sum, row) => sum + row.total, 0));
  const netIncome = roundMoney((stats?.total || 0) - totalTeacherFee);
  const scheduleDurations = { durationMinutes: 0, durationCounts: {} as Record<number, number> };
  teacherDetails.forEach(row => addDurationStats(scheduleDurations, row));

  const courseTypeChartData = stats?.byCourseType ? {
    labels: stats.byCourseType.map(item => item.typeName),
    datasets: [{
      label: '学费收入',
      data: stats.byCourseType.map(item => item.amount),
      backgroundColor: ['#1677ff', '#52c41a', '#faad14', '#f5222d'],
    }],
  } : null;

  const sourceChartData = sourceStats.length > 0 ? {
    labels: sourceStats.map(item => item.sourceName),
    datasets: [{
      data: sourceStats.map(item => item.teacherFeeAmount),
      backgroundColor: ['#1677ff', '#52c41a', '#faad14', '#f5222d', '#722ed1'],
    }],
  } : null;

  const monthTrendChartData = stats?.byMonth ? {
    labels: stats.byMonth.map(item => item.month),
    datasets: [{
      label: '月学费收入',
      data: stats.byMonth.map(item => item.amount),
      borderColor: '#1677ff',
      backgroundColor: 'rgba(22, 119, 255, 0.16)',
      fill: true,
    }],
  } : null;

  const openPersonDetails = (party: FeeParty, id: string, name: string) => {
    setFeeParty(party);
    setDetailDisplayMode('separate');
    setDetailPerson({ id, name });
  };

  const teacherColumns = [
    { title: '老师', dataIndex: 'teacherName', key: 'teacherName',
      render: (name: string, row: TeacherIncomeSummary) => (
        <button className="fee-name" onClick={() => openPersonDetails('teacher', row.teacherId, name)}>{name}</button>
      ),
    },
    { title: '节数', dataIndex: 'courseCount', key: 'courseCount', render: (value: number) => `${value} 节` },
    { title: '学生人次', dataIndex: 'studentCount', key: 'studentCount' },
    { title: '总时长', dataIndex: 'durationMinutes', key: 'durationMinutes', render: (_value: number, row: TeacherIncomeSummary | StudentTuitionSummary) => formatDurationSummary(row) },
    { title: '总课时费', dataIndex: 'total', align: 'right' as const, key: 'total', render: (value: number) => moneyText(value, 'orange') },
  ];

  const studentColumns = [
    { title: '学生', dataIndex: 'studentName', key: 'studentName',
      render: (name: string, row: StudentTuitionSummary) => (
        <button className="fee-name" onClick={() => openPersonDetails('student', row.studentId, name)}>{name}</button>
      ),
    },
    { title: '次数', dataIndex: 'courseCount', key: 'courseCount', render: (value: number) => `${value} 次` },
    { title: '总时长', dataIndex: 'durationMinutes', key: 'durationMinutes', render: (_value: number, row: TeacherIncomeSummary | StudentTuitionSummary) => formatDurationSummary(row) },
    { title: '总学费', dataIndex: 'total', align: 'right' as const, key: 'total', render: (value: number) => moneyText(value) },
    { title: '对应课时费', dataIndex: 'teacherFeeTotal', align: 'right' as const, key: 'teacherFeeTotal', render: (value: number) => moneyText(value, 'orange') },
    {
      title: '按班型',
      key: 'byCourseType',
      render: (_: unknown, record: StudentTuitionSummary) => (
        <Space size="small" wrap>
          {record.byCourseType?.map(item => (
            <Tag key={item.type} color="blue">{item.typeName}: ¥{item.amount.toFixed(2)}</Tag>
          ))}
        </Space>
      ),
    },
  ];

  const allStudentDetailColumns = [
    { title: '日期', dataIndex: 'date', key: 'date', width: 110, fixed: 'left' as const },
    { title: '时段', dataIndex: 'timeRange', key: 'timeRange', width: 110 },
    { title: '学生', dataIndex: 'studentName', key: 'studentName', width: 120 },
    { title: '课程', dataIndex: 'courseName', key: 'courseName', width: 180 },
    { title: '班型', dataIndex: 'courseTypeName', key: 'courseTypeName', width: 100 },
    { title: '老师', dataIndex: 'teacherName', key: 'teacherName', width: 120 },
    { title: '时长', dataIndex: 'durationMinutes', key: 'durationMinutes', width: 90, render: (_value: number, row: TeacherFeeDetail | StudentCourseFeeDetail) => formatDetailDuration(row) },
    { title: '单位', dataIndex: 'billingUnitName', key: 'billingUnitName', width: 70 },
    {
      title: '学费单价',
      dataIndex: 'tuitionUnitPrice',
      align: 'right' as const,
      key: 'tuitionUnitPrice',
      width: 110,
      render: (value: number, record: StudentCourseFeeDetail) => `¥${roundMoney(value).toFixed(2)}${unitSuffix(record.billingUnit)}`,
    },
    { title: '总学费', dataIndex: 'tuitionTotal', align: 'right' as const, key: 'tuitionTotal', width: 110, render: (value: number) => moneyText(value) },
    {
      title: '课时费单价',
      dataIndex: 'teacherFeeUnitPrice',
      align: 'right' as const,
      key: 'teacherFeeUnitPrice',
      width: 120,
      render: (value: number, record: StudentCourseFeeDetail) => `¥${roundMoney(value).toFixed(2)}${unitSuffix(record.billingUnit)}`,
    },
    { title: '计费口径', dataIndex: 'teacherFeeModeName', key: 'teacherFeeModeName', width: 90 },
    { title: '总课时费', dataIndex: 'teacherFeeTotal', align: 'right' as const, key: 'teacherFeeTotal', width: 110, render: (value: number) => moneyText(value, 'orange') },
    {
      title: '价格来源',
      dataIndex: 'pricingSource',
      key: 'pricingSource',
      width: 100,
      render: (value: StudentCourseFeeDetail['pricingSource']) => {
        const labels = { schedule: '排课时的价格', course: '课程定价', institution: '机构总价', fallback: '估算' };
        const colors = { schedule: 'green', course: 'blue', institution: 'purple', fallback: 'volcano' };
        return <Tag color={colors[value]}>{labels[value]}</Tag>;
      },
    },
  ];

  const allTeacherDetailColumns = [
    { title: '日期', dataIndex: 'date', key: 'date', width: 110, fixed: 'left' as const },
    { title: '时段', dataIndex: 'timeRange', key: 'timeRange', width: 110 },
    { title: '老师', dataIndex: 'teacherName', key: 'teacherName', width: 120 },
    { title: '课程', dataIndex: 'courseName', key: 'courseName', width: 180 },
    { title: '班型', dataIndex: 'courseTypeName', key: 'courseTypeName', width: 100 },
    { title: '学生', dataIndex: 'studentNames', key: 'studentNames', width: 220 },
    { title: '学生人数', dataIndex: 'studentCount', key: 'studentCount', width: 90 },
    { title: '时长', dataIndex: 'durationMinutes', key: 'durationMinutes', width: 90, render: (_value: number, row: TeacherFeeDetail | StudentCourseFeeDetail) => formatDetailDuration(row) },
    { title: '单位', dataIndex: 'billingUnitName', key: 'billingUnitName', width: 70 },
    {
      title: '课时费单价',
      dataIndex: 'feeUnitPrice',
      align: 'right' as const,
      key: 'feeUnitPrice',
      width: 120,
      render: (value: number, record: TeacherFeeDetail) => `¥${roundMoney(value).toFixed(2)}${unitSuffix(record.billingUnit)}`,
    },
    { title: '计费口径', dataIndex: 'teacherFeeModeName', key: 'teacherFeeModeName', width: 90 },
    { title: '总课时费', dataIndex: 'teacherFeeTotal', align: 'right' as const, key: 'teacherFeeTotal', width: 120, render: (value: number) => moneyText(value, 'orange') },
  ];

  const getColumnKey = (column: any) => String(column.key || column.dataIndex);
  const teacherDetailColumns = allTeacherDetailColumns.filter(column => visibleTeacherDetailColumns.includes(getColumnKey(column)));
  const studentDetailColumns = allStudentDetailColumns.filter(column => visibleStudentDetailColumns.includes(getColumnKey(column)));

  const renderColumnSettings = (
    columns: any[],
    value: string[],
    onChange: (keys: string[]) => void
  ) => (
    <Popover
      trigger="click"
      placement="bottomRight"
      content={(
        <Checkbox.Group
          value={value}
          onChange={(keys) => onChange((keys as string[]).length > 0 ? keys as string[] : [getColumnKey(columns[0])])}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(110px, 1fr))', gap: 8, maxWidth: 320 }}
        >
          {columns.map(column => (
            <Checkbox key={getColumnKey(column)} value={getColumnKey(column)}>
              {String(column.title)}
            </Checkbox>
          ))}
        </Checkbox.Group>
      )}
    >
      <Button size="small" icon={<SettingOutlined />}>列设置</Button>
    </Popover>
  );

  const tableScrollX = (columns: any[]) => Math.max(900, columns.reduce((sum, column) => sum + Number(column.width || 120), 0));

  const contextAlertColumns = [
    { title: '学生', dataIndex: 'studentName', key: 'studentName', width: 120 },
    { title: '金额', dataIndex: 'amount', align: 'right' as const, key: 'amount', width: 120, render: (value: number) => moneyText(value, contextMode === 'closed-balance' ? 'red' : 'orange') },
    { title: '关联课程', dataIndex: 'courseNames', key: 'courseNames', render: (names: string[]) => (names || []).join('、') || '-' },
    { title: '最近上课日期', dataIndex: 'lastDate', key: 'lastDate', width: 130, render: (value: string) => value || '-' },
  ];

  const contextRows = contextMode === 'arrears'
    ? arrearsRows
    : contextMode === 'closed-balance'
      ? closedBalanceRows
      : [];

  const contextResultNode = contextMode ? (
    <Card
      size="small"
      title={contextMode === 'arrears' ? '学生费用欠缴结果' : '结课学生学费剩余明细'}
      extra={
        <Button size="small" onClick={() => setContextMode(undefined)}>
          返回常规统计
        </Button>
      }
      style={{ border: '1px solid #d8dee9', borderRadius: 8 }}
    >
      {contextRows.length > 0 ? (
        <Table
          columns={contextAlertColumns}
          dataSource={contextRows}
          rowKey="studentId"
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          size="small"
        />
      ) : (
        <Empty description={contextMode === 'arrears' ? '暂无欠缴学生' : '暂无结课余额异常'} />
      )}
    </Card>
  ) : null;

  const now = dayjs();
  const filtersNode = (
    <>
      <div className="revenue-filter-grid">
        <div className="fee-field">
          <span>年份</span>
          <Select
            aria-label="年份"
            placeholder="全部"
            allowClear
            className="fee-field-short"
            value={draftYear}
            onChange={(value) => setDraftYear(value as number | undefined)}
            options={filterOptions.years}
          />
        </div>
        <div className="fee-field">
          <span>学期</span>
          <Select
            aria-label="学期"
            placeholder="全部"
            allowClear
            showSearch
            className="fee-field-short"
            value={draftSemester}
            onChange={(value) => setDraftSemester(value as string | undefined)}
            filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
            options={filterOptions.semesters}
          />
        </div>
        <div className="fee-field">
          <span>老师</span>
          <Select
            aria-label="老师"
            placeholder="全部"
            allowClear
            showSearch
            className="fee-field-short"
            value={draftTeacherId}
            onChange={setDraftTeacherId}
            filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
            options={filterOptions.teachers}
          />
        </div>
        <div className="fee-field">
          <span>学生</span>
          <Select
            aria-label="学生"
            placeholder="全部"
            allowClear
            showSearch
            className="fee-field-short"
            value={draftStudentId}
            onChange={setDraftStudentId}
            filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
            options={filterOptions.students}
          />
        </div>
        <div className="fee-field">
          <span>机构</span>
          <Select
            aria-label="机构"
            placeholder="全部"
            allowClear
            showSearch
            className="fee-field-wide"
            value={draftInstitutionId}
            onChange={setDraftInstitutionId}
            filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
            options={filterOptions.institutions}
          />
        </div>
        <div className="fee-field">
          <span>课程名</span>
          <Select
            aria-label="课程名"
            placeholder="全部"
            allowClear
            showSearch
            className="fee-field-wide"
            filterOption={(input, option) => String(option?.label ?? '').toLowerCase().includes(input.toLowerCase())}
            options={filterOptions.courseNames}
            value={draftCourseId || draftCourseName}
            onChange={(value) => {
              setDraftCourseId(value as string | undefined);
              setDraftCourseName(undefined);
            }}
          />
        </div>
      </div>
      <div className="fee-filter-bottom">
        <div className="fee-types" role="group" aria-label="班型">
          <span>班型</span>
          <Checkbox checked={!draftCourseTypes.length} onChange={() => setDraftCourseTypes([])}>全部</Checkbox>
          {courseTypes.map(type => (
            <Checkbox key={type} checked={draftCourseTypes.includes(type)} onChange={event => {
              const selected = event.target.checked
                ? [...draftCourseTypes, type]
                : draftCourseTypes.filter(value => value !== type);
              setDraftCourseTypes(selected.length === courseTypes.length ? [] : selected);
            }}>{courseTypeNames[type]}</Checkbox>
          ))}
        </div>
        <div className="fee-dates" role="group" aria-label="日期">
          <span>日期</span>
          <DatePicker aria-label="开始日期" placeholder="开始日期" value={draftDateRange[0]}
            onChange={date => setDraftDateRange(current => applyRevenueDateChange(current, 'start', date) as RevenueDateRange)} />
          <span>至</span>
          <DatePicker aria-label="结束日期" placeholder="结束日期" value={draftDateRange[1]}
            onChange={date => setDraftDateRange(current => applyRevenueDateChange(current, 'end', date) as RevenueDateRange)} />
          <div className="fee-presets">
            {datePresets.map(({ label, unit, offset }) => {
              const base = now.subtract(offset, unit);
              const start = base.startOf(unit), end = base.endOf(unit);
              const active = !!draftDateRange[0]?.isSame(start, 'day') && !!draftDateRange[1]?.isSame(end, 'day');
              return <button key={label} aria-pressed={active} onClick={() => setDraftDateRange([start, end])}>{label}</button>;
            })}
            <button aria-pressed={draftDateRange.every(date => !date)} onClick={() => setDraftDateRange(clearRevenueDateRange() as RevenueDateRange)}>全部日期</button>
          </div>
          <Button type="primary" autoInsertSpace={false} loading={loading} onClick={applyFilters}>筛选</Button>
        </div>
      </div>
    </>
  );

  const metricsNode = (
    <>

      {stats && (
        <div className="fee-metrics">
          <Statistic title="净收入估算" value={netIncome} precision={2} prefix="¥" />
          <Statistic title="应收学费" value={stats.total} precision={2} prefix="¥" />
          <Statistic title="老师课时费" value={totalTeacherFee} precision={2} prefix="¥" />
          <Statistic title="排课数" value={stats.totalSchedules || 0} suffix="节" />
          <Statistic title="总时长" value={formatDurationSummary(scheduleDurations)} />
        </div>
      )}

      {(!stats || stats.totalSchedules === 0) && !loading && (
        <Card style={{ marginBottom: 16, textAlign: 'center' }}>
          <Empty description="当前筛选范围内没有可统计的排课数据" />
        </Card>
      )}

    </>
  );

  const isTeacher = feeParty === 'teacher';

  const renderTeacherGroups = () => {
    const teacherGroups = teacherIncomeStats.map(summary => ({
      summary,
      details: teacherDetails.filter(detail => detail.teacherId === summary.teacherId),
    }));
    return teacherGroups.length > 0 ? (
      <Row gutter={[16, 16]}>
        {teacherGroups.map(({ summary, details }, index) => (
          <Col span={24} key={summary.teacherId}>
            <div className="fee-group">
              <div className="fee-group-heading">
                <Space wrap>
                  <Text strong>{index + 1}. {summary.teacherName}</Text>
                  <Tag>{summary.courseCount} 节</Tag>
                  <Tag>{formatDurationSummary(summary)}</Tag>
                  <Tag>{summary.studentCount} 人次</Tag>
                  <Tag color="orange">¥{summary.total.toFixed(2)}</Tag>
                </Space>
              </div>
              <Table
                columns={teacherDetailColumns}
                dataSource={details}
                rowKey="key"
                pagination={false}
                size="small"
                scroll={{ x: tableScrollX(teacherDetailColumns) }}
              />
            </div>
          </Col>
        ))}
      </Row>
    ) : (
      <Empty description="暂无老师课时费数据" />
    );
  };

  const renderStudentGroups = () => {
    const studentGroups = studentStats.map(summary => ({
      summary,
      details: studentDetails.filter(detail => detail.studentId === summary.studentId),
    }));
    return studentGroups.length > 0 ? (
      <Row gutter={[16, 16]}>
        {studentGroups.map(({ summary, details }, index) => (
          <Col span={24} key={summary.studentId}>
            <div className="fee-group">
              <div className="fee-group-heading">
                <Space wrap>
                  <Text strong>{index + 1}. {summary.studentName}</Text>
                  <Tag>{summary.courseCount} 次</Tag>
                  <Tag>{formatDurationSummary(summary)}</Tag>
                  {showGroupedStudentAmounts ? (
                    <>
                      <Tag color="green" style={{ cursor: 'pointer' }} onClick={() => setShowGroupedStudentAmounts(false)}>学费 ¥{summary.total.toFixed(2)}</Tag>
                      <Tag color="orange" style={{ cursor: 'pointer' }} onClick={() => setShowGroupedStudentAmounts(false)}>课时费 ¥{summary.teacherFeeTotal.toFixed(2)}</Tag>
                    </>
                  ) : (
                    <Tag style={{ cursor: 'pointer' }} onClick={() => setShowGroupedStudentAmounts(true)}>显示金额</Tag>
                  )}
                </Space>
              </div>
              <Table
                columns={studentDetailColumns}
                dataSource={details}
                rowKey="key"
                pagination={false}
                size="small"
                scroll={{ x: tableScrollX(studentDetailColumns) }}
              />
            </div>
          </Col>
        ))}
      </Row>
    ) : (
      <Empty description="暂无学生学费数据" />
    );
  };

  const feeDetails = (
    <>
      <div className="fee-summaries">
        <section aria-label="课时费汇总">
          <h3>课时费汇总</h3>
          <Table columns={teacherColumns} dataSource={teacherIncomeStats} rowKey="teacherId"
            pagination={{ pageSize: 10, hideOnSinglePage: true }} size="small" />
        </section>
        <section aria-label="学费汇总">
          <h3>学费汇总</h3>
          <Table columns={studentColumns} dataSource={studentStats} rowKey="studentId"
            pagination={{ pageSize: 10, hideOnSinglePage: true }} size="small" />
        </section>
      </div>
      <div className="fee-view-bar">
        <div className="fee-party" role="group" aria-label="费用类别">
          {(['teacher', 'student'] as const).map(party => (
            <button key={party} aria-pressed={feeParty === party} onClick={() => {
              setFeeParty(party);
              setDetailPerson(undefined);
            }}>{party === 'teacher' ? '课时费' : '学费'}</button>
          ))}
        </div>
        {detailPerson && <button className="fee-selection" aria-label="清除姓名筛选"
          onClick={() => setDetailPerson(undefined)}>{detailPerson.name} ×</button>}
        <Segmented<'separate' | 'grouped'> aria-label="明细显示方式" value={detailDisplayMode} onChange={value => {
          setDetailDisplayMode(value);
          setDetailPerson(undefined);
        }} options={[
          { label: '逐课明细', value: 'separate' },
          { label: isTeacher ? '按老师分组' : '按学生分组', value: 'grouped' },
        ]} />
        {isTeacher
          ? renderColumnSettings(allTeacherDetailColumns, visibleTeacherDetailColumns, setVisibleTeacherDetailColumns)
          : renderColumnSettings(allStudentDetailColumns, visibleStudentDetailColumns, setVisibleStudentDetailColumns)}
      </div>
      <div className="fee-body" key={feeParty + (detailPerson?.id || '')}>
        {detailDisplayMode === 'grouped' ? (isTeacher ? renderTeacherGroups() : renderStudentGroups()) : isTeacher ? (
          <Table columns={teacherDetailColumns} dataSource={detailPerson ? teacherDetails.filter(row => row.teacherId === detailPerson.id) : teacherDetails}
            rowKey="key" pagination={{ pageSize: 20 }} size="small" scroll={{ x: tableScrollX(teacherDetailColumns) }} />
        ) : (
          <Table columns={studentDetailColumns} dataSource={detailPerson ? studentDetails.filter(row => row.studentId === detailPerson.id) : studentDetails}
            rowKey="key" pagination={{ pageSize: 20 }} size="small" scroll={{ x: tableScrollX(studentDetailColumns) }} />
        )}
      </div>
    </>
  );

  const analysisNode = (
    stats ? (
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={8}>
          <Card size="small" title="各班型学费">
            <div style={{ height: 180 }}>
              {courseTypeChartData ? (
                <Bar data={courseTypeChartData} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }} />
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无班型数据" />
              )}
            </div>
          </Card>
        </Col>
        <Col xs={24} lg={8}>
          <Card size="small" title="课时费来源占比">
            <div style={{ height: 180 }}>
              {sourceChartData ? (
                <Pie data={sourceChartData} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }} />
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无来源数据" />
              )}
            </div>
          </Card>
        </Col>
        <Col xs={24} lg={8}>
          <Card size="small" title="每月学费">
            <div style={{ height: 180 }}>
              {monthTrendChartData ? (
                <Line data={monthTrendChartData} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }} />
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无月度数据" />
              )}
            </div>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card title="班型汇总" size="small">
              <Table
                columns={[
                  { title: '班型', dataIndex: 'typeName', key: 'typeName' },
                  { title: '学费收入', dataIndex: 'amount', align: 'right' as const, key: 'amount', render: (amount: number) => `¥${amount.toFixed(2)}` },
                  { title: '占比', dataIndex: 'percentage', key: 'percentage', render: (pct: number) => `${pct}%` },
                ]}
                dataSource={stats.byCourseType}
                rowKey="typeName"
                pagination={false}
                size="small"
              />
            </Card>
        </Col>
        <Col xs={24} lg={12}>
            <Card title="来源汇总" size="small">
              <Table
                columns={[
                  { title: '来源', dataIndex: 'sourceName', key: 'sourceName' },
                  { title: '明细数', dataIndex: 'courseCount', key: 'courseCount', width: 80 },
                  { title: '学费', dataIndex: 'tuitionAmount', key: 'tuitionAmount', width: 110, render: (amount: number) => `¥${amount.toFixed(2)}` },
                  { title: '课时费', dataIndex: 'teacherFeeAmount', key: 'teacherFeeAmount', width: 110, render: (amount: number) => `¥${amount.toFixed(2)}` },
                  { title: '时长', dataIndex: 'durationMinutes', key: 'durationMinutes', width: 90, render: (_value: number, row: any) => formatDurationSummary(row) },
                ]}
                dataSource={sourceStats}
                rowKey="sourceName"
                pagination={false}
                size="small"
              />
            </Card>
          </Col>
        </Row>
    ) : (
      <Empty description="暂无费用构成数据" />
    )
  );

  const detailsNode = (
    <Collapse
      defaultActiveKey={['financial-tables', 'analysis']}
      items={[
        {
          key: 'financial-tables',
          label: '费用明细',
          className: 'fee-detail-panel',
          children: feeDetails,
        },
        {
          key: 'analysis',
          label: '构成与趋势',
          className: 'fee-analysis',
          children: analysisNode,
        },
      ]}
    />
  );

  return (
    <StatsPageLayout
      appliedSummary={[
        appliedDateRange.map(date => date?.format('YYYY-MM-DD') || '不限').join(' 至 '),
        appliedYear, appliedSemester, allTeachers.find(t => t.id === appliedTeacherId)?.name,
        allStudents.find(t => t.id === appliedStudentId)?.name, allInstitutions.find(t => t.id === appliedInstitutionId)?.name,
        appliedCourseName || (appliedCourseId && courseCatalogOptions.find(c => c.id === appliedCourseId)?.name), ...appliedCourseTypes.map(type => courseTypeNames[type]),
      ].filter(Boolean).join(' · ')}
      filters={filtersNode}
      metrics={metricsNode}
      lastRefresh={lastRefresh}
      summary={contextResultNode}
      details={detailsNode}
    />
  );
};

export default RevenueStatistics;
