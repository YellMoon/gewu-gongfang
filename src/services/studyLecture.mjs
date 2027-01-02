import { createDesktopQuestionImportClient } from './desktopQuestionImportClient.mjs';
import { readDesktopAuthorizationSession } from './desktopAuthorizationSession.mjs';
import { resolveDesktopIdentityBaseUrl } from './managedSyncConfig.mjs';
import { companionVideoIndices, paperJob } from './studyPaperImport.mjs';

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
    if (unindexed) return {...row,label:'未编号',position:{kind:'unindexed',number:null,group:1},video:null};
    if (!numbered) return {...row,label:'—',videoProblem:'编号未核准',video:null,
      ...(modern ? {action:'review',problem:'原文位置与题目不一致，请核对'} : {})};
    const k=key(q), group=groups.get(q), repeated=counts.get(k)>1;
    row.position={kind:q.kind,number:q.number,group};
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
      const first=rows[row.duplicateOf];
      if(!first || first.itemIndex>=row.itemIndex) throw invalid();
      row.duplicateLabel=first.label;
      if(row.video && !first.hasVideo){
        const choices=[...(first.choices || (first.video?[first.video]:[])),row.video];
        if(choices.length===1) first.video=row.video;
        else Object.assign(first,{video:null,choices,videoProblem:'重复题有多个视频',selectionReason:'重复题有多个视频'});
        row.video=null;
      }
    }
  }
  return {rows,warnings};
}

export function placementRows(rows,lecture) {
  const targets=new Map();
  for (const row of rows) {
    const target=row.duplicateLabel ? rows[row.duplicateOf] : row;
    if(!row.position || !target || target.action==='review') continue;
    if(!validTarget(target)) throw invalid();
    let owner=targets.get(target.questionId);
    if(!owner){
      owner={questionId:target.questionId,revision:target.revision,placements:[]};
      targets.set(target.questionId,owner);
    }
    if(owner.revision!==target.revision) throw invalid();
    const next={lecture,...row.position};
    if(!owner.placements.some(p=>key(p)===key(next) && p.group===next.group)) owner.placements.push(next);
  }
  return [...targets.values()];
}

export const willBind = row => !!row.video && row.action !== 'review' && !row.hasVideo && !row.videoProblem;

// One job is bound to one online owner session. Never persist credentials, filenames or question text in a queue.
export function lectureOwnerCheck(session=readDesktopAuthorizationSession) {
  const first=session();
  if (!first?.authorization || first.authContext?.activeRole!=='super_admin') throw new Error('STUDY_ADMIN_REQUIRED');
  const token=first.authorization, device=first.authContext.deviceId;
  return ()=>{
    const now=session();
    if(now?.authorization!==token || now.authContext?.activeRole!=='super_admin' || now.authContext.deviceId!==device)
      throw new Error('STUDY_ADMIN_REQUIRED');
    return now;
  };
}

// Inspect all selected companion papers before the first fill. Keep only a
// digest per bank ID; don't retain several books' raw Word bytes at once.
async function solutionDigest(c) {
  const section = c.rich_content?.sections;
  const body = [section?.answer || c.answer, section?.analysis || c.explanation || c.analysis,
    (section?.subQuestions || []).map(q=>[q.answer,q.analysis])];
  const bytes = new TextEncoder().encode(JSON.stringify(body, (name,value) => {
    if (['id','sourceId','assetId','sourceFormat','conversionStatus'].includes(name)) return undefined;
    return value;
  }));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), n=>n.toString(16).padStart(2,'0')).join('');
}

export function solutionIndex() {
  const seen = new Map();
  return {
    reject(id) { seen.set(id,null); },
    async collect(id,candidate) {
      const value = await solutionDigest(candidate);
      seen.set(id, !seen.has(id) || seen.get(id)===value ? value : null);
    },
    async accepts(id,candidate) { return seen.get(id) === await solutionDigest(candidate); },
  };
}

export function lectureJob(folder, deps={}) {
  const session = deps.session || readDesktopAuthorizationSession;
  const ensure=lectureOwnerCheck(session);
  const solutionsOnly = ['topic','exam'].includes(folder.sourceType);
  const sourceFlags = solutionsOnly ? {studySolutionsOnly:true} : {};
  let parsed, rows, subset, pending, archive, applied = false, uploading = false;
  const bound = new Set();
  let receipt, title, candidates, companion, scopedJob;
  const client = deps.client || createDesktopQuestionImportClient({}, {readSession:ensure});
  async function post(action,body) {
    const current = ensure();
    const response = await (deps.fetch || globalThis.fetch)(resolveDesktopIdentityBaseUrl()+'/api/business/study/lecture/'+action,{
      method:'POST',headers:{Authorization:current.authorization,'Content-Type':'application/json','x-device-id':current.authContext.deviceId},
      redirect:'error',body:JSON.stringify(body), signal:AbortSignal.timeout(240000)
    });
    if ([401,403].includes(response.status)) throw new Error('STUDY_ADMIN_REQUIRED');
    if (action==='placements' && response.status===409) throw new Error('STUDY_LECTURE_PLACEMENT_CONFLICT');
    if (!response.ok) throw new Error('STUDY_LECTURE_REQUEST_FAILED');
    const result = await response.json();
    ensure();
    if (!result.ok) throw invalid();
    if (action === 'status') {
      if (result.task?.taskId !== body.taskId) throw invalid();
      return result.task;
    }
    if (action==='placements') return result;
    return result.matches;
  }
  const nativePaper=scope=>paperJob(folder,{...deps,client,ensure,normalized,companion:scope,
    preview:async (candidates,verify=false) => checkMatches(
      await post('preview',{candidates,verify}),candidates.length,false)});
  if (deps.importPaper === true) {
    if (!solutionsOnly || deps.collectOnly || deps.solutionIndex) throw invalid();
    return nativePaper();
  }
  async function prepare() {
    if (rows) throw invalid();
    const {sourceFileName,bytes} = folder;
    parsed = await client.parseFromWord({sourceType:solutionsOnly ? folder.sourceType : 'lecture',sourceFileName,bytes});
    candidates=parsed.candidates;
    if (!candidates.length) throw invalid();
    const matches = checkMatches(await post('preview',{candidates,...sourceFlags}),candidates.length,false);
    let plan;
    if (solutionsOnly) {
      if (folder.questions?.length) throw invalid();
      const planned=[];
      for (const [i,match] of matches.entries()) {
        const c=candidates[i].candidate;
        const r={...match,label:c.number!=null?'第'+c.number+'题':'条目 '+(i+1),stem:normalized(c.stem).slice(0,200)};
        if (deps.collectOnly && match.conflictQuestionId) deps.solutionIndex.reject(match.conflictQuestionId);
        if (match.action==='create' || (match.action==='fill' && (!match.fillExplanation || match.fillAnswer))) {
          r.action='review'; r.problem='辅助资料只能为已入库的同题补解析';
        } else if (match.action==='fill' && deps.solutionIndex) {
          if (deps.collectOnly) await deps.solutionIndex.collect(match.questionId,c);
          else if (!await deps.solutionIndex.accepts(match.questionId,c)) {
            r.action='review'; r.problem='同一题有多份不同解析或资料已变化，未自动选择';
          }
        }
        planned.push(r);
      }
      plan={rows:planned,warnings:[...(folder.warnings||[])]};
      if(!deps.collectOnly && folder.videos?.length){
        // An unrecognised item may be a new video question. A conflicting
        // answer or an inconsistent cross-book explanation must stay blocked.
        const indices=companionVideoIndices(folder,parsed,plan.warnings).filter(i=>{
          const row=planned[i];
          return !row.conflictQuestionId && (row.action!=='review' ||
            (matches[i].action==='review' && !row.questionId));
        });
        if(indices.length)companion={parsed,indices};
      }
    } else plan=planRows(folder,parsed.candidates,matches);
    rows = plan.rows;
    pending = rows.filter(changes).map(row=>row.itemIndex);
    if (pending.length) {
      subset = {...parsed,candidates:pending.map(i=>parsed.candidates[i]),mediaBytes:pending.map(i=>parsed.mediaBytes[i])};
    }
    parsed = null;
    return plan;
  }
  async function submit(progress,upload,stop,name) {
    if (!rows || uploading || deps.collectOnly) throw invalid();
    const requested=(name ?? folder.lecture ?? folder.sourceFileName?.replace(/\.docx$/i,'') ?? '').trim().normalize('NFC');
    if (rows.some(row=>row.position) && (!requested || requested.length>240 || /[\\/\x00-\x1f]/.test(requested) ||
        (title && requested!==title))) throw new Error('STUDY_LECTURE_TITLE_INVALID');
    title=requested;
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
              parsed:subset,metadata:{studyLecture:true,...sourceFlags,...(solutionsOnly ? {importFormat:folder.sourceType,studySolutionTargets:pending.map(i=>rows[i].questionId)} : {})}},{awaitArchive,checkpoint});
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
        progress('正在复查重复题、答案与解析');
        if (archive.status==='candidates_ready') archive=await client.prepareDrafts(archive.taskId);
        checkpoint();
        const result = checkMatches(await post('apply',{taskId:archive.taskId}),pending.length,true);
        rows = rows.map(row=>({...row}));
        result.forEach((match,i)=>{
          const index=pending[i];
          if (solutionsOnly && (match.action==='create' ||
              (match.action==='fill' && (!match.fillExplanation || match.fillAnswer)) ||
              (match.action!=='review' && match.questionId!==rows[index].questionId))) throw invalid();
          rows[index]={...rows[index],...match,itemIndex:index};
        });
        subset=null;
        applied=true;
      }
      checkpoint();
      if(!receipt) {
        const associations=placementRows(rows,title);
        const expected=associations.reduce((n,r)=>n+r.placements.length,0);
        if(expected) {
          progress('正在保存并核验 '+expected+' 个讲义归属');
          const {added,verified}=await post('placements',{rows:associations});
          if(verified!==expected || !Number.isInteger(added) || added<0 || added>verified) throw invalid();
          receipt={added,verified};
        } else receipt={added:0,verified:0};
      }
      checkpoint();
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
      // Read after the last write. A successful upload response is not proof
      // that the expected media and all positions still belong to this question.
      checkpoint();
      const expected=new Map(placementRows(rows,title).map(v=>[v.questionId,v.placements]));
      const checked=rows.filter(r=>r.action!=='review' && (solutionsOnly || r.position));
      let unverified=0,verified=0;
      if(checked.length){
        progress(solutionsOnly?'正在回读题目与解析':targets.length?'正在回读题目、解析、讲义归属和视频绑定':'正在回读题目、解析和讲义归属');
        const proof=checkMatches(await post('preview',{verify:true,...sourceFlags,
          candidates:checked.map(row=>candidates[row.itemIndex])}),checked.length,false);
        checkpoint();
        for (const [i,row] of checked.entries()){
          const fresh=proof[i],labels=solutionsOnly ? [] : expected.get(row.questionId);
          const ok=fresh.action==='keep' && fresh.questionId===row.questionId &&
            labels?.every(p=>fresh.lecturePlacements?.some(q=>q.lecture===p.lecture && key(p)===key(q) && p.group===q.group)) &&
            (!row.hasVideo || fresh.hasVideo) &&
            (!bound.has(row.itemIndex) || (fresh.hasVideo && (!row.video.sha256 || fresh.videoSha256===row.video.sha256)));
          if(ok){
            verified+=labels.length;
            if(bound.has(row.itemIndex)) row.outcome='已绑定';
            else if(row.outcome==='完工核验未通过') delete row.outcome;
          }else{
            unverified++;
            row.outcome='完工核验未通过';
          }
        }
      }
      const result={rows:rows.map(row=>({...row})),added:receipt.added,verified,unverified,checked:checked.length-unverified,
        bound:targets.filter(r=>bound.has(r.itemIndex) && r.outcome==='已绑定').length,
        failed:targets.filter(r=>!bound.has(r.itemIndex)).length};
      if(!companion || unverified)return result;

      // Complete the restricted explanation transaction first. A second
      // preflight sees the updated bank. Its drafts are never allowed to
      // include a companion question outside this batch's video scope.
      checkpoint();
      progress('正在核对辅助资料中的视频题');
      if(!scopedJob){
        const next=nativePaper({...companion,previous:rows});
        await next.prepare();
        scopedJob=next;
      }
      const scoped=await scopedJob.submit(progress,upload,stop);
      for(const row of scoped.rows){
        const prior=result.rows[row.itemIndex];
        if(prior.action==='review')result.rows[row.itemIndex]=row;
        else if(row.action==='review')prior.videoProblem=row.problem || '视频对应题目需核对';
        else {
          // This item was verified once as a solution target and again as a
          // video target. Report one checked question and preserve the fill.
          result.checked--;
          result.rows[row.itemIndex]={...prior,...row,action:prior.action};
        }
      }
      return {...result,checked:result.checked+scoped.checked,unverified:scoped.unverified,
        bound:scoped.bound,failed:scoped.failed,queued:scoped.queued};
    } finally {uploading=false;}
  }
  function selectVideo(index,id) {
    ensure();
    const row=rows?.[index];
    if (!row?.choices || uploading || archive || applied || receipt || bound.size) throw invalid();
    const video=row.choices.find(f=>f.id===id);
    if (id && (!video || rows.some(r=>r!==row && r.video?.id===id))) throw invalid();
    row.video=video || null;
    row.videoProblem=id?'':row.selectionReason;
    return [...rows];
  }
  return {prepare,submit,selectVideo};
}
