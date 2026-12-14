import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Card, Empty, Space, Typography } from 'antd';
import {
  CalendarOutlined,
  DollarOutlined,
  FileSearchOutlined,
  ImportOutlined,
  RightOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { Course, Payment, Question, Room, Student, Teacher } from '../types';
import type { NavigationInput } from '../navigation/navigationContext';
import {
  StudentAlertRow,
  TodayCourseRow,
  buildQuestionIssues,
  buildStudentFinancialAlerts,
  getTodayCourseRows,
  groupTodayRowsByFirstTeacher,
} from '../utils/todayWorkbenchData';
import { readSchedulesFromPrimaryStore } from '../utils/scheduleStorage.mjs';

interface TodayWorkbenchProps {
  onNavigate: (target: NavigationInput) => void;
}

interface WorkbenchData {
  todayRows: TodayCourseRow[];
  arrears: StudentAlertRow[];
  closedBalances: StudentAlertRow[];
  issueCount: number;
}

const EMPTY_DATA: WorkbenchData = {
  todayRows: [],
  arrears: [],
  closedBalances: [],
  issueCount: 0,
};

const formatMoney = (value: number) => `¥${Number(value || 0).toFixed(2)}`;

const AlertCard: React.FC<{
  title: string;
  countLabel: string;
  tone: 'orange' | 'red' | 'blue';
  description: string;
  onClick: () => void;
}> = ({ title, countLabel, tone, description, onClick }) => (
  <button className={`today-workbench__alert-card today-workbench__alert-card--${tone}`} onClick={onClick}>
    <span className="today-workbench__alert-card-head">
      <strong>{title}</strong>
      <span>{countLabel}</span>
    </span>
    <span className="today-workbench__alert-card-description">{description}</span>
  </button>
);

const TodayWorkbench: React.FC<TodayWorkbenchProps> = ({ onNavigate }) => {
  const [data, setData] = useState<WorkbenchData>(EMPTY_DATA);

  const [readState, setReadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stopped = false;
    const loadData = async () => {
      const dbService = (window as any).dbService;
      if (!dbService) {
        if (!stopped) setReadState('error');
        return;
      }

      try {
        const schedules = readSchedulesFromPrimaryStore(dbService, localStorage);
        const courses: Course[] = dbService.getAllCourses?.() || [];
        const students: Student[] = dbService.getAllStudents?.() || [];
        const teachers: Teacher[] = dbService.getAllTeachers?.() || [];
        const payments: Payment[] = dbService.getAllPayments?.() || [];
        const questions: Question[] = dbService.getAllQuestions?.() || [];
        const rooms: Room[] = dbService.getAllRooms?.() || [];
        const todayRows = getTodayCourseRows(schedules, courses, teachers, undefined, rooms);
        const financialAlerts = buildStudentFinancialAlerts(schedules, courses, students, teachers, payments);
        const issues = buildQuestionIssues(questions);

        if (stopped) return;
        setReadState('ready');
        setData({
          todayRows,
          arrears: financialAlerts.arrears,
          closedBalances: financialAlerts.closedBalances,
          issueCount: issues.length,
        });
      } catch (error) {
        console.error('今日工作台数据加载失败', error);
        if (!stopped) setReadState('error');
      }
    };

    void loadData();
    const timer = window.setInterval(() => void loadData(), 30000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [attempt]);

  const todayGroup = useMemo(() => groupTodayRowsByFirstTeacher(data.todayRows), [data.todayRows]);
  const clock = dayjs().format('HH:mm');
  const next = todayGroup.rows.find(row => row.timeRange.slice(0,5) > clock);
  const current = todayGroup.rows.filter(row => row.timeRange.slice(0,5) <= clock && row.timeRange.slice(-5) > clock);
  const goCourseCalendar = () => {
    onNavigate({ page: 'course-calendar', context: { date: dayjs().format('YYYY-MM-DD'), highlightToday: true } });
  };

  const goSchedule = (row: TodayCourseRow) => {
    onNavigate({
      page: 'course-calendar',
      context: { date: row.date, scheduleId: row.scheduleId, highlightToday: true },
    });
  };

  const hasAlerts = Boolean(data.arrears.length || data.closedBalances.length || data.issueCount);

  return (
    <div className="today-workbench">
      {readState === 'error' ? (
        <Alert type="error" showIcon message="今日工作台数据读取失败" action={
          <Button size="small" onClick={() => setAttempt(value => value + 1)}>重试</Button>
        } />
      ) : (
        <div className={hasAlerts ? 'today-workbench__body-grid' : undefined}>
          <Card size="small" className="today-workbench__course-panel" loading={readState === 'loading'}
            title={<Space>今日课程{todayGroup.rows.length > 0 && <Typography.Text type="secondary">{todayGroup.teacherName} · {todayGroup.rows.length} 节</Typography.Text>}</Space>}
            extra={todayGroup.rows.length > 0 && !current.length && !next ? '今日课程已结束' : null}>
            {todayGroup.rows.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="今日暂无课程" />
            ) : (
              <div className="today-workbench__course-list">
                {todayGroup.rows.map(row => (
                  <button key={row.scheduleId} className="today-workbench__course-row" onClick={() => goSchedule(row)}>
                    <span>{row.timeRange}</span>
                    <strong>{row.courseName}</strong>
                    <span>{row.room}</span>
                    <span className="today-course-status">{current.includes(row) ? '上课中' : !current.length && row === next ? '下一节' : ''}</span>
                  </button>
                ))}
              </div>
            )}
          </Card>
          {hasAlerts && <div className="today-workbench__alert-stack">
            {data.arrears.length > 0 && <AlertCard title="学生费用欠缴" countLabel={`${data.arrears.length} 人`}
              tone="orange" description={`最高欠缴 ${formatMoney(data.arrears[0].amount)}`}
              onClick={() => onNavigate({ page: 'revenue-statistics', context: { mode: 'arrears' } })} />}
            {data.closedBalances.length > 0 && <AlertCard title="结课学生学费剩余" countLabel={`${data.closedBalances.length} 人`}
              tone="red" description={`最高余额 ${formatMoney(data.closedBalances[0].amount)}`}
              onClick={() => onNavigate({ page: 'revenue-statistics', context: { mode: 'closed-balance' } })} />}
            {data.issueCount > 0 && <AlertCard title="待确认试题" countLabel={`${data.issueCount} 题`}
              tone="blue" description="查看问题试题"
              onClick={() => onNavigate({ page: 'question-bank-tools', context: { mode: 'problem-questions' } })} />}
          </div>}
        </div>
      )}

      <Space size={8} wrap className="today-workbench__footer-links">
        <button onClick={goCourseCalendar}><CalendarOutlined /> 课程表</button>
        <button onClick={() => onNavigate('revenue-statistics')}><DollarOutlined /> 费用统计</button>
        <button onClick={() => onNavigate('question-bank-preview')}><FileSearchOutlined /> 试题库</button>
        <button onClick={() => onNavigate('question-bank-tools')}><ImportOutlined /> 题库管理</button>
        <button onClick={() => onNavigate('question-bank-paper')}>组卷 <RightOutlined /></button>
      </Space>
    </div>
  );
};

export default TodayWorkbench;
