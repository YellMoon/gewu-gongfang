'use strict';
const filters = require('./studyQuestionFilters');
const { studyMathAsset } = require('./studyMathAssets');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createStudyAccounts, failure } = require('./studyAccounts');
const { createStudyMedia } = require('./studyMedia');
const { createMatchHandler, revision } = require('./studyLectureMatch');
const { previewLecture, lectureStatus } = require('./studyLectureImport');
const { placementList } = require('./studyLecturePlacements');

const visible = 'COALESCE(v.shared AND v.shared_version=c.updated_at,false)';
const published = ` FROM business.questions q
  JOIN business.question_contents c ON c.tenant_id=q.tenant_id AND c.question_id=q.id
  LEFT JOIN business.study_questions v ON v.tenant_id=q.tenant_id AND v.question_id=q.id
  WHERE q.tenant_id=$1 AND q.status='published' AND NOT q.deleted AND NOT c.deleted`;
const validId = value => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
function keywords(q) {
  if (typeof q !== 'string' || q.length > 300 || q.includes('\0')) throw failure(400,'请缩短搜索内容');
  const terms = [...new Set(q.normalize('NFKC').toLowerCase().split(/[\s,，、；;]+/u).filter(Boolean))];
  if (!terms.length || terms.length > 12) throw failure(400,'请输入 1 至 12 个关键词');
  return terms;
}
function date(text) {
  if (typeof text === 'string' && /^20\d\d-\d\d-\d\d$/.test(text)) {
    const day = Date.parse(text);
    if (Number.isFinite(day) && new Date(day).toISOString().slice(0,10) === text) return day;
  }
  throw failure(400,'日期无效');
}
function noCache(req,res,next) {
  res.set({ 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow, noarchive',
    'Cross-Origin-Resource-Policy':'same-origin', 'X-Frame-Options':'DENY' });
  next();
}
function handle(error,req,res,next) {
  if (res.headersSent) return res.destroy();
  if (error.studyStatus) return res.status(error.studyStatus).json({ok:false,error:error.message,code:error.studyStatus === 404 ? 'STUDY_QUESTION_UNAVAILABLE' : error.studyStatus === 403 ? 'STUDY_ADMIN_REQUIRED' : 'STUDY_REQUEST_REJECTED'});
  if (['QUESTION_ASSET_DELIVERY_NOT_FOUND','QUESTION_ASSET_DELIVERY_INPUT_INVALID'].includes(error.code))
    return res.status(404).json({ok:false,error:'未找到题图'});
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large')
    return res.status(400).json({ok:false,error:'请求格式不正确'});
  console.error('STUDY_REQUEST_FAILED', /^[A-Z0-9_]{2,64}$/.test(error.code) ? error.code : 'UNAVAILABLE');
  return res.status(503).json({ok:false,error:'服务暂时不可用，请稍后重试'});
}

function registerStudyPortal({app,query,tenantId,owner,desktopContext,questionAssetDeliveries,questionAuthority,...storage}) {
  const accounts = createStudyAccounts({query,tenantId,owner});
  const media = createStudyMedia({query,tenantId,...storage});
  media.register(app);
  const web = express.Router(), admin = express.Router();
  const root = path.resolve(__dirname,'../..');
  const display = fs.readFileSync(path.join(root,'shared/studyQuestionDisplay.js'),'utf8');
  web.use(noCache);
  web.use((req,res,next) => {
    res.set('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if (req.get('sec-fetch-site') === 'cross-site' && req.path.startsWith('/api/')) throw failure(403,'请从本站访问');
    if (!['GET','HEAD'].includes(req.method) && (req.get('X-Study-Request') !== '1' || !req.is('application/json')
      || (req.get('origin') && req.get('origin') !== 'https://' + req.get('host')))) throw failure(403,'请从本站访问');
    next();
  });
  web.get(/^\/math\/(.+)$/,async (req,res) => {
    const asset = await studyMathAsset('math/' + req.params[0]);
    if (!asset) return res.sendStatus(404);
    res.type(asset.contentType).send(asset.body);
  });
  web.get('/question-display.js',(req,res)=>res.type('js').send(
    '(function(){const module={exports:{}};\n' + display + '\nwindow.questionDisplay=module.exports;})();'));
  web.get('/calendar-mountains.png',(req,res)=>res.sendFile('calendar-mountains.png',{root:path.join(root,'src/pages'),cacheControl:false}));
  web.use(express.static(path.join(__dirname,'studyWeb'),{redirect:false,cacheControl:false,etag:false}));
  web.post('/api/login',accounts.login);
  web.post('/api/logout',accounts.logout);
  web.use('/api',accounts.auth);
  web.get('/api/me',accounts.me);
  web.patch('/api/profile',accounts.profile);
  web.use('/api',(req,res,next) => {
    if (req.studyAccount.must_change) throw failure(403,'请先修改初始密码');
    next();
  });
  web.get('/api/schedule',async (req,res) => {
    if (req.studyAccount.subject !== 'owner') throw failure(403,'无权查看课表');
    const {from,to} = req.query;
    const days = (date(to)-date(from))/86400000;
    if (days < 1 || days > 42) throw failure(400,'课表日期范围无效');
    const result = await query(`SELECT s.id,c.display_name AS "courseName",s.start_at AS "startAt",
      s.end_at AS "endAt",s.room_display_snapshot AS "roomDisplay",s.status
      FROM business.schedules s JOIN business.courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
      WHERE s.tenant_id=$1 AND NOT s.legacy_deleted AND s.start_at >= $2::timestamptz
      AND s.start_at < $3::timestamptz ORDER BY s.start_at,s.id`,
      [tenantId,from+'T00:00:00+08:00',to+'T00:00:00+08:00']);
    res.json({ok:true,schedules:result.rows});
  });
  async function search(req,res,optionsOnly) {
    const selected=filters.selection(req.query);
    const restricted=Object.keys(selected).length>0;
    const raw=req.query.q??'';
    const terms=(restricted || optionsOnly) && typeof raw==='string' && !raw.trim() ? [] : keywords(raw);
    const page=Number(req.query.page??1);
    if (!Number.isInteger(page) || page<1 || page>10000) throw failure(400,'页码无效');
    const own=req.studyAccount.subject==='owner';
    const projection=own ? `,${placementList} AS "lecturePlacements"` : '';
    const missingLecture=own ? ` AND NOT EXISTS (
      SELECT FROM business.study_lecture_placements p
      WHERE p.tenant_id=q.tenant_id AND p.question_id=q.id
        AND strpos(lower(normalize(p.lecture,NFKC)),term)>0)` : '';
    const values=[tenantId,own,terms];
    const scope=`${published} AND ($2::boolean OR ${visible})
      AND NOT EXISTS (SELECT FROM unnest($3::text[]) term WHERE
        strpos(lower(normalize(concat_ws(' ',c.stem,c.options_json::text,c.rich_content_json::text),NFKC)),term)=0${missingLecture})`;
    const includeFilters=optionsOnly || req.query.filters==='1';
    const response={ok:true};
    let condition='';
    if(includeFilters || restricted){
      const oldFields='jsonb_build_array(q.exam_year,q.grade,q.semester)::text';
      // Use only visible questions for option discovery. Legacy metadata is
      // a fallback when a question has no assigned lecture at all.
      const rows=await query(`SELECT DISTINCT p.lecture,p.kind,p.question_number,
        CASE WHEN p.lecture IS NULL THEN ${oldFields} END AS legacy
        FROM (SELECT q.tenant_id,q.id,q.exam_year,q.grade,q.semester ${scope}) q
        LEFT JOIN business.study_lecture_placements p ON p.tenant_id=q.tenant_id AND p.question_id=q.id`,values);
      const choices=filters.narrow(rows.rows,selected);
      if(includeFilters)response.filters=choices.filters;
      if(optionsOnly)return res.json(response);
      if(restricted){
        values.push(choices.lectures,choices.legacy,selected.number?Number(selected.number):null,
          selected.kind ? (selected.kind==='例题'?'example':'exercise') : null);
        // Re-check authorization on page fetch. The title and number must
        // belong to one position; EXISTS avoids duplicate cards and pages.
        condition=` AND (EXISTS (SELECT FROM business.study_lecture_placements p
          WHERE p.tenant_id=q.tenant_id AND p.question_id=q.id AND p.lecture=ANY($4::text[])
            AND ($6::integer IS NULL OR p.question_number=$6) AND ($7::text IS NULL OR p.kind=$7))
          OR (${oldFields}=ANY($5::text[]) AND NOT EXISTS (
            SELECT FROM business.study_lecture_placements p WHERE p.tenant_id=q.tenant_id AND p.question_id=q.id)))`;
      }
    }
    const offset=values.push((page-1)*10);
    const result=await query(`SELECT q.id,q.subject,c.stem AS "stemPreview",c.options_json AS options,
      c.rich_content_json AS "richContent",c.answer,c.explanation,v.video_key IS NOT NULL AS "hasVideo"${projection}
      ${scope}${condition} ORDER BY c.updated_at DESC,q.id LIMIT 11 OFFSET $${offset}`,values);
    res.json({...response,questions:result.rows.slice(0,10),hasMore:result.rows.length>10});
  }
  web.get('/api/question-filters',(req,res)=>search(req,res,true));
  web.get('/api/questions',(req,res)=>search(req,res,false));
  async function question(req,res,next) {
    const {id} = req.params;
    const adminOrOwner = req.studyAdmin === true || req.studyAccount?.subject==='owner';
    const includePlacements=req.studyAdmin===true && req.method==='GET';
    const projection=includePlacements ? `,${placementList} AS "lecturePlacements"` : '';
    const row = validId(id) && (await query(`SELECT ${visible} AS shared,v.video_key IS NOT NULL AS "hasVideo",
      c.updated_at::text AS content_version,coalesce(v.video_revision,0)::text AS video_revision${projection}
      ${published} AND q.id=$2 AND ($3::boolean OR ${visible})`,[tenantId,id,adminOrOwner])).rows[0];
    if (!row) throw failure(404,adminOrOwner ? '请先发布题目并同步到云端' : '未找到试题');
    req.question = { shared:row.shared, hasVideo:row.hasVideo };
    if (includePlacements) {
      req.question.lecturePlacements=row.lecturePlacements;
      req.question.revision=revision(id,row.content_version,row.video_revision);
    }
    req.studyVersion = { content:row.content_version, video:row.video_revision };
    const expected = req.get('X-Study-Expected');
    if (req.studyAdmin && expected && expected !== revision(id,row.content_version,row.video_revision))
      return res.status(409).json({ok:false,code:'STUDY_VIDEO_CONFLICT'});
    next();
  }
  web.get('/api/questions/:id/assets/:key',question,async (req,res) => {
    const args = {tenantId,accountId:'study:' + req.studyAccount.subject};
    if (!/^[a-f0-9]{64}$/.test(req.params.key)) throw failure(404,'未找到题图');
    const delivery = await questionAssetDeliveries.request({...args,questionId:req.params.id,assetKey:req.params.key});
    if (delivery.status !== 'ready') return res.status(202).json({ok:true});
    const asset = await questionAssetDeliveries.download({...args,deliveryId:delivery.deliveryId});
    if (!/^image\/(png|jpe?g|gif|webp|bmp|avif)$/i.test(asset.mimeType)) throw failure(415,'图片格式暂不支持');
    res.type(asset.mimeType).send(asset.bytes);
  });
  web.get('/api/questions/:id/video',question,(req,res)=>media.stream(req,res,req.params.id));
  web.use(handle);
  app.get('/study',(req,res,next) => req.path === '/study' ? res.redirect(308,'./study/') : next());
  app.use('/study',web);

  admin.use(noCache);
  admin.use(async (req,res,next)=>{
    const actor = await desktopContext(req).catch(()=>null);
    if (!actor?.roles?.includes('super_admin') || actor.accountId !== owner.accountId) throw failure(403,'仅本人账号可管理');
    req.studyAdmin = true;
    req.studyActor = actor;
    next();
  });
  admin.post('/match',createMatchHandler({query,tenantId,published}));
  admin.post('/lecture/preview',async (req,res)=>{
    const matches = await previewLecture({query,tenantId,candidates:req.body?.candidates,verify:req.body?.verify===true,
      studySolutionsOnly:req.body?.studySolutionsOnly===true});
    res.json({ok:true,matches});
  });
  admin.post('/lecture/status',async (req,res)=>{
    const task = await lectureStatus({query,tenantId,actor:req.studyActor,taskId:req.body?.taskId});
    res.json({ok:true,task});
  });
  admin.post('/lecture/placements',async (req,res)=>{
    if (!questionAuthority?.addLecturePlacements) throw failure(503,'云端题库暂不可用');
    const result=await questionAuthority.addLecturePlacements({tenantId,actor:req.studyActor,rows:req.body?.rows});
    res.json({ok:true,...result});
  });
  admin.post('/lecture/apply',async (req,res)=>{
    if (!questionAuthority?.applyStudyLecture) throw failure(503,'云端题库暂不可用');
    const matches = await questionAuthority.applyStudyLecture({tenantId,actor:req.studyActor,taskId:req.body?.taskId});
    res.json({ok:true,matches});
  });
  admin.route('/students/:id').get(accounts.student).post(accounts.student);
  admin.get('/questions/:id',question,(req,res)=>res.json({ok:true,...req.question}));
  admin.post('/questions/:id',question,async(req,res)=>{
    if (typeof req.body?.shared !== 'boolean') throw failure(400,'请设置题目开放状态');
    const result = await query(`INSERT INTO business.study_questions(tenant_id,question_id,shared,shared_version)
      SELECT q.tenant_id,q.id,$3,c.updated_at ${published} AND q.id=$2
      ON CONFLICT (tenant_id,question_id) DO UPDATE SET shared=EXCLUDED.shared,shared_version=EXCLUDED.shared_version
      RETURNING shared,video_key IS NOT NULL AS "hasVideo"`,[tenantId,req.params.id,req.body.shared]);
    if (!result.rows[0]) throw failure(404,'题目已下架');
    res.json({ok:true,...result.rows[0]});
  });
  admin.post('/questions/:id/video',question,(req,res)=>media.upload(req,res,req.params.id));
  admin.post('/questions/:id/video/prepare',question,(req,res)=>media.prepare(req,res,req.params.id));
  admin.post('/questions/:id/video/complete',question,(req,res)=>media.complete(req,res,req.params.id));
  admin.delete('/questions/:id/video',question,(req,res)=>media.remove(req,res,req.params.id));
  admin.use(handle);
  app.use('/api/business/study',admin);
}
module.exports = { registerStudyPortal, keywords };
