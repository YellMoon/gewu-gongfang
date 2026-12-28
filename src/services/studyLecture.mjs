import { createDesktopQuestionImportClient } from './desktopQuestionImportClient.mjs';
import { readDesktopAuthorizationSession } from './desktopAuthorizationSession.mjs';
import { resolveDesktopIdentityBaseUrl } from './managedSyncConfig.mjs';

const invalid = () => new Error('STUDY_LAN_LECTURE_INVALID');
const normalized = text => String(text || '').replace(/<\/?(?:span|i|p|br|strong|em|b|sup|sub|font|u|img)\b[^>]*>/gi,'')
  .replace(/&nbsp;|\s/gu,'').replace(/&#x27;|&#39;/g,"'").replace(/&quot;/g,'"')
  .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')
  .replace(/＋/g,'+').replace(/－/g,'-');
const key = q => q.kind + ':' + q.number;
const changes = row => row.action === 'create' || row.action === 'fill';
const validTarget = row => typeof row.questionId === 'string' && !!row.questionId &&
  typeof row.hasVideo === 'boolean' && /^[a-f0-9]{64}$/.test(row.revision);
const checkMatches = (matches, count, applied) => {
  if (!Array.isArray(matches) || matches.length !== count || matches.some((row,i) =>
    row?.itemIndex !== i || !['create','fill','keep','review'].includes(row.action) ||
    (row.action !== 'review' && (applied || row.action !== 'create') && !validTarget(row)))) throw invalid();
  return matches;
};

export function planRows(folder, candidates, matches) {
  checkMatches(matches,candidates.length,false);
  const warnings = [...folder.warnings];
  const modern = folder.questions.some(q=>q.lecture_source) || candidates.some(x=>x.candidate.lecture_source);
  const validSource = s => Number.isSafeInteger(s?.paragraph) && s.paragraph>0 && /^[a-f0-9]{64}$/.test(s.hash);
  const byPosition = new Map(), candidateCounts = new Map(), groups = new Map(), counts = new Map();
  const ordered = [...folder.questions].sort((a,b)=>(a.lecture_source?.paragraph||0)-(b.lecture_source?.paragraph||0));
  for (const q of ordered) {
    const k=key(q), p=q.lecture_source?.paragraph;
    counts.set(k,(counts.get(k)||0)+1);
    groups.set(q,q.group || counts.get(k));
    if (p) byPosition.set(p,byPosition.has(p) ? null : q);
  }
  for (const {candidate} of candidates) {
    const p=candidate.lecture_source?.paragraph;
    if (p) candidateCounts.set(p,(candidateCounts.get(p)||0)+1);
  }
  const videos = new Map();
  for (const video of folder.videos) {
    const k = key(video);
    if (!counts.has(k) || (video.group && !ordered.some(q=>key(q)===k && groups.get(q)===video.group))) {
      warnings.push('讲义中没有「'+video.file+'」对应的题号或分组。');
      continue;
    }
    videos.set(k,[...(videos.get(k) || []),video]);
  }
  const aligned = folder.questions.length === candidates.length;
  if (!modern && !aligned) warnings.push('编号与题目数量不一致，本次只处理题目，不绑定视频。');
  const rows = matches.map((match,index) => {
    const c = candidates[index].candidate, s=c.lecture_source;
    const q = modern ? byPosition.get(s?.paragraph) : aligned && folder.questions[index];
    const stem = normalized(c.stem);
    const unique = modern && validSource(s) && candidateCounts.get(s.paragraph)===1;
    const unindexed = unique && s.kind==='unindexed' && s.number==null && !byPosition.has(s.paragraph);
    const numbered = q && (q.kind==='example' ? c.source_type==='example' : q.kind==='exercise' && c.source_type==='practice') &&
      (modern ? unique && s.hash===q.lecture_source.hash && key(s)===key(q) && key(q.lecture_source)===key(q)
        : stem && stem === normalized(q.stem));
    const row={...match,stem:stem.slice(0,200)};
    if (unindexed) return {...row,label:'未编号',video:null};
    if (!numbered) return {...row,label:'—',videoProblem:'编号未核准',video:null,
      ...(modern ? {action:'review',problem:'原文位置与题目不一致，请核对'} : {})};
    const k=key(q), group=groups.get(q), repeated=counts.get(k)>1;
    const files=(videos.get(k)||[]).filter(file=>!file.group || file.group===group);
    const label=(q.kind==='example'?'例':'练习')+q.number+(repeated || group>1?'（第'+group+'组）':'');
    const ambiguous = files.length>1 || (repeated && files.length===1 && !files[0].group);
    if (!ambiguous) return {...row,label,video:files[0]};
    const problem=files.length>1?'多个同号视频':'题号重复';
    return {...row,label,video:null,...(row.action!=='review' && !row.hasVideo ?
      {choices:files,videoProblem:problem,selectionReason:problem} : {})};
  });
  for (const row of rows) {
    if (Number.isInteger(row.duplicateOf) && rows[row.duplicateOf]?.action!=='review') {
      row.duplicateLabel=rows[row.duplicateOf]?.label;
    }
  }
  return {rows,warnings};
}

export const willBind = row => !!row.video && row.action !== 'review' && !row.hasVideo && !row.videoProblem;

// One job is bound to one online owner session. Never persist credentials, filenames or question text in a queue.
export function lectureJob(folder, deps={}) {
  const session = deps.session || readDesktopAuthorizationSession;
  const actor = () => {
    const s = session();
    if (s?.authContext?.activeRole !== 'super_admin' || !s.authorization) throw new Error('STUDY_ADMIN_REQUIRED');
    return s;
  };
  const first = actor();
  let parsed, rows, subset, pending, archive, applied = false, uploading = false;
  const bound = new Set();
  const ensure = () => {
    const now = actor();
    if (now.authorization !== first.authorization || now.authContext.deviceId !== first.authContext.deviceId)
      throw new Error('STUDY_ADMIN_REQUIRED');
    return now;
  };
  const client = deps.client || createDesktopQuestionImportClient({}, {readSession:ensure});
  async function post(action,body) {
    const current = ensure();
    const response = await (deps.fetch || globalThis.fetch)(resolveDesktopIdentityBaseUrl()+'/api/business/study/lecture/'+action,{
      method:'POST',headers:{Authorization:current.authorization,'Content-Type':'application/json','x-device-id':current.authContext.deviceId},
      redirect:'error',body:JSON.stringify(body), signal:AbortSignal.timeout(240000)
    });
    if ([401,403].includes(response.status)) throw new Error('STUDY_ADMIN_REQUIRED');
    if (!response.ok) throw new Error('STUDY_LECTURE_REQUEST_FAILED');
    const result = await response.json();
    ensure();
    if (!result.ok) throw invalid();
    if (action === 'status') {
      if (result.task?.taskId !== body.taskId) throw invalid();
      return result.task;
    }
    return result.matches;
  }
  async function prepare() {
    if (rows) throw invalid();
    const {sourceFileName,bytes} = folder;
    parsed = await client.parseFromWord({sourceType:'lecture',sourceFileName,bytes});
    const matches = await post('preview',{candidates:parsed.candidates});
    const plan = planRows(folder,parsed.candidates,matches);
    rows = plan.rows;
    pending = rows.filter(changes).map(row=>row.itemIndex);
    if (pending.length) {
      subset = {...parsed,candidates:pending.map(i=>parsed.candidates[i]),mediaBytes:pending.map(i=>parsed.mediaBytes[i])};
    }
    parsed = null;
    return plan;
  }
  async function submit(progress,upload,stop) {
    if (!rows || uploading) throw invalid();
    uploading=true;
    const checkpoint = () => {
      ensure();
      if (stop?.aborted) throw new Error('STUDY_LAN_CANCELLED');
    };
    async function awaitArchive(taskId, submitted) {
      const deadline = Date.now()+10*60*1000;
      while (Date.now()<deadline) {
        checkpoint();
        const state = await post('status',{taskId});
        checkpoint();
        if (/failed|cancelled|rejected|expired|quarantined/.test(state.status)) break;
        progress('正在校验讲义和题目媒体 '+state.verifiedCount+' / '+state.mediaCount);
        if (state.sourceStorageState==='verified' && state.verifiedCount>=submitted) return;
        await (deps.wait || (()=>new Promise(resolve=>setTimeout(resolve,3000))))();
      }
      throw new Error('STUDY_LECTURE_ARCHIVE');
    }
    try {
      checkpoint();
      if (pending.length && !applied) {
        progress('正在归档讲义和题目图片');
        if (archive) {
          archive=await client.read(archive.taskId);
          if (archive.status==='quarantined' && archive.phase==='encrypted_relay_expired') {
            archive=null;
            subset={...subset};
          }
        }
        if (!archive) {
          try {
            archive = await client.createFromParsed({sourceType:'lecture',sourceFileName:folder.sourceFileName,bytes:folder.bytes,
              sourceMimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              parsed:subset,metadata:{studyLecture:true}},{awaitArchive,checkpoint});
          } catch (e) { if (e.task) archive=e.task; throw e; }
        } else if (archive.mediaStorageState!=='verified') await client.resumeMedia(archive,subset,{awaitArchive,checkpoint});
        const deadline = Date.now()+15*60*1000;
        while (!['candidates_ready','drafts_prepared','submitted'].includes(archive.status)) {
          checkpoint();
          if (Date.now()>deadline || /failed|cancelled|rejected|expired|quarantined/.test(archive.status)) throw new Error('STUDY_LECTURE_ARCHIVE');
          await (deps.wait || (()=>new Promise(resolve=>setTimeout(resolve,3000))))();
          checkpoint();
          archive=await post('status',{taskId:archive.taskId});
          if (archive.mediaCount) progress('正在校验题目媒体 '+archive.verifiedCount+' / '+archive.mediaCount);
        }
        if (archive.sourceStorageState!=='verified' || archive.mediaStorageState!=='verified') throw new Error('STUDY_LECTURE_ARCHIVE');
        checkpoint();
        progress('正在复查重复题和答案');
        if (archive.status==='candidates_ready') archive=await client.prepareDrafts(archive.taskId);
        checkpoint();
        const result = checkMatches(await post('apply',{taskId:archive.taskId}),pending.length,true);
        rows = rows.map(row=>({...row}));
        result.forEach((match,i)=>{
          const index=pending[i];
          rows[index]={...rows[index],...match,itemIndex:index};
        });
        subset=null;
        applied=true;
      }
      const targets = rows.filter(willBind);
      const ids = new Set();
      const duplicates = new Set();
      for (const row of targets) {
        if (ids.has(row.questionId)) duplicates.add(row.questionId);
        ids.add(row.questionId);
      }
      for (const [i,row] of targets.entries()) {
        checkpoint();
        if (bound.has(row.itemIndex)) continue;
        if (duplicates.has(row.questionId)) { row.videoProblem='多条记录指向同一题'; continue; }
        progress('正在绑定 '+(i+1)+' / '+targets.length+' · '+row.label);
        try {
          await upload(row.questionId,{batchId:folder.batchId,id:row.video.id,revision:row.revision});
          bound.add(row.itemIndex);
          row.outcome='已绑定';
        } catch (e) {
          checkpoint();
          if (/STUDY_ADMIN_REQUIRED|ONLINE_DESKTOP_SESSION_REQUIRED/.test(e.message)) throw e;
          row.outcome=/BINDING_CHANGED|FILE_CHANGED/.test(e.message) ? '内容已变，请重新预览' : '绑定未完成';
        }
      }
      return {rows:rows.map(row=>({...row})),bound:bound.size,failed:targets.filter(r=>!bound.has(r.itemIndex)).length};
    } finally {uploading=false;}
  }
  function selectVideo(index,id) {
    ensure();
    const row=rows?.[index];
    if (!row?.choices || uploading || archive || applied || bound.size) throw invalid();
    const video=row.choices.find(f=>f.id===id);
    if (id && (!video || rows.some(r=>r!==row && r.video?.id===id))) throw invalid();
    row.video=video || null;
    row.videoProblem=id?'':row.selectionReason;
    return [...rows];
  }
  return {prepare,submit,selectVideo};
}
