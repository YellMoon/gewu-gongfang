import React, { useState, useEffect } from 'react';
import { hasPendingBusinessDraft } from '../services/businessDraftSubmissionGuard.mjs';
import { 
  Button, Form, Input, InputNumber, Select as AntSelect,
  Space, message, Popconfirm, Tag, Row, Col, Statistic
} from 'antd';
import Table from '../components/NumberedTable';
import { PlusOutlined, EditOutlined, DeleteOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { Student, StudentSource, Institution, Payment, Consumption, PaymentType } from '../types';
import { calculateGrade } from '../utils/helpers';
import AutoCloseSelect from '../components/AutoCloseSelect';
import DataPageLayout from '../layout/DataPageLayout';
import './StudentEditor.css';
import { studentContactFormValues } from '../services/studentContactDraftProjection.mjs';
import { newestFirst } from '../utils/listOrder';

const Select = AutoCloseSelect as typeof AntSelect;
const { Option } = Select;

function normalizeSchoolName(value: any) {
  return String(typeof value === 'string' ? value : value?.name || '').trim();
}

function buildSchoolOptions(values: any[], searchText = '') {
  const names = [...values.map(normalizeSchoolName), normalizeSchoolName(searchText)].filter(Boolean);
  const unique = new Map<string, string>();
  names.forEach(name => {
    const key = name.toLocaleLowerCase('zh-CN');
    if (!unique.has(key)) unique.set(key, name);
  });
  return Array.from(unique.values())
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
    .map(name => ({ label: name, value: name }));
}

function schoolOptionMatches(inputValue: string, optionValue: any) {
  const input = normalizeSchoolName(inputValue).toLocaleLowerCase('zh-CN');
  const target = normalizeSchoolName(optionValue).toLocaleLowerCase('zh-CN');
  if (!input) return true;
  if (target.includes(input)) return true;
  let cursor = 0;
  for (const char of input) {
    cursor = target.indexOf(char, cursor);
    if (cursor < 0) return false;
    cursor += 1;
  }
  return true;
}

function contactText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function studentContactCommands(values: any, existingContacts: any[] = [], includeExpectedVersions = false) {
  const fields = [
    { slot: 1, relationship: 'student', phone: 'phone', wechat: 'student_wechat' },
    { slot: 2, relationship: 'guardian', phone: 'parent_phone', wechat: 'parent_wechat' },
    { slot: 3, relationship: 'guardian', phone: 'second_parent_phone', wechat: 'second_parent_wechat' },
  ] as const;
  return fields.flatMap(field => {
    const existing = existingContacts.find(contact => Number(contact.slot) === field.slot);
    const phone = contactText(values[field.phone]);
    const wechat = contactText(values[field.wechat]);
    if (!phone && !wechat && !existing) return [];
    if (!phone && !wechat && existing && includeExpectedVersions) {
      return [{ slot: field.slot, relationship: field.relationship, phone: null, wechat: null, expectedUpdatedAt: existing.updated_at }];
    }
    return [{
      slot: field.slot,
      relationship: field.relationship,
      phone,
      wechat,
      ...(includeExpectedVersions ? { expectedUpdatedAt: existing?.updated_at ?? null } : {}),
    }];
  });
}

const StudentList: React.FC = () => {
  const [students, setStudents] = useState<Student[]>([]);
  const [studentContacts, setStudentContacts] = useState<any[]>([]);
  const [institutions, setInstitutions] = useState<Institution[]>([]);
  const [schools, setSchools] = useState<string[]>([]);
  const [schoolSearchText, setSchoolSearchText] = useState('');
  const [payments, setPayments] = useState<Payment[]>([]);
  const [consumptions, setConsumptions] = useState<Consumption[]>([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [form] = Form.useForm();
  const sourceTypeValue = Form.useWatch('source_type', form);
  const studentName = String(Form.useWatch('name', form) ?? '').trim();
  const studentLabel = studentName || '学生';
  const fatherLabel = `${studentName}爸爸`;
  const motherLabel = `${studentName}妈妈`;
  const dbService = (window as any).dbService;

  const loadData = async () => {
    if (!dbService) {
      console.warn('dbService not available yet');
      return;
    }
    const studentsData = newestFirst<Student>(dbService.getAllStudents(), student => student.created_at);
    const studentContactsData = dbService.getAllStudentContacts ? dbService.getAllStudentContacts() : [];
    const institutionsData = dbService.getAllInstitutions();
    const paymentsData = dbService.getAllPayments();
    const consumptionsData = dbService.getAllConsumptions();
    
    // 从数据库学校表获取学校列表
    const rawSchools = dbService.getSchoolNames ? dbService.getSchoolNames() : (dbService.getAllSchools?.() || []);
    const schoolsFromDb = buildSchoolOptions(rawSchools).map(option => option.value);
    
    setStudents(studentsData);
    setStudentContacts(studentContactsData);
    setInstitutions(institutionsData);
    setSchools(schoolsFromDb);
    setPayments(paymentsData);
    setConsumptions(consumptionsData);
  };

  useEffect(() => {
    loadData();
    // UTF-8: refresh acknowledged data without discarding the original editor.
    window.addEventListener('authority-projection-refreshed', loadData);
    return () => window.removeEventListener('authority-projection-refreshed', loadData);
  }, []);

  const handleAdd = () => {
    setEditingStudent(null);
    form.resetFields();
    setModalVisible(true);
  };

  const handleEdit = (student: Student) => {
    setEditingStudent(student);
    form.setFieldsValue({
      ...student,
      ...studentContactFormValues(student, studentContacts),
      parent_name: student.parent_name,
      school: student.school ? [student.school] : [],
      grade_year: student.grade_year || new Date().getFullYear()
    });
    setModalVisible(true);
  };

  const handleDelete = async (id: string) => {
    let cloudWriteCompleted = false;
    const deletedStudent = students.find(student => student.id === id);
    const cloudRuntime = (window as any).desktopIdentitySessionProvider;
    const stageLocalDraft = () => {
      dbService.deleteStudent(id);
      (window as any).operateLogger?.log('delete', `student:${deletedStudent?.name || id}`, 'students');
    };
    // UTF-8: do not bypass the existing confirmation workflow for this record.
    if (await hasPendingBusinessDraft(window.desktopAuthority, 'student', id)) {
      stageLocalDraft();
      message.warning('已保存更改，请在待提交的更改中确认。');
      loadData();
      return;
    }
    if (typeof cloudRuntime?.deleteCloudStudent !== 'function' || !deletedStudent?.updated_at) {
      stageLocalDraft();
      message.warning('\u5f53\u524d\u65e0\u4e91\u7aef\u4f1a\u8bdd\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      loadData();
      return;
    }
    try {
      await cloudRuntime.deleteCloudStudent({ studentId: id, expectedUpdatedAt: deletedStudent.updated_at });
      cloudWriteCompleted = true;
      await dbService.refreshAuthorityProjection();
      message.success('\u4e91\u7aef\u5b66\u751f\u8d44\u6599\u5df2\u5220\u9664');
      loadData();
    } catch (error: any) {
      if (cloudWriteCompleted) {
        message.warning('删除已完成，列表暂未更新，请刷新后查看。');
        return;
      }
      const code = String(error?.code || error?.message || '');
      if (code === 'CLOUD_BUSINESS_STUDENT_REFERENCED') {
        message.error('\u8be5\u5b66\u751f\u5df2\u88ab\u6392\u8bfe\u6216\u8bfe\u7a0b\u5f15\u7528\uff0c\u4e0d\u80fd\u5220\u9664');
        return;
      }
      const offline = code === 'ONLINE_DESKTOP_SESSION_REQUIRED' || error?.name === 'TypeError'
        || ['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ETIMEDOUT', 'EAI_AGAIN'].includes(String(error?.cause?.code || error?.code || ''));
      if (!offline) {
        message.error('\u4e91\u7aef\u5220\u9664\u5b66\u751f\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5');
        return;
      }
      stageLocalDraft();
      message.warning('\u5f53\u524d\u79bb\u7ebf\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      loadData();
    }
  };

  const submitExistingStudentToAuthority = async (values: any) => {
    let cloudWriteCompleted = false;
    if (!editingStudent) return false;
    const stageLocalDraft = () => {
      dbService.updateStudent(editingStudent.id, values);
      (window as any).operateLogger?.log('update', `student:${values.name}`, 'students');
    };
    const cloudRuntime = (window as any).desktopIdentitySessionProvider;
    if (await hasPendingBusinessDraft(window.desktopAuthority, 'student', editingStudent.id)) {
      stageLocalDraft();
      message.warning('已保存更改，请在待提交的更改中确认。');
      return true;
    }
    if (typeof cloudRuntime?.updateCloudStudentRecord !== 'function' || !editingStudent.updated_at) {
      stageLocalDraft();
      message.warning('\u5f53\u524d\u65e0\u4e91\u7aef\u4f1a\u8bdd\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      return true;
    }
    const contacts = studentContactCommands(
      values,
      studentContacts.filter(contact => contact.student_id === editingStudent.id),
      true,
    );
    try {
      await cloudRuntime.updateCloudStudentRecord({
        studentId: editingStudent.id,
        expectedUpdatedAt: editingStudent.updated_at,
        name: values.name.trim(),
        school: values.school || null,
        gradeYear: values.grade_year ?? null,
        // UTF-8: keep the original database's enrollment-year recalculation on edit.
        gradeCurrent: values.grade_year ? calculateGrade(values.grade_year) : (values.grade_current ?? editingStudent.grade_current ?? null),
        institutionId: values.institution_id ?? null,
        parentName: values.parent_name?.trim() || null,
        notes: values.notes ?? null,
        sourceType: values.source_type ?? null,
        studentSource: values.student_source?.trim() || null,
        contacts,
      });
      cloudWriteCompleted = true;
      await dbService.refreshAuthorityProjection();
      message.success('\u4e91\u7aef\u5b66\u751f\u8d44\u6599\u5df2\u66f4\u65b0');
      return true;
    } catch (error: any) {
      if (cloudWriteCompleted) {
        message.warning('已保存，列表暂未更新，请刷新后查看。');
        return true;
      }
      const code = String(error?.code || error?.message || '');
      if (code === 'CLOUD_BUSINESS_STUDENT_CONFLICT') {
        message.error('\u8be5\u5b66\u751f\u5df2\u88ab\u5176\u4ed6\u8bbe\u5907\u4fee\u6539\uff0c\u8bf7\u5237\u65b0\u540e\u518d\u7f16\u8f91');
        return false;
      }
      const offline = code === 'ONLINE_DESKTOP_SESSION_REQUIRED' || error?.name === 'TypeError'
        || ['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ETIMEDOUT', 'EAI_AGAIN'].includes(String(error?.cause?.code || error?.code || ''));
      if (!offline) {
        message.error('\u4e91\u7aef\u5b66\u751f\u8d44\u6599\u66f4\u65b0\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5');
        return false;
      }
      stageLocalDraft();
      message.warning('\u5f53\u524d\u79bb\u7ebf\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      return true;
    }
  };

  const submitNewStudentToAuthority = async (values: any) => {
    let cloudWriteCompleted = false;
    let attemptedCreateId: string | undefined;
    const stageLocalDraft = () => {
      dbService.createStudent(values, attemptedCreateId);
      (window as any).operateLogger?.log('create', `student:${values.name}`, 'students');
    };
    const cloudRuntime = (window as any).desktopIdentitySessionProvider;
    if (typeof cloudRuntime?.createCloudStudentRecord !== 'function') {
      stageLocalDraft();
      message.warning('\u5f53\u524d\u65e0\u4e91\u7aef\u4f1a\u8bdd\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      return true;
    }
    const contacts = studentContactCommands(values);
    const studentId = globalThis.crypto?.randomUUID?.() || `student-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    attemptedCreateId = studentId;
    try {
      await cloudRuntime.createCloudStudentRecord({
        studentId,
        name: values.name.trim(),
        school: values.school || null,
        gradeYear: values.grade_year ?? null,
        gradeCurrent: calculateGrade(values.grade_year),
        institutionId: values.institution_id ?? null,
        parentName: values.parent_name?.trim() || null,
        notes: values.notes ?? null,
        sourceType: values.source_type ?? null,
        studentSource: values.student_source?.trim() || null,
        contacts,
      });
      cloudWriteCompleted = true;
      await dbService.refreshAuthorityProjection();
      (window as any).operateLogger?.log('create', `student:${values.name}`, 'students');
      message.success('\u4e91\u7aef\u5b66\u751f\u8d44\u6599\u5df2\u521b\u5efa');
      return true;
    } catch (error: any) {
      // UTF-8: a failed read cannot revoke an acknowledged cloud write.
      if (cloudWriteCompleted) {
        message.warning('已保存，列表暂未更新，请刷新后查看。');
        return true;
      }
      const code = String(error?.code || error?.message || '');
      const offline = code === 'ONLINE_DESKTOP_SESSION_REQUIRED' || error?.name === 'TypeError'
        || ['ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ETIMEDOUT', 'EAI_AGAIN'].includes(String(error?.cause?.code || error?.code || ''));
      if (!offline) {
        message.error('\u4e91\u7aef\u521b\u5efa\u5b66\u751f\u5931\u8d25\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5');
        return false;
      }
      stageLocalDraft();
      message.warning('\u5f53\u524d\u79bb\u7ebf\uff0c\u5df2\u4fdd\u5b58\u4e3a\u5f85\u786e\u8ba4\u63d0\u4ea4\u7684\u8349\u7a3f');
      return true;
    }
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      // 处理学校字段（AutoComplete 返回单个字符串）
      values.school = normalizeSchoolName(Array.isArray(values.school) ? values.school[0] : values.school);
      const legacyEditedStudent = editingStudent;
      if (!editingStudent) {
        const completed = await submitNewStudentToAuthority(values);
        if (completed) {
          setModalVisible(false);
          loadData();
        }
        return;
      }
      if (editingStudent) {
        const completed = await submitExistingStudentToAuthority(values);
        if (completed) {
          setModalVisible(false);
          loadData();
        }
        return;
      }
    } catch (error: any) {
      console.error('验证失败:', error);
    }
  };

  const getStudentBalance = (studentId: string) => {
    const studentPayments = payments.filter(p => p.student_id === studentId);
    const studentConsumptions = consumptions.filter(c => c.student_id === studentId);
    
    const totalHours = studentPayments
      .filter(p => p.payment_type === PaymentType.HOURS)
      .reduce((sum, p) => sum + p.amount, 0);
    const consumedHours = studentConsumptions.reduce((sum, c) => sum + c.hours, 0);
    
    const totalMoney = studentPayments
      .filter(p => p.payment_type === PaymentType.TUITION)
      .reduce((sum, p) => sum + p.amount, 0);
    const consumedMoney = studentConsumptions.reduce((sum, c) => sum + c.amount, 0);
    
    return {
      balanceHours: totalHours - consumedHours,
      balanceMoney: totalMoney - consumedMoney
    };
  };

  const studentsWithBalance = students.map(student => {
    const { balanceHours, balanceMoney } = getStudentBalance(student.id);
    return {
      ...student,
      balance_hours: balanceHours,
      balance_money: balanceMoney
    };
  });

  const columns: ColumnsType<Student> = [
    { title: '姓名', dataIndex: 'name', key: 'name', width: 100 },
    { title: '联系电话', dataIndex: 'phone', key: 'phone', width: 130 },
    { title: '学校', dataIndex: 'school', key: 'school', width: 150 },
    { 
      title: '入学年份', 
      dataIndex: 'grade_year', 
      key: 'grade_year',
      width: 90,
      render: (year?: number) => year ? `${year}级` : '-'
    },
    { 
      title: '当前年级', 
      dataIndex: 'grade_current', 
      key: 'grade_current',
      width: 90,
      render: (grade?: string) => <Tag color="blue">{grade || '未设置'}</Tag>
    },
    { 
      title: '生源类型', 
      dataIndex: 'source_type', 
      key: 'source_type',
      width: 90,
      render: (type?: StudentSource) => (
        <Tag color={type === StudentSource.SELF ? 'green' : 'orange'}>
          {type === StudentSource.SELF ? '自有' : '机构'}
        </Tag>
      )
    },
    { 
      title: '剩余课时', 
      dataIndex: 'balance_hours', 
      key: 'balance_hours',
      width: 90,
      render: (hours: number) => (
        <Tag color={hours < 5 ? 'red' : 'green'}>{hours}课时</Tag>
      )
    },
    { 
      title: '账户余额', 
      dataIndex: 'balance_money', 
      key: 'balance_money',
      width: 100,
      render: (money: number) => `¥${money.toFixed(2)}`
    },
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

  const currentYear = new Date().getFullYear();
  const gradeYears = Array.from({ length: 6 }, (_, i) => currentYear - i);

  const modalFooter = (
    <>
      <Button onClick={() => setModalVisible(false)}>取消</Button>
      <Button type="primary" onClick={handleSubmit}>保存</Button>
    </>
  );

  return (
    <DataPageLayout
      toolbar={
        <>
        <Row gutter={16}>
          <Col span={6}>
            <Statistic title="学生总数" value={students.length} prefix="👨‍🎓" />
          </Col>
          <Col span={6}>
            <Statistic 
              title="总剩余课时" 
              value={studentsWithBalance.reduce((sum, s) => sum + s.balance_hours, 0)} 
              suffix="课时"
            />
          </Col>
          <Col span={6}>
            <Statistic 
              title="总账户余额" 
              value={studentsWithBalance.reduce((sum, s) => sum + s.balance_money, 0)} 
              prefix="¥"
              precision={2}
            />
          </Col>
          <Col span={6}>
            <Statistic 
              title="课时不足5的学生数" 
              value={studentsWithBalance.filter(s => s.balance_hours > 0 && s.balance_hours < 5).length} 
              prefix="⚠️"
              valueStyle={{ color: '#cf1322' }}
            />
          </Col>
        </Row>
        <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between' }}>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleAdd}>添加学生</Button>
        </div>
        </>
      }
      table={
        <Table 
          columns={columns} 
          dataSource={studentsWithBalance} 
          rowKey="id"
          pagination={{ pageSize: 20 }}
          scroll={{ x: 1200 }}
        />
      }
      modalOpen={modalVisible}
      modalTitle={editingStudent ? '编辑学生' : '添加学生'}
      onModalCancel={() => setModalVisible(false)}
      modalWidth={560}
      editorModal
      modalFooter={modalFooter}
      destroyOnClose
      modalContent={
        <Form form={form} layout="vertical" className="editor-form student-editor">
          <Form.Item name="parent_name" hidden>
            <Input />
          </Form.Item>
          <section className="editor-form__details" aria-label="基本信息">
            <div className="editor-form__fields">
              <div>
                <Form.Item name="name" label="姓名" rules={[{ required: true, message: '请输入姓名' }]}>
                  <Input placeholder="输入姓名" />
                </Form.Item>
                <Form.Item name="school" label="学校">
                  <AntSelect
                    mode="tags"
                    maxCount={1}
                    maxTagCount={1}
                    placeholder="搜索或输入学校"
                    allowClear
                    showSearch
                    listHeight={360}
                    popupMatchSelectWidth={false}
                    options={buildSchoolOptions(schools, schoolSearchText)}
                    filterOption={(inputValue, option) =>
                      schoolOptionMatches(inputValue, option?.value ?? option?.label)
                    }
                    onSearch={setSchoolSearchText}
                    onChange={(value) => {
                      const selected = Array.isArray(value) ? value.slice(-1)[0] : value;
                      form.setFieldValue('school', selected ? [normalizeSchoolName(selected)] : []);
                    }}
                    onSelect={(value) => {
                      form.setFieldValue('school', [normalizeSchoolName(value)]);
                      setSchoolSearchText('');
                    }}
                    onBlur={() => {
                      const raw = form.getFieldValue('school');
                      const typed = normalizeSchoolName(Array.isArray(raw) ? raw.slice(-1)[0] : raw || schoolSearchText);
                      form.setFieldValue('school', typed ? [typed] : []);
                      setSchoolSearchText('');
                    }}
                  />
                </Form.Item>
                <Form.Item name="grade_year" label="入学年份" rules={[{ required: true, message: '请选择入学年份' }]}>
                  <Select placeholder="请选择入学年份">
                    {gradeYears.map(year => (
                      <Option key={year} value={year}>{year}级</Option>
                    ))}
                  </Select>
                </Form.Item>
                <Form.Item name="student_source" label="学生来源">
                  <Input placeholder="如家长介绍" />
                </Form.Item>
              </div>
              <div>
                <Form.Item name="source_type" label="生源类型" initialValue={StudentSource.SELF}>
                  <Select placeholder="请选择" onChange={(val) => {
                    if (val !== StudentSource.INSTITUTION) {
                      form.setFieldValue('institution_id', undefined);
                    }
                  }}>
                    <Option value={StudentSource.SELF}>自有生源</Option>
                    <Option value={StudentSource.INSTITUTION}>机构生源</Option>
                  </Select>
                </Form.Item>
                <Form.Item name="institution_id" label="所属机构">
                  <Select
                    placeholder={sourceTypeValue === StudentSource.INSTITUTION ? '请选择机构' : '机构生源可选'}
                    allowClear
                    popupMatchSelectWidth={false}
                    disabled={sourceTypeValue !== StudentSource.INSTITUTION}
                  >
                    {(institutions || []).map(inst => (
                      <Option key={inst.id} value={inst.id}>{inst.name}</Option>
                    ))}
                  </Select>
                </Form.Item>
                <Form.Item name="balance_hours" label="剩余课时" initialValue={0}>
                  <InputNumber min={0} step={0.5} suffix="小时" />
                </Form.Item>
                <Form.Item name="balance_money" label="账户余额" initialValue={0}>
                  <InputNumber min={0} step={100} suffix="元" />
                </Form.Item>
              </div>
            </div>
            <Form.Item name="notes" label="详情" className="editor-form__details-row">
              <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} placeholder="输入详情" />
            </Form.Item>
          </section>

          <div className="editor-form__table-wrap student-editor__contacts">
            <table className="editor-form__table" aria-label="联系方式">
              <thead>
                <tr>
                  <th scope="col">联系人</th>
                  <th scope="col">手机号</th>
                  <th scope="col">微信号</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">{studentLabel}</th>
                  <td>
                    <Form.Item name="phone">
                      <Input inputMode="tel" aria-label={`${studentLabel}手机号`} />
                    </Form.Item>
                  </td>
                  <td>
                    <Form.Item name="student_wechat">
                      <Input aria-label={`${studentLabel}微信号`} />
                    </Form.Item>
                  </td>
                </tr>
                <tr>
                  <th scope="row">{fatherLabel}</th>
                  <td>
                    <Form.Item name="parent_phone">
                      <Input inputMode="tel" aria-label={`${fatherLabel}手机号`} />
                    </Form.Item>
                  </td>
                  <td>
                    <Form.Item name="parent_wechat">
                      <Input aria-label={`${fatherLabel}微信号`} />
                    </Form.Item>
                  </td>
                </tr>
                <tr>
                  <th scope="row">{motherLabel}</th>
                  <td>
                    <Form.Item name="second_parent_phone">
                      <Input inputMode="tel" aria-label={`${motherLabel}手机号`} />
                    </Form.Item>
                  </td>
                  <td>
                    <Form.Item name="second_parent_wechat">
                      <Input aria-label={`${motherLabel}微信号`} />
                    </Form.Item>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </Form>
      }
    />
  );
};

export default StudentList;
