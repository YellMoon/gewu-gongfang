import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Pagination, Space, Table, Tag, Typography } from 'antd';
import { StudyLocalLecture } from './StudyLocalLecture';
import { FolderOpenOutlined } from '@ant-design/icons';
import { describeError, StudyVideoProgress, StudyVideoStatus, uploadStudyVideo } from './StudyManagement';

type Book={sourceType?:'topic'|'exam';id:string;folder:string;sourceFileName:string;lecture:string;videoCount:number;done?:boolean;summary?:string;notes?:string[]};
const { lectureJob,lectureOwnerCheck,solutionIndex } = require('../services/studyLecture.mjs');

type Row = {
  fillAnswer?:boolean; fillExplanation?:boolean; itemIndex: number; label: string; stem: string; action: 'create' | 'fill' | 'keep' | 'review';
  position?: object; hasVideo?: boolean; problem?: string; videoProblem?: string; video?: { id: string; file: string }; outcome?: string;
  choices?: {id: string; file: string}[]; selectionReason?: string; duplicateLabel?: string;
};
type Job = {
  selectVideo(index: number, id: string): Row[];
  prepare(): Promise<{rows: Row[]; warnings: string[]}>;
  submit(report: (value: string) => void, upload: (id: string, batch: {batchId: string; id: string; revision: string}) => Promise<unknown>,
    signal: AbortSignal, name: string): Promise<{ added:number; verified:number; checked:number; unverified:number; rows: Row[]; bound: number; failed: number }>;
};
const labels = { create: '新增', fill: '补答案或解析', keep: '保留', review: '待核对' };
const colors = { create: 'blue', fill: 'cyan', keep: 'default', review: 'orange' };

function problemText(e: unknown) {
  if(e instanceof Error && e.message==='STUDY_LECTURE_PENDING') return '讲义尚未全部核验，已暂停补解析。请继续未完成的任务。';
  const msg = e instanceof Error ? e.message : '';
  if (/STUDY_LECTURE_MANIFEST_INVALID/.test(msg)) return '清单中的文件或题号与讲义不符，请重新生成清单。';
  if (/STUDY_LAN_FILE_CHANGED/.test(msg)) return '文件已变化，请重新生成清单并核对。';
  if (/STUDY_LECTURE_TITLE_INVALID/.test(msg)) return '请填写讲义归属，不能包含路径或换行。';
  if (/STUDY_LECTURE_PLACEMENT_CONFLICT/.test(msg)) return '题目或视频已变化，归属尚未写入。请重新预览。';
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

function PreviewList({notes,title}:{notes:string[];title:string}){
  const [page,setPage]=useState(1);
  const pageSize=20;
  const start=1+(page-1)*pageSize;
  const count=notes.length-1;
  if(!notes.length)return null;
  return <div style={{overflowWrap:'anywhere'}}>
    <Typography.Text>{notes[0]}</Typography.Text>
    {count>0 && <details>
      <summary style={{cursor:'pointer'}}>{title}（{count} 条）</summary>
      <div key={page} style={{maxHeight:180,overflowY:'auto'}}>
        {notes.slice(start,start+pageSize).map((note,i)=><div key={i}>{note}</div>)}
      </div>
      {count>pageSize && <Pagination current={page} pageSize={pageSize} total={count}
        size="small" simple={{readOnly:true}} showSizeChanger={false} onChange={setPage}/>}
    </details>}
  </div>;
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
  const [local,setLocal]=useState(false);
  const [analyzing,setAnalyzing]=useState(false);
  const owner=useRef<()=>unknown>();
  const busy = !!stage || analyzing;
  const [books,setBooks] = useState<Book[]>([]);
  const [title,setTitle] = useState('');
  const [tagReport,setTagReport]=useState('');
  const [analysis,setAnalysis]=useState<{taxonomyNotes:string[];tagNotes:string[]}>();
  const batchIds=useRef(new Set<string>());
  const releaseBook = (id:string) => {
    batchIds.current.delete(id);
    void window.studyLan?.discard(id).catch(()=>undefined);
  };
  const clearBooks=()=>{
    batchIds.current.forEach(releaseBook);
    setBooks([]);
    setAnalysis(undefined);
  };
  const addFolders=async()=>{
    if(active.current || !window.studyLan?.lectureFolders) return;
    const controller=new AbortController();
    active.current=controller;setStage('正在读取批量清单');setError('');
    try {
      const result=await window.studyLan.lectureFolders();
      if(!result) return;
      if(controller.signal.aborted){result.books.forEach(book=>releaseBook(book.id));return;}
      setWarnings(result.warnings);
      if(!result.books.length) {setError(result.warnings.join(' ') || '未找到已确认的讲义。');return;}
      await discard();
      setRows([]);setName('');setReport('');setTagReport('');
      result.books.forEach(book=>batchIds.current.add(book.id));
      if(!books.length)setAnalysis(undefined);
      setBooks(old=>[...old,...result.books]);
    } catch(e){setError(problemText(e));}
    finally{active.current=undefined;setStage('');}
  };
  const runBooks=async(batchBooks=books)=>{
    if(active.current || !window.studyLan) return;
    const controller=new AbortController();
    active.current=controller;setError('');
    const lan=window.studyLan;
    const update=(id:string,patch:Partial<Book>)=>setBooks(prev=>prev.map(b=>b.id===id?{...b,...patch}:b));
    try{
      const checkOwner=lectureOwnerCheck();
      const lectures=batchBooks.filter(b=>!b.sourceType);
      const extras=batchBooks.filter(b=>b.sourceType);
      const queue=[...lectures,...extras];
      const indexByQuestion=extras.length>1 && extras.some(b=>!b.done) ? solutionIndex() : undefined;
      let incomplete=false;
      for(const [index,book] of queue.entries()){
        if(index===lectures.length) {
          if(incomplete) throw new Error('STUDY_LECTURE_PENDING');
          if(indexByQuestion) {
            for(const other of extras) {
              if(controller.signal.aborted) throw new Error('STUDY_LAN_CANCELLED');
              checkOwner();
              setStage('正在检查同题解析是否一致 · '+other.sourceFileName);
              const folder=await lan.lecture(other.id);
              if(!folder) throw new Error('STUDY_LECTURE_MANIFEST_INVALID');
              try {
                if(folder.sourceType!==other.sourceType) throw new Error('STUDY_LECTURE_MANIFEST_INVALID');
                await lectureJob(folder,{solutionIndex:indexByQuestion,collectOnly:true}).prepare();
              } finally { await lan.discard(folder.batchId).catch(()=>undefined); }
            }
          }
        }
        if(book.done)continue;
        if(controller.signal.aborted) throw new Error('STUDY_LAN_CANCELLED');
        checkOwner();
        const stageFor=(text:string)=>setStage('第 '+(index+1)+' / '+batchBooks.length+' 份 · '+text);
        let batch:string|undefined;
        try{
          stageFor('正在核对文件和讲义编号');
          update(book.id,{summary:'正在处理',notes:[]});
          const folder=await lan.lecture(book.id);
          if(!folder) throw new Error('STUDY_LECTURE_MANIFEST_INVALID');
          batch=folder.batchId;
          checkOwner();
          if(controller.signal.aborted) throw new Error('STUDY_LAN_CANCELLED');
          if(folder.sourceType!==book.sourceType) throw new Error('STUDY_LECTURE_MANIFEST_INVALID');
          const task:Job=lectureJob(folder,{solutionIndex:indexByQuestion});
          stageFor('正在与云端题库核对');
          const plan=await task.prepare();
          const result=await task.submit(stageFor,
            (id,clip)=>uploadStudyVideo(id,false,controller.signal,setProgress,clip),controller.signal,book.lecture);
          const problems=result.rows.filter(r=>review(r));
          const count=(action:Row['action'])=>result.rows.filter(r=>r.action===action).length;
          const answers=result.rows.filter(r=>r.action==='fill' && (r.fillAnswer || !r.fillExplanation)).length;
          const explanations=result.rows.filter(r=>r.action==='fill' && r.fillExplanation && r.outcome!=='完工核验未通过').length;
          if(!book.sourceType && result.unverified) incomplete=true;
          const summary=(book.sourceType ? '补解析 '+explanations+'，已核验 '+result.checked :
            '新增 '+count('create')+'，补答案 '+answers+'，补解析 '+explanations+'，保留 '+count('keep')+
            '，归属已核验 '+result.verified+'（新增 '+result.added+'），绑定视频 '+result.bound)+
            (problems.length?'，待核对 '+problems.length:'')+(result.unverified?'，完工核验未通过 '+result.unverified:'')+(result.failed?'，未完成 '+result.failed:'');
          update(book.id,{done:!result.failed && !result.unverified,summary,notes:[...problems.map(r=>r.label+' · '+(r.problem || r.videoProblem || r.outcome)+' · '+r.stem.slice(0,45)),...plan.warnings]});
        } catch(e){
          if(!book.sourceType) incomplete=true;
          update(book.id,{summary:problemText(e),done:false});
          if(controller.signal.aborted || (e instanceof Error && /STUDY_ADMIN_REQUIRED|ONLINE_DESKTOP_SESSION_REQUIRED/.test(e.message)))throw e;
        } finally {
          if(batch) await lan.discard(batch).catch(()=>undefined);
          setProgress(undefined);
        }
      }
    } catch(e){setError(problemText(e));}
    finally {
      active.current=undefined;setStage('');
      void (window as any).dbService?.refreshAuthorityProjection?.({businessOnly:true,notifyConsumers:true})?.catch(()=>undefined);
    }
  };
  const discard = async () => {
    const id = handle.current;
    handle.current = undefined;
    job.current = undefined;
    if (id) await window.studyLan?.discard(id).catch(()=>undefined);
  };
  useEffect(()=>()=>{ active.current?.abort(); batchIds.current.forEach(releaseBook); void discard(); },[]);
  const startLocal=()=>{
    try{
      owner.current=lectureOwnerCheck();
      setLocal(true);
    } catch(e){setError(problemText(e));}
  };
  const ready=(incoming:Book[],notes:string[],taxonomyNotes:string[],tagNotes:string[])=>{
    setAnalysis({taxonomyNotes,tagNotes});
    setLocal(false);setRows([]);setName('');setReport('');setTagReport('');setRetry(false);
    setWarnings(notes);setBooks(incoming);
    incoming.forEach(b=>batchIds.current.add(b.id));
    try {owner.current?.();void runBooks(incoming);}
    catch(e){ setError(problemText(e)); }
  };
  const choose = async () => {
    if (active.current) return;
    setAnalysis(undefined);
    const controller = new AbortController();
    active.current = controller;
    setRows([]); setWarnings([]); setError(''); setReport(''); setName(''); setTagReport(''); setReviewOnly(false); setRetry(false);
    setStage('正在读取 Word 自动编号');
    try {
      await discard();
      if (!window.studyLan?.lecture) throw new Error('STUDY_LAN_UNAVAILABLE');
      const folder = await window.studyLan.lecture();
      if (!folder) return;
      handle.current = folder.batchId;
      if (controller.signal.aborted) return await discard();
      setName(folder.sourceFileName);
      setTitle(folder.sourceFileName.replace(/\.docx$/i,''));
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
    if(!title.trim() || /[\\/\x00-\x1f]/.test(title)){setError(problemText(new Error('STUDY_LECTURE_TITLE_INVALID')));return;}
    const controller = new AbortController();
    active.current = controller;
    setStage('正在检查云端登录'); setReport(''); setError('');
    try {
      const result = await job.current.submit(setStage,
        (id,batch)=>uploadStudyVideo(id,false,controller.signal,setProgress,batch),controller.signal,title);
      setTagReport('已回读 '+result.checked+' 道试题，核验 '+result.verified+' 个讲义归属，新增 '+result.added+' 个。'+(result.unverified?'完工核验未通过 '+result.unverified+' 道，请重试或重新预览。':''));
      setRows(result.rows);
      setRetry(result.failed>0 || result.unverified>0);
      setReport('已处理讲义，成功绑定 '+result.bound+' 个视频'+(result.failed?'，未完成 '+result.failed+' 个。':'。'));
      if (!result.failed && !result.unverified) await discard();
      await (window as any).dbService?.refreshAuthorityProjection?.({businessOnly:true,notifyConsumers:true})
        ?.catch(()=>setWarnings(prev=>[...prev,'题库列表稍后同步，可重新打开查看。']));
    } catch (e) {
      setError(problemText(e)); setRetry(true);
    } finally { active.current=undefined; setStage(''); setProgress(undefined); }
  };
  const review = (r: Row) => (r.action==='review' && !r.duplicateLabel) || !!r.videoProblem || (!!r.outcome && r.outcome!=='已绑定');
  const videos = rows.filter(r=>r.video && !r.hasVideo && r.action!=='review').length;
  const changes = rows.some(r=>r.action==='create'||r.action==='fill'||(r.action==='keep' && r.position)) || videos>0;
  return <Modal open title="讲义入库与视频绑定" width={990} style={{top:16}} styles={{body:{maxHeight:'calc(100vh - 130px)',overflowY:'auto'}}} footer={null} onCancel={close} maskClosable={false} keyboard={!busy} closable={!busy}>
    {local ? <StudyLocalLecture onBack={()=>setLocal(false)} onReady={ready} onBusy={setAnalyzing}/> :
    <Space direction="vertical" size={12} style={{width:'100%'}}>
      <Typography.Text type="secondary">自动处理多份 Word 和录屏，或逐份核对题目与 MP4。保留已有答案和视频，入库后需另行授权学生查看。</Typography.Text>
      <Space wrap>
        {!books.length && !rows.length && (window.studyLan as any)?.localFolders &&
          <Button type="primary" onClick={startLocal} disabled={busy}>本机 Codex 自动处理</Button>}
        <Button onClick={choose} disabled={busy || !!books.length} icon={<FolderOpenOutlined />}>选择讲义文件夹</Button>
        {window.studyLan?.lectureFolders && <Button onClick={addFolders} disabled={busy}>{books.length?'继续添加文件夹':'选择批量清单文件夹'}</Button>}
        {name && <Typography.Text>{name}</Typography.Text>}
      </Space>
      {books.length>0 && <>
        <Typography.Text>共 {books.length} 份资料，{books.reduce((n,b)=>n+b.videoCount,0)} 个视频。先处理讲义，再用题集和试卷补解析。原有答案、解析和视频都会保留。</Typography.Text>
        <Table<Book> size="small" dataSource={books} rowKey="id" pagination={{pageSize:6,showSizeChanger:false,hideOnSinglePage:true}}
          scroll={{x:680,y:270}} columns={[
            {title:'讲义归属',width:300,render:(_,b)=><><strong>{b.lecture}</strong>{b.sourceType && <Tag color="cyan">仅补解析</Tag>}<br/><Typography.Text type="secondary">{b.folder} / {b.sourceFileName}</Typography.Text></>},
            {title:'视频',dataIndex:'videoCount',width:60},
            {title:'处理结果',render:(_,b)=><>{b.summary || '待导入'}{!!b.notes?.length && <details><summary>查看明细（{b.notes.length}）</summary>
              <div style={{maxHeight:140,overflowY:'auto'}}>{b.notes.map((n,i)=><div key={i}>{n}</div>)}</div></details>}</>},
            {title:'操作',width:70,render:(_,b)=><Button size="small" type="link" disabled={busy} onClick={()=>{releaseBook(b.id);setBooks(old=>old.filter(x=>x.id!==b.id));}}>移除</Button>}
          ]}/>
        <Space wrap>
          {books.some(b=>!b.done) && <Button type="primary" disabled={busy} onClick={()=>void runBooks()}>{books.some(b=>b.summary)?'继续未完成讲义':'确认批量入库并绑定'}</Button>}
          <Button disabled={busy} onClick={clearBooks}>清空清单</Button>
          <Typography.Text type="secondary">仅处理清单内的文件。不会自动向学生开放。</Typography.Text>
        </Space>
      </>}
      {rows.length>0 && <div style={{display:'flex',alignItems:'center',gap:8}}>
        <label htmlFor="lecture-title" style={{whiteSpace:'nowrap'}}>讲义归属</label>
        <Input id="lecture-title" value={title} maxLength={240} disabled={busy || retry || !!report} onChange={e=>setTitle(e.target.value)} placeholder="讲义系列 · 专题名称"/>
        <span style={{whiteSpace:'nowrap'}}>自动追加题号</span>
      </div>}
      {busy && <Space><Typography.Text>{stage}</Typography.Text>
        {(rows.length>0 || books.length>0) && <Button size="small" onClick={()=>active.current?.abort()}>停止后续处理</Button>}</Space>}
      {progress && <StudyVideoStatus value={progress} />}
      {error && <Alert type="error" message={error} showIcon />}
      {warnings.some(w=>w.startsWith('文字校对 ·')) && <Typography.Text>{warnings.find(w=>w.startsWith('文字校对 ·'))}</Typography.Text>}
      {analysis && !!books.length && !!(analysis.taxonomyNotes.length || analysis.tagNotes.length) && <>
        <PreviewList notes={analysis.taxonomyNotes} title="查看题型与分类建议"/>
        <PreviewList notes={analysis.tagNotes} title="查看逐题候选标签"/>
        <Typography.Text type="secondary">本次分析未修改分类树，也未写入知识点、模型或解题方法标签。需要执行时，请在格物工坊题库 Skill 中明确要求补充分类或逐题打标。</Typography.Text>
      </>}
      {warnings.length>0 && <details><summary>处理记录与文件提示（{warnings.length}）</summary>
        <div style={{maxHeight:110,overflowY:'auto'}}>{warnings.map((w,i)=><div key={i}>{w}</div>)}</div></details>}
      {report && <Alert showIcon type={retry?'warning':'success'} message={report} description={tagReport} />}
      {!!rows.length && <>
        <Space wrap>
          <strong>共 {rows.length} 题</strong>
          {(Object.keys(labels) as Row['action'][]).map(a=><Tag key={a} color={colors[a]}>{a==='fill' && !rows.some(r=>r.fillExplanation)?'补答案':labels[a]} {rows.filter(r=>r.action===a && !r.duplicateLabel).length}</Tag>)}
          {rows.some(r=>r.duplicateLabel) && <Tag>合并重复 {rows.filter(r=>r.duplicateLabel).length}</Tag>}
          {!report && <span>可绑定 {videos} 个视频</span>}
          <Button type="link" size="small" onClick={()=>setReviewOnly(!reviewOnly)}>{reviewOnly?'显示全部':'只看需核对项'}</Button>
        </Space>
        <Table<Row> size="small" dataSource={reviewOnly?rows.filter(review):rows} rowKey="itemIndex"
          scroll={{x:735,y:'clamp(110px, calc(100vh - 495px), 37vh)'}} pagination={{pageSize:10,showSizeChanger:false,hideOnSinglePage:true}} columns={[
            {title:'讲义编号',dataIndex:'label',width:88},
            {title:'题干',dataIndex:'stem',ellipsis:true},
            {title:'题库处理',width:178,render:(_,r)=>r.duplicateLabel?'与'+r.duplicateLabel+'合并':<><Tag color={colors[r.action]}>{r.action==='fill' ? r.fillExplanation ? r.fillAnswer?'补答案和解析':'补解析' : '补答案' : labels[r.action]}</Tag>{r.problem}</>},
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
    </Space>}
  </Modal>;
}

export function StudyLectureImport() {
  const [open,setOpen] = useState(false);
  return <>
    <Button size="small" icon={<FolderOpenOutlined />} onClick={()=>setOpen(true)}>讲义入库</Button>
    {open && <LectureDialog close={()=>setOpen(false)} />}
  </>;
}
