'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { chromium } = require('playwright');

function compile(file) {
  return ts.transpileModule(fs.readFileSync(path.join(__dirname, file), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React, esModuleInterop: true,
    },
  }).outputText;
}

async function run() {
  const pageSource = name => fs.readFileSync(path.join(__dirname,'../pages/'+name+'.tsx'),'utf8');
  const importer = pageSource('QuestionBankImport');
  assert.match(importer,/if \(studyAdmin\) return <StudyLectureImport/);
  assert.doesNotMatch(importer,/StudyBatchVideos/);
  assert.doesNotMatch(pageSource('QuestionBankPreview'),/StudyLectureImport|StudyBatchVideos/);

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', error => {errors.push(error.message); console.error(error.message);});
    await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>');
    for (const file of [
      path.join(path.dirname(require.resolve('react')), 'umd/react.production.min.js'),
      path.join(path.dirname(require.resolve('react-dom')), 'umd/react-dom.production.min.js'),
      require.resolve('dayjs'), require.resolve('antd/dist/antd.min.js'), require.resolve('@ant-design/icons/dist/index.umd.min.js'),
    ]) await page.addScriptTag({ path: file });

    await page.addStyleTag({path:path.join(__dirname,'StudyLocalLecture.css')});
    // Execute the actual component, planner, submission loop and progress bridge.
    // Only OS dialogs, parser, cloud transport and NAS are fixtures.
    await page.evaluate(([management, service, ui, local]) => {
      const events = window.events = [];
      const questions = [
        ['example', 1, '有视频的新例题'],
        ['practice', 1, '无视频的新练习题'],
        ['practice', 2, '已有试题缺答案'],
        ['practice', 3, '已有视频的练习题'],
        ['practice', 4, '冲突题目'],
        ['practice', 5, '多个文件的练习题'],
      ].map(([kind, number, stem]) => ({ kind, number, stem }));
      for (let i=6; i<224; i++) questions.push({ kind:'practice', number:i, stem:'保留练习题 '+i });
      const videos = [0,2,3,4,5,5].map((i,j) => ({ ...questions[i], id:'file-'+j,
        file: '电磁感应-' + (i ? '' : '例') + questions[i].number + '.mp4' }));
      let batch = 0;
      let first = true;
      const titles=['2025年秋季高二同步讲义 · 动量专题','2026届选考复习讲义 · 动量专题'];
      window.receipts=[];
      window.studyLan = {
        localFolders:async options=>{
          if(!['files','folders'].includes(options.kind))throw Error('Legacy picker');
          if(!options.recursive) throw Error('Subfolders disabled');
          return {folders: window.multi
            ? titles.map((_,i)=>({id:'root'+i,folder:'目录'+i,documents:['动量.docx'],videos:[]}))
            : [{id:'root',folder:'资料/物理',documents:['力学.docx'],videos:['例1.mp4','忽略.mp4']}],
            tools:{codexVersion:'',loggedIn:false,ffmpeg:false},warnings:[]};
        },
        localPlan:async input=>!input.auto?Promise.reject(Error('missing auto')):window.multi
          ? {id:'multiple',confirm:true,review:[],books:input.folders.map((entry,i)=>({
            lecture:titles[i],folder:'目录'+i,sourceFileName:entry.documents[0],clips:[],
          }))}
          : ({id:'analysis',review:['普通处理记录'],books:[{
          lecture:titles[0],folder:'资料/物理',sourceFileName:'力学.docx',clips:[],
        }],taxonomyNotes:['题型分析 · 1 份讲义',...Array.from({length:30},(_,i)=>'动量 · 碰撞 · '+i+' 题')],
        tagNotes:['逐题打标预览 · 61 题',...Array.from({length:61},(_,i)=>'例'+(i+1)+' · 动量 · 碰撞模型 · 整体法')]}),
        localClear:async()=>{},
        localApply:async input=>({books:input.titles.map((lecture,i)=>({
          lecture,id:'book'+i,folder:'目录'+i,sourceFileName:window.multi?'动量.docx':'力学.docx',videoCount:window.multi?0:2
        })),warnings:[]}),
        lecture: async id => {
          if (typeof id!=='string') {
            window.reviewSelection=id;
            id=undefined;
          }
          return {
            ...(id ? {lecture:titles[+id.slice(-1)]} : {}),
            batchId: 'batch-' + ++batch, sourceFileName: '电磁感应练习.docx',
            questions:questions.map(q=>({...q,kind:q.kind==='practice'?'exercise':q.kind})),
            videos:window.multi ? [] : videos.map(q=>({...q,kind:q.kind==='practice'?'exercise':q.kind})), warnings:['未识别的录屏已忽略'], bytes: new Uint8Array([1]),
          };
        },
        discard: async id => events.push(['discard',id]),
        onProgress: handler => {
          if (window.listener) throw new Error('Duplicate progress subscription');
          window.listener = handler;
          return () => { window.listener = null; };
        },
        cancel: async () => { events.push(['cancel']); window.allowUpload(); },
      };
      window.desktopIdentitySessionProvider = {
        manageStudy: async ({resource, action, id, batch, replace, onStage, signal}) => {
          events.push([resource, action, id, batch.batchId, batch.id, batch.revision, replace]);
          onStage('write');
          window.listener({phase:'write', done:3, total:4});
          if (window.pause) await new Promise(resolve => { window.allowUpload = resolve; });
          if (signal.aborted) throw Error('STUDY_LAN_CANCELLED');
          if (id==='q2' && first) { first=false; throw Error('STUDY_LAN_UNAVAILABLE'); }
          return { shared:false, hasVideo:true };
        },
      };
      const target = i => ({questionId:'q'+i, hasVideo:i===3, revision:String(i % 10).repeat(64)});
      const preview = ['create','create','fill','keep','review','keep',...Array(218).fill('keep')].map((action,itemIndex) => ({
        action, itemIndex, ...(action==='review' ? {problem:'答案有冲突'} : action==='create' ? {} : target(itemIndex)),
      }));
      window.fetch = async (url, options) => {
        const action = url.split('/').pop();
        const body = JSON.parse(options.body);
        if (action==='placements') {
          window.receipts.push(body.rows);
          return {ok:true,status:200,json:async()=>({ok:true,verified:body.rows.length,added:body.rows.length})};
        }
        if(action==='preview' && body.verify){
          const rows=window.receipts.at(-1);
          const matches=rows.map((entry,itemIndex)=>({...target(Number(entry.questionId.slice(1))),
            itemIndex,action:'keep',hasVideo:true,lecturePlacements:entry.placements}));
          return {ok:true,status:200,json:async()=>({ok:true,matches})};
        }
        if (action==='status') {
          events.push(['status',body.taskId]);
          const task = {taskId:'task-1',status:'candidates_ready',sourceStorageState:'verified',mediaStorageState:'verified'};
          return {ok:true,status:200,json:async()=>({ok:true,task})};
        }
        if (action==='preview') events.push([action,body.candidates.length]);
        else if (action==='apply') events.push([action,body.taskId]);
        else throw Error('Unexpected cloud call');
        const matches = action==='preview' ? preview :
          preview.slice(0,3).map(row => ({...row,...target(row.itemIndex)}));
        return {ok:true,status:200,json:async()=>({ok:true,matches})};
      };
      const client = {
        parseFromWord: async () => ({
          candidates:questions.map(q=>({candidate:{source_type:q.kind,stem:q.stem+'<img src="question-asset://figure-01" width="480" />'}})),
          mediaBytes:questions.map((_,i)=>[i]),
        }),
        createFromParsed: async ({parsed}) => {
          events.push(['archive',parsed.candidates.map(c=>c.candidate.stem),parsed.mediaBytes]);
          return {taskId:'task-1',status:'processing',sourceStorageState:'pending',mediaStorageState:'pending'};
        },
        prepareDrafts: async taskId => { events.push(['draft',taskId]); return {taskId,status:'drafts_prepared'}; },
      };
      const auth = { readDesktopAuthorizationSession: () => ({
        authorization: 'Bearer fixture', authContext: { activeRole:'super_admin',deviceId:'desktop' },
      }) };
      const modules = {
        react: window.React, antd: window.antd, '@ant-design/icons':window.icons,
        '../services/desktopAuthorizationSession.mjs':auth, './desktopAuthorizationSession.mjs':auth,
        './desktopQuestionImportClient.mjs':{createDesktopQuestionImportClient:()=>client},
        './managedSyncConfig.mjs':{resolveDesktopIdentityBaseUrl:()=> 'https://fixture.invalid'},
      };
      const load = code => {
        const values = {};
        new Function('require','exports',code)(key=>modules[key],values);
        return values;
      };
      modules['./StudyManagement'] = load(management);
      modules['../../shared/studyVideoLookup']={};
      modules['./StudyLocalLecture'] = load(local);
      modules['../services/studyLecture.mjs'] = load(service);
      modules['./studyPaperImport.mjs']={};
      ReactDOM.createRoot(document.querySelector('#root')).render(React.createElement(load(ui).StudyLectureImport));
    }, [compile('StudyManagement.tsx'),compile('../services/studyLecture.mjs'),compile('StudyLectureImport.tsx'),compile('StudyLocalLecture.tsx')]);

    const click=name=>page.getByRole('button',{name,exact:true}).click();
    const see=text=>page.getByText(text,{exact:true}).waitFor();
    const receipts=()=>page.evaluate(()=>window.receipts);
    const events=()=>page.evaluate(()=>window.events);
    await page.evaluate(()=>{window.pause=true;});
    await click('选择文件夹');
    await see('75%');
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.equal(await page.locator('input[type=checkbox]').count(),0);
    assert.deepEqual((await events()).slice(0,5),[
      ['preview',224],
      ['archive',['有视频的新例题','无视频的新练习题','已有试题缺答案'].map(v=>v+'<img src="question-asset://figure-01" width="480" />'),[[0],[1],[2]]],
      ['status','task-1'], ['draft','task-1'], ['apply','task-1']]);
    assert.equal((await receipts())[0].length,223);
    assert.equal((await receipts())[0][0].placements[0].lecture,'2025年秋季高二同步讲义 · 动量专题');
    await page.evaluate(()=>{window.pause=false;window.allowUpload();});
    await page.getByRole('button',{name:'重试未完成项'}).waitFor();
    const uploads=async()=>(await events()).filter(e=>e[1]==='upload');
    assert.deepEqual((await uploads()).map(x=>[x[2],x[4],x[6]]),[['q0','file-0',false],['q2','file-1',false]]);
    assert.equal(await page.evaluate(()=>window.listener),null);
    await see('题型分析 · 1 份讲义');
    const summary=page.getByText('查看题型与分类建议（30 条）');
    assert.equal(await page.getByText('动量 · 碰撞 · 1 题',{exact:true}).isVisible(),false);
    await summary.click();
    await see('动量 · 碰撞 · 1 题');
    assert.ok(await summary.evaluate(el=>el.nextElementSibling.scrollHeight>el.nextElementSibling.clientHeight));
    await see('逐题打标预览 · 61 题');
    const candidates=page.locator('details').filter({hasText:'查看逐题候选标签（61 条）'});
    const tag=n=>page.getByText('例'+n+' · 动量 · 碰撞模型 · 整体法',{exact:true});
    assert.equal(await tag(1).isVisible(),false);
    await candidates.locator('summary').click();
    await tag(1).waitFor();
    assert.equal(await tag(21).count(),0);
    await candidates.locator('.ant-pagination-next').click();
    await tag(21).waitFor();
    assert.equal(await tag(1).count(),0);
    await see('动量 · 碰撞 · 1 题');
    await page.evaluate(()=>{window.multi=true;});
    await click('选择文件');
    await page.waitForFunction(()=>window.receipts.length===3);
    await page.getByText(/归属已核验 223/).nth(1).waitFor();
    assert.equal((await uploads()).length,2,'Word only never uploads a video');
    assert.equal(await page.getByText(/题型分析 · 1 份讲义/).count(),0);
    assert.deepEqual((await receipts()).slice(1).map(rows=>rows[0].placements[0].lecture),
      ['2025年秋季高二同步讲义 · 动量专题','2026届选考复习讲义 · 动量专题']);
    assert.ok(await page.locator('.auto-import').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.deepEqual(errors,[]);
    console.log('One action runs selection through archive, conflict filtering, auto binding and readback; Word-only and analysis pagination passed.');
  } finally {
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
