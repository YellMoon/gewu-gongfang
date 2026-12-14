import React, { Suspense, useState, useEffect } from 'react';
import { Button, Card, Table, Tag, Empty } from 'antd';
import { LinkOutlined } from '@ant-design/icons';
import ScheduleList from './pages/ScheduleList';
import StudentList from './pages/StudentList';
import TeacherList from './pages/TeacherList';
import CourseList from './pages/CourseList';
import PaymentList from './pages/PaymentList';
import InstitutionManager from './pages/InstitutionManager';
import RevenueStatistics from './pages/RevenueStatistics';
import SystemSettings from './pages/SystemSettings';
import SchoolManager from './pages/SchoolManager';
import RoomManager from './pages/RoomManager';
import PersonalAssets from './pages/PersonalAssets';
import SyncSettings from './pages/SyncSettings';
import OperateLog from './pages/OperateLog';
import ErrorBoundary from './components/ErrorBoundary';
import TodayWorkbench from './pages/TodayWorkbench';
import QuestionBasket from './components/QuestionBasket';
import AppShell from './layout/AppShell';
import { PageKey, isQuestionBasketVisible } from './navigation/appNavigation';
import { NavigationContext, NavigationInput, normalizeNavigationTarget } from './navigation/navigationContext';
import { requestEditorSpaNavigation } from './components/question-editor/questionEditorSession';
import { openDesktopSync } from './components/AuthorityOutboxPanel';
import AuthorityRoleApplicationsPanel from './components/AuthorityRoleApplicationsPanel';

const ScheduleCalendar = React.lazy(() => import('./pages/ScheduleCalendar'));
const QuestionBankTools = React.lazy(() => import('./pages/QuestionBankTools'));
const QuestionBankImport = React.lazy(() => import('./pages/QuestionBankImport'));
const QuestionBankPreview = React.lazy(() => import('./pages/QuestionBankPreview'));
const QuestionBankEdit = React.lazy(() => import('./pages/QuestionBankEdit'));
const QuestionBankPaper = React.lazy(() => import('./pages/QuestionBankPaper'));
const AuditCenter = React.lazy(() => import('./pages/AuditCenter'));
const IdentityDeviceCenter = React.lazy(() => import('./pages/IdentityDeviceCenter'));
const MyAccount = React.lazy(() => import('./pages/MyAccount'));


const PageLoading: React.FC = () => (
  <div style={{ padding: 50, textAlign: 'center', fontSize: 16 }}>
    页面加载中...
  </div>
);

const LazyPage: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ErrorBoundary>
    <Suspense fallback={<PageLoading />}>
      {children}
    </Suspense>
  </ErrorBoundary>
);

const DEFAULT_PAGE: PageKey = 'today';

let dbService: any = null;

const App: React.FC = () => {
  const [currentPage, setCurrentPage] = useState<PageKey>(DEFAULT_PAGE);
  const [questionBankSubject, setQuestionBankSubject] = useState('物理');
  const [financeNavHost, setFinanceNavHost] = useState<HTMLDivElement | null>(null);
  const [calendarTitleHost, setCalendarTitleHost] = useState<HTMLSpanElement | null>(null);
  const [pageContext, setPageContext] = useState<NavigationContext>(undefined);
  const [dbLoaded, setDbLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supportsInPlaceRefresh = ['course-calendar', 'course-info', 'student', 'teacher', 'address', 'school', 'institution', 'payment', 'personal-assets', 'question-bank-preview', 'question-bank-import', 'question-bank-tools', 'question-bank-edit', 'question-bank-paper', 'revenue-statistics', 'schedule-list'].includes(currentPage);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      console.error('Global error:', event.error);
      setError(event.error?.message || '未知错误');
    };
    window.addEventListener('error', handleError);
    return () => window.removeEventListener('error', handleError);
  }, []);

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const input = (event as CustomEvent<NavigationInput>).detail;
      if ((typeof input === 'string' ? input : input.page) === 'cloud-sync') { openDesktopSync(); return; }
      const target = normalizeNavigationTarget(input);
      requestEditorSpaNavigation(() => { if (target.page) {
        setCurrentPage(target.page);
        setPageContext(target.context);
      } }, () => window.confirm('\u5f53\u524d\u8bd5\u9898\u4fee\u6539\u5c1a\u672a\u4fdd\u5b58\uff0c\u786e\u5b9a\u79bb\u5f00\u5417\uff1f'));
    };
    window.addEventListener('navigate-page', onNavigate as EventListener);
    return () => window.removeEventListener('navigate-page', onNavigate as EventListener);
  }, []);

  useEffect(() => {
    const onProjectionRefreshed = () => {
      // UTF-8: these pages read cache in place; remounting discards original history/filters/forms.
      if (!supportsInPlaceRefresh) setRefreshKey(key => key + 1);
    };
    window.addEventListener('authority-projection-refreshed', onProjectionRefreshed);
    return () => window.removeEventListener('authority-projection-refreshed', onProjectionRefreshed);
  }, [supportsInPlaceRefresh]);

  useEffect(() => {
    // UTF-8: render the workbench from the verified local cache immediately; the cloud
    // projection refreshes in the background and pages update via the refreshed event.
    const refreshInPlace = () => {
      (async () => {
        try {
          await dbService.refreshAuthorityProjection({ businessOnly: true });
          await dbService.refreshAuthorityProjection();
        } catch (error) {
          console.warn('Authority projection refresh unavailable; using last verified local cache:', error);
        }
      })();
    };
    const loadDb = async () => {
      try {
        if (!dbService) {
          const dbModule = await import('./services/browserDatabase');
          dbService = dbModule.default;
        }
        (window as any).dbService = dbService;
        console.log('Database service loaded successfully');
        setDbLoaded(true);
        refreshInPlace();
      } catch (error) {
        console.error('Failed to load database service:', error);
        setDbLoaded(true);
      }
    };
    loadDb();
  }, []);

  const navigateTo = (input: NavigationInput) => {
    if ((typeof input === 'string' ? input : input.page) === 'cloud-sync') { openDesktopSync(); return; }
    const target = normalizeNavigationTarget(input);
    requestEditorSpaNavigation(() => { setCurrentPage(target.page); setPageContext(target.context); }, () => window.confirm('\u5f53\u524d\u8bd5\u9898\u4fee\u6539\u5c1a\u672a\u4fdd\u5b58\uff0c\u786e\u5b9a\u79bb\u5f00\u5417\uff1f'));
  };

  const refreshCurrentPage = () => {
    if (currentPage === 'personal-assets') {
      window.dispatchEvent(new Event('personal-finance-refresh'));
      return;
    }
    if (supportsInPlaceRefresh) {
      window.dispatchEvent(new Event(currentPage === 'question-bank-paper' ? 'refresh-paper' : 'authority-projection-refreshed'));
      return;
    }
    setRefreshKey((key) => key + 1);
  };

  const renderPage = () => {
    if (error) {
      return (
        <div style={{ padding: 50, textAlign: 'center', fontSize: 16, color: 'red' }}>
          <h3>系统错误</h3>
          <p>{error}</p>
          <p style={{ fontSize: 12, color: '#666' }}>请刷新页面或重启应用</p>
        </div>
      );
    }

    if (!dbLoaded) {
      return (
        <div style={{ padding: 50, textAlign: 'center', fontSize: 16 }}>
          系统加载中...
        </div>
      );
    }

    switch (currentPage) {
      case 'today': return <TodayWorkbench onNavigate={navigateTo} />;
      case 'course-calendar': return <LazyPage><ScheduleCalendar titleHost={calendarTitleHost} context={pageContext as any} /></LazyPage>;
      case 'schedule-list': return <ScheduleList />;
      case 'course-info': return <CourseList />;
      case 'student': return <StudentList />;
      case 'teacher': return <TeacherList />;
      case 'school': return <SchoolManager />;
      case 'address': return <RoomManager />;
      case 'institution': return <InstitutionManager />;
      case 'payment': return <PaymentList />;
      case 'revenue-statistics': return <RevenueStatistics context={pageContext as any} />;
      case 'question-bank-tools': return <LazyPage><QuestionBankTools onNavigate={navigateTo} context={pageContext as any} /></LazyPage>;
      case 'question-bank-import': return <LazyPage><QuestionBankImport /></LazyPage>;
      case 'question-bank-preview': return <LazyPage><QuestionBankPreview context={pageContext as any} subject={questionBankSubject} /></LazyPage>;
      case 'question-bank-edit': return <LazyPage><QuestionBankEdit subject={questionBankSubject} context={pageContext as any} /></LazyPage>;
      case 'question-bank-audit': return <LazyPage><AuditCenter /></LazyPage>;
      case 'question-bank-paper': return <LazyPage><QuestionBankPaper /></LazyPage>;

      case 'personal-assets': return <PersonalAssets navHost={financeNavHost} />;
      case 'identity-devices': return <LazyPage><IdentityDeviceCenter /></LazyPage>;
      case 'my-account': return <LazyPage><MyAccount context={pageContext as any} /></LazyPage>;
      case 'account-review': return <AuthorityRoleApplicationsPanel embedded />;
      case 'cloud-sync': return <ErrorBoundary><SyncSettings context={pageContext as any} /></ErrorBoundary>;
      case 'system-params': return <SystemSettings />;
      case 'operate-log': return <OperateLog />;
      default: return (
        <div style={{ padding: '200px', textAlign: 'center', color: '#999' }}>
          <h2>「{currentPage}」功能开发中...</h2>
        </div>
      );
    }
  };

  return (
    <AppShell financeNavRef={setFinanceNavHost} calendarTitleRef={setCalendarTitleHost} currentPage={currentPage} onNavigate={navigateTo} onRefresh={refreshCurrentPage} questionBankSubject={questionBankSubject} onQuestionBankSubjectChange={setQuestionBankSubject}>
      <div key={`${currentPage}-${refreshKey}`}>
        {renderPage()}
      </div>
      {currentPage !== 'question-bank-preview' && isQuestionBasketVisible(currentPage) && <QuestionBasket />}
    </AppShell>
  );
};

// ====== 被邀请者管理页面组件 ======
export default App;
