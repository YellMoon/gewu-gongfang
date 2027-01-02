import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Pagination, Space, Spin, Table, Typography } from 'antd';
import { CheckCircleFilled, FileAddOutlined, FolderOpenOutlined, ExclamationCircleFilled } from '@ant-design/icons';
import { type Book, type Evidence, type ImportKind, localProblem, prepareStudyImport } from './StudyLocalLecture';
import { describeError, provider, StudyVideoProgress, StudyVideoStatus, uploadStudyVideo } from './StudyManagement';
import './StudyLocalLecture.css';

const { lectureJob,lectureOwnerCheck,solutionIndex } = require('../services/studyLecture.mjs');
const { matchRecordingEvidence } = require('../../shared/studyVideoLookup');
type Row = {
  fillAnswer?:boolean; fillExplanation?:boolean; itemIndex: number; label: string; stem: string; action: 'create' | 'fill' | 'keep' | 'review';
  position?: object; hasVideo?: boolean; problem?: string; videoProblem?: string; video?: { id: string; file: string }; outcome?: string;
  choices?: {id: string; file: string}[]; selectionReason?: string; duplicateLabel?: string;
};
type Job = {
  prepare(): Promise<{rows: Row[]; warnings: string[]}>;
  submit(report: (value: string) => void, upload: (id: string, batch: {batchId: string; id: string; revision: string}) => Promise<unknown>,
    signal: AbortSignal, name: string): Promise<{ queued?:number; added:number; verified:number; checked:number; unverified:number; rows: Row[]; bound: number; failed: number }>;
};
function problemText(e: unknown) {
  if(e instanceof Error && e.message==='STUDY_LECTURE_PENDING') return '讲义尚未全部核验，已暂停补解析。请继续未完成的任务。';
  const msg = e instanceof Error ? e.message : '';
  if (/STUDY_LECTURE_MANIFEST_INVALID/.test(msg)) return '资料与上次匹配的题号不符，请重新选择资料并核对。';
  if (/STUDY_LAN_FILE_CHANGED/.test(msg)) return '文件已变化，请重新选择资料并核对。';
  if (/STUDY_LECTURE_TITLE_INVALID/.test(msg)) return '请填写讲义归属，不能包含路径或换行。';
  if (/STUDY_LECTURE_PLACEMENT_CONFLICT/.test(msg)) return '题目或视频已变化，归属尚未写入。请重新预览。';
  if (/STUDY_LECTURE_ARCHIVE/.test(msg)) return '归档尚未完成。检查 NAS 连接后可继续当前批次。';
  if (/QUESTION_IMPORT_PARSE_LOW_SPACE/.test(msg)) return '电脑临时空间不足，请释放空间后重试。';
  if (/STUDY_LECTURE_NO_QUESTIONS/.test(msg)) return '这份 Word 中没有找到可导入的题目。若选中了答案附册，请改选讲义正文。';
  if (/STUDY_LECTURE_TOO_LARGE/.test(msg)) return '单份 DOCX 讲义最大为 128 MiB，请按章节拆分后再导入。';
  if (/QUESTION_IMPORT_INVALID_SOURCE_ARCHIVE/.test(msg)) return '讲义原件分块校验失败，请重新选择完整的 Word 文件。';
  if (/STUDY_LAN_FOLDER_INVALID/.test(msg)) return '请检查所选 Word 和 MP4 是否可读。';
  if (/STUDY_LECTURE_REQUEST_FAILED/.test(msg)) return '云端未能确认该批次，请重试或重新预览。';
  if (/QUESTION_INTAKE|QUESTION_IMPORT/.test(msg)) return '讲义解析或媒体归档未完成，请核对原始文件和 NAS 连接。';
  if (/AUTHORIZATION_CONTEXT|STUDY_ADMIN_REQUIRED/.test(msg)) return '请使用超级管理员账号在线登录。';
  if (/STUDY_LAN_CANCELLED/.test(msg)) return '本次操作已停止，已入库的试题和已绑定的视频会保留。';
  if (/STUDY_NO_MATERIAL/.test(msg)) return '没有发现可处理的 DOCX 或 MP4 文件。';
  if (/STUDY_NOT_RECOGNIZED/.test(msg)) return '没有找到可安全导入的试题或视频片段。';
  return localProblem(e) || describeError(e);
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
type Hooks = {
  signal:AbortSignal; checkOwner:()=>void; setStage:(stage:string)=>void;
  setProgress:(p?:StudyVideoProgress)=>void;
  update:(id:string,patch:Partial<Book>)=>void;
};
function check({signal,checkOwner}:Hooks) {
  if(signal.aborted)throw Error('STUDY_LAN_CANCELLED');
  checkOwner();
}
const review = (r:Row)=>(r.action==='review'&&!r.duplicateLabel)||!!r.videoProblem||!!(r.outcome && r.outcome!=='已绑定');
async function runBooks(batchBooks:Book[],hooks:Hooks) {
  const {setStage,update,setProgress,signal}=hooks;
  const lan=window.studyLan!;
  const importPaper=batchBooks.length>0 && batchBooks.every(b=>b.sourceType);
      const lectures=batchBooks.filter(b=>!b.sourceType);
      const extras=batchBooks.filter(b=>b.sourceType);
      const queue=[...lectures,...extras];
      const indexByQuestion=!importPaper && extras.length>1 && extras.some(b=>!b.done) ? solutionIndex() : undefined;
      let incomplete=false;
      for(const [index,book] of queue.entries()){
        if(index===lectures.length) {
          if(incomplete && extras.length) throw new Error('STUDY_LECTURE_PENDING');
          if(indexByQuestion) {
            for(const other of extras) {
              if(signal.aborted) throw new Error('STUDY_LAN_CANCELLED');
              check(hooks);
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
        if(signal.aborted) throw new Error('STUDY_LAN_CANCELLED');
        check(hooks);
        const stageFor=(text:string)=>setStage('第 '+(index+1)+' / '+batchBooks.length+' 份 · '+text);
        let batch:string|undefined;
        try{
          stageFor('正在核对文件和讲义编号');
          update(book.id,{summary:'正在处理',notes:[]});
          const folder=await lan.lecture(book.id);
          if(!folder) throw new Error('STUDY_LECTURE_MANIFEST_INVALID');
          batch=folder.batchId;
          check(hooks);
          if(signal.aborted) throw new Error('STUDY_LAN_CANCELLED');
          if(folder.sourceType!==book.sourceType) throw new Error('STUDY_LECTURE_MANIFEST_INVALID');
          const task:Job=lectureJob(folder,importPaper?{importPaper:true}:{solutionIndex:indexByQuestion});
          stageFor('正在与云端题库核对');
          const plan=await task.prepare();
          const result=await task.submit(stageFor,
            (id,clip)=>uploadStudyVideo(id,false,signal,setProgress,clip),signal,book.lecture);
          const problems=result.rows.filter(r=>review(r));
          const count=(action:Row['action'])=>result.rows.filter(r=>r.action===action).length;
          const answers=result.rows.filter(r=>r.action==='fill' && (r.fillAnswer || !r.fillExplanation)).length;
          const explanations=result.rows.filter(r=>r.action==='fill' && r.fillExplanation && r.outcome!=='完工核验未通过').length;
          if(!book.sourceType && result.unverified) incomplete=true;
          const summary=(importPaper ? '已核验 '+result.checked+' 题'+(result.queued?'，待同步 '+result.queued:'')+(book.videoCount?'，绑定视频 '+result.bound:'') : book.sourceType ? '补解析 '+explanations+'，已核验 '+result.checked :
            '新增 '+count('create')+'，补答案 '+answers+'，补解析 '+explanations+'，保留 '+count('keep')+
            '，归属已核验 '+result.verified+'（新增 '+result.added+'）'+(book.videoCount?'，绑定视频 '+result.bound:''))+
            (problems.length?'，待核对 '+problems.length:'')+(result.unverified?'，完工核验未通过 '+result.unverified:'')+(result.failed?'，未完成 '+result.failed:'');
          update(book.id,{done:!result.failed && !result.unverified && !result.queued,attention:!!problems.length || !!plan.warnings.length,summary,notes:[...problems.map(r=>r.label+' · '+(r.problem || r.videoProblem || r.outcome)+' · '+r.stem.slice(0,45)),...plan.warnings]});
        } catch(e){
          if(!book.sourceType) incomplete=true;
          update(book.id,{summary:problemText(e),done:false});
          if(signal.aborted || (e instanceof Error && /STUDY_ADMIN_REQUIRED|ONLINE_DESKTOP_SESSION_REQUIRED/.test(e.message)))throw e;
        } finally {
          if(batch) await lan.discard(batch).catch(()=>undefined);
          setProgress(undefined);
        }
      }
}

async function searchBank(evidence:Evidence[],hooks:Hooks,feedback:(name:string,problem?:string)=>void) {
  if(!evidence.length)return;
  check(hooks);
  hooks.setStage('正在题库中检索视频画面里的试题');
  const bank=await window.desktopIdentitySessionProvider!.listCloudQuestions();
  check(hooks);
  const hits=matchRecordingEvidence(evidence,bank);
  for(const [index,hit] of hits.entries()){
    check(hooks);
    const name=hit.record.name;
    if(hit.problem){ feedback(name,hit.problem); continue; }
    hooks.setStage('核对讲解视频 '+(index+1)+' / '+hits.length+' · '+name);
    let batchId:string|undefined;
    try {
      const match=await provider().manageStudy({resource:'questions',action:'folder',selection:hit.selection});
      batchId=match?.batchId;
      check(hooks);
      const row=match?.rows?.[0];
      if(!batchId || !row || row.problem || row.hasVideo || row.review || row.questionId!==hit.selection.questionId){
        feedback(name,match?.warnings?.[0] || '无法确认唯一题目');continue;
      }
      const id=hit.selection.questionId;
      await uploadStudyVideo(id,false,hooks.signal,hooks.setProgress,{batchId,id:row.id});
      check(hooks);
      const state=await provider().manageStudy({resource:'questions',action:'get',id});
      feedback(name,state.hasVideo?undefined:'云端未确认视频绑定');
    }catch(error){
      check(hooks);
      feedback(name,problemText(error));
    }finally{
      if(batchId)await window.studyLan?.discard(batchId).catch(()=>undefined);
      hooks.setProgress();
    }
  }
}

function FolderMark(){
  return <svg className="import-mark" aria-hidden="true" viewBox="0 0 220 145" fill="none">
    <defs>
      <linearGradient id="gw-folder-face" x1="72" y1="68" x2="98" y2="122" gradientUnits="userSpaceOnUse">
        <stop stopColor="#73B1FF"/><stop offset="1" stopColor="#2878F4"/>
      </linearGradient>
      <linearGradient id="gw-file-face" x1="76" y1="16" x2="72" y2="82" gradientUnits="userSpaceOnUse">
        <stop stopColor="white"/><stop offset="1" stopColor="#ECF4FF"/>
      </linearGradient>
    </defs>
    <ellipse cx="110" cy="127" rx="78" ry="7" fill="#D6E8FC" opacity=".6"/>
    <path d="M47 54Q46 45 54 45H87L99 55H161Q170 55 170 64L166 118H54Z" fill="#2361C8"/>
    <g transform="rotate(-11 91 61)">
      <rect x="64" y="15" width="71" height="90" rx="7" fill="url(#gw-file-face)" stroke="#B5D3FA" strokeWidth="1.5"/>
      <rect x="74" y="27" width="20" height="20" rx="4" fill="#296DE0"/>
      <path d="M78 32L81 42L84 35L87 42L90 32" stroke="white" strokeWidth="2" strokeLinejoin="round"/>
      <path d="M100 32H123M100 40H118M76 56H122M76 64H112" stroke="#BAD5FA" strokeWidth="4" strokeLinecap="round"/>
    </g>
    <g transform="rotate(10 148 53)">
      <rect x="116" y="32" width="58" height="44" rx="7" fill="#18AAA9" stroke="#E4FFFD" strokeWidth="2"/>
      <path d="M140 45Q138 44 138 47V61Q138 64 141 62L153 55Q155 54 153 52Z" fill="white"/>
    </g>
    <path d="M44 76Q42 68 51 68H97L109 76H172Q178 76 176 85L169 118Q167 125 159 125H61Q53 125 52 117Z" fill="url(#gw-folder-face)" stroke="#408BF8" strokeWidth="1.5"/>
    <path d="M49 71H95L108 79H172" stroke="white" opacity=".45" strokeWidth="2" strokeLinecap="round"/>
    <path d="M110 112V92M101 101L110 92L119 101" stroke="white" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
    <path d="M30 43H40M35 38V48M182 101H192M187 96V106" stroke="#9BC4FB" strokeWidth="3" strokeLinecap="round"/>
    <circle cx="185" cy="27" r="3" fill="#5AC8BD"/><circle cx="26" cy="90" r="3" fill="#B7D6FB"/>
  </svg>;
}

type Recovery={onPickerActive?:(active:boolean)=>void;restoring?:boolean;recoveryError?:string|null;retryRecovery?:()=>void};
type Analysis=NonNullable<Awaited<ReturnType<typeof prepareStudyImport>>>;
export function StudyLectureImport({onPickerActive,restoring,recoveryError,retryRecovery}:Recovery) {
  const active=useRef<AbortController>();
  const [stage,setStage]=useState('');
  const [selecting,setSelecting]=useState(false);
  const [selection,setSelection]=useState('');
  const [books,setBooks]=useState<Book[]>([]);
  const [warnings,setWarnings]=useState<string[]>([]);
  const [reports,setReports]=useState<string[]>([]);
  const [analysis,setAnalysis]=useState<Analysis>();
  const [error,setError]=useState('');
  const [progress,setProgress]=useState<StudyVideoProgress>();
  const [stopping,setStopping]=useState(false);
  const busy=!!stage;
  const [run,setRun]=useState(0);
  const guard=useRef<()=>void>();
  const held=useRef(new Set<string>());
  const release=()=>{
    for(const id of held.current)void window.studyLan?.discard(id).catch(()=>undefined);
    held.current.clear();
  };
  useEffect(()=>()=>{
    active.current?.abort();
    if(active.current)void window.studyLan?.cancel().catch(()=>undefined);
    active.current=undefined;
    release();
  },[]);
  const stop=()=>{
    active.current?.abort();setStopping(true);
    void window.studyLan?.cancel().catch(()=>undefined);
  };
  const dispatch=async(kind:ImportKind|'retry')=>{
    if(active.current || restoring)return;
    const controller=new AbortController();
    const signal=controller.signal;
    active.current=controller;
    onPickerActive?.(true);
    setError('');setStopping(false);
    const warn=(items:string[])=>setWarnings(prev=>Array.from(new Set([...prev,...items])));
    const update=(id:string,patch:Partial<Book>)=>setBooks(prev=>prev.map(b=>b.id===id?{...b,...patch}:b));
    try{
      const checkOwner=kind==='retry'?guard.current:lectureOwnerCheck();
      if(!checkOwner)throw Error('STUDY_ADMIN_REQUIRED');
      checkOwner();
      const hooks={signal,checkOwner,setStage,update,setProgress};
      if(kind==='retry'){
        setStage('正在重新核对未完成的资料');
        await runBooks(books,hooks);
        return;
      }
      setSelecting(true);
      setStage('正在选择资料');
      const job=await prepareStudyImport(kind,signal,checkOwner,setStage,(docs,videos)=>{
        release();
        guard.current=checkOwner;
        setAnalysis(undefined);setSelecting(false);setWarnings([]);setReports([]);setBooks([]);
        setRun(n=>n+1);
        setSelection([docs?docs+' 份 Word':'',videos?videos+' 个视频':''].filter(Boolean).join(' · '));
      },warn);
      if(!job)return;
      job.books.forEach(b=>held.current.add(b.id));
      setAnalysis(job);setBooks(job.books);
      check(hooks);
      if(job.books.length)await runBooks(job.books,hooks);
      await searchBank(job.unmatched,hooks,(name,problem)=>{
        if(problem)warn([name+' · '+problem]);
        else setReports(prev=>[...prev,name+' · 已找到库内试题并核验视频绑定']);
      });
    }catch(e){setError(problemText(signal.aborted?new Error('STUDY_LAN_CANCELLED'):e));}
    finally{
      if(kind!=='retry')await window.studyLan?.localClear?.().catch(()=>undefined);
      if(signal.aborted && active.current!==controller)release();
      if(active.current===controller)onPickerActive?.(false);
      active.current=undefined;
      setProgress(undefined);setStage('');setSelecting(false);
      if(!signal.aborted)void (window as any).dbService?.refreshAuthorityProjection?.({businessOnly:true,notifyConsumers:true})?.catch(()=>undefined);
    }
  };
  const issues=!!error || warnings.length>0 || books.some(b=>!b.done || b.attention);
  const picker=(kind:ImportKind)=><Button type={kind==='folders'?'primary':'default'} size="large"
    icon={kind==='folders'?<FolderOpenOutlined/>:<FileAddOutlined/>}
    aria-label={kind==='folders'?'选择文件夹':'选择文件'} disabled={busy || restoring}
    onClick={()=>void dispatch(kind)}>{kind==='folders'?'选择文件夹':'选择文件'}</Button>;
  const notice=<div className="import-privacy">自动处理会使用本机 Codex 额度，发送题干片段、小标题和视频抽帧。</div>;
  return <div className="auto-import">
    {!selection && (!busy || selecting) ? <section className="import-landing">
      <FolderMark/>
      <h2>选择要导入的资料</h2>
      <p>讲义、试卷、题集和讲解视频可以一起选。</p>
      <div className="import-pickers">{picker('folders')}{picker('files')}</div>
      <div className="import-hint">支持多选 · 自动包含子文件夹 · 只处理 DOCX 和 MP4</div>
      <div className="import-caption">选好即开始入库。视频会按内容匹配试题，没有视频时只处理文档。</div>
      {notice}
    </section> : <section className="import-run" key={run}>
      <div className="import-run-head">
        <div className="import-title">
          {busy?<Spin/>:issues?<ExclamationCircleFilled style={{color:'#cc791a'}}/>:<CheckCircleFilled style={{color:'#178962'}}/>}
          <div><h2 role="status">{stopping&&busy?'正在停止':busy?stage:error?'处理未完成':issues?'处理结束，有待核对项':'处理完成'}</h2>
          <div className="import-description">{selection}</div></div>
        </div>
        {busy?<Button onClick={stop} disabled={stopping}>停止处理</Button>:
          <Space wrap>{books.some(b=>!b.done)&&<Button onClick={()=>void dispatch('retry')}>重试未完成项</Button>}{picker('folders')}{picker('files')}</Space>}
      </div>
      {progress && <StudyVideoStatus value={progress}/>}
      {books.length>0 && <Table<Book> rowKey="id" size="small" dataSource={books}
        pagination={{pageSize:8,showSizeChanger:false,hideOnSinglePage:true}} columns={[
        {title:'资料',width:'37%',render:(_,b)=><><strong>{b.sourceFileName}</strong><div className="import-description">{b.folder}</div></>},
        {title:'处理结果',render:(_,b)=><>{b.summary || (busy?'等待处理':'未完成')}{!!b.notes?.length &&
          <details><summary>查看明细（{b.notes.length}）</summary>{b.notes.map((v,i)=><div key={i}>{v}</div>)}</details>}</>},
      ]}/>}
      {warnings.length>0 && <PreviewList notes={['文件提示与待核对项（'+warnings.length+'）',...warnings]} title="查看原因"/>}
      {reports.length>0 && <PreviewList notes={['从题库中匹配并核验 '+reports.length+' 个视频',...reports]} title="查看视频"/>}
      {analysis && <>
        {!!analysis.clips.length && <PreviewList notes={['已识别的讲解片段',...analysis.clips]} title="查看匹配明细"/>}
        <PreviewList notes={analysis.proof} title="查看文字校对建议"/>
        <PreviewList notes={analysis.taxonomyNotes} title="查看题型与分类建议"/>
        <PreviewList notes={analysis.tagNotes} title="查看逐题候选标签"/>
      </>}
      {!busy&&notice}
    </section>}
    {error && <Alert showIcon type="error" message={error}/>}
    {restoring && <Alert showIcon type="info" message="正在恢复上次的导入任务"/>}
    {recoveryError && <Alert showIcon type="warning" message={recoveryError} action={<Button onClick={retryRecovery}>重试</Button>}/>}
  </div>;
}
