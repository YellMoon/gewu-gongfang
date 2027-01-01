import React, { useState, useEffect, useRef } from 'react';
import { 
  Button, Form, Input, InputNumber, Modal, Select as AntSelect,
  Space, message, Popconfirm, Tag
} from 'antd';
import Table from '../components/NumberedTable';
import { newestFirst } from '../utils/listOrder';
import { PlusOutlined, EditOutlined, DeleteOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { Course, CourseType, CourseSourceType, Institution, BillingUnit, TeacherFeeMode, ServiceType, Teacher, StudentCoursePricing, Student } from '../types';
import AutoCloseSelect from '../components/AutoCloseSelect';
import { resolveCourseRoomSelection } from '../services/courseRoomSelection.mjs';
import { getColorForRoom } from '../utils/courseColors';
import { filterCourses } from '../utils/courseFilters';
import DataPageLayout from '../layout/DataPageLayout';
import EditorAmountInput from '../layout/EditorAmountInput';
import '../layout/EditorModal.css';
import '../layout/EditorForm.css';
import './CourseEditor.css';
import { readSchedulesFromPrimaryStore, replaceSchedulesInPrimaryStore } from '../utils/scheduleStorage.mjs';
import { getEligibleCourseStudents, sanitizeCourseStudentPricings } from '../utils/coursePricingRules.mjs';

const Select = AutoCloseSelect as typeof AntSelect;
const { Option } = Select;
const { Item } = Form;

const courseTypeMap: Record<CourseType, string> = {
  [CourseType.ONE_ON_ONE]: '一对一',
  [CourseType.ONE_ON_TWO]: '一对二',
  [CourseType.GROUP]: '小组课',
  [CourseType.LARGE_CLASS]: '大班课',
};

const semesterOptions = ['春学期', '秋学期', '寒假', '暑假'];

const courseSourceTypeMap: Record<CourseSourceType, string> = {
  [CourseSourceType.SELF]: '自有课程',
  [CourseSourceType.INSTITUTION]: '机构排课',
  [CourseSourceType.MIXED]: '混合班',
};

const billingUnitMap: Record<BillingUnit, string> = {
  [BillingUnit.PER_HOUR]: '元/小时',
  [BillingUnit.PER_SESSION]: '元/次',
};

const teacherFeeModeMap: Record<TeacherFeeMode, string> = {
  [TeacherFeeMode.PER_SESSION]: '按一次课',
  [TeacherFeeMode.PER_STUDENT]: '按学生分摊',
};

const serviceTypeMap: Record<ServiceType, string> = {
  [ServiceType.IN_CENTER]: '中心内',
  [ServiceType.AT_HOME]: '上门',
};

const CourseList: React.FC = () => {
  const [courses, setCourses] = useState<Course[]>([]);
  const [filteredCourses, setFilteredCourses] = useState<Course[]>([]);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [rooms, setRooms] = useState<any[]>([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [filterType, setFilterType] = useState<CourseType | undefined>();
  const [filterSource, setFilterSource] = useState<CourseSourceType | undefined>();
  const [filterActive, setFilterActive] = useState<boolean | undefined>(true);
  const [filterTeacher, setFilterTeacher] = useState<string | undefined>();
  const [form] = Form.useForm();
  const billingUnit = Number(Form.useWatch('billing_unit', form)) === BillingUnit.PER_SESSION
    ? BillingUnit.PER_SESSION : BillingUnit.PER_HOUR;
  const sourceType = Form.useWatch('source_type', form) as CourseSourceType | undefined;
  const institutionId = Form.useWatch('institution_id', form) as string | undefined;
  const totalTuition = Form.useWatch('price_tuition', { form, preserve: true }) ?? 0;
  const totalTeacherFee = Form.useWatch('price_teacher', { form, preserve: true }) ?? 0;
  const eligibleStudents = getEligibleCourseStudents(students, sourceType, institutionId);
  const unit = billingUnitMap[billingUnit];
  const nextBillingUnit = billingUnit === BillingUnit.PER_HOUR ? BillingUnit.PER_SESSION : BillingUnit.PER_HOUR;
  const unitAction = {
    label: `${unit}，切换学费和课时费为 ${billingUnitMap[nextBillingUnit]}`,
    onClick: () => form.setFieldValue('billing_unit', nextBillingUnit),
  };
  const dbService = (window as any).dbService;

  const loadData = async () => {
    if (!dbService) {
      console.warn('dbService not available yet');
      return;
    }
    const coursesData = dbService.getAllCourses();
    const institutionsData = dbService.getAllInstitutions();
    const teachersData = dbService.getAllTeachers();
    const studentsData = dbService.getAllStudents();
    // 获取已保存的上课地址
    const roomsData = dbService.getAllRooms ? dbService.getAllRooms() : [];
    setCourses(newestFirst<Course>(coursesData, course => course.created_at));
    setStudents([...studentsData]);
    setRooms([...roomsData]);
    setInstitutions([...institutionsData]);
    setTeachers([...teachersData]);
  };

  // 过滤：只显示未结课
  useEffect(() => {
    setFilteredCourses(filterCourses(courses, { filterType, filterSource, filterTeacher, filterActive }));
  }, [courses, filterType, filterSource, filterTeacher, filterActive]);

  useEffect(() => {
    loadData();
    // UTF-8: preserve the original filters and editing window across cloud readback.
    window.addEventListener('authority-projection-refreshed', loadData);
    if (navigator.onLine !== false) void Promise.resolve().then(() =>
      dbService?.refreshAuthorityProjection?.({ businessOnly: true, notifyConsumers: true })).catch(() => {});
    return () => window.removeEventListener('authority-projection-refreshed', loadData);
  }, []);

  const handleAdd = () => {
    setEditingCourse(null);
    form.resetFields();
    form.setFieldsValue({ year: new Date().getFullYear() });
    setModalVisible(true);
  };

  const syncSchedulesRoomName = (savedCourse?: any, acknowledgedCourseId?: string) => {
    try {
      const schedules = readSchedulesFromPrimaryStore(dbService, localStorage);
      const allCourses = dbService.getAllCourses();
      let updated = false;
      const newSchedules = schedules.map((s: any) => {
        // UTF-8: failed readback may leave this acknowledged course's cache stale.
        const course = acknowledgedCourseId && s.course_id === acknowledgedCourseId
          ? savedCourse : allCourses.find((c: any) => c.id === s.course_id);
        if (course && course.room_name && s.room !== course.room_name) {
          updated = true;
          return { ...s, room: course.room_name };
        }
        return s;
      });
      if (updated) {
        replaceSchedulesInPrimaryStore(dbService, newSchedules, localStorage);
      }
    } catch (e) { /* ignore */ }
  };

  const handleEdit = (course: Course) => {
    setEditingCourse(course);
    form.resetFields();
    // 显式处理年份：InputNumber 的 defaultValue 会干扰 form.setFieldsValue
    form.setFieldsValue({
      ...course,
      year: course.year !== undefined ? Number(course.year) : undefined,
    });
    setModalVisible(true);
  };

  const courseCloudPayload = (value: any) => ({
    name: String(value.name || value.display_name || '').trim(),
    year: Number(value.year),
    semester: value.semester,
    displayName: String(value.display_name || value.name || '').trim(),
    type: value.type,
    sourceType: value.source_type,
    institutionId: value.institution_id ?? null,
    priceTuition: Number(value.price_tuition || 0),
    priceTeacher: Number(value.price_teacher || 0),
    billingUnit: value.billing_unit,
    teacherFeeMode: value.teacher_fee_mode,
    roomId: String(value.room_id || '').split(',')[0].trim(),
    roomName: value.room_name ?? null,
    teacherId: value.teacher_id,
    teacherName: value.teacher_name ?? null,
    active: value.active !== false,
    defaultDurationMinutes: value.default_duration_minutes ?? null,
    notes: value.notes ?? null,
    pricings: (value.student_pricings || []).map((pricing: any) => ({ studentId: pricing.student_id, tuition: Number(pricing.tuition || 0), teacherFee: Number(pricing.teacher_fee || 0) })),
  });

  const isOfflineCloudFailure = (error: any) => {
    const code = String(error?.code || error?.message || '');
    return code === 'ONLINE_DESKTOP_SESSION_REQUIRED' || error?.name === 'TypeError'
      || ['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ETIMEDOUT', 'EAI_AGAIN'].includes(String(error?.cause?.code || error?.code || ''));
  };

  // UTF-8: local course rows can contain unfinished drafts, not just cloud values.
  const hasPendingCourseDraft = async (courseId: string) =>
    (await window.desktopAuthority?.list?.() || []).some(item =>
      /^course\.(create|update|delete)\.v1$/.test(item.type) && item.status !== 'completed'
      && (item.payload?.record?.id || item.payload?.id) === courseId);

  const handleDelete = async (id: string) => {
    let cloudWriteCompleted = false;
    const deletedCourse = courses.find(course => course.id === id);
    const cloudRuntime = (window as any).desktopIdentitySessionProvider;
    const stageLocalDraft = () => dbService.deleteCourse(id);
    if (await hasPendingCourseDraft(id)) {
      stageLocalDraft();
      message.warning('已保存更改，请在待提交的更改中确认。');
      loadData();
      return;
    }
    if (typeof cloudRuntime?.deleteCloudCourse !== 'function' || !deletedCourse?.updated_at) {
      stageLocalDraft();
      message.warning('\u5f53\u524d\u65e0\u4e91\u7aef\u4f1a\u8bdd\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      loadData();
      return;
    }
    try {
      await cloudRuntime.deleteCloudCourse({ courseId: id, expectedUpdatedAt: deletedCourse.updated_at });
      cloudWriteCompleted = true;
      await dbService.refreshAuthorityProjection({ module: 'courses' });
      message.success('\u4e91\u7aef\u8bfe\u7a0b\u5df2\u5220\u9664');
      loadData();
    } catch (error: any) {
      if (cloudWriteCompleted) {
        message.warning('删除已完成，列表暂未更新，请刷新后查看。');
        return;
      }
      const code = String(error?.code || error?.message || '');
      if (code === 'CLOUD_BUSINESS_COURSE_REFERENCED') {
        message.error('\u8be5\u8bfe\u7a0b\u5df2\u6709\u6392\u8bfe\u8bb0\u5f55\uff0c\u4e0d\u80fd\u5220\u9664');
        return;
      }
      if (!isOfflineCloudFailure(error)) {
        message.error('\u4e91\u7aef\u5220\u9664\u8bfe\u7a0b\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5');
        return;
      }
      stageLocalDraft();
      message.warning('\u5f53\u524d\u79bb\u7ebf\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      loadData();
    }
  };

  const handleToggleActive = async (course: Course) => {
    let cloudWriteCompleted = false;
    const nextActive = !course.active;
    const cloudRuntime = (window as any).desktopIdentitySessionProvider;
    const stageLocalDraft = () => dbService.updateCourse(course.id, { active: nextActive });
    if (await hasPendingCourseDraft(course.id)) {
      stageLocalDraft();
      message.warning('已保存更改，请在待提交的更改中确认。');
      loadData();
      return;
    }
    if (typeof cloudRuntime?.updateCloudCourse !== 'function' || !course.updated_at) {
      stageLocalDraft();
      message.warning('\u5f53\u524d\u65e0\u4e91\u7aef\u4f1a\u8bdd\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      loadData();
      return;
    }
    try {
      // UTF-8: original finish/reopen changes only the course state, not its historical defaults.
      await cloudRuntime.updateCloudCourse({ courseId: course.id, expectedUpdatedAt: course.updated_at, active: nextActive });
      cloudWriteCompleted = true;
      await dbService.refreshAuthorityProjection({ module: 'courses' });
      message.success(nextActive ? '\u8bfe\u7a0b\u5df2\u8bbe\u4e3a\u672a\u7ed3\u8bfe' : '\u8bfe\u7a0b\u5df2\u8bbe\u4e3a\u5df2\u7ed3\u8bfe');
      loadData();
    } catch (error: any) {
      if (cloudWriteCompleted) {
        message.warning('已保存，列表暂未更新，请刷新后查看。');
        return;
      }
      if (!isOfflineCloudFailure(error)) {
        message.error('\u4e91\u7aef\u66f4\u65b0\u8bfe\u7a0b\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5');
        return;
      }
      stageLocalDraft();
      message.warning('\u5f53\u524d\u79bb\u7ebf\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      loadData();
    }
  };

  const submitCourseToAuthority = async (values: any) => {
    let cloudWriteCompleted = false;
    let attemptedCreateId: string | undefined;
    let acknowledgedCourseId = editingCourse?.id;
    const cloudRuntime = (window as any).desktopIdentitySessionProvider;
    const stageLocalDraft = () => {
      if (editingCourse) dbService.updateCourse(editingCourse.id, values);
      else dbService.createCourse(values, attemptedCreateId);
      syncSchedulesRoomName(values);
    };
    // UTF-8: a previously saved address draft must never be sent implicitly.
    const pendingRoomDraft = (await window.desktopAuthority?.list?.() || []).some(item =>
      item.type === 'room.create.v1' && item.status !== 'completed'
      && item.payload?.record?.id === values.room_id);
    const pendingCourseDraft = editingCourse && await hasPendingCourseDraft(editingCourse.id);
    if (pendingRoomDraft || pendingCourseDraft) {
      stageLocalDraft();
      if (navigator.onLine === false) message.info('\u5df2\u4fdd\u5b58\u5728\u672c\u673a\uff0c\u8054\u7f51\u540e\u4f1a\u63d0\u793a\u4e00\u6b21\u6279\u91cf\u63d0\u4ea4\u3002');
      return true;
    }
    if (!editingCourse && typeof cloudRuntime?.createCloudCourse !== 'function') {
      stageLocalDraft();
      message.warning('\u5f53\u524d\u65e0\u4e91\u7aef\u4f1a\u8bdd\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      return true;
    }
    if (editingCourse && (typeof cloudRuntime?.updateCloudCourse !== 'function' || !editingCourse.updated_at)) {
      stageLocalDraft();
      message.warning('\u5f53\u524d\u65e0\u4e91\u7aef\u4f1a\u8bdd\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      return true;
    }
    try {
      if (editingCourse) await cloudRuntime.updateCloudCourse({ courseId: editingCourse.id, expectedUpdatedAt: editingCourse.updated_at, ...courseCloudPayload(values) });
      else {
        const courseId = globalThis.crypto?.randomUUID?.() || `course-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        attemptedCreateId = courseId;
        await cloudRuntime.createCloudCourse({ courseId, ...courseCloudPayload(values) });
        acknowledgedCourseId = courseId;
      }
      cloudWriteCompleted = true;
      await dbService.refreshAuthorityProjection({ module: 'courses' });
      syncSchedulesRoomName(values);
      message.success(editingCourse ? '\u4e91\u7aef\u8bfe\u7a0b\u5df2\u66f4\u65b0' : '\u4e91\u7aef\u8bfe\u7a0b\u5df2\u521b\u5efa');
      return true;
    } catch (error: any) {
      if (cloudWriteCompleted) {
        syncSchedulesRoomName(values, acknowledgedCourseId);
        message.warning('已保存，列表暂未更新，请刷新后查看。');
        return true;
      }
      const code = String(error?.code || error?.message || '');
      if (code === 'CLOUD_BUSINESS_COURSE_CONFLICT') {
        message.error('\u8be5\u8bfe\u7a0b\u5df2\u88ab\u5176\u4ed6\u8bbe\u5907\u4fee\u6539\uff0c\u8bf7\u5237\u65b0\u540e\u518d\u7f16\u8f91');
        return false;
      }
      if (!isOfflineCloudFailure(error)) {
        message.error('\u4e91\u7aef\u8bfe\u7a0b\u5199\u5165\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5');
        return false;
      }
      stageLocalDraft();
      message.warning('\u5f53\u524d\u79bb\u7ebf\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      return true;
    }
  };

  const getCourseStudentNames = (course: Course) => {
    const names = (course.student_pricings || [])
      .map(pricing => students.find(student => student.id === pricing.student_id)?.name)
      .filter(Boolean);
    return names.length > 0 ? names.join('、') : '-';
  };

  const handleSubmit = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const fv = form.getFieldsValue();
      if (!fv.display_name) { message.warning('请输入课程名称'); return; }
      if (fv.type === undefined) { message.warning('请选择课程类型'); return; }
      if (fv.source_type === undefined) { message.warning('请选择课程来源'); return; }
      if (!fv.teacher_id) { message.warning('请选择老师'); return; }
      if (fv.year === undefined || fv.year === null) { message.warning('请选择年份'); return; }
      if (!fv.semester) { message.warning('请选择学期'); return; }
      if (!fv.room_id || (Array.isArray(fv.room_id) && fv.room_id.length === 0)) { message.warning('请选择上课地址'); return; }
      if ((fv.source_type === CourseSourceType.INSTITUTION || fv.source_type === CourseSourceType.MIXED) && !fv.institution_id) {
        message.warning('请选择所属机构'); return;
      }
      let values = await form.validateFields();
      values.student_pricings = sanitizeCourseStudentPricings(values.student_pricings, students, values.source_type, values.institution_id);
      values.price_tuition = values.student_pricings.reduce((sum: number, pricing: StudentCoursePricing) => sum + Number(pricing.tuition || 0), 0);
      values.price_teacher = values.student_pricings.reduce((sum: number, pricing: StudentCoursePricing) => sum + Number(pricing.teacher_fee || 0), 0);
      // 自动设置 teacher_name
      if (values.teacher_id) {
        const teacher = teachers.find(t => t.id === values.teacher_id);
        values.teacher_name = teacher?.name;
      }
      // 课程名称直接使用 display_name，不拼接年份和学期
      values.name = values.display_name;
      // 处理 room_id 字段（兼容旧数据可能为数组）
      if (Array.isArray(values.room_id)) {
        values.room_id = values.room_id.filter(Boolean).join(', ');
      }
      // 处理 room_name：始终从 room_id 同步最新房间名称，新地址自动录入教室表
      if (values.room_id) {
        const room = await resolveCourseRoomSelection({ value: values.room_id, dbService,
          online: navigator.onLine !== false, existingCourse: editingCourse });
        values.room_id = room.id;
        values.room_name = room.name;
      } else {
        values.room_name = '';
      }
      // 自动根据上课地址分配课程颜色（如果用户未手动指定）
      if (!values.color) {
        values.color = getColorForRoom(values.room_id || values.room_name || '', rooms);
      }
      // 默认 active = true
      if (values.active === undefined) {
        values.active = true;
      }
      // Preserve the original form's year when validation omits InputNumber's value.
      if (editingCourse && (values.year === undefined || values.year === null)) {
        values.year = editingCourse.year !== undefined ? Number(editingCourse.year) : new Date().getFullYear();
      }
      const completed = await submitCourseToAuthority(values);
      if (completed) {
        setModalVisible(false);
        setTimeout(() => loadData(), 100);
      }
      return;
    } catch (error: any) {
      console.error('验证失败:', error);
      if (!error?.errorFields) message.error(error?.message === 'COURSE_ROOM_AMBIGUOUS'
        ? '\u5b58\u5728\u540c\u540d\u5730\u5740\uff0c\u8bf7\u4ece\u5217\u8868\u9009\u62e9\u5177\u4f53\u5730\u5740\u3002'
        : '\u6682\u65f6\u65e0\u6cd5\u786e\u8ba4\u4e0a\u8bfe\u5730\u5740\uff0c\u8bf7\u8054\u7f51\u5237\u65b0\u540e\u91cd\u8bd5\u3002\u7f16\u8f91\u5185\u5bb9\u5df2\u4fdd\u7559\u3002');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const columns: ColumnsType<Course> = [
    { title: '年份', dataIndex: 'year', key: 'year', width: 80 },
    { title: '学期', dataIndex: 'semester', key: 'semester', width: 80 },
    { title: '课程名称', dataIndex: 'name', key: 'name', width: 180 },
    { 
      title: '课程类型', 
      dataIndex: 'type', 
      key: 'type',
      width: 90,
      render: (type: CourseType) => <Tag color="blue">{courseTypeMap[type]}</Tag>
    },
    { 
      title: '课程来源', 
      dataIndex: 'source_type', 
      key: 'source_type',
      width: 100,
      render: (sourceType: CourseSourceType) => (
        <Tag color={sourceType === CourseSourceType.SELF ? 'green' : 'orange'}>
          {courseSourceTypeMap[sourceType]}
        </Tag>
      )
    },
    { 
      title: '学费', 
      dataIndex: 'price_tuition', 
      key: 'price_tuition',
      width: 100,
      render: (price: number, record: Course) => {
        const unit = billingUnitMap[record.billing_unit];
        return `¥${price}${unit}`;
      }
    },
    { 
      title: '课时费', 
      dataIndex: 'price_teacher', 
      key: 'price_teacher',
      width: 100,
      render: (price: number, record: Course) => {
        const unit = billingUnitMap[record.billing_unit];
        return `¥${price}${unit}`;
      }
    },
    { 
      title: '状态',
      dataIndex: 'active',
      key: 'active',
      width: 100,
      render: (active: boolean, record: Course) => (
        <Button
          size="small"
          type={active ? 'primary' : 'default'}
          danger={!active}
          onClick={() => handleToggleActive(record)}
        >
          {active ? '未结课' : '已结课'}
        </Button>
      )
    },
    { 
      title: '默认时长', 
      dataIndex: 'default_duration_minutes', 
      key: 'default_duration_minutes',
      width: 90,
      render: (v: number) => v ? (v === 40 || v === 80 ? `${v}分钟` : `${(v / 60).toFixed(1)}小时`) : '-'
    },
    { title: '上课地址', dataIndex: 'room_name', key: 'room_name', width: 100 },
    { title: '老师', dataIndex: 'teacher_name', key: 'teacher_name', width: 100 },
    { title: '学生', key: 'students', width: 180, ellipsis: true, render: (_, record) => getCourseStudentNames(record) },
    {
      title: '操作',
      key: 'action',
      width: 150,
      render: (_, record) => (
        <Space size="small">
          <Button type="link" icon={<EditOutlined />} onClick={() => handleEdit(record)}>编辑</Button>
          <Popconfirm title="确定删除吗？" onConfirm={() => handleDelete(record.id)}>
            <Button type="link" danger icon={<DeleteOutlined />}>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const modalFooter = (
    <>
      <Button disabled={saving} onClick={() => setModalVisible(false)}>取消</Button>
      <Button type="primary" loading={saving} onClick={handleSubmit}>{saving ? '保存中' : '保存'}</Button>
    </>
  );

  return (
    <>
    <DataPageLayout
      toolbar={
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
          <Space wrap size={12}>
            <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>添加课程</Button>
            <Select
              placeholder="筛选课程类型"
              allowClear
              style={{ width: 140 }}
              value={filterType}
              onChange={setFilterType}
            >
              <Option value={CourseType.ONE_ON_ONE}>一对一</Option>
              <Option value={CourseType.ONE_ON_TWO}>一对二</Option>
              <Option value={CourseType.GROUP}>小组课</Option>
              <Option value={CourseType.LARGE_CLASS}>大班课</Option>
            </Select>
            <Select
              placeholder="筛选课程来源"
              allowClear
              style={{ width: 140 }}
              value={filterSource}
              onChange={setFilterSource}
            >
              <Option value={CourseSourceType.SELF}>自有课程</Option>
              <Option value={CourseSourceType.INSTITUTION}>机构排课</Option>
              <Option value={CourseSourceType.MIXED}>混合班</Option>
            </Select>
            <Select
              placeholder="筛选状态"
              allowClear
              style={{ width: 140 }}
              value={filterActive}
              onChange={setFilterActive}
            >
              <Option value={true}>未结课</Option>
              <Option value={false}>已结课</Option>
            </Select>
            <Select
              placeholder="筛选老师"
              allowClear
              showSearch
              style={{ width: 180 }}
              value={filterTeacher}
              onChange={setFilterTeacher}
            >
              {teachers.map(t => (
                <Option key={t.id} value={t.id}>{t.name}</Option>
              ))}
            </Select>
          </Space>
        </div>
      }
      table={
        <Table 
          columns={columns} 
          dataSource={filteredCourses} 
          rowKey="id"
          pagination={{ pageSize: 20 }}
          scroll={{ x: 1580 }}
        />
      }
    />
    <Modal
      title={editingCourse ? '编辑课程' : '添加课程'}
      open={modalVisible}
      onCancel={() => { if (!savingRef.current) setModalVisible(false); }}
      closable={!saving}
      maskClosable={!saving}
      keyboard={!saving}
      footer={modalFooter}
      width={660}
      className="editor-modal editor-modal--form course-editor"
      destroyOnHidden
      centered
    >
      <Form
        form={form}
        layout="vertical"
        className="editor-form"
        initialValues={{ price_tuition: 0, price_teacher: 0 }}
        onValuesChange={(changedValues, { student_pricings }) => {
          if (changedValues.student_pricings === undefined) return;
          const pricings: StudentCoursePricing[] = student_pricings ?? [];
          form.setFieldsValue({
            price_tuition: pricings.reduce((sum, pricing) => sum + Number(pricing?.tuition || 0), 0),
            price_teacher: pricings.reduce((sum, pricing) => sum + Number(pricing?.teacher_fee || 0), 0),
          });
        }}
      >
        <Form.Item name="billing_unit" hidden initialValue={BillingUnit.PER_HOUR}>
          <InputNumber />
        </Form.Item>
        <Form.Item name="teacher_fee_mode" hidden initialValue={TeacherFeeMode.PER_SESSION}>
          <InputNumber />
        </Form.Item>
        <section className="editor-form__details" aria-label="基本信息">
          <div className="editor-form__fields">
            <div>
              <Form.Item name="teacher_id" label="老师"
                initialValue={teachers.length > 0 ? teachers[0].id : undefined}
              >
                <Select placeholder="选择老师" showSearch allowClear optionLabelProp="label" popupMatchSelectWidth={false}
                  filterOption={(input, option) =>
                    String(option?.children ?? '').toLowerCase().includes(input.toLowerCase())
                  }>
                  {teachers.map(teacher => (
                    <Option key={teacher.id} value={teacher.id} label={teacher.name}>
                      {teacher.name} {teacher.subject && `(${teacher.subject})`}
                    </Option>
                  ))}
                </Select>
              </Form.Item>
              <Form.Item name="display_name" label="课程名称">
                <Input placeholder="请输入课程名称" />
              </Form.Item>
              <Form.Item name="type" label="课程类型">
                <Select placeholder="请选择">
                  <Option value={CourseType.ONE_ON_ONE}>一对一</Option>
                  <Option value={CourseType.ONE_ON_TWO}>一对二</Option>
                  <Option value={CourseType.GROUP}>小组课</Option>
                  <Option value={CourseType.LARGE_CLASS}>大班课</Option>
                </Select>
              </Form.Item>
              <Form.Item name="default_duration_minutes" label="默认时长" initialValue={120}>
                <Select placeholder="选择时长">
                  {[30,40,60,80,90,120,150,180,210,240].map(minutes => (
                    <Option key={minutes} value={minutes}>{minutes === 40 || minutes === 80 ? `${minutes} 分钟` : `${minutes / 60} 小时`}</Option>
                  ))}
                </Select>
              </Form.Item>
              <Form.Item name="active" label="课程状态" initialValue={true}>
                <Select optionLabelProp="label" popupMatchSelectWidth={false}>
                  <Option value={true} label="未结课">未结课（出现在排课选择中）</Option>
                  <Option value={false} label="已结课">已结课（不会出现在排课中）</Option>
                </Select>
              </Form.Item>
            </div>
            <div>
              <Form.Item name="year" label="年份">
                <InputNumber min={2020} max={2100} />
              </Form.Item>
              <Form.Item name="semester" label="学期">
                <Select placeholder="请选择学期">
                  {semesterOptions.map(s => <Option key={s} value={s}>{s}</Option>)}
                </Select>
              </Form.Item>
              <Form.Item name="source_type" label="课程来源">
                <Select placeholder="请选择">
                  <Option value={CourseSourceType.SELF}>自有课程</Option>
                  <Option value={CourseSourceType.INSTITUTION}>机构排课</Option>
                  <Option value={CourseSourceType.MIXED}>混合班</Option>
                </Select>
              </Form.Item>
              <Form.Item name="institution_id" label="所属机构">
                <Select placeholder={sourceType === CourseSourceType.INSTITUTION || sourceType === CourseSourceType.MIXED ? '请选择机构' : '机构课或混合班可选'}
                  allowClear
                  popupMatchSelectWidth={false}
                  disabled={sourceType !== CourseSourceType.INSTITUTION && sourceType !== CourseSourceType.MIXED}
                >
                  {institutions.map(inst => (
                    <Option key={inst.id} value={inst.id}>{inst.name}</Option>
                  ))}
                </Select>
              </Form.Item>
              <Form.Item
                name="room_id"
                label="上课地址"
                getValueProps={value => ({ value: typeof value === 'string' ? [value] : value })}
              >
                <Select
                  mode="tags"
                  maxTagCount={1}
                  showSearch
                  popupMatchSelectWidth={false}
                  allowClear
                  placeholder="选择或输入地址"
                  onChange={(values: string[]) => {
                    if (values.length > 1) {
                      const lastVal = values[values.length - 1];
                      form.setFieldsValue({ room_id: [lastVal] });
                    }
                    const lastVal = values[values.length - 1];
                    // Resolve typed names when saving, after reading the cloud catalog.
                    // 自动分配课程颜色
                    const color = getColorForRoom(lastVal, rooms);
                    form.setFieldsValue({ color });
                  }}
                  filterOption={(input, option) =>
                    (option?.label as string ?? '').toLowerCase().includes(input.toLowerCase())
                  }
                  options={(() => {
                    // UTF-8: list each address once (value=id); keep legacy name-only values that no room matches.
                    const byName = new Map<string, { label: string; value: string }>();
                    rooms.forEach((r: { id: string; name: string }) => {
                      if (r?.name && !byName.has(r.name)) byName.set(r.name, { label: r.name, value: r.id });
                    });
                    const extras: Array<{ label: string; value: string }> = [];
                    const seen = new Set(byName.keys());
                    (dbService.getAllCourses?.() || []).forEach((course: any) => {
                      const value = course?.room_id || course?.room_name;
                      if (typeof value === 'string' && value && !seen.has(value)
                        && !rooms.some((r: { id: string; name: string }) => r.id === value || r.name === value)) {
                        seen.add(value);
                        extras.push({ label: value, value });
                      }
                    });
                    return [...byName.values(), ...extras];
                  })()}
                />
              </Form.Item>
            </div>
          </div>
        </section>

        <Form.List name="student_pricings">
          {(fields, { add, remove }) => (
            <section className="course-editor__students" aria-label="学生与费用">
              <div className="editor-form__table-wrap">
                <table className="editor-form__table course-editor__table" aria-label="学生费用" data-billing-unit={billingUnit === BillingUnit.PER_HOUR ? 'hour' : 'session'}>
                  <thead>
                    <tr>
                      <th scope="col">学生</th>
                      <th scope="col">学费</th>
                      <th scope="col">课时费</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fields.map(({ key, name, ...restField }) => (
                      <tr key={key}>
                        <td>
                          <Item
                            {...restField}
                            name={[name, 'student_id']}
                            rules={[{ required: true, message: '请选择学生' }]}
                          >
                            <Select aria-label={`第 ${name + 1} 名学生`} placeholder="选择学生" showSearch allowClear popupMatchSelectWidth={false}
                              filterOption={(input, option) =>
                                String(option?.children ?? '').toLowerCase().includes(input.toLowerCase())
                              }>
                              {eligibleStudents.map((student: Student) => (
                                <Option key={student.id} value={student.id}>{student.name}</Option>
                              ))}
                            </Select>
                          </Item>
                        </td>
                        <td>
                          <Item {...restField} name={[name, 'tuition']} rules={[{ required: true, message: '请输入学费' }]}>
                            <EditorAmountInput min={0} unit={unit} unitAction={unitAction} aria-label={`第 ${name + 1} 名学生学费（${unit}）`} />
                          </Item>
                        </td>
                        <td>
                          <Item {...restField} name={[name, 'teacher_fee']}>
                            <EditorAmountInput min={0} unit={unit} unitAction={unitAction} aria-label={`第 ${name + 1} 名学生课时费（${unit}）`} />
                          </Item>
                        </td>
                        <td>
                          <Button
                            className="editor-form__row-action editor-form__row-action--remove"
                            type="text"
                            danger
                            title="移除学生"
                            aria-label={`移除第 ${name + 1} 名学生`}
                            onClick={() => remove(name)}
                          >
                            <span aria-hidden="true">×</span>
                          </Button>
                        </td>
                      </tr>
                    ))}
                    <tr className="course-editor__add-row">
                      <td>
                        <Button
                          className="editor-form__row-action editor-form__row-action--add"
                          type="text"
                          icon={<PlusOutlined aria-hidden="true" />}
                          title="添加学生"
                          aria-label="添加学生"
                          onClick={() => {
                            const type = form.getFieldValue('type');
                            const maxCount =
                              type === CourseType.ONE_ON_ONE ? 1 :
                              type === CourseType.ONE_ON_TWO ? 2 :
                              type === CourseType.GROUP ? 10 : 999;
                            if (fields.length >= maxCount) {
                              message.warning(`课程类型最多容纳 ${maxCount} 名学生`);
                              return;
                            }
                            add({
                              tuition: form.getFieldValue('price_tuition') || 0,
                              teacher_fee: form.getFieldValue('price_teacher') || 0,
                            });
                          }}
                        />
                      </td>
                      <td />
                      <td />
                      <td />
                    </tr>
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">合计</th>
                      <td>
                        <EditorAmountInput value={totalTuition} unit={unit} unitAction={unitAction} readOnly aria-label={`学费合计（${unit}）`} />
                      </td>
                      <td>
                        <EditorAmountInput value={totalTeacherFee} unit={unit} unitAction={unitAction} readOnly aria-label={`课时费合计（${unit}）`} />
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          )}
        </Form.List>
      </Form>
    </Modal>
    </>
  );
};

export default CourseList;
