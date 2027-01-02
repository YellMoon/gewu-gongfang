import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Popconfirm, Space, Table, Tag, Typography } from 'antd';
import { FolderOpenOutlined, VideoCameraOutlined } from '@ant-design/icons';
import { describeError, provider, StudyVideoProgress, StudyVideoStatus, uploadStudyVideo } from './StudyManagement';

type Preview = StudyFolderRow & { key: number };
type Outcome = { status: 'success' | 'error' | 'cancelled'; message: string };
type Batch = { rows: Preview[]; warnings: string[] };

type BindingProps = {
  selection: { id: string; documents: string[]; videos: string[]; videoId?: string };
  onBack: () => void;
  onBusy: (busy: boolean) => void;
};

function previewRows(rows: StudyFolderRow[]): Preview[] {
  const occurrences = new Map<string, number>();
  const keys = (row: StudyFolderRow) => [
    'file:' + row.file.normalize('NFKC').toLowerCase(), 'item:' + row.id, 'question:' + row.questionId,
  ];
  for (const row of rows) {
    for (const key of keys(row)) occurrences.set(key, (occurrences.get(key) || 0) + 1);
  }
  return rows.map((row, key) => {
    const problem = row.problem || (!row.id || !row.questionId || !row.file ? '未匹配到题目'
      : keys(row).some(k => (occurrences.get(k) || 0) > 1) ? '重复匹配，请检查文件' : '');
    return { ...row, key, problem };
  });
}

async function discard(batchId?: string) {
  if (!batchId) return;
  try { await window.studyLan?.discard(batchId); } catch { /* never repeat a binding on a cleanup failure */ }
}

function bindingError(cause: unknown) {
  const reason = cause instanceof Error ? cause.message : '';
  if (/\bSTUDY_(?:LOCAL_CHANGED|LAN_FILE_CHANGED|LECTURE_MANIFEST_INVALID)\b/.test(reason)) {
    return '所选资料已变化或失效，请返回上一步重新选择。';
  }
  if (/\bSTUDY_LAN_FOLDER_INVALID\b/.test(reason)) return '请选择一份 Word 讲义和 1 至 500 个逐题 MP4 视频。';
  if (/\bSTUDY_LECTURE_NO_QUESTIONS\b/.test(reason)) return '没有识别到试题，请检查讲义中的例题和练习题编号。';
  if (/\bSTUDY_VIDEO_CONFLICT\b/.test(reason)) return '预览后题目或视频已变更，请重新匹配。';
  return describeError(cause);
}

function BatchDialog(props: BindingProps | { close: () => void }) {
  const embedded = 'selection' in props ? props : undefined;
  const onBusy = embedded?.onBusy;
  const [source] = useState(embedded?.selection);
  const preview = useRef<AbortController>();
  const session = useRef<string>();
  const active = useRef<AbortController>();
  const mounted = useRef(true);
  const [folder, setFolder] = useState<Batch>();
  const [loading, setLoading] = useState(!!source);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [outcomes, setOutcomes] = useState<Record<number, Outcome>>({});
  const [current, setCurrent] = useState<Preview>();
  const [progress, setProgress] = useState<StudyVideoProgress>();
  const [finished, setFinished] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const rows = folder?.rows || [];
  const selection = new Set(selected);
  const chosen = rows.filter(row => selection.has(row.key) && row.questionId && !row.problem);
  const replacements = chosen.filter(row => row.hasVideo).length;
  const completed = Object.values(outcomes);
  const successes = completed.filter(item => item.status === 'success').length;
  const failures = completed.filter(item => item.status === 'error').length;
  const busy = loading || !!current;

  useEffect(() => { onBusy?.(busy); }, [busy, onBusy]);

  const choose = useCallback(async () => {
    if (preview.current || active.current) return;
    const controller = new AbortController();
    preview.current = controller;
    setLoading(true);
    setError('');
    try {
      const previous = session.current;
      session.current = undefined;
      setFolder(undefined);
      setOutcomes({});
      setSelected([]);
      setFinished(false);
      setCancelled(false);
      await discard(previous);
      if (!mounted.current || controller.signal.aborted) return;
      const batch = await provider().manageStudy({ resource: 'questions', action: 'folder', selection: source });
      if (!batch) return;
      if (!mounted.current || controller.signal.aborted) return await discard(batch.batchId);
      session.current = batch.batchId;
      const next = previewRows(batch.rows);
      setSelected(next.filter(row => !row.problem && !row.hasVideo && !row.review).map(row => row.key));
      setFolder({ rows: next, warnings: batch.warnings });
    } catch (cause) {
      if (!controller.signal.aborted) setError(source ? bindingError(cause) : describeError(cause));
    } finally {
      preview.current = undefined;
      setLoading(false);
    }
  }, [source]);

  useEffect(() => {
    mounted.current = true;
    if (source) void choose();
    return () => {
      mounted.current = false;
      active.current?.abort();
      const batchId = session.current;
      session.current = undefined;
      void discard(batchId);
    };
  }, [choose, source]);

  const start = async () => {
    const batchId = session.current;
    if (!batchId || !chosen.length || active.current || finished) return;
    const transfer = new AbortController();
    active.current = transfer;
    try {
      for (const row of chosen) {
        if (!mounted.current || transfer.signal.aborted) break;
        setCurrent(row);
        let outcome: Outcome;
        try {
          await uploadStudyVideo(row.questionId!, !!row.hasVideo, transfer.signal, setProgress, { batchId, id: row.id });
          outcome = { status: 'success', message: '绑定成功' };
        } catch (cause) {
          if (transfer.signal.aborted || (cause instanceof Error && cause.message.includes('STUDY_LAN_CANCELLED'))) {
            outcome = { status: 'cancelled', message: '已取消' };
            setCancelled(true);
            transfer.abort();
          } else {
            outcome = { status: 'error', message: source ? bindingError(cause) : describeError(cause) };
          }
        }
        setOutcomes(previous => ({ ...previous, [row.key]: outcome }));
      }
    } finally {
      if (session.current === batchId) {
        session.current = undefined;
        await discard(batchId);
      }
      active.current = undefined;
      setProgress(undefined);
      setCurrent(undefined);
      setFinished(true);
    }
  };

  const result = (row: Preview) => {
    const outcome = outcomes[row.key];
    if (outcome) return <Typography.Text type={outcome.status === 'error' ? 'danger' : outcome.status === 'success' ? 'success' : 'secondary'}>{outcome.message}</Typography.Text>;
    if (row.problem) return <Typography.Text type="warning">{row.problem}</Typography.Text>;
    if (current?.key === row.key) return <Tag color="processing">处理中</Tag>;
    if (finished) return <Typography.Text type="secondary">{selection.has(row.key) ? '未执行' : '已跳过'}</Typography.Text>;
    if (row.review) return <Tag color="gold">{row.hasVideo ? '已有讲解 · 核对图文' : '文字匹配 · 请核对图文'}</Tag>;
    return row.hasVideo ? <Tag color="gold">已有讲解</Tag> : <Tag color="blue">唯一匹配</Tag>;
  };
  const submit = <Button type="primary" disabled={!chosen.length || busy} onClick={replacements ? undefined : () => void start()}>绑定所选（{chosen.length}）</Button>;
  const content = (
    <Space direction="vertical" size={14} style={{ width: '100%' }}>
      {source ? <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
        {source.documents[0]} · {source.videos.length} 个视频。按文件名末尾的题号匹配，如「例3.mp4」和「3.mp4」。
        只绑定已有试题，学生访问权限保持不变。
      </Typography.Text> : <Typography.Text type="secondary">请选择包含一份 Word 讲义（.docx）及对应 MP4 的目录。文件名可用「第2讲-例3.mp4」「第2讲-3.mp4」。绑定不会改变学生访问权限。</Typography.Text>}
      <Space wrap>
        {embedded ? <>
          <Button disabled={busy} onClick={embedded.onBack}>返回上一步</Button>
          <Button disabled={!!current} loading={loading} onClick={choose}>{loading ? '正在匹配' : '重新匹配'}</Button>
          {loading && <Button disabled={cancelled} onClick={() => {
            if (!preview.current) return;
            setCancelled(true);
            preview.current.abort();
            void window.studyLan?.cancel().catch(() => undefined);
          }}>{cancelled ? '正在停止' : '取消匹配'}</Button>}
          {cancelled && !loading && !folder && <Typography.Text role="status">已取消匹配</Typography.Text>}
        </> : <Button icon={<FolderOpenOutlined />} aria-label="选择讲义目录" disabled={!!current} loading={loading} onClick={choose}>选择讲义目录</Button>}
        {folder && !finished && !current && (replacements ? (
          <Popconfirm title={`确认替换 ${replacements} 个已有讲解？`} okText="确认绑定" cancelText="返回" onConfirm={() => { void start(); }}>
            {submit}
          </Popconfirm>
        ) : submit)}
        {current && <Button disabled={cancelled} onClick={() => { setCancelled(true); active.current?.abort(); }}>
          {cancelled ? '正在停止' : progress?.phase === 'complete' ? '完成当前项后停止' : '取消批量绑定'}
        </Button>}
        {finished && <Typography.Text role="status">{cancelled ? '已停止' : '已完成'}，成功 {successes} 项，失败 {failures} 项，跳过或取消 {rows.length - successes - failures} 项</Typography.Text>}
      </Space>
      {error && <Alert type="error" showIcon message={error} />}
      {!!folder?.warnings.length && <Alert showIcon type="warning" message={folder.warnings.join('　')} style={{ maxHeight: 84, overflow: 'auto' }} />}
      {current && progress && <div>
        <Typography.Text strong>{completed.length + 1} / {chosen.length}　{current.file}</Typography.Text>
        <StudyVideoStatus value={progress} />
      </div>}
      {folder && <Table<Preview> size="small" dataSource={rows} pagination={{ pageSize: 8, hideOnSinglePage: true, showSizeChanger: false }}
        locale={{ emptyText: '未找到可识别的视频' }} scroll={{ x: 660, y: 325 }}
        rowSelection={{
          selectedRowKeys: selected,
          onChange: keys => setSelected(keys.map(Number)),
          getCheckboxProps: row => ({ disabled: !!row.problem || busy || finished, 'aria-label': '绑定 ' + row.file }),
        }}
        columns={[
          { title: '视频文件', dataIndex: 'file', width: 160, ellipsis: true },
          { title: '讲义位置', dataIndex: 'label', width: 115 },
          { title: '题干摘要', dataIndex: 'stem', render: text => <Typography.Paragraph style={{ margin: 0 }} ellipsis={{ rows: 2, tooltip: text }}>{text || '—'}</Typography.Paragraph> },
          { title: '状态', width: 186, render: (_, row) => result(row) },
        ]} />}
    </Space>
  );
  return 'close' in props ? <Modal title="批量绑定讲解" open width={940} footer={null} maskClosable={false}
    keyboard={!busy} closable={!busy} onCancel={props.close}>{content}</Modal> : content;
}

export function StudyBatchBinding(props: BindingProps) {
  return <BatchDialog key={JSON.stringify(props.selection)} {...props} />;
}

export function StudyBatchVideos({disabled=false}: {disabled?:boolean}) {
  const [open, setOpen] = useState(false);
  return <>
    <Button disabled={disabled} aria-label="批量绑定讲解" icon={<VideoCameraOutlined />} onClick={() => setOpen(true)}>批量绑定讲解</Button>
    {open && <BatchDialog close={() => setOpen(false)} />}
  </>;
}
