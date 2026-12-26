import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Divider, Modal, Popconfirm, Space, Spin, Tag, Typography } from 'antd';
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

function provider() {
  const client = window.desktopIdentitySessionProvider;
  if (!client?.manageStudy) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
  return client;
}

function describeError(error: unknown) {
  switch (error instanceof Error ? error.message : '') {
    case 'ONLINE_DESKTOP_SESSION_REQUIRED':
    case 'STUDY_ADMIN_REQUIRED':
      return '请联网并使用超级管理员账号重新登录。';
    case 'STUDY_QUESTION_UNAVAILABLE':
      return '请先发布题目并同步到云端。';
    case 'STUDY_VIDEO_NAS_UNAVAILABLE':
      return '暂时无法连接 NAS，请检查存储代理是否在线。';
    case 'STUDY_VIDEO_BUSY':
      return '视频服务正在处理其他请求，请稍后刷新。';
    case 'STUDY_VIDEO_QUOTA_EXCEEDED':
      return '视频存储空间不足，请先检查 NAS 容量。';
    case 'STUDY_VIDEO_MP4_REQUIRED':
    case 'STUDY_VIDEO_LENGTH_INVALID':
      return '视频格式无效或文件不完整，请检查 MP4 文件。';
    case 'STUDY_VIDEO_TOO_LARGE':
    case 'STUDY_VIDEO_INVALID':
      return '请选择不超过 90 MiB 的 MP4 视频。';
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

function QuestionDialog({ id, onClose }: DialogProps) {
  const load = useCallback(() => provider().manageStudy({ resource: 'questions', id, action: 'get' }), [id]);
  const { data, busy, run, pending } = useStudyResource(load);
  const [video, setVideo] = useState<File>();
  const [fileError, setFileError] = useState('');
  const [uploaded, setUploaded] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const select = (file?: File) => {
    const invalid = file && (!/\.mp4$/i.test(file.name) || !file.size || file.size > 90 * 1024 * 1024);
    setUploaded(false);
    setFileError(invalid ? '请选择不超过 90 MiB 的非空 MP4 视频。' : '');
    setVideo(invalid ? undefined : file);
  };
  const upload = () => {
    if (!video) return;
    return run(async () => {
      const updated = await provider().manageStudy({ resource: 'questions', id, action: 'upload', video });
      setVideo(undefined);
      setUploaded(true);
      return updated;
    });
  };
  return (
    <Modal title="试题开放与视频讲解" width={468} open footer={null} maskClosable={false}
      keyboard={!busy} closable={!busy} onCancel={onClose}>
      {!data ? pending : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Typography.Text strong>学生访问　<Tag color={data.shared ? 'green' : 'default'}>{data.shared ? '已开放' : '未开放'}</Tag></Typography.Text>
            <Popconfirm title={data.shared ? '停止向学生展示此题及讲解？' : '向所有已开通账号的学生开放此题及讲解？'}
              okText={data.shared ? '取消开放' : '确认开放'} cancelText="返回"
              onConfirm={() => run(() => provider().manageStudy({ resource: 'questions', id, action: 'share', shared: !data.shared }))}>
              <Button disabled={busy} type={data.shared ? 'default' : 'primary'}>{data.shared ? '取消开放' : '向学生开放'}</Button>
            </Popconfirm>
          </div>
          <Divider style={{ marginBlock: 16 }} />
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <Typography.Text strong>视频讲解　<Tag color={data.hasVideo ? 'blue' : 'default'}>{data.hasVideo ? '已绑定' : '未绑定'}</Tag></Typography.Text>
            <Typography.Text type="secondary">单个 MP4 视频，最大 90 MiB。上传到 NAS 后，学生访问权限保持不变。</Typography.Text>
            <input hidden type="file" accept=".mp4,video/mp4" ref={fileInput}
              onChange={e => { select(e.target.files?.[0]); e.target.value = ''; }} />
            <Space wrap>
              <Button aria-label="选择视频" disabled={busy} icon={<UploadOutlined />} onClick={() => fileInput.current?.click()}>选择视频</Button>
              {data.hasVideo && <Popconfirm title="解除此题与当前视频的关联？" okText="解除绑定" cancelText="取消"
                onConfirm={() => run(() => provider().manageStudy({ resource: 'questions', id, action: 'unbind' }))}>
                <Button danger disabled={busy}>解除绑定</Button>
              </Popconfirm>}
            </Space>
            {data.hasVideo && uploaded && <Typography.Text type="success" role="status">讲解视频已更新</Typography.Text>}
            {fileError && <Typography.Text type="danger">{fileError}</Typography.Text>}
            {video && <>
              <Typography.Text style={{ overflowWrap: 'anywhere' }}>{video.name} · {(video.size / 1048576).toFixed(1)} MiB</Typography.Text>
              {data.hasVideo ? (
                <Popconfirm title="用所选视频替换当前讲解？" okText="替换" cancelText="取消" onConfirm={upload}>
                  <Button type="primary" loading={busy}>上传并替换</Button>
                </Popconfirm>
              ) : <Button type="primary" loading={busy} onClick={upload}>上传并绑定</Button>}
            </>}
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
    <Button aria-label="开放与讲解" className="qb-edit-button" icon={<VideoCameraOutlined />} onClick={() => setOpen(true)}>开放与讲解</Button>
    {open && <QuestionDialog key={id} id={id} onClose={() => setOpen(false)} />}
  </>;
}
