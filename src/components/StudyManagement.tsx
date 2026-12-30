import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Divider, Modal, Popconfirm, Progress, Space, Spin, Tag, Typography } from 'antd';
import { CopyOutlined, UploadOutlined, VideoCameraOutlined } from '@ant-design/icons';
import { readDesktopAuthorizationSession } from '../services/desktopAuthorizationSession.mjs';

function studyAdminAvailable() {
  try {
    return !!window.desktopIdentitySessionProvider?.manageStudy
      && readDesktopAuthorizationSession().authContext.activeRole === 'super_admin';
  } catch {
    return false;
  }
}

export function useStudyAdmin() {
  const [available, setAvailable] = useState(studyAdminAvailable);
  useEffect(() => {
    const refresh = () => setAvailable(studyAdminAvailable());
    refresh();
    window.addEventListener('desktop-identity-session-ready', refresh);
    return () => window.removeEventListener('desktop-identity-session-ready', refresh);
  }, []);
  return available;
}

export function provider() {
  const client = window.desktopIdentitySessionProvider;
  if (!client?.manageStudy) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
  return client;
}

export function describeError(error: unknown) {
  // Electron wraps rejection codes in a longer message which may contain a private path.
  const reason = error instanceof Error ? error.message : '';
  switch (reason.match(/\b(?:STUDY_[A-Z0-9_]+|ONLINE_DESKTOP_SESSION_REQUIRED)\b/)?.[0]) {
    case 'ONLINE_DESKTOP_SESSION_REQUIRED':
    case 'STUDY_ADMIN_REQUIRED':
      return '请联网并使用超级管理员账号重新登录。';
    case 'STUDY_QUESTION_UNAVAILABLE':
      return '请先发布题目并同步到云端。';
    case 'STUDY_VIDEO_UNAVAILABLE':
    case 'STUDY_VIDEO_NAS_UNAVAILABLE':
      return '暂时无法连接 NAS，请检查存储代理是否在线。';
    case 'STUDY_VIDEO_BUSY':
      return '视频服务正在处理其他请求，请稍后刷新。';
    case 'STUDY_VIDEO_QUOTA_EXCEEDED':
      return '视频存储空间不足，请先检查 NAS 容量。';
    case 'STUDY_VIDEO_MP4_REQUIRED':
    case 'STUDY_VIDEO_LENGTH_INVALID':
      return '视频格式无效或文件不完整，请检查 MP4 文件。';
    case 'STUDY_LAN_FOLDER_INVALID':
      return '目录中需要一份 Word 讲义（.docx）和对应的 MP4 视频。';
    case 'STUDY_LAN_LECTURE_INVALID':
      return '无法解析 Word 讲义中的编号，请检查文件格式。';
    case 'STUDY_VIDEO_INTEGRITY_FAILED':
    case 'STUDY_LAN_INTEGRITY':
      return '视频校验失败，请检查 NAS 中的文件。';
    case 'STUDY_VIDEO_CONFLICT':
      return '预览后题目或视频已变更，请重新选择讲义目录。';
    case 'STUDY_BINDING_CHANGED':
      return '讲解绑定已变动，请重新核对后操作。';
    case 'STUDY_LAN_UNAVAILABLE':
      return '无法连接家中的 NAS，请检查局域网连接和共享目录权限。';
    case 'STUDY_LAN_CANCELLED':
      return '已取消上传。';
    case 'STUDY_LAN_LOW_SPACE':
      return 'NAS 可用空间不足，请释放空间后重试。';
    case 'STUDY_LAN_FILE_CHANGED':
      return '源文件已更改，请重新选择视频。';
    case 'STUDY_VIDEO_INVALID':
      return '无法校验文件，请重新选择有效的 MP4 视频。';
    default:
      return '未能确认云端状态，请检查连接后刷新。';
  }
}

// Refreshing after a failed write must only read the server state, never replay the write.
function useStudyResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const run = useCallback(async (operation: () => Promise<T>, writing = true) => {
    const current = ++generation.current;
    setBusy(writing);
    setError('');
    try {
      const next = await operation();
      if (current === generation.current) setData(next);
    } catch (e) {
      if (current === generation.current) {
        setData(undefined);
        setError(describeError(e));
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void run(load, false);
    return () => { generation.current++; };
  }, [load, run]);
  const pending = error
    ? <Alert type="error" showIcon message={error} action={<Button onClick={() => run(load, false)}>刷新</Button>} />
    : <div style={{ paddingBlock: 24, textAlign: 'center' }}><Spin /></div>;
  return { data, busy, run, pending };
}

type DialogProps = { id: string; onClose: () => void };

function StudentDialog({ id, name, onClose }: DialogProps & { name: string }) {
  const load = useCallback(() => provider().manageStudy({ resource: 'students', id, action: 'get' }), [id]);
  const { data, busy, run, pending } = useStudyResource(load);
  const [copyStatus, setCopyStatus] = useState('');
  const account = data?.account;
  const change = (action: 'create' | 'reset' | 'enable' | 'disable') => {
    setCopyStatus('');
    return run(() => provider().manageStudy({ resource: 'students', id, action }));
  };
  const copy = async () => {
    if (!account || !data?.initialPassword) return;
    try {
      await navigator.clipboard.writeText(`https://physicsedu.xyz/cloud-business/study/\n账号：${account.login}\n初始密码：${data.initialPassword}`);
      setCopyStatus('已复制账号和初始密码');
    } catch {
      setCopyStatus('无法访问剪贴板，请手动选择并复制。');
    }
  };
  return (
    <Modal title={`网站账号 · ${name}`} width={436} open footer={null} maskClosable={false}
      keyboard={!busy} closable={!busy} onCancel={onClose}>
      {!data ? pending : !account ? (
        <Space direction="vertical" size={16}>
          <Typography.Text>开通后，学生可登录网站搜索已开放的试题并观看讲解，无法查看课表。</Typography.Text>
          <Button type="primary" loading={busy} onClick={() => change('create')}>生成账号和密码</Button>
        </Space>
      ) : (
        <Space direction="vertical" size={14} style={{ width: '100%' }}>
          <Space wrap>
            <Typography.Text type="secondary">登录账号</Typography.Text>
            <Typography.Text strong style={{ userSelect: 'text' }}>{account.login}</Typography.Text>
            <Tag color={account.enabled ? 'green' : 'default'}>{account.enabled ? '已启用' : '已停用'}</Tag>
            {account.mustChange && <Tag color="gold">待修改密码</Tag>}
          </Space>
          <Typography.Text>昵称　{account.nickname || '尚未设置'}</Typography.Text>
          {data.initialPassword && (
            <Alert type="info" message={<Typography.Text style={{ userSelect: 'text' }}>初始密码　<strong>{data.initialPassword}</strong></Typography.Text>}
              description={<Space direction="vertical" size={8}>
                <span>密码仅显示一次。请单独交给该学生，首次登录后需修改密码。</span>
                <Button aria-label="复制账号和密码" icon={<CopyOutlined />} onClick={copy}>复制账号和密码</Button>
                {copyStatus && <span role="status">{copyStatus}</span>}
              </Space>} />
          )}
          <Space wrap>
            <Popconfirm title="重置该学生的网站密码？" description="原密码将失效，请将新密码交给该学生。"
              okText="重置" cancelText="取消" onConfirm={() => change('reset')}>
              <Button disabled={busy}>重置密码</Button>
            </Popconfirm>
            {account.enabled ? (
              <Popconfirm title="停用该学生的网站账号？" okText="停用" cancelText="取消" onConfirm={() => change('disable')}>
                <Button disabled={busy} danger>停用账号</Button>
              </Popconfirm>
            ) : <Button disabled={busy} type="primary" onClick={() => change('enable')}>启用账号</Button>}
          </Space>
        </Space>
      )}
    </Modal>
  );
}

export type StudyVideoProgress = {
  phase: 'permission' | 'select' | 'hash' | 'write' | 'complete' | 'cancelling';
  percent: number;
};

const phaseLabels = {
  permission: '正在确认题目权限',
  select: '正在读取 MP4 视频',
  hash: '正在校验源文件',
  write: '正在写入并校验 NAS 文件',
  complete: '正在确认讲解绑定',
  cancelling: '正在取消',
};

export function StudyVideoStatus({ value }: { value: StudyVideoProgress }) {
  return <div role="status">
    <Typography.Text>{phaseLabels[value.phase]}</Typography.Text>
    {(value.phase === 'hash' || value.phase === 'write') &&
      <Progress percent={value.percent} size="small" status="active" format={percent => `${percent}%`} />}
  </div>;
}

export async function uploadStudyVideo(
  id: string, replace: boolean, signal: AbortSignal, progress: (value: StudyVideoProgress) => void,
  batch?: { batchId: string; id: string; revision?: string },
) {
  const lan = window.studyLan;
  if (!lan?.onProgress || !lan.cancel) throw new Error('STUDY_LAN_UNAVAILABLE');
  if (signal.aborted) throw new Error('STUDY_LAN_CANCELLED');
  let stage: StudyVideoProgress['phase'] = 'permission';
  progress({ phase: stage, percent: 0 });
  const cancel = () => {
    if (stage === 'select' || stage === 'write') {
      void Promise.resolve().then(() => lan.cancel()).catch(() => undefined);
    }
  };
  const unsubscribe = lan.onProgress(({ phase, done, total }) => {
    if (signal.aborted || (stage !== 'select' && stage !== 'write') || (phase !== 'hash' && phase !== 'write')
      || !Number.isSafeInteger(done) || !Number.isSafeInteger(total) || done < 0 || total < 1 || done > total) return;
    progress({ phase, percent: Math.floor(done / total * 100) });
  });
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await provider().manageStudy({
      resource: 'questions', id, action: 'upload', replace, signal, batch,
      onStage: next => {
        stage = next;
        if (!signal.aborted) progress({ phase: next, percent: 0 });
      },
    });
  } finally {
    signal.removeEventListener('abort', cancel);
    unsubscribe();
  }
}

const studyDisplay = require('../../shared/studyQuestionDisplay');

function QuestionDialog({ id, onClose }: DialogProps) {
  const load = useCallback(() => provider().manageStudy({ resource: 'questions', id, action: 'get' }), [id]);
  const { data, busy, run, pending } = useStudyResource(load);
  // Only the GET response carries lecture placements. Share and media
  // mutations return just the two status flags and leave placements unchanged.
  const update = (operation: Parameters<typeof run>[0]) => run(async () => ({ ...data, ...await operation() }));
  const labels = data?.lecturePlacements?.map(item => studyDisplay.lecturePlacementLabel(item) as string).filter(Boolean);
  const [progress, setProgress] = useState<StudyVideoProgress>();
  const [notice, setNotice] = useState('');
  const active = useRef<AbortController>();
  useEffect(() => () => { active.current?.abort(); }, []);
  const cancel = () => {
    if (!active.current) return;
    setProgress({ phase: 'cancelling', percent: 0 });
    active.current.abort();
  };
  const upload = () => {
    if (busy || active.current) return;
    setNotice('');
    void update(async () => {
      const transfer = new AbortController();
      active.current = transfer;
      try {
        const updated = await uploadStudyVideo(id, !!data?.hasVideo, transfer.signal, setProgress);
        setNotice('讲解视频已更新');
        return updated;
      } catch (error) {
        if (error instanceof Error && error.message.includes('STUDY_LAN_CANCELLED') && data) {
          setNotice('已取消上传');
          return data;
        }
        throw error;
      } finally {
        active.current = undefined;
        setProgress(undefined);
      }
    });
  };
  return (
    <Modal title="试题管理" width={500} open footer={null} maskClosable={false}
      keyboard={!busy} closable={!busy} onCancel={onClose}>
      {!data ? pending : (
        <>
          {labels && <>
            <Typography.Text strong>讲义归属</Typography.Text>
            {labels.length ? (
              <ul aria-label="讲义归属" style={{ listStyle: 'none', margin: '8px 0 0', padding: 0,
                display: 'grid', gap: 6, maxHeight: 192, overflowY: 'auto' }}>
                {labels.map((label, index) => (
                  <li key={index} style={{ minWidth: 0 }}>
                    <Tag color="blue" style={{ margin: 0, whiteSpace: 'normal', overflowWrap: 'anywhere',
                      maxWidth: '100%', paddingBlock: 2, fontSize: 14 }}>{label}</Tag>
                  </li>
                ))}
              </ul>
            ) : <Typography.Text type="secondary">　暂无关联讲义</Typography.Text>}
            <Divider style={{ marginBlock: 16 }} />
          </>}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Typography.Text strong>学生访问　<Tag color={data.shared ? 'green' : 'default'}>{data.shared ? '已开放' : '未开放'}</Tag></Typography.Text>
            <Popconfirm title={data.shared ? '停止向学生展示此题及讲解？' : '向所有已开通账号的学生开放此题及讲解？'}
              okText={data.shared ? '取消开放' : '确认开放'} cancelText="返回"
              onConfirm={() => update(() => provider().manageStudy({ resource: 'questions', id, action: 'share', shared: !data.shared }))}>
              <Button disabled={busy} type={data.shared ? 'default' : 'primary'}>{data.shared ? '取消开放' : '向学生开放'}</Button>
            </Popconfirm>
          </div>
          <Divider style={{ marginBlock: 16 }} />
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <Typography.Text strong>视频讲解　<Tag color={data.hasVideo ? 'blue' : 'default'}>{data.hasVideo ? '已绑定' : '未绑定'}</Tag></Typography.Text>
            <Typography.Text type="secondary">请在家中局域网选择 MP4，视频直接写入 NAS。上传不改变学生访问权限。</Typography.Text>
            {progress ? (
              <Space direction="vertical" size={8} style={{ width: '100%' }} role="status">
                <StudyVideoStatus value={progress} />
                {(progress.phase === 'hash' || progress.phase === 'write') && <Button onClick={cancel}>取消上传</Button>}
              </Space>
            ) : (
              <Space wrap>
                {data.hasVideo ? <>
                  <Popconfirm title="选择新视频并替换当前讲解？" okText="选择视频" cancelText="取消" onConfirm={upload}>
                    <Button type="primary" aria-label="替换视频" disabled={busy} icon={<UploadOutlined />}>替换视频</Button>
                  </Popconfirm>
                  <Popconfirm title="解除此题与当前视频的关联？" okText="解除绑定" cancelText="取消"
                    onConfirm={() => {
                      setNotice('');
                      return update(() => provider().manageStudy({ resource: 'questions', id, action: 'unbind' }));
                    }}>
                    <Button danger disabled={busy}>解除绑定</Button>
                  </Popconfirm>
                </> : <Button type="primary" aria-label="上传视频" disabled={busy} icon={<UploadOutlined />} onClick={upload}>上传视频</Button>}
              </Space>
            )}
            {notice && <Typography.Text type={notice === '已取消上传' ? 'secondary' : 'success'} role="status">{notice}</Typography.Text>}
          </Space>
        </>
      )}
    </Modal>
  );
}

export function StudyStudentButton({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="link" onClick={() => setOpen(true)}>网站账号</Button>
    {open && <StudentDialog key={id} id={id} name={name} onClose={() => setOpen(false)} />}
  </>;
}

export function StudyQuestionButton({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button aria-label="讲义、视频与开放" className="qb-edit-button" icon={<VideoCameraOutlined />} onClick={() => setOpen(true)}>讲义、视频与开放</Button>
    {open && <QuestionDialog key={id} id={id} onClose={() => setOpen(false)} />}
  </>;
}
