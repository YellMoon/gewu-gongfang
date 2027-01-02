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
  assert.match(importer,/studyAdmin &&[\s\S]*?<StudyLectureImport/);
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
          if(!options.recursive) throw Error('Subfolders disabled');
          return {folders: window.multi
            ? titles.map((_,i)=>({id:'root'+i,folder:'目录'+i,documents:['动量.docx'],videos:[]}))
            : [{id:'root',folder:'资料/物理',documents:['力学.docx'],videos:['例1.mp4','忽略.mp4']}],
            tools:{codexVersion:'',loggedIn:false,ffmpeg:false},warnings:[]};
        },
        localPlan:async input=>window.multi
          ? {id:'multiple',confirm:true,review:[],books:input.folders.map((entry,i)=>({
            lecture:titles[i],folder:'目录'+i,sourceFileName:entry.documents[0],clips:[],
          }))}
          : ({id:'analysis',review:['普通处理记录'],books:[{
          lecture:titles[0],folder:'资料/物理',sourceFileName:'力学.docx',clips:[],
        }],taxonomyNotes:['题型分析 · 1 份讲义',...Array.from({length:30},(_,i)=>'动量 · 碰撞 · '+i+' 题')],
        tagNotes:['逐题打标预览 · 61 题',...Array.from({length:61},(_,i)=>'例'+(i+1)+' · 动量 · 碰撞模型 · 整体法')]}),
        localClear:async()=>{},
        localApply:async input=>({books:input.titles.map((lecture,i)=>({
          lecture,id:'book'+i,folder:'目录'+i,sourceFileName:window.multi?'动量.docx':'力学.docx',videoCount:0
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
            videos:id ? [] : videos.map(q=>({...q,kind:q.kind==='practice'?'exercise':q.kind})), warnings:['未识别的录屏已忽略'], bytes: new Uint8Array([1]),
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
      modules['./StudyLocalLecture'] = load(local);
      modules['../services/studyLecture.mjs'] = load(service);
      ReactDOM.createRoot(document.querySelector('#root')).render(React.createElement(load(ui).StudyLectureImport));
    }, [compile('StudyManagement.tsx'),compile('../services/studyLecture.mjs'),compile('StudyLectureImport.tsx'),compile('StudyLocalLecture.tsx')]);

    const click = name => page.getByRole('button',{name:new RegExp(name+'$')}).click();
    const see = text => page.getByText(text,{exact:true}).waitFor();
    const events = () => page.evaluate(()=>window.events);
    const layout = async () => {
      const dimensions = await page.locator('.ant-modal-content').evaluate(el=>({
        width:el.clientWidth, scrollWidth:el.scrollWidth, bottom:Math.ceil(el.getBoundingClientRect().bottom),
        height:innerHeight, right:Math.ceil(el.getBoundingClientRect().right), viewport:innerWidth,
      }));
      assert.ok(dimensions.width >= dimensions.scrollWidth && dimensions.right <= dimensions.viewport
        && dimensions.bottom <= dimensions.height, JSON.stringify(dimensions));
    };
    const start = async () => {
      await click('资料导入');
      assert.equal(await page.getByText(/选择批量清单文件夹|选择讲义文件夹|本机 Codex 自动处理/).count(),0);
      await click('选择 Word 文件夹');
      await page.getByRole('checkbox',{name:'力学.docx'}).check();
      await page.getByRole('checkbox',{name:'例1.mp4'}).check();
      await click('逐题核对后入库');
      assert.deepEqual(await page.evaluate(()=>window.reviewSelection),{id:'root',documents:['力学.docx'],videos:['例1.mp4']});
      await see('共 224 题');
      for (const text of ['新增 2','补答案 1','保留 220','待核对 1','可绑定 2 个视频','保留已有视频','暂不绑定']) await see(text);
      const picker = page.getByRole('combobox',{name:'练习5选择视频'});
      assert.match(await picker.textContent(),/多个同号视频/);
      await picker.selectOption('file-4');
      await see('可绑定 3 个视频');
      await picker.selectOption('');
      await see('可绑定 2 个视频');
    };
    await start();
    await layout();
    await page.locator('summary').click();
    await see('未识别的录屏已忽略');
    await click('只看需核对项');
    await page.getByText('答案有冲突').waitFor();
    assert.equal(await page.locator('.ant-table-row').count(),2);
    await click('显示全部');
    await page.locator('.ant-pagination-item-23').click();
    await see('保留练习题223');
    await page.locator('.ant-pagination-item-1').click();
    await see('无视频的新练习题');
    assert.deepEqual(await events(),[['preview',224]]);
    await page.locator('.ant-modal-close').click();
    await start();
    assert.deepEqual(await events(),[['preview',224],['discard','batch-1'],['preview',224]]);
    await page.evaluate(()=>{window.pause=true;});
    await click('确认入库并绑定');
    await see('75%');
    assert.equal(await page.locator('.ant-modal-close:visible').count(),0);
    await layout();
    await page.evaluate(()=>{window.pause=false; window.allowUpload();});
    await see('绑定未完成');
    await see('已处理讲义，成功绑定 1 个视频，未完成 1 个。');
    const upload = (q,f) => ['questions','upload','q'+q,'batch-2','file-'+f,String(q).repeat(64),false];
    assert.deepEqual((await events()).slice(3),[
      ['archive',['有视频的新例题','无视频的新练习题','已有试题缺答案'].map(v=>v+'<img src="question-asset://figure-01" width="480" />'),[[0],[1],[2]]],
      ['status','task-1'], ['draft','task-1'], ['apply','task-1'],upload(0,0),upload(2,1),
    ]);
    await page.evaluate(()=>{window.pause=true;});
    await click('继续未完成项');
    await see('75%');
    await click('停止后续处理');
    await see('本次操作已停止，已入库的试题和已绑定的视频会保留。');
    assert.equal(await page.evaluate(()=>window.listener),null);
    assert.deepEqual((await events()).slice(9),[upload(2,1),['cancel']]);
    await page.evaluate(()=>{window.pause=false;});
    await click('继续未完成项');
    await see('已处理讲义，成功绑定 2 个视频。');
    await layout();
    assert.deepEqual((await events()).slice(11),[upload(2,1),['discard','batch-2']]);
    assert.equal(await page.getByText('已绑定',{exact:true}).count(),2);
    assert.equal(await page.getByText('继续未完成项').count(),0);
    assert.equal(await page.evaluate(()=>window.listener),null);
    await page.locator('.ant-modal-close').click();
    const receipts=()=>page.evaluate(()=>window.receipts);
    assert.equal((await receipts()).length,1);
    assert.equal((await receipts())[0].length,223);
    assert.equal((await receipts())[0][0].placements[0].lecture,'电磁感应练习');
    await click('资料导入');
    await page.evaluate(()=>{window.multi=true;});
    await click('选择 Word 文件夹');
    await page.getByRole('checkbox',{name:/全选讲义/}).check();
    assert.equal(await page.getByRole('button',{name:'逐题核对后入库'}).count(),0);
    await click('开始自动处理');
    await see('2025年秋季高二同步讲义 · 动量专题');
    await see('2026届选考复习讲义 · 动量专题');
    assert.equal((await receipts()).length,1);
    assert.equal(await page.getByText('视频',{exact:true}).count(),0);
    await click('确认批量入库');
    await page.getByText('归属已核验 223',{exact:false}).nth(1).waitFor();
    assert.equal((await receipts()).length,3);
    assert.deepEqual((await receipts()).slice(1).map(rows=>rows[0].placements[0].lecture),
      ['2025年秋季高二同步讲义 · 动量专题','2026届选考复习讲义 · 动量专题']);
    await layout();
    await page.locator('.ant-modal-close').click();
    await click('资料导入');
    await page.evaluate(()=>{window.multi=false;});
    await click('选择 Word 文件夹');
    await page.getByRole('checkbox',{name:'力学.docx'}).check();
    await click('开始自动处理');
    await see('题型分析 · 1 份讲义');
    await page.getByText(/本次分析未修改分类树/).waitFor();
    const summary=page.getByText('查看题型与分类建议（30 条）');
    assert.equal(await page.getByText('动量 · 碰撞 · 1 题',{exact:true}).isVisible(),false);
    await summary.click();
    await see('动量 · 碰撞 · 1 题');
    assert.ok(await summary.evaluate(el=>el.nextElementSibling.scrollHeight>el.nextElementSibling.clientHeight));
    await see('处理记录与文件提示（1）');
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
    await layout();
    await click('移除');
    await page.getByRole('button',{name:'选择 Word 文件夹'}).waitFor();
    assert.equal(await page.getByText('题型分析 · 1 份讲义').count(),0);
    assert.equal(await page.getByText('逐题打标预览 · 61 题').count(),0);
    await page.locator('.ant-modal-close').click();
    assert.deepEqual(errors,[]);
    console.log('Lecture import passed: preview, confirmation, media alignment, conflict filtering, existing video protection, cancellation, retry, pagination and layout');
  } finally {
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
