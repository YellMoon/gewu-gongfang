import React from 'react';
import {
  AppstoreOutlined,
  BankOutlined,
  BarChartOutlined,
  BookOutlined,
  CalendarOutlined,
  CloudSyncOutlined,
  DatabaseOutlined,
  DollarOutlined,
  FileProtectOutlined,
  FileTextOutlined,
  FileWordOutlined,
  HomeOutlined,
  LaptopOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  TeamOutlined,
  ToolOutlined,
  UploadOutlined,
  UserOutlined,
} from '@ant-design/icons';

export type PageKey =
  | 'today'
  | 'course-calendar' | 'schedule-list' | 'course-info'
  | 'school' | 'address' | 'institution'
  | 'question-bank-tools' | 'question-bank-import' | 'question-bank-preview' | 'question-bank-edit' | 'question-bank-paper' | 'question-bank-audit'
  | 'payment' | 'revenue-statistics' | 'personal-assets'
  | 'teacher' | 'student' | 'identity-devices' | 'my-account' | 'account-review'
  | 'system-params' | 'operate-log'
  | 'cloud-sync';

export interface NavItem {
  key: PageKey;
  label: string;
  description?: string;
  icon: React.ReactNode;
}

export interface NavGroup {
  key: string;
  label: string;
  icon: React.ReactNode;
  items: NavItem[];
}

export const questionBankPages: PageKey[] = [
  'question-bank-tools',
  'question-bank-import',
  'question-bank-preview',
  'question-bank-edit',
  'question-bank-paper',
  'question-bank-audit',
];

export const isQuestionBasketVisible = (page: PageKey): boolean =>
  questionBankPages.includes(page) && page !== 'question-bank-edit';

export const todayNavItem: NavItem = {
  key: 'today',
  label: '今日工作台',
  description: '处理今日提醒和常用入口',
  icon: <AppstoreOutlined />,
};

const baseNavGroups: NavGroup[] = [
  {
    key: 'academic',
    label: '教务',
    icon: <CalendarOutlined />,
    items: [
      { key: 'course-calendar', label: '课程表', description: '查看和维护排课日历', icon: <CalendarOutlined /> },
      { key: 'schedule-list', label: '排课列表', description: '按列表管理排课记录', icon: <FileTextOutlined /> },
      { key: 'course-info', label: '课程信息', description: '维护课程基础资料', icon: <BookOutlined /> },
    ],
  },
  {
    key: 'question-bank',
    label: '题库',
    icon: <DatabaseOutlined />,
    items: [
      { key: 'question-bank-tools', label: '试题导入', description: '选择文件或文件夹，自动导入试题并匹配讲解视频', icon: <ToolOutlined /> },
      { key: 'question-bank-preview', label: '题库', description: '检索题目内容', icon: <FileTextOutlined /> },
      { key: 'question-bank-edit', label: '编辑与打标', description: '编辑试题并逐题或批量关联体系节点', icon: <BookOutlined /> },
      { key: 'question-bank-paper', label: '组卷', description: '从题篮生成试卷', icon: <FileWordOutlined /> },
    ],
  },
  {
    key: 'finance',
    label: '财务',
    icon: <DollarOutlined />,
    items: [
      { key: 'payment', label: '缴费', description: '登记和查询缴费记录', icon: <DollarOutlined /> },
      { key: 'revenue-statistics', label: '费用统计', description: '查看收入统计数据', icon: <BarChartOutlined /> },
      { key: 'personal-assets', label: '生活账单', description: '查看账户收支、余额与账单', icon: <DatabaseOutlined /> },
    ],
  },
  {
    key: 'resources',
    label: '资源',
    icon: <TeamOutlined />,
    items: [
      { key: 'school', label: '学校或联盟', description: '维护学校或联盟资源', icon: <BankOutlined /> },
      { key: 'address', label: '上课地址', description: '维护教室与上课地点', icon: <HomeOutlined /> },
      { key: 'institution', label: '机构', description: '维护合作机构资料', icon: <TeamOutlined /> },
      { key: 'teacher', label: '老师', description: '管理老师档案', icon: <TeamOutlined /> },
      { key: 'student', label: '学生', description: '管理学生档案', icon: <UserOutlined /> },
    ],
  },
  {
    key: 'system-data',
    label: '账户与管理',
    icon: <SettingOutlined />,
    items: [
      { key: 'my-account', label: '我的', icon: <UserOutlined /> },
      { key: 'account-review', label: '账号申请审核', icon: <SafetyCertificateOutlined /> },
      { key: 'operate-log', label: '操作日志', description: '查看系统操作记录', icon: <FileProtectOutlined /> },
    ],
  },
];

export const identityDeviceNavItem: NavItem = {
  key: 'identity-devices',
  label: String.fromCodePoint(0x8eab, 0x4efd, 0x4e0e, 0x8bbe, 0x5907),
  description: '管理登录设备与账号申请', // UTF-8: no manual device authorization.
  icon: <LaptopOutlined />,
};

export const navGroups: NavGroup[] = baseNavGroups;

const legacyQuestionBankItems: Record<PageKey, NavItem> = {
  'my-account': { key: 'my-account', label: '我的', icon: <UserOutlined /> },
  'account-review': { key: 'account-review', label: '账号申请审核', icon: <SafetyCertificateOutlined /> },
  'identity-devices': identityDeviceNavItem,
  'question-bank-import': { key: 'question-bank-import', label: '试题导入', description: '导入题库文档和试题', icon: <UploadOutlined /> },
  'question-bank-edit': { key: 'question-bank-edit', label: '编辑与打标', description: '编辑试题并关联体系节点', icon: <BookOutlined /> },
  'question-bank-audit': { key: 'question-bank-audit', label: '审核中心', description: '审核题库变更与内容', icon: <SafetyCertificateOutlined /> },
  today: todayNavItem,
  'course-calendar': { key: 'course-calendar', label: '课程表', icon: <CalendarOutlined /> },
  'schedule-list': { key: 'schedule-list', label: '排课列表', icon: <FileTextOutlined /> },
  'course-info': { key: 'course-info', label: '课程信息', icon: <BookOutlined /> },
  school: { key: 'school', label: '学校或联盟', icon: <BankOutlined /> },
  address: { key: 'address', label: '上课地址', icon: <HomeOutlined /> },
  institution: { key: 'institution', label: '机构', icon: <TeamOutlined /> },
  'question-bank-tools': { key: 'question-bank-tools', label: '试题导入', icon: <ToolOutlined /> },
  'question-bank-preview': { key: 'question-bank-preview', label: '题库', icon: <FileTextOutlined /> },
  'question-bank-paper': { key: 'question-bank-paper', label: '组卷', icon: <FileWordOutlined /> },
  payment: { key: 'payment', label: '缴费', icon: <DollarOutlined /> },
  'revenue-statistics': { key: 'revenue-statistics', label: '费用统计', icon: <BarChartOutlined /> },
  'personal-assets': { key: 'personal-assets', label: '生活账单', icon: <DatabaseOutlined /> },
  teacher: { key: 'teacher', label: '老师', icon: <TeamOutlined /> },
  student: { key: 'student', label: '学生', icon: <UserOutlined /> },
  'system-params': { key: 'system-params', label: '系统参数', icon: <SettingOutlined /> },
  'operate-log': { key: 'operate-log', label: '操作日志', icon: <FileProtectOutlined /> },
  'cloud-sync': { key: 'cloud-sync', label: '云同步', icon: <CloudSyncOutlined /> },
};

export const findNavItem = (pageKey: PageKey): NavItem => {
  if (pageKey === 'today') {
    return todayNavItem;
  }
  for (const group of navGroups) {
    const item = group.items.find((navItem) => navItem.key === pageKey);
    if (item) {
      return item;
    }
  }
  return legacyQuestionBankItems[pageKey];
};

export const findOpenGroup = (pageKey: PageKey): string => {
  if (pageKey === 'today') {
    return '';
  }
  if (pageKey.startsWith('question-bank-')) {
    return 'question-bank';
  }
  const group = navGroups.find((navGroup) => navGroup.items.some((item) => item.key === pageKey));
  return group?.key || '';
};
