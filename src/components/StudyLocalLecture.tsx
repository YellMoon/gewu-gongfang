import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Input, Pagination, Space, Tag, Typography } from 'antd';
import { FolderOpenOutlined } from '@ant-design/icons';
import type { KnowledgeNode, TaxonomySystem } from '../types';

type Selection = { id: string; documents: string[]; videos: string[] };
type Folder = Selection & { folder: string };
type Tools = { codexVersion: string; loggedIn: boolean; ffmpeg: boolean };
type Source = { sourceType?: 'exam'|'topic'; lecture: string; folder: string; sourceFileName: string };
type Proofreading = { checked:number; modelChecked:number; truncated:boolean;
  findings:{file:string;group:number;label:string;field:string;kind:string;original:string;suggestion:string;context:string}[] };
function proofNotes(p?: Proofreading) {
  if(!p) return [];
  return [
    '文字校对 · 规则检查 '+p.checked+' 题，模型检查 '+p.modelChecked+' 题，疑点 '+p.findings.length+' 处。保留原文。'+
      (p.truncated?'部分内容或疑点尚未列完。':''),
    ...p.findings.map(f=>f.file+' · '+(f.group>1?'第'+f.group+'组 ':'')+f.label+' '+f.field+' · '+f.kind+
      '「'+f.original+'」'+(f.suggestion?'建议「'+f.suggestion+'」':'建议删去')+' · '+f.context)
  ];
}
type Taxonomy = {
  taxonomy_systems?: Pick<TaxonomySystem,'id'|'name'|'subject'>[];
  taxonomy_nodes?: {id:string;system_id:string;parent_id:string|null;name:string}[];
};
function physicsTaxonomy(): Taxonomy {
  try {
    const db=(window as any).dbService;
    const systems:TaxonomySystem[]=db?.getTaxonomySystems?.('物理') || [];
    const selected=systems.filter(s=>s.subject==='物理' && ['知识点','模型','解题方法'].includes(s.name));
    if(!selected.length || !db?.getTaxonomyNodes)return {};
    const nodes=selected.flatMap(s=>{
      const projected:KnowledgeNode[]=db.getTaxonomyNodes(s.id);
      return projected.map(n=>({id:n.id,system_id:s.id,parent_id:n.parent_id || null,name:n.name}));
    });
    return {taxonomy_systems:selected.map(({id,name,subject})=>({id,name,subject})),taxonomy_nodes:nodes};
  } catch {return {};}
}
type Plan = { confirm?:boolean; proofreading?:Proofreading; taxonomyNotes?:string[]; tagNotes?:string[]; id: string; books: (Source & {clips: string[]})[]; review: string[] };
type Book = Source & { id: string; videoCount: number };
type LocalBridge = {
  localFolders(input: {recursive:boolean}): Promise<{folders: Folder[]; tools: Tools; warnings: string[]} | null>;
  localPlan(input: {folders: (Selection & {protectedDocuments?: string[]})[]; proofread:boolean; taxonomy:Taxonomy}): Promise<Plan>;
  localApply(input: {id: string; titles: string[]}): Promise<{books: Book[]; warnings: string[]}>;
  localClear(): Promise<void>;
  cancel(): Promise<unknown>;
  discard?(id: string): Promise<unknown>;
};
export type ReviewFolder = NonNullable<Awaited<ReturnType<NonNullable<Window['studyLan']>['lecture']>>>;
type Props = {
  onReady: (books: Book[], warnings: string[], taxonomyNotes:string[], tagNotes:string[], confirm?:boolean) => void;
  onReview: (folder: ReviewFolder, title?: string) => void;
  checkOwner: () => void;
  onBusy: (busy: boolean) => void;
};

const errors: Record<string,string> = {
  STUDY_ADMIN_REQUIRED: '请使用超级管理员身份重新登录，再选择资料。',
  STUDY_LECTURE_NO_QUESTIONS: '没有识别到讲义试题，请检查文档和自动编号。',
  STUDY_LAN_FOLDER_INVALID: '无法核对这份讲义，请检查 Word 和所选视频。',
  STUDY_LOCAL_CODEX_MISSING: '找不到 Codex。请安装 Codex 桌面应用或 Codex CLI，再重新选择文件夹。',
  STUDY_LOCAL_CODEX_LOGIN: '请先通过本机 Codex CLI 登录（codex login），再重新分析。',
  STUDY_LOCAL_FFMPEG_MISSING: '找不到 FFmpeg。请安装或设置 GEWU_FFMPEG 指向可执行文件，再重启格物工坊。',
  STUDY_LOCAL_SCAN_FULL: '扫描范围过大，未添加本次目录。请分批选择，最多扫描 1 万个目录、20 万个条目，可列出 2048 个资料目录、3 万个文件。',
  STUDY_LOCAL_PLAN_FAILED: '分析未完成。请检查所选讲义和录屏，或分批重试。',
  STUDY_LOCAL_BUILD_FAILED: '成片生成失败。请检查原片、磁盘空间和目录写入权限。',
  STUDY_LECTURE_BATCH_FULL: '单批讲义过多，请减少本次选择的文件后重试。',
  STUDY_LOCAL_CHANGED: '文件或计划已变化，请重新选择文件夹并分析。',
  STUDY_LAN_CANCELLED: '已停止处理，本次未开始入库。',
};
function describe(reason: unknown) {
  const code = String((reason as Error)?.message || reason).match(/STUDY_(?:LOCAL|LAN|LECTURE)_[A-Z_]+/)?.[0];
  return (code && errors[code]) || '无法处理所选文件，请重新选择或重试。';
}
const validTitle = (s: string) => !!s.trim() && s.trim().length<=240 &&
  !/[\\/\p{Cc}\p{Cs}\u2028\u2029]/u.test(s) && !/^(?:\.{1,2}|[a-z]:.*)$/iu.test(s.trim());
const columns: React.CSSProperties = { display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(295px,100%),1fr))',gap:14 };
const panel: React.CSSProperties = { maxHeight:'clamp(160px, 42vh, 420px)',overflowY:'auto',border:'1px solid #e5e7eb',borderRadius:8 };
const categories = ['documents','videos'] as const;

function FileChoices({folder,kind,selected,busy,onChange}: {
  folder: Folder; kind: typeof categories[number]; selected: string[]; busy: boolean;
  onChange: (files:string[])=>void;
}) {
  const [page,setPage]=useState(1);
  const files=folder[kind], pageSize=16;
  const label=kind==='documents'?'讲义':'视频';
  return <div role="group" aria-label={folder.folder+label}>
    {!files.length && <Typography.Text type="secondary">{kind==='documents'?'请在此目录加入对应的 DOCX 后重新选择。':'无视频，可单独入库讲义。'}</Typography.Text>}
    {files.length>pageSize && <Space wrap>
      <Typography.Text type="secondary">{label}已选 {selected.length} / {files.length}</Typography.Text>
      <Pagination current={page} pageSize={pageSize} total={files.length} simple={{readOnly:true}}
        size="small" showSizeChanger={false} onChange={setPage}/>
    </Space>}
    {files.slice((page-1)*pageSize,page*pageSize).map(file=><div key={file}>
      <Checkbox disabled={busy} checked={selected.includes(file)}
        onChange={e=>onChange(e.target.checked ? [...selected,file] : selected.filter(n=>n!==file))}>{file}</Checkbox>
    </div>)}
  </div>;
}

export function StudyLocalLecture({onReady,onReview,checkOwner,onBusy}: Props) {
  const bridge=window.studyLan as unknown as LocalBridge | undefined;
  const [folders,setFolders]=useState<Folder[]>([]);
  const [recursive,setRecursive]=useState(true);
  const [folderPage,setFolderPage]=useState(1);
  const pageSize=8;
  const offset=(folderPage-1)*pageSize;
  const visibleFolders=folders.slice(offset,offset+pageSize);
  const [selection,setSelection]=useState<Selection[]>([]);
  const [tools,setTools]=useState<Tools>();
  const [warnings,setWarnings]=useState<string[]>([]);
  const [titles,setTitles]=useState<Record<string,string>>({});
  const [report,setReport]=useState<string[]>([]);
  const [editNames,setEditNames]=useState(false);
  const [error,setError]=useState('');
  const [stage,setStage]=useState('');
  const active=useRef<AbortController>();
  const busy=!!stage;
  const selected=selection.filter(row=>row.documents.length);
  const total=(kind: 'documents'|'videos')=>selected.reduce((n,s)=>n+s[kind].length,0);
  const overLimit=selected.length>64 || total('documents')>512;
  const skip=folders.flatMap((folder,i)=>selection[i].videos.length && !selection[i].documents.length ?
    [folder.folder+' 未选讲义，将跳过该目录的视频。'] : []);
  const sources=overLimit ? [] : folders.flatMap((folder,i)=>selection[i].documents.map(file=>({
    folder:folder.folder,file,key:JSON.stringify([folder.folder,file]),
  })));
  const distinct=new Set(sources.map(s=>s.key)).size===sources.length;
  const invalid=sources.some(({key})=>titles[key]?.trim() && !validTitle(titles[key]));
  const notes=[...warnings,...skip,...report];
  useEffect(()=>()=>{
    if(active.current){
      active.current.abort();
      void bridge?.cancel().catch(()=>undefined);
    }
    void bridge?.localClear().catch(()=>undefined);
  },[bridge]);

  const run=async(message:string,action:(api: LocalBridge, signal:AbortSignal)=>Promise<void>)=>{
    if (active.current || !bridge) return;
    const controller=new AbortController();
    active.current=controller;
    setError(''); setReport([]); setStage(message); onBusy(true);
    try {
      checkOwner();
      await action(bridge,controller.signal);
      if (controller.signal.aborted) setError(errors.STUDY_LAN_CANCELLED);
    } catch (e) {
      setError(controller.signal.aborted ? errors.STUDY_LAN_CANCELLED : describe(e));
    } finally {
      active.current=undefined;
      setStage(''); onBusy(false);
    }
  };
  const add=()=>run('正在读取文件夹',async(api,signal)=>{
    const result=await api.localFolders({recursive});
    if (!result || signal.aborted) return;
    const seen=new Set(folders.map(f=>f.id));
    const added=result.folders.filter(f=>!seen.has(f.id) && seen.add(f.id));
    if(added.length)setFolderPage(Math.floor(folders.length/pageSize)+1);
    setTools(result.tools);
    setWarnings(prev=>[...new Set([...prev,...result.warnings])]);
    setFolders(prev=>[...prev,...added]);
    setSelection(prev=>[...prev,...added.map(f=>({id:f.id,documents:[],videos:[]}))]);
  });
  const review=()=>run('正在读取 Word 自动编号',async(api,signal)=>{
    if (!window.studyLan || sources.length!==1 || invalid) return;
    const folder=await window.studyLan.lecture(selected[0]);
    if (!folder) return;
    try {
      if (signal.aborted) {
        await api.discard?.(folder.batchId);
        return;
      }
      checkOwner();
      active.current=undefined;
      onReview(folder,titles[sources[0].key]?.trim());
    } catch(e) {
      await api.discard?.(folder.batchId).catch(()=>undefined);
      throw e;
    }
  });
  const start=()=>run('正在分析所选文件，自动匹配题目与录屏',async(api,signal)=>{
    if (!selected.length || invalid || overLimit) return;
    const folderNames=new Map(folders.map(f=>[f.id,f.folder]));
    const plan=await api.localPlan({folders:selected.map(s=>{
      const protectedDocuments=s.documents.filter(file=>distinct && titles[JSON.stringify([folderNames.get(s.id),file])]?.trim());
      return protectedDocuments.length?{...s,protectedDocuments}:s;
    }),proofread:true,taxonomy:physicsTaxonomy()});
    if (signal.aborted) return;
    const notes=[...proofNotes(plan.proofreading),...plan.review];
    const suggestions=plan.taxonomyNotes || [];
    const tagNotes=plan.tagNotes || [];
    setReport([...notes,...suggestions,...tagNotes.slice(0,1)]);
    if (!plan.books.length) {
      setError('没有可处理的讲义，请调整所选文件。');
      return;
    }
    const names=plan.books.map(book=>{
      const key=JSON.stringify([book.folder,book.sourceFileName]);
      return (!book.sourceType && distinct && titles[key]?.trim()) || book.lecture;
    });
    if (!names.every(validTitle)) {
      setError('讲义归属无效，请展开「自定义讲义归属」后修改。');
      return;
    }
    setStage('正在核验原件、准备成片和入库文件');
    checkOwner();
    const result=await api.localApply({id:plan.id,titles:names});
    if (signal.aborted) {
      for (const b of result.books) await api.discard?.(b.id).catch(()=>undefined);
      return;
    }
    if (!result.books.length) {
      setReport([...notes,...suggestions,...tagNotes.slice(0,1),...result.warnings]);
      setError('没有可入库的讲义。');
      return;
    }
    const clips=plan.books.flatMap((b,i)=>b.clips.map(clip=>names[i]+' · '+clip));
    // Opening the import queue unmounts this panel. It must not cancel the
    // newly started queue as part of cleaning up this screen's input plan.
    active.current=undefined;
    onReady(result.books,[...new Set([...warnings,...skip,...notes,...result.warnings]),...clips],suggestions,tagNotes,plan.confirm);
  });
  const stop=()=>{
    if (!active.current || active.current.signal.aborted) return;
    active.current.abort(); setStage('正在停止处理');
    void bridge?.cancel().catch(()=>undefined);
  };

  return <div style={{display:'grid',gap:9,overflowWrap:'anywhere',minWidth:0,gridTemplateColumns:'minmax(0,1fr)'}}>
    <Space wrap>
      <Button type={folders.length?'default':'primary'} icon={<FolderOpenOutlined/>} disabled={busy || !bridge?.localFolders} onClick={add}>
        {folders.length?'继续添加文件夹':'选择资料文件夹'}</Button>
      <Checkbox checked={recursive} disabled={busy} onChange={e=>setRecursive(e.target.checked)}>包含所有子文件夹</Checkbox>
    </Space>
    {!bridge?.localFolders && <Alert type="error" showIcon message="无法选择本机资料，请在新版格物工坊桌面端打开。"/>}
    <Typography.Text type="secondary">可多选或分次添加文件夹。勾选要处理的 Word 文档和 MP4 视频，已有匹配会自动核对。忽略 PDF，完整副本只处理一次，不同版本分别保留。</Typography.Text>
    <Typography.Text>自动识别讲义、题集和试卷。讲义用于入库，题集和试卷只为同题补解析，可跨目录匹配。视频只匹配同目录讲义。</Typography.Text>
      {tools && <Space wrap size={4}>
        <Tag color={tools.codexVersion?'blue':'default'}>{tools.codexVersion?'Codex '+tools.codexVersion:'未检测到 Codex'}</Tag>
        {tools.codexVersion && <Tag color={tools.loggedIn?'green':'orange'}>{tools.loggedIn?'已登录':'请通过 Codex CLI 登录'}</Tag>}
        <Tag color={tools.ffmpeg?'green':'default'}>{tools.ffmpeg?'FFmpeg 可用':'未检测到 FFmpeg'}</Tag>
      </Space>}
      {!!folders.length && <>
        <Space wrap size="large">
          {categories.map(k=>{
            const size=folders.reduce((n,f)=>n+f[k].length,0);
            const count=selection.reduce((n,s)=>n+s[k].length,0);
            return <Checkbox key={k} disabled={busy || !size} checked={!!size && count===size} indeterminate={count>0 && count<size}
              onChange={e=>setSelection(selection.map((s,i)=>({...s,[k]:e.target.checked ? folders[i][k] : []})))}>
              全选{k==='documents'?'讲义、题集和试卷':'视频'}（{count}/{size}）</Checkbox>;
          })}
        </Space>
        <Space wrap>
          <Typography.Text type="secondary">资料文件夹已选 {selected.length} / {folders.length}</Typography.Text>
          {folders.length>pageSize && <>
            <Pagination current={folderPage} pageSize={pageSize} total={folders.length} simple={{readOnly:true}}
              size="small" showSizeChanger={false} onChange={setFolderPage}/>
            <Button size="small" disabled={busy} onClick={()=>setSelection(selection.map((s,i)=>
              i>=offset && i<offset+pageSize ? {id:s.id,documents:folders[i].documents,videos:folders[i].videos} : s))}>全选本页资料和视频</Button>
          </>}
        </Space>
        {overLimit && <Alert type="warning" showIcon message="每批最多选择 64 个文件夹、512 份 Word 资料，请减少勾选或分批处理。"/>}
        <div key={folderPage} style={panel}>
          {visibleFolders.map((f,index)=>{
            const i=offset+index;
            return <div key={f.id} style={{padding:'10px 14px',borderTop:index?'1px solid #eee':undefined}}>
            <strong>{f.folder}</strong>
            <div style={{...columns,marginTop:6}}>
              {categories.map(k=><FileChoices key={k} folder={f} kind={k} selected={selection[i][k]} busy={busy}
                onChange={files=>setSelection(selection.map((s,j)=>i===j?{...s,[k]:files}:s))}/>)}
            </div>
          </div>;})}
        </div>
      </>}
    {!!sources.length && (distinct ? <details onToggle={e=>setEditNames(e.currentTarget.open)}>
      <summary style={{cursor:'pointer'}}>自定义讲义归属（可选）</summary>
      <div style={{maxHeight:150,overflowY:'auto',paddingTop:8}}>
        {editNames && sources.map(s=><label key={s.key} style={{...columns,alignItems:'center',paddingBottom:6}}>
          <span>{s.folder} / {s.file}</span>
          <Input aria-label={s.file+'讲义归属'} disabled={busy} value={titles[s.key] || ''} maxLength={240}
            placeholder="留空自动识别，题号自动追加" onChange={e=>setTitles({...titles,[s.key]:e.target.value})}/>
        </label>)}
      </div>
    </details> : <Typography.Text type="secondary">所选讲义有重名目录和文件，将使用自动识别的归属。可分批处理以单独指定归属。</Typography.Text>)}
    {invalid && <Typography.Text type="danger">请填写 240 字以内的讲义归属，不含路径或换行。</Typography.Text>}
    {!!notes.length && <details open={notes.length<=3 || !!error}>
      <summary style={{cursor:'pointer'}}>文件提示与待核对项（{notes.length}）</summary>
      <div style={{maxHeight:112,overflowY:'auto'}}>{notes.map((text,i)=><div key={i}>{text}</div>)}</div>
    </details>}
    {error && <Alert type="error" showIcon message={error}/>}
    {!!folders.length && <Typography.Text type="secondary">自动处理会补题、标记讲义归属并上传绑定。保留已有答案和视频，跳过不确定的匹配，入库后不自动向学生开放。</Typography.Text>}
    {!!folders.length && <Typography.Text>自动处理时，已登录的 Codex 会接收所选试题的中文片段，遇到未识别的题型还会发送所选讲义的小标题和题干片段，拆分视频时会发送题干摘要和抽帧，使用本机账号额度。未登录时仅做本地规则校对。</Typography.Text>}
    {!!folders.length && <Typography.Text type="secondary">根据讲义小标题分析题型，逐题预览知识点、模型和解题方法标签。桌面端只列建议，不修改分类树，也不写入这三类标签。</Typography.Text>}
    {busy ? <Space><Typography.Text role="status">{stage}</Typography.Text>
      <Button disabled={active.current?.signal.aborted} onClick={stop}>停止处理</Button></Space>
      : !!folders.length && <Space wrap>
        <Button type="primary" disabled={!selected.length || invalid || overLimit} onClick={start}>开始自动处理</Button>
        {sources.length===1 && <Button disabled={invalid} onClick={review}>逐题核对后入库</Button>}
        <Typography.Text>将处理 {total('documents')} 份 Word 资料、{total('videos')} 个视频。</Typography.Text>
      </Space>}
  </div>;
}
