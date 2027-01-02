'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const ts=require('typescript');
const { chromium }=require('playwright');

async function run() {
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1024,height:768}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(6500);
    await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>');
    for (const file of [
      path.join(path.dirname(require.resolve('react')),'umd/react.production.min.js'),
      path.join(path.dirname(require.resolve('react-dom')),'umd/react-dom.production.min.js'),
      require.resolve('dayjs'),require.resolve('antd/dist/antd.min.js'),require.resolve('@ant-design/icons/dist/index.umd.min.js'),
    ]) await page.addScriptTag({path:file});
    await page.addStyleTag({path:path.join(__dirname,'StudyLocalLecture.css')});
    const script=ts.transpileModule(fs.readFileSync(path.join(__dirname,'StudyLocalLecture.tsx'),'utf8'),{
      compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.React,esModuleInterop:true},
    }).outputText;
    await page.evaluate(code=>{
      const modules={react:window.React,antd:window.antd,'@ant-design/icons':window.icons};
      const exports={};
      new Function('require','exports',code)(key=>modules[key],exports);
      const first={id:'one',folder:'高二秋季同步',documents:['动量.docx','备课笔记.docx'],videos:['课堂.mp4','其他录屏.mp4']};
      const second={id:'two',folder:'高三选考复习',documents:['动量专题.docx'],videos:['复习-例3.mp4']};
      const clips={one:'课堂.mp4 · 练习5 · 00:20–03:11',two:'复习-例3.mp4 · 例3'};
      const orphan={id:'orphan',folder:'其他目录',documents:[],videos:['无关.mp4']};
      const events=window.events=[];
      const root=ReactDOM.createRoot(document.getElementById('root'));
      let picked=0;
      window.dbService={
        getTaxonomySystems:subject=>[
          {id:'a',name:'模型',subject,other:'忽略'},
          {id:'b',name:'解题方法',subject,other:'忽略'},
          {id:'c',name:'知识点',subject},
          {id:'hidden',name:'课程分类',subject},
          {id:'d',name:'模型',subject:'数学'},
        ],
        getTaxonomyNodes:id=>[{id:id+'1',name:'受力分析',children:['忽略']},
          {id:id+'2',parent_id:id+'1',name:'整体法',other:'忽略'}],
      };
      window.studyLan={
        localFolders:async options=>{
          events.push(['scan',options]);
          return {
          folders:window.tree?Array.from({length:65},(_,i)=>({id:String(i),documents:['试卷'+i+'.docx'],videos:[],folder:'资料/'+i+'/力学'}))
            :window.many?[{...first,videos:Array.from({length:2500},(_,i)=>'video-'+i+'.mp4')}]
            :window.toolsOff?[first]:picked++===0?[first,orphan]:[second,first],
          tools:window.toolsOff?{codexVersion:'',loggedIn:false,ffmpeg:false}:{codexVersion:'0.100.0',loggedIn:true,ffmpeg:true},
          warnings:window.tree?['已忽略 3 份 PDF，只读取 Word 文档和 MP4 视频。']:[],
        };},
        localPlan:async request=>{
          events.push(['plan',request]);
          if(window.hold) await new Promise(resolve=>{window.resume=resolve;});
          if(window.error) throw Error('IPC rejected '+window.error);
          return {id:'p',tagNotes:['逐题打标预览 · 2 题','例1 · 动量'],taxonomyNotes:['题型分析 · 2 题','力学 · 整体法'],proofreading:{checked:2,modelChecked:1,truncated:false,findings:[
            {file:'动量.docx',group:1,label:'例3',field:'题干',kind:'重复字词',original:'的的',suggestion:'的',context:'小车的的动量'}
          ]},review:['分界不明确，已跳过练习6'],books:window.empty?[]:[...request.folders].reverse().map(s=>({
            lecture:s.id==='one'?'同步':'选考复习',folder:s.id==='one'?first.folder:second.folder,
            sourceFileName:s.documents[0],clips:s.videos.length?[clips[s.id]]:[],
          }))};
        },
        localApply:async request=>{
          events.push(['apply',request]);
          return {warnings:['仅准备所选资料'],books:request.titles.map((lecture,i)=>({
            id:'book-'+i,folder:'folder',sourceFileName:'src.docx',lecture,videoCount:1,
          }))};
        },
        cancel:async()=>{events.push(['cancel']);window.resume?.();},
        localClear:async()=>{events.push(['clear']);},
      };
      window.mount=()=>root.render(React.createElement(antd.Modal,{
        title:'讲义入库与视频绑定',open:true,onCancel:()=>root.render(null),width:990,style:{top:16},styles:{body:{maxHeight:'calc(100vh - 130px)',overflowY:'auto'}},footer:null,
      },React.createElement(exports.StudyLocalLecture,{
        onReady:(books,notes,suggestions,tags)=>{events.push(['ready',books,notes,suggestions,tags]);root.render(null);},
        onBusy:value=>events.push(['busy',value]),
        checkOwner:()=>{},
      })));
      window.mount();
    },script);
    const click=name=>page.getByRole('button',{name}).click();
    const box=name=>page.getByRole('checkbox',{name});
    const submit=page.getByRole('button',{name:'开始自动处理'});
    const submitDisabled=async()=>assert.ok(await submit.isDisabled());
    await click('选择 Word 文件夹');
    await box('动量.docx').waitFor();
    await submitDisabled();
    const recursive=box('包含所有子文件夹');
    assert.ok(await recursive.isChecked());
    assert.equal(await page.locator('input:checked').count(),1);
    await page.getByText(/完整副本只处理一次/).waitFor();
    await page.getByText(/未识别的题型时会附上小标题/).waitFor();
    await page.getByText('自动处理规则与题型分析').click();
    await page.getByText(/桌面端只列建议，不修改分类树/).waitFor();
    await recursive.uncheck();
    await box('动量.docx').check();
    await click('继续添加文件夹');
    await box('动量专题.docx').waitFor();
    assert.ok(await box('动量.docx').isChecked());
    assert.ok(!await box('动量专题.docx').isChecked());
    assert.equal(await box('动量.docx').count(),1);
    await box('全选讲义').check();
    await box('备课笔记.docx').uncheck();
    await box('全选视频').check();
    const secondSource=page.getByRole('combobox',{name:'高三选考复习的视频来源'});
    await secondSource.selectOption('one');
    await page.getByRole('group',{name:'高二秋季同步视频'}).last().getByRole('checkbox',{name:'课堂.mp4'}).check();
    await page.getByText(/同一个视频选在了多组/).waitFor();
    await submitDisabled();
    await secondSource.selectOption('two');
    await box('复习-例3.mp4').check();
    await box('其他录屏.mp4').uncheck();
    await page.getByText('自定义讲义归属（可选）').click();
    const title=page.getByRole('textbox',{name:'动量.docx讲义归属'});
    await title.fill('D:\\file');
    await submitDisabled();
    await title.fill('2025年秋季高二同步讲义 · 动量专题');
    assert.equal(await title.getAttribute('maxlength'),'240');
    await page.getByText('将处理 2 份 Word 资料、2 个视频。').waitFor();
    for (const width of [760,1024]) {
      await page.setViewportSize({width,height:768});
      await submit.scrollIntoViewIfNeeded();
      const layout=await page.locator('.ant-modal-body').evaluate(el=>[el.clientWidth,el.scrollWidth]);
      assert.equal(layout[0],layout[1]);
      if(process.env.GEWU_LOCAL_LECTURE_PREVIEW && width===1024)
        await page.screenshot({path:process.env.GEWU_LOCAL_LECTURE_PREVIEW,animations:'disabled'});
    }
    await page.evaluate(()=>{window.hold=true;});
    await submit.click();
    await page.waitForFunction(()=>!!window.resume);
    await click('停止处理');
    await page.getByText('已停止处理，本次未开始入库。').waitFor();
    await page.evaluate(()=>{window.hold=false;window.empty=true;});
    await submit.click();
    await page.getByText('没有可处理的讲义，请调整所选文件。').waitFor();
    await page.evaluate(()=>{window.empty=false;window.error='STUDY_LOCAL_CODEX_LOGIN';});
    await submit.click();
    await page.getByText(/请先通过本机 Codex CLI/).waitFor();
    await page.evaluate(()=>{window.error='';});
    await submit.click();
    await page.waitForFunction(()=>window.events.some(([type])=>type==='clear'));
    const records=await page.evaluate(()=>window.events);
    const events=key=>records.filter(([type])=>type===key);
    assert.equal(events('plan').at(-1)[1].proofread,true);
    assert.deepEqual(events('plan').at(-1)[1].taxonomy,{
      taxonomy_systems:[{id:'a',name:'模型',subject:'物理'},{id:'b',name:'解题方法',subject:'物理'},{id:'c',name:'知识点',subject:'物理'}],
      taxonomy_nodes:['a','b','c'].flatMap(system_id=>[
        {id:system_id+'1',parent_id:null,system_id,name:'受力分析'},
        {id:system_id+'2',parent_id:system_id+'1',system_id,name:'整体法'},
      ]),
    });
    assert.deepEqual(events('ready')[0][3],['题型分析 · 2 题','力学 · 整体法']);
    assert.deepEqual(events('ready')[0][4],['逐题打标预览 · 2 题','例1 · 动量']);
    assert.deepEqual(events('scan'),[['scan',{recursive:true,kind:'mixed'}],['scan',{recursive:false,kind:'mixed'}]]);
    assert.deepEqual(events('plan').at(-1)[1].folders,[
      {id:'one',documents:['动量.docx'],videos:['课堂.mp4'],protectedDocuments:['动量.docx']},
      {id:'two',documents:['动量专题.docx'],videos:['复习-例3.mp4']},
    ]);
    assert.deepEqual(events('apply'),[['apply',{id:'p',titles:['选考复习','2025年秋季高二同步讲义 · 动量专题']}]]);
    assert.equal(events('ready')[0][1].length,2);
    const feedback=events('ready')[0][2].join(' ');
    for (const t of ['规则检查 2 题','模型检查 1 题','例3 题干','重复字词','小车的的动量','练习6','00:20–03:11','复习-例3.mp4']) assert.ok(feedback.includes(t));
    assert.equal(events('busy').at(-1)[1],false);
    assert.equal(events('cancel').length,1);
    await page.evaluate(()=>{window.toolsOff=true;delete window.dbService;window.mount();});
    await click('选择 Word 文件夹');
    await page.getByText('未检测到 Codex').waitFor();
    await box('动量.docx').check();
    await submit.click();
    await page.waitForFunction(()=>window.events.filter(([type])=>type==='ready').length===2);
    assert.deepEqual(await page.evaluate(()=>window.events.filter(([t])=>t==='plan').at(-1)[1].folders[0].videos),[]);
    assert.deepEqual(await page.evaluate(()=>window.events.filter(([t])=>t==='plan').at(-1)[1].taxonomy),{});
    await page.evaluate(()=>{window.many=true;window.mount();});
    await click('选择 Word 文件夹');
    await box('video-0.mp4').waitFor();
    assert.equal(await page.getByRole('checkbox',{name:/video-/}).count(),16);
    await box('全选视频').check();
    await page.getByText('视频已选 2500 / 2500').waitFor();
    await page.locator('.ant-pagination-next').click();
    assert.ok(await box('video-16.mp4').isChecked());
    await page.locator('.ant-modal-close').click();
    await page.waitForFunction(()=>window.events.filter(([type])=>type==='clear').length===3);
    await page.evaluate(()=>{window.tree=true;window.mount();});
    await click('选择 Word 文件夹');
    await page.getByText('资料/0/力学',{exact:true}).waitFor();
    await page.getByText(/已忽略 3 份 PDF/).waitFor();
    await box('全选讲义').check();
    await page.getByText(/每批最多选择 64 个文件夹/).waitFor();
    await submitDisabled();
    await box('全选讲义').uncheck();
    await page.locator('.ant-pagination-next').click();
    await click('全选本页资料和视频');
    await page.getByText('资料文件夹已选 8 / 65').waitFor();
    assert.ok(await box('试卷8.docx').isChecked());
    await page.locator('.ant-pagination-prev').click();
    assert.ok(!await box('试卷0.docx').isChecked());
    assert.ok(!await submit.isDisabled());
    await page.locator('.ant-modal-close').click();
    assert.deepEqual(errors,[]);
    console.log('Local lecture UI passed: opt-in files, grouped selection, one-click plan/apply, custom title, skipped folder, reports, errors, cancellation, cleanup and lecture-only mode.');
  } finally {await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
