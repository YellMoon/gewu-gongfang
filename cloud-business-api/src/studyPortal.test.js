'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { studyFixture } = require('./studyFixture.testHelper');
const { registerStudyPortal, keywords } = require('./studyPortal');

async function main() {
  const {db,options} = await studyFixture();
  const app=express();
  app.use(express.json());
  let enabled=true;
  const admin={accountId:'teacher',roles:['super_admin']};
  const image = 'a'.repeat(64);
  registerStudyPortal({...options,app,desktopContext:async req=>req.get('authorization')==='admin'?admin:null,
    owner:{...options.owner,active:async()=>enabled},
    questionAssetDeliveries:{
      request:async args=>{assert.equal(args.questionId,'q1');return {status:'ready',deliveryId:'test'};},
      download:async()=>({mimeType:'image/png',bytes:Buffer.from('test')})
    }
  });
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  async function call(path,status=200,body,cookie,extra={}) {
    const manage=path.startsWith('!');
    const resp=await fetch(url+(manage?'/api/business/study/'+path.slice(1):'/study/api/'+path),{
      method:body?(path==='profile'?'PATCH':'POST'):'GET',
      headers:{'X-Study-Request':'1',...(manage?{Authorization:'admin'}:{}),
        ...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{}),...extra},
      body:body?JSON.stringify(body):undefined
    });
    assert.equal(resp.status,status,path+' returned '+resp.status+' expected '+status);
    if (resp.headers.get('content-type')==='image/png') return resp.text();
    const json=await resp.json();
    assert.equal(json.ok,status===200);
    const set=resp.headers.get('set-cookie');
    if (set && json.user) {
      for (const field of ['HttpOnly','Secure','SameSite=Strict','Path=/study/']) assert.ok(set.includes(field));
      json.cookie=set.split(';')[0];
    }
    return json;
  }
  try {
    assert.deepEqual(keywords(' 速度，Ａ  速度 、方向 '),['速度','a','方向']);
    for (const path of ['me','questions?q=x','question-filters','questions?year=2025','schedule','questions/q1/video','questions/q1/assets/'+image]) await call(path,401);
    await call('login',403,{login:'test'},null,{Origin:'https://other.invalid'});
    await call('login',403,{login:'test'},null,{'X-Study-Request':'0'});
    await call('!students/s1',403,null,null,{Authorization:''});
    admin.roles=['student'];
    await call('!students/s1',403);
    admin.roles=['super_admin'];
    await call('!students/s3',404);
    const student = await call('!students/s1',200,{action:'create'});
    assert.match(student.account.login,/^GW\d{10}$/);
    assert.ok(student.initialPassword.length>=16);
    assert.equal((await call('!students/s1')).initialPassword,undefined);
    await call('!students/s1',409,{action:'create'});
    const initial={login:student.account.login,password:student.initialPassword};
    const first=await call('login',200,initial);
    assert.ok(first.user.mustChange);
    await call('questions?q=x',403,null,first.cookie);
    await call('question-filters',403,null,first.cookie);
    await call('profile',400,{password:initial.password,newPassword:initial.password},first.cookie);
    const nickname='学习者',password='student-demo-42';
    const changed=await call('profile',200,{nickname,password:initial.password,newPassword:password},first.cookie);
    await call('me',401,null,first.cookie);
    await call('login',401,initial);
    const {cookie}=await call('login',200,{login:nickname,password});
    await call('me',401,null,changed.cookie);
    await call('schedule',403,null,cookie);
    await call('questions?q=',400,null,cookie);
    await call('questions?filters=1',400,null,cookie);
    for(const bad of ['year=abcd','kind=invalid','number=0','number=-1','number=1.2','number=abc','topic=%00','year=2025&year=2026']){
      await call('questions?q=foo&'+bad,400,null,cookie);
    }
    const choices=async (token=cookie)=>(await call('question-filters',200,null,token)).filters;
    const filtered=(params,token=cookie)=>call('questions?'+new URLSearchParams({...params,filters:'1'}),200,null,token);
    const ids=async (params,token=cookie)=>(await filtered(params,token)).questions.map(item=>item.id);
    const empty={year:[],grade:[],term:[],topic:[],kind:[],number:[]};
    assert.deepEqual(await choices(),empty);
    const search=async (q,token=cookie)=>(await call('questions?q='+encodeURIComponent(q),200,null,token)).questions.map(item=>item.id);
    assert.deepEqual(await search('小球'),[]);
    await call('questions/q1/video',404,null,cookie);
    await call('questions/q1/assets/'+image,404,null,cookie);
    await call('!questions/q1',200,{shared:true});
    assert.deepEqual(await search('斜面 小球'),['q1']);
    assert.deepEqual(await search('摩擦力，小球'),['q1']);
    assert.deepEqual(await search('摩擦力 液体'),[]);
    assert.deepEqual(await search('%'),[]);
    assert.equal(await call('questions/q1/assets/'+image,200,null,cookie),'test');
    await call('login',401,{login:options.owner.login,password});
    const me=await call('login',200,{login:options.owner.login,password:'demo-only-owner'});
    assert.equal(me.user.role,'owner');
    const schedules=(await call('schedule?from=2026-12-26&to=2026-12-27',200,null,me.cookie)).schedules;
    assert.deepEqual(schedules.map(s=>s.courseName),['物理课']);
    assert.deepEqual(await search('小球 斜面',me.cookie),['q1','q2']);
    const {describe}=require('./studyQuestionFilters');
    assert.deepEqual(describe('2026暑期新高一——第1、2章：运动学.docx'),
      {year:'2026',grade:'高一',term:'暑期',topic:'运动学'});
    assert.deepEqual(describe('2026届高三复习讲义-专题08-动量'),
      {year:'2026',grade:'高三',term:'',topic:'动量'});
    assert.equal(describe('2026届高三复习讲义-实验专题2：电学实验').topic,'电学实验');
    assert.equal(describe('教师内部讲义').topic,'');
    assert.equal(describe('２０２５春季高２同步讲义 · 机械波').term,'春学期');
    assert.equal(describe('2026年寒假高一同步讲义 · 牛顿定律专题').term,'寒假');
    await db.exec("UPDATE business.questions SET exam_year='2023',grade='高三',semester='暑假' WHERE id='q2'");
    const legacy={year:'2023',grade:'高三',term:'暑期'};
    assert.deepEqual(await ids(legacy,me.cookie),['q2']);
    assert.deepEqual(await ids({...legacy,number:'5'},me.cookie),[]);
    assert.deepEqual(await ids(legacy),[]);
    await db.exec("UPDATE business.questions SET exam_year=null,grade=null,semester=null WHERE id='q2'");
    const path='!lecture/placements';
    const target=await call('!questions/q1');
    assert.deepEqual(target.lecturePlacements,[]);
    const momentum={lecture:'2025年秋季高二同步讲义 · 动量专题',kind:'exercise',number:5,group:1};
    const review={lecture:'2026届选考复习讲义 · 动量专题',kind:'example',number:3,group:1};
    const row={questionId:'q1',revision:target.revision,placements:[momentum]};
    const batch={rows:[row,{...row,placements:[review,momentum]}]};
    await call(path,403,batch,null,{Authorization:''});
    admin.roles=['teacher'];
    await call(path,403,batch);
    admin.roles=['super_admin'];
    admin.accountId='other';
    await call(path,403,batch);
    admin.accountId='teacher';
    await call(path,400,{rows:[]});
    await call(path,400,{rows:[{...row,placements:Array(501).fill(momentum)}]});
    for (const change of [
      {lecture:''},{lecture:'a'.repeat(241)},{lecture:'D:\\topic\\title'},{lecture:'../topic'},{lecture:'a\u0000b'},
      {kind:'unknown'},{group:0},{number:0},{number:1.1},{kind:'unindexed'},{number:null},{filename:'path'},
    ]) await call(path,400,{rows:[{...row,placements:[{...momentum,...change}]}]});
    await call(path,409,{rows:[row,{...row,questionId:'q3'}]});
    assert.deepEqual((await call('!questions/q1')).lecturePlacements,[]);
    const writes=await Promise.all([call(path,200,batch),call(path,200,batch)]);
    assert.deepEqual(writes.map(v=>v.added).sort(),[0,2]);
    assert.deepEqual(writes.map(v=>v.verified),[2,2]);
    const after=await call('!questions/q1');
    assert.deepEqual(after,{...target,lecturePlacements:[momentum,review]});
    const ownHits=await call('questions?q='+encodeURIComponent('２０２５ 动量 斜面'),200,null,me.cookie);
    assert.deepEqual(ownHits.questions.map(q=>q.lecturePlacements),[[momentum,review]]);
    assert.deepEqual(await search('选考 复习',me.cookie),['q1']);
    assert.deepEqual(await search('动量'),[]);
    const studentHits=await call('questions?q='+encodeURIComponent('斜面'),200,null,cookie);
    assert.equal(studentHits.questions.length,1);
    assert.ok(!Object.hasOwn(studentHits.questions[0],'lecturePlacements'));
    const all=await choices();
    assert.deepEqual(all.year,['2026','2025']);
    assert.deepEqual(all.grade,['高二']);
    assert.deepEqual(all.term,['秋学期']);
    assert.deepEqual(all.topic,['动量专题']);
    assert.deepEqual(all.number,['3','5']);
    assert.deepEqual(all.kind,['例题','练习题']);
    assert.deepEqual(await choices(me.cookie),all);
    const autumn={year:'2025',grade:'高二',term:'秋学期',topic:'动量专题',kind:'练习题',number:'5'};
    for(const [key,value] of Object.entries(autumn)) assert.deepEqual(await ids({[key]:value}),['q1']);
    const narrowed=await filtered({year:'2025'});
    assert.deepEqual(narrowed.filters,{...all,kind:['练习题'],number:['5']});
    assert.deepEqual(narrowed.questions.map(q=>q.id),['q1']);
    assert.deepEqual((await filtered({number:'3'})).filters,{...all,year:['2026'],grade:[],term:[],kind:['例题']});
    const hits=await filtered({...autumn,q:'摩擦力 小球'});
    assert.deepEqual(hits.questions.map(q=>q.id),['q1']);
    assert.equal(hits.hasMore,false);
    assert.doesNotMatch(JSON.stringify(hits),/lecturePlacements|同步讲义|选考复习讲义/);
    const miss=await filtered({...autumn,q:'摩擦力 液体'});
    assert.deepEqual(miss.filters,empty);
    assert.deepEqual(miss.questions,[]);
    assert.deepEqual(await ids({year:'2026',kind:'例题',number:'3'}),['q1']);
    assert.deepEqual(await ids({number:'3'}),['q1']);
    assert.deepEqual((await filtered({kind:'例题'})).filters.number,['3']);
    for(const mismatch of [{year:'2026',term:'秋学期'},{year:'2025',number:'3'},{kind:'练习题',number:'3'},{kind:'例题',number:'5'}]){
      assert.deepEqual(await ids(mismatch),[]);
    }
    assert.deepEqual((await filtered(autumn,me.cookie)).questions[0].lecturePlacements,[momentum,review]);
    await call('!questions/q1',200,{shared:false});
    assert.deepEqual(await choices(),empty);
    assert.deepEqual(await ids(autumn),[]);
    assert.deepEqual(await ids(autumn,me.cookie),['q1']);
    await call('!questions/q1',200,{shared:true});
    const otherGroup={...review,group:2}, unindexed={...review,kind:'unindexed',number:null};
    const extra={rows:[{...row,placements:[otherGroup,unindexed,unindexed]}]};
    assert.deepEqual(await call(path,200,extra),{ok:true,added:2,verified:2});
    assert.deepEqual(await call(path,200,extra),{ok:true,added:0,verified:2});
    const saved=await call('!questions/q1');
    assert.equal(saved.lecturePlacements.length,4);
    assert.deepEqual(await ids({year:'2026'}),['q1']);
    assert.deepEqual(await choices(),all);
    assert.deepEqual((await db.query('SELECT DISTINCT recorded_by FROM business.study_lecture_placements')).rows,
      [{recorded_by:'teacher'}]);
    await db.exec(`RESET ROLE;
      INSERT INTO business.questions(tenant_id,id,subject,exam_year,grade,semester)
        SELECT 't','page-'||i,'物理','2022','高三','春学期' FROM generate_series(1,12) i;
      INSERT INTO business.question_contents(tenant_id,question_id,stem)
        SELECT 't','page-'||i,'分页试题' FROM generate_series(1,12) i;
      SET ROLE gewu_cloud_schedule_reader;`);
    const page1=await filtered({year:'2022',q:'分页'},me.cookie);
    const page2=await call('questions?q='+encodeURIComponent('分页')+'&year=2022&page=2',200,null,me.cookie);
    assert.equal(page1.hasMore,true);
    assert.equal(page2.hasMore,false);
    assert.equal(new Set([...page1.questions,...page2.questions].map(q=>q.id)).size,12);
    assert.deepEqual(await ids({year:'2022'}),[]);
    await assert.rejects(db.query('DELETE FROM business.study_lecture_placements'),e=>e.code==='42501');
    await db.query("UPDATE business.study_questions SET video_revision=video_revision+1 WHERE question_id='q1'");
    await call(path,409,batch);
    const updated=await call('!questions/q1');
    assert.notEqual(updated.revision,target.revision);
    assert.deepEqual(updated.lecturePlacements,saved.lecturePlacements);
    await call('profile',409,{nickname,password:'demo-only-owner'},me.cookie);
    await call('profile',200,{nickname:'我的课堂',password:'demo-only-owner',newPassword:'updated-demo-42'},me.cookie);
    await call('login',401,{login:options.owner.login,password:'demo-only-owner'});
    const next=await call('login',200,{login:'我的课堂',password:'updated-demo-42'});
    enabled=false;
    await call('me',401,null,next.cookie);
    await db.exec("RESET ROLE; UPDATE business.question_contents SET updated_at=now() WHERE question_id='q1'; SET ROLE gewu_cloud_schedule_reader;");
    assert.deepEqual(await search('小球'),[]);
    assert.equal((await call('!questions/q1')).shared,false);
    assert.deepEqual(await choices(),empty);
    assert.deepEqual(await ids({topic:'动量专题'}),[]);
    const q2=await call('!questions/q2');
    await call(path,409,{rows:[{...row,questionId:'q2',revision:q2.revision},{...row,revision:updated.revision}]});
    assert.deepEqual((await call('!questions/q2')).lecturePlacements,[]);
    assert.deepEqual((await call('!questions/q1')).lecturePlacements,saved.lecturePlacements);
    await call('!students/s1',200,{action:'disable'});
    await call('question-filters',401,null,cookie);
    await call('me',401,null,cookie);
    await call('login',401,{login:nickname,password});
    await call('!students/s1',200,{action:'enable'});
    const login2=await call('login',200,{login:initial.login,password});
    await call('!students/s1',200,{action:'reset'});
    await call('me',401,null,login2.cookie);
    await call('login',401,{login:nickname,password});
    console.log('Study access, login, rotation, schedules, reapproval and search passed');
  } finally { server.close(); await db.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
