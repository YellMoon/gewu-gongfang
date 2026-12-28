import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Space, Table, Tag, Typography } from 'antd';
import { FolderOpenOutlined } from '@ant-design/icons';
import { describeError, StudyVideoProgress, StudyVideoStatus, uploadStudyVideo } from './StudyManagement';

const { lectureJob } = require('../services/studyLecture.mjs');

type Row = {
  itemIndex: number; label: string; stem: string; action: 'create' | 'fill' | 'keep' | 'review';
  hasVideo?: boolean; problem?: string; videoProblem?: string; video?: { id: string; file: string }; outcome?: string;
  choices?: {id: string; file: string}[]; selectionReason?: string; duplicateLabel?: string;
};
type Job = {
  selectVideo(index: number, id: string): Row[];
  prepare(): Promise<{rows: Row[]; warnings: string[]}>;
  submit(report: (value: string) => void, upload: (id: string, batch: {batchId: string; id: string; revision: string}) => Promise<unknown>,
    signal: AbortSignal): Promise<{ rows: Row[]; bound: number; failed: number }>;
};
const labels = { create: '新增', fill: '补答案', keep: '保留', review: '待核对' };
const colors = { create: 'blue', fill: 'cyan', keep: 'default', review: 'orange' };

function problemText(e: unknown) {
  const msg = e instanceof Error ? e.message : '';
  if (/STUDY_LECTURE_ARCHIVE/.test(msg)) return '归档尚未完成。检查 NAS 连接后可继续当前批次。';
  if (/QUESTION_IMPORT_PARSE_LOW_SPACE/.test(msg)) return '电脑临时空间不足，请释放空间后重试。';
  if (/STUDY_LECTURE_NO_QUESTIONS/.test(msg)) return '这份 Word 中没有找到可导入的题目。若选中了答案附册，请改选讲义正文。';
  if (/STUDY_LECTURE_TOO_LARGE/.test(msg)) return '单份 DOCX 讲义最大为 128 MiB，请按章节拆分后再导入。';
  if (/QUESTION_IMPORT_INVALID_SOURCE_ARCHIVE/.test(msg)) return '讲义原件分块校验失败，请重新选择完整的 Word 文件。';
  if (/STUDY_LAN_FOLDER_INVALID/.test(msg)) return '请选择含 DOCX 讲义的文件夹。每次最多 500 题、500 个视频，请检查讲义与逐题目录是否对应。';
  if (/STUDY_LECTURE_REQUEST_FAILED/.test(msg)) return '云端未能确认该批次，请重试或重新预览。';
  if (/QUESTION_INTAKE|QUESTION_IMPORT/.test(msg)) return '讲义解析或媒体归档未完成，请核对原始文件和 NAS 连接。';
  if (/AUTHORIZATION_CONTEXT|STUDY_ADMIN_REQUIRED/.test(msg)) return '请使用超级管理员账号在线登录。';
  if (/STUDY_LAN_CANCELLED/.test(msg)) return '本次操作已停止，已入库的试题和已绑定的视频会保留。';
  return describeError(e);
}

function LectureDialog({ close }: { close: () => void }) {
  const job = useRef<Job>();
  const handle = useRef<string>();
  const active = useRef<AbortController>();
  const [rows,setRows] = useState<Row[]>([]);
  const [name,setName] = useState('');
  const [warnings,setWarnings] = useState<string[]>([]);
  const [stage,setStage] = useState('');
  const [error,setError] = useState('');
  const [report,setReport] = useState('');
  const [retry,setRetry] = useState(false);
  const [reviewOnly,setReviewOnly] = useState(false);
  const [progress,setProgress] = useState<StudyVideoProgress>();
  const busy = !!stage;
  const discard = async () => {
    const id = handle.current;
    handle.current = undefined;
    job.current = undefined;
    if (id) await window.studyLan?.discard(id).catch(()=>undefined);
  };
  useEffect(()=>()=>{ active.current?.abort(); void discard(); },[]);
  const choose = async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setRows([]); setWarnings([]); setError(''); setReport(''); setName(''); setReviewOnly(false); setRetry(false);
    setStage('正在读取 Word 自动编号');
    try {
      await discard();
      if (!window.studyLan?.lecture) throw new Error('STUDY_LAN_UNAVAILABLE');
      const folder = await window.studyLan.lecture();
      if (!folder) return;
      handle.current = folder.batchId;
      if (controller.signal.aborted) return await discard();
      setName(folder.sourceFileName);
      setStage('正在解析图片、公式和答案，并与云端题库核对');
      const current: Job = lectureJob(folder);
      const plan = await current.prepare();
      if (controller.signal.aborted) return;
      job.current = current;
      setRows(plan.rows); setWarnings(plan.warnings);
    } catch (e) {
      setError(problemText(e));
      await discard();
    } finally { active.current = undefined; setStage(''); }
  };
  const start = async () => {
    if (active.current || !job.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStage('正在检查云端登录'); setReport(''); setError('');
    try {
      const result = await job.current.submit(setStage,
        (id,batch)=>uploadStudyVideo(id,false,controller.signal,setProgress,batch),controller.signal);
      setRows(result.rows);
      setRetry(result.failed>0);
      setReport('已处理讲义，成功绑定 '+result.bound+' 个视频'+(result.failed?'，未完成 '+result.failed+' 个。':'。'));
      if (!result.failed) await discard();
      await (window as any).dbService?.refreshAuthorityProjection?.({businessOnly:true,notifyConsumers:true})
        ?.catch(()=>setWarnings(prev=>[...prev,'题库列表稍后同步，可重新打开查看。']));
    } catch (e) {
      setError(problemText(e)); setRetry(true);
    } finally { active.current=undefined; setStage(''); setProgress(undefined); }
  };
  const review = (r: Row) => (r.action==='review' && !r.duplicateLabel) || !!r.videoProblem || (!!r.outcome && r.outcome!=='已绑定');
  const videos = rows.filter(r=>r.video && !r.hasVideo && r.action!=='review').length;
  const changes = rows.some(r=>r.action==='create'||r.action==='fill') || videos>0;
  return <Modal open title="讲义入库与视频绑定" width={990} style={{top:16}} styles={{body:{maxHeight:'calc(100vh - 130px)',overflowY:'auto'}}} footer={null} onCancel={close} maskClosable={false} keyboard={!busy} closable={!busy}>
    <Space direction="vertical" size={12} style={{width:'100%'}}>
      <Typography.Text type="secondary">选择讲义文件夹。有多份 Word 时再选一份。逐题 MP4 可放在同级或「逐题」子目录，重号时可标为「第2组-例1.mp4」或手选。入库后需另行授权学生查看。</Typography.Text>
      <Space wrap>
        <Button onClick={choose} disabled={busy} icon={<FolderOpenOutlined />}>选择讲义文件夹</Button>
        {name && <Typography.Text>{name}</Typography.Text>}
      </Space>
      {busy && <Space><Typography.Text>{stage}</Typography.Text>
        {rows.length>0 && <Button size="small" onClick={()=>active.current?.abort()}>停止后续处理</Button>}</Space>}
      {progress && <StudyVideoStatus value={progress} />}
      {error && <Alert type="error" message={error} showIcon />}
      {warnings.length>0 && <details><summary>文件提示（{warnings.length}）</summary>
        <div style={{maxHeight:110,overflowY:'auto'}}>{warnings.map((w,i)=><div key={i}>{w}</div>)}</div></details>}
      {report && <Alert showIcon type={retry?'warning':'success'} message={report} />}
      {!!rows.length && <>
        <Space wrap>
          <strong>共 {rows.length} 题</strong>
          {(Object.keys(labels) as Row['action'][]).map(a=><Tag key={a} color={colors[a]}>{labels[a]} {rows.filter(r=>r.action===a && !r.duplicateLabel).length}</Tag>)}
          {rows.some(r=>r.duplicateLabel) && <Tag>合并重复 {rows.filter(r=>r.duplicateLabel).length}</Tag>}
          {!report && <span>可绑定 {videos} 个视频</span>}
          <Button type="link" size="small" onClick={()=>setReviewOnly(!reviewOnly)}>{reviewOnly?'显示全部':'只看需核对项'}</Button>
        </Space>
        <Table<Row> size="small" dataSource={reviewOnly?rows.filter(review):rows} rowKey="itemIndex"
          scroll={{x:735,y:'clamp(110px, calc(100vh - 495px), 37vh)'}} pagination={{pageSize:10,showSizeChanger:false,hideOnSinglePage:true}} columns={[
            {title:'讲义编号',dataIndex:'label',width:88},
            {title:'题干',dataIndex:'stem',ellipsis:true},
            {title:'题库处理',width:178,render:(_,r)=>r.duplicateLabel?'与'+r.duplicateLabel+'合并':<><Tag color={colors[r.action]}>{labels[r.action]}</Tag>{r.problem}</>},
            {title:'讲解视频',width:240,render:(_,r)=><div style={{overflowWrap:'anywhere'}}>{r.choices && !report && !retry && !r.hasVideo && r.action!=='review' ?
                <select aria-label={r.label+'选择视频'} value={r.video?.id || ''} disabled={busy} style={{width:'100%',font:'inherit'}}
                  onChange={e=>{
                    try { if (job.current) setRows(job.current.selectVideo(r.itemIndex,e.target.value)); }
                    catch (err) { setError(problemText(err)); }
                  }}>
                  <option value="">{r.selectionReason}，暂不绑定</option>
                  {r.choices.map(v=><option key={v.id} value={v.id} disabled={rows.some(other=>other!==r && other.video?.id===v.id)}>{v.file}</option>)}
                </select> :
                r.outcome || r.videoProblem || (r.hasVideo?'保留已有视频':r.action==='review'?'暂不绑定':r.video?.file || '—')}</div>}
          ]}/>
        <Space wrap>
          {changes && (!report || retry) && <Button type="primary" loading={busy} onClick={start}>{retry?'继续未完成项':'确认入库并绑定'}</Button>}
          <Button disabled={busy} onClick={close}>关闭</Button>
          <Typography.Text type="secondary">跳过冲突题，保留已有答案和视频。</Typography.Text>
        </Space>
      </>}
    </Space>
  </Modal>;
}

export function StudyLectureImport() {
  const [open,setOpen] = useState(false);
  return <>
    <Button size="small" icon={<FolderOpenOutlined />} onClick={()=>setOpen(true)}>讲义入库</Button>
    {open && <LectureDialog close={()=>setOpen(false)} />}
  </>;
}
