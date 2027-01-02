import type { KnowledgeNode, TaxonomySystem } from '../types';

type Selection = { id: string; videoId?:string; documents: string[]; videos: string[] };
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
const {matchRecordingEvidence}=require('../../shared/studyVideoLookup');
type Evidence={id:string;name:string;quote:string};
export type BankHit={record:Evidence;findWord?:boolean} & (
  {problem:string;selection?:undefined} |
  {selection:{evidenceId:string;questionId:string;stem:string;options:string[]};problem?:undefined}
);
export type ImportKind='files'|'folders';
type Plan={proofreading?:Proofreading;taxonomyNotes?:string[];tagNotes?:string[];id:string;
  books:(Source & {clips:string[]})[];review:string[];unmatchedVideos?:Evidence[]};
export type Book=Source & {id:string;videoCount:number;summary?:string;done?:boolean;notes?:string[];attention?:boolean};
type LocalBridge={
  localFolders(input:{recursive:true;kind:ImportKind}):Promise<{folders:Folder[];tools:Tools;warnings:string[]}|null>;
  localPlan(input:{folders:Selection[];auto:true;proofread:true;taxonomy:Taxonomy}):Promise<Plan>;
  localPlan(input:{id:string;wordLookup:string[]}):Promise<Pick<Plan,'books'|'review'> & {notes:string[]}>;
  localApply(input:{id:string;titles:string[]}):Promise<{books:Book[];warnings:string[]}>;
  discard(id:string):Promise<void>;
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
};
export function localProblem(reason:unknown) {
  const code=String((reason as Error)?.message || reason).match(/STUDY_(?:LOCAL|LAN|LECTURE)_[A-Z_]+/)?.[0];
  return code && errors[code];
}
export async function prepareStudyImport(kind:ImportKind,signal:AbortSignal,checkOwner:()=>void,
    stage:(message:string)=>void,selected:(documents:number,videos:number)=>void,
    warn:(notes:string[])=>void) {
  const lan=window.studyLan as unknown as LocalBridge;
  const check=()=>{
    if(signal.aborted)throw Error('STUDY_LAN_CANCELLED');
    checkOwner();
  };
  check();
  const picked=await lan.localFolders({kind,recursive:true});
  if(!picked)return null;
  check();
  const folders=picked.folders.map(({id,documents,videos})=>({id,documents,videos}))
    .filter(f=>f.documents.length || f.videos.length);
  const count=(key:'documents'|'videos')=>folders.reduce((n,f)=>n+f[key].length,0);
  const documents=count('documents'),videos=count('videos');
  selected(documents,videos);
  warn(picked.warnings);
  if(!folders.length)throw Error('STUDY_NO_MATERIAL');
  stage(videos?'正在识别视频内容并查找对应试题':'正在识别文档类型和试题');
  const plan=await lan.localPlan({folders,auto:true,proofread:true,taxonomy:physicsTaxonomy()});
  check();
  warn(plan.review);
  const evidence=plan.unmatchedVideos || [];
  let hits:BankHit[]=[],wordNotes:string[]=[];
  if(evidence.length){
    stage('正在题库中查找视频对应的试题');
    try {
      const bank=await window.desktopIdentitySessionProvider!.listCloudQuestions();
      check();
      hits=matchRecordingEvidence(evidence,bank);
    } catch(e) {
      check();
      // An unavailable service is not proof that a question is absent.
      if(!plan.books.length)throw e;
      warn(['题库暂时无法查询，未确认的讲解片段请稍后重试。']);
    }
    const misses=hits.filter(h=>h.findWord);
    if(plan.books.length && misses.length){
      stage('正在从 Word 查找原题，疑难匹配交给 AI 核对');
      try {
        const fallback=await lan.localPlan({id:plan.id,wordLookup:misses.map(h=>h.record.id)});
        check();
        plan.books=fallback.books;
        wordNotes=fallback.notes;
        warn(fallback.review);
        hits=hits.filter(h=>!h.findWord);
      } catch {
        check();
        warn(['未能核对视频与 Word 原题，仍会导入已识别的文档和明确匹配的视频。']);
      }
    }
  }
  let books:Book[]=[];
  if(plan.books.length){
    stage(plan.books.some(b=>b.clips?.length)?'正在核验原件并准备逐题视频':'正在核验 Word 原件');
    const built=await lan.localApply({id:plan.id,titles:plan.books.map(b=>b.lecture)});
    try { check(); }
    catch(e) {
      for(const b of built.books) await lan.discard(b.id).catch(()=>undefined);
      throw e;
    }
    books=built.books;
    warn(built.warnings);
  }
  if(!books.length && !hits.length)throw Error('STUDY_NOT_RECOGNIZED');
  return {books,hits,wordNotes,proof:proofNotes(plan.proofreading),taxonomyNotes:plan.taxonomyNotes || [],
    tagNotes:plan.tagNotes || [],clips:plan.books.flatMap(b=>(b.clips||[]).map(c=>b.lecture+' · '+c))};
}
