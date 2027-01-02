import { createNativeQuestionDraft } from './nativeQuestionDraftCreate.js';

export function extractExamMetaFromFileName(fileName) {
  const name = fileName.replace(/\.[^.]+$/, '').trim();
  const meta = { paper_name: name };
  const yearMatch = name.match(/(19\d{2}|20\d{2})/);
  if (yearMatch) meta.year = yearMatch[1]+'-'+(Number(yearMatch[1])+1);

  const gradeMatch = name.match(/(高一|高二|高三|复习|初一|初二|初三)/);
  if (gradeMatch) meta.grade = gradeMatch[1];

  if (/上学期|上册|第一学期/.test(name)) meta.semester = '上学期';
  if (/下学期|下册|第二学期/.test(name)) meta.semester = '下学期';

  if (/高考真题|真题/.test(name)) meta.exam_type = '高考真题';
  else if (/期中/.test(name)) meta.exam_type = '期中考试';
  else if (/期末/.test(name)) meta.exam_type = '期末考试';
  else if (/月考/.test(name)) meta.exam_type = '月考';
  else if (/开学考/.test(name)) meta.exam_type = '开学考';
  else if (/单元测试|单元/.test(name)) meta.exam_type = '单元测试';
  else if (/模拟|一模|二模|三模|联考|适应性|质量检测|调研|教学测试/.test(name)) meta.exam_type = '模拟题';

  const regionMatches = name.match(/(北京|天津|上海|重庆|河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|台湾|内蒙古|广西|西藏|宁夏|新疆|香港|澳门|杭州|宁波|温州|绍兴|嘉兴|湖州|金华|台州|丽水|衢州|南京|苏州|无锡|常州|扬州|南通|徐州|成都|深圳|广州)/g);
  if (regionMatches) { meta.regions = [...new Set(regionMatches)]; meta.region = meta.regions.join('、'); }

  const schoolMatch = name.match(/([\u4e00-\u9fa5]{2,24}(?:中学|高中|学校|外国语|实验学校|教育集团))/);
  if (schoolMatch) meta.school = schoolMatch[1];

  const allianceMatch = name.match(/([\u4e00-\u9fa5]{2,20}(?:十校联盟|联盟|联考))/);
  if (allianceMatch) meta.alliance = allianceMatch[1];

  return meta;
}

const invalid = () => new Error('STUDY_LAN_LECTURE_INVALID');
const archiveFailure = () => new Error('STUDY_LECTURE_ARCHIVE');
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
const active = new Set(['awaiting_source_storage','candidates_ready','drafts_prepared']);

function paperMeta(folder,db) {
  const meta={sourceFileName:folder.sourceFileName,importFormat:folder.sourceType};
  if (folder.sourceType!=='exam') return meta;
  const inferred=extractExamMetaFromFileName(folder.sourceFileName);
  const resources=db?.getAllSchools?.() || [];
  // Resolve only exact, unambiguous school or alliance names in the owner's resources.
  const names=[inferred.school,inferred.alliance].filter(Boolean);
  const matched=names.flatMap(name=>{
    const hits=resources.filter(resource=>resource.name===name);
    return hits.length===1 ? hits : [];
  });
  return {...meta,...inferred,school_ids:matched.map(s=>s.id),school:matched.map(s=>s.name).join('、')};
}

function nativeQuestion(item,taskId) {
  const c=item.candidate;
  const media=new Map((item.mediaManifest || []).map(m=>[m.assetIndex,m]));
  const assets=(c.assets || []).map(a=>({...a,content_hash:a.contentHash,file_name:a.fileName,
    asset_type:a.assetType,mime_type:a.mimeType,size_bytes:a.sizeBytes,...media.get(a.assetIndex)}));
  return {...c,subject:c.subject || '物理',type:c.type || c.question_types?.[0],
    content:c.content ?? c.stem,analysis:c.analysis || c.explanation || '',assets,
    import_task_id:taskId,import_item_id:item.itemId,import_item_index:item.itemIndex,import_content_hash:item.contentHash};
}

function planPaper(folder,parsed,matches,normalized) {
  const warnings=[...(folder.warnings || [])];
  const counts=new Map(),videos=new Map();
  for (const item of parsed.candidates) {
    const n=item.candidate.number;
    if(Number.isSafeInteger(n) && n>0) counts.set(n,(counts.get(n) || 0)+1);
  }
  for (const video of folder.videos || []) {
    if(video.kind!=='exercise' || video.group!==1 || counts.get(video.number)!==1){
      warnings.push(video.file+' 未匹配到唯一试题，已跳过视频。');
      continue;
    }
    videos.set(video.number,videos.has(video.number)?null:video);
  }
  for (const group of parsed.qualityReport?.topic_collection?.skipped_groups || [])
    warnings.push('第 '+group.numbers.join('、')+' 题共用材料或答案，未拆分录入。');
  const rows=matches.map((m,i)=>{
    const c=parsed.candidates[i].candidate;
    const row={...m,label:c.number!=null?'第'+c.number+'题':'条目 '+(i+1),stem:normalized(c.stem).slice(0,200)};
    if(c.lecture_needs_review || !c.stem?.trim())
      return {...row,action:'review',problem:'题目范围不明确，已跳过'};
    if(m.action!=='review' && !m.hasVideo && videos.has(c.number)){
      row.video=videos.get(c.number);
      if(!row.video) row.videoProblem='存在多个同号视频，未自动选择';
    }
    return row;
  });
  return {rows,warnings};
}

// Source documents are rechecked in Electron. The cloud preflight excludes
// uncertain sections. Use ordinary, source-bound native drafts, never the
// lecture apply endpoint for an exam or topic collection.
export function paperJob(folder,{client,ensure,preview,normalized,db=globalThis.dbService,
    createDraft=createNativeQuestionDraft,wait:pause=wait}) {
  const {sourceType:format,sourceFileName,bytes}=folder;
  const sourceType=format==='exam'?'exam':'lecture';
  let rows,parsed,submitting=false,taskId;
  const created=new Set();
  async function prepare(){
    if(rows) throw invalid();
    ensure();
    parsed=await client.parseFromWord({sourceType:format,sourceFileName,bytes});
    ensure();
    if(!parsed.candidates.length || parsed.candidates.length!==parsed.mediaBytes.length ||
        !/^[a-f0-9]{64}$/.test(parsed.sourceSha256)) throw invalid();
    const plan=planPaper(folder,parsed,await preview(parsed.candidates),normalized);
    rows=plan.rows;
    return plan;
  }

  async function submit(progress,upload,stop){
    if(!rows || submitting) throw invalid();
    const checkpoint=()=>{
      ensure();
      if(stop?.aborted)throw new Error('STUDY_LAN_CANCELLED');
    };
    const awaitArchive=async(id,count)=>{
      const deadline=Date.now()+10*60*1000;
      while(Date.now()<deadline){
        checkpoint();
        const task=await client.read(id);
        checkpoint();
        if(task.taskId!==id || !active.has(task.status))throw archiveFailure();
        const verified=(task.mediaTargets || []).filter(m=>m.storageState==='verified').length;
        if(task.sourceStorageState==='verified' && verified>=count)return;
        await pause(2500);
      }
      throw archiveFailure();
    };
    const read=async()=>{
      checkpoint();
      const task=await client.read(taskId);
      checkpoint();
      if(task.taskId!==taskId || task.sourceType!==sourceType || task.metadata?.importFormat!==format ||
          task.metadata?.studyPaperSha256!==parsed.sourceSha256 || task.metadata?.studyLecture) throw invalid();
      return task;
    };
    submitting=true;
    try {
      checkpoint();
      const writable=rows.filter(r=>r.action!=='review');
      const needsWork=writable.some(row=>row.action!=='keep') || (format==='exam' && writable.length);
      const queued=new Set();
      if(needsWork){
        // Reopening a partially submitted paper must resume the same task,
        // even if already submitted rows are now classified as existing.
        const history=taskId ? [] : await client.list(100);
        checkpoint();
        const previous=history.find(t=>t.metadata?.studyPaperSha256===parsed.sourceSha256 &&
          t.metadata?.importFormat===format && t.sourceType===sourceType && !t.metadata.studyLecture &&
          t.sourceFileName===sourceFileName && (active.has(t.status) || t.status==='submitted'));
        if(previous && active.has(previous.status))taskId=previous.taskId;
        let task=taskId ? await read() : null;
        const indices=task ? task.metadata.studyPaperIndices : writable
          .filter(r=>r.action!=='keep' || (format==='exam' && !previous)).map(r=>r.itemIndex);
        if(!Array.isArray(indices) || new Set(indices).size!==indices.length ||
          indices.some(i=>!Number.isSafeInteger(i) || !rows[i] || rows[i].action==='review')) throw invalid();
        if(indices.length){
          const subset={...parsed,candidates:indices.map(i=>parsed.candidates[i]),mediaBytes:indices.map(i=>parsed.mediaBytes[i])};
          progress('正在归档原件和题目图片');
          // Rebuild any multipart source from the selected bytes. The ordinary
          // client holds its part map only in memory. Cloud replay checks the
          // original digest, parser and ordered candidates before resuming.
          if(!task || (task.metadata.sourceArchive && task.mediaStorageState!=='verified')){
            const metadata=task ? {...task.metadata}
              : {...paperMeta(folder,db),studyPaperSha256:parsed.sourceSha256,studyPaperIndices:indices};
            delete metadata.sourceArchive;
            const createdTask=await client.createFromParsed({sourceType,sourceFileName,bytes,parsed:subset,metadata,
              sourceMimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},{checkpoint,awaitArchive});
            if(task && createdTask.taskId!==task.taskId)throw invalid();
            taskId=createdTask.taskId;
            task=await read();
          } else if(task.mediaStorageState!=='verified'){
            await client.resumeMedia(task,subset,{checkpoint,awaitArchive});
            task=await read();
          }
          const deadline=Date.now()+15*60*1000;
          while(task.status==='awaiting_source_storage'){
            if(Date.now()>deadline || task.sourceStorageState==='quarantined') throw archiveFailure();
            await pause(2500);
            task=await read();
          }
          if(task.sourceStorageState!=='verified' || task.mediaStorageState!=='verified') throw archiveFailure();
          if(task.status==='candidates_ready'){
            await client.prepareDrafts(taskId);
            task=await read();
          }
          if(!['drafts_prepared','submitted'].includes(task.status) || task.items?.length!==indices.length) throw archiveFailure();
          progress('正在核对题目并提交云端');
          const existing=new Set((db?.getAllQuestions?.() || []).filter(q=>q.import_task_id===taskId).map(q=>q.import_item_id));
          for(const [i,item] of task.items.entries()){
            checkpoint();
            const original=indices[i];
            if(item.itemIndex!==i || !item.itemId || !item.contentHash)throw invalid();
            if(item.status==='submitted')continue;
            if(item.status!=='draft_prepared'){
              rows[original]={...rows[original],action:'review',problem:'云端未核准该题，已跳过'};
              continue;
            }
            queued.add(original);
            if(created.has(item.itemId) || existing.has(item.itemId))continue;
            await createDraft(db,nativeQuestion(item,taskId));
            created.add(item.itemId);
          }
          checkpoint();
          if(queued.size){
            globalThis.dispatchEvent?.(new Event('desktop-authority-drafts-changed'));
            const tries=rows.some(row=>row.video)?12:3;
            for(let n=0;n<tries && queued.size;n++){
              if(n)await pause(1500);
              task=await read();
              for(const item of task.items || [])if(item.status==='submitted')queued.delete(indices[item.itemIndex]);
            }
          }
        }
      }
      const ready=rows.filter(r=>r.action!=='review' && !queued.has(r.itemIndex));
      let checked=0,unverified=0,bound=0,failed=0;
      if(ready.length){
        checkpoint();
        progress('正在回读核验试题和解析');
        const proof=await preview(ready.map(row=>parsed.candidates[row.itemIndex]),true);
        const uploaded=[];
        for(const [i,row] of ready.entries()){
          checkpoint();
          const fresh=proof[i];
          if(fresh.action!=='keep' || (row.questionId && fresh.questionId!==row.questionId) || (row.hasVideo && !fresh.hasVideo)){
            row.outcome='完工核验未通过';unverified++;continue;
          }
          checked++;
          row.questionId=fresh.questionId;
          if(!row.video || fresh.hasVideo)continue;
          progress('正在绑定 '+row.label+' 的讲解视频');
          try {
            await upload(row.questionId,{batchId:folder.batchId,id:row.video.id,revision:fresh.revision});
            uploaded.push(row);
          } catch(e){
            checkpoint();
            if(/STUDY_ADMIN_REQUIRED|ONLINE_DESKTOP_SESSION_REQUIRED/.test(e.message))throw e;
            row.outcome='绑定未完成';failed++;
          }
        }
        if(uploaded.length){
          checkpoint();
          const proofVideos=await preview(uploaded.map(row=>parsed.candidates[row.itemIndex]),true);
          for(const [i,row] of uploaded.entries()){
            const v=proofVideos[i];
            if(v.action==='keep' && v.questionId===row.questionId && v.hasVideo && row.video.sha256 && v.videoSha256===row.video.sha256){
              row.outcome='已绑定';bound++;
            }else{row.outcome='完工核验未通过';failed++;}
          }
        }
      }
      return {rows:rows.map(row=>({...row})),bound,failed,checked,unverified,queued:queued.size,added:0,verified:0};
    }finally{submitting=false;}
  }
  return {prepare,submit,selectVideo(){throw invalid();}};
}
