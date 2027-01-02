'use strict';
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createProcessor}=require('../public/studyLocalProcess');
const {createStudyLan}=require('../public/studyLan');

async function test(){
  const tmp=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(tmp,'gewu-walk-'));
  const full=name=>path.join(dir,name);
  const link=full('甲/资料/链接');
  const file=async name=>{
    await fs.mkdir(path.dirname(full(name)),{recursive:true});
    await fs.writeFile(full(name),'fixture','utf8');
  };
  let linked=false;
  try{
    const a=full('甲/资料'),b=full('乙/资料');
    const fixture=[
      '甲/资料/末卷.DOCX','甲/资料/末卷.pdf','甲/资料/旧卷.doc','甲/资料/~$末卷.docx',
      '甲/资料/高二/动量/讲义.docx','甲/资料/高二/动量/课堂.MP4','甲/资料/高二/动量/讲义（逐题）/例1.mp4',
      '甲/资料/高二/动量/讲义（逐题）/勿导.docx','甲/资料/高二/动量/逐题/2.mp4',
      '甲/资料/高三/动量/讲义.docx','甲/资料/旧数据/无关.pdf','甲/资料/孤立/课堂.mp4',
      '乙/资料/末卷.DOCX','外部/不应处理.docx',
      ...['.gewu-video','~$副本','__pycache__','node_modules','$RECYCLE.BIN','System Volume Information'].map(n=>'甲/资料/'+n+'/忽略.docx'),
    ];
    for(const f of fixture)await file(f);
    await fs.symlink(full('外部'),link,process.platform==='win32'?'junction':'dir');
    linked=true;
    let roots=[a,b],request;
    const signal=new AbortController().signal;
    const processor=createProcessor({appRoot:dir,choose:async()=>roots,detect:async()=>({ffmpeg:true}),
      run:async (_,mode,data)=>{
        if(mode==='plan'){
          request=data;
          // The duplicate has been omitted. A custom name belongs to the
          // original selected subfolder even when file names collide.
          return {plan:{version:1,folders:[{folder:full('甲/资料/高二/动量'),lectures:[
            {file:'讲义.docx',lecture:'动量',sha256:'a'.repeat(64),videos:[]},
          ]}]},review:['内容重复'],taxonomyNotes:['题型分析 · 1 题','力学 · 碰撞','',null],
            tagNotes:['逐题打标预览 · 1 题','例1 · 动量',null,'',0]};
        }
        const group=data.folders[0];
        return {ok:true,applied:true,folders:[{folder:group.folder,targets:group.lectures,
          manifest:{version:1,lectures:group.lectures}}]};
      }});
    const {folders,warnings}=await processor.folders(signal);
    assert.deepEqual(folders.map(f=>f.folder),['资料','资料（2）','资料/高三/动量','资料/高二/动量']);
    assert(!JSON.stringify(folders).includes(JSON.stringify(dir).slice(1,-1)));
    assert.deepEqual(folders[0].documents,['末卷.DOCX']);
    const target=folders.find(f=>f.folder.includes('高二'));
    assert.deepEqual(target.videos,['讲义（逐题）/例1.mp4','课堂.MP4','逐题/2.mp4'].sort());
    for(const value of ['2 份 PDF','1 份旧版 DOC','链接','孤立'])assert.ok(warnings.join().includes(value));
    roots=[a,full('甲/资料/高二/动量')];
    assert.equal((await processor.folders(signal)).folders.length,0);
    const selection=folders.map(({id,documents})=>({id,documents,videos:[]}));
    await assert.rejects(processor.plan({folders:[{...selection[0],protectedDocuments:['末卷.pdf']}]},signal),/CHANGED/);
    selection.find(f=>f.id===target.id).protectedDocuments=['讲义.docx'];
    const systems=[{id:'m',name:'模型',subject:'物理'},{id:'k',name:'知识点',subject:'物理'},{id:'s',name:'解题方法',subject:'物理'}];
    const nodes=[{id:'n',name:'碰撞',system_id:'m',parent_id:null},{id:'z',name:'动量',system_id:'k',parent_id:null}];
    for(const taxonomy of [
      undefined,
      {taxonomy_systems:[{...systems[0],name:'其他'}],taxonomy_nodes:[]},
      {taxonomy_systems:[{...systems[0],subject:'数学'}],taxonomy_nodes:nodes},
      {taxonomy_systems:systems,taxonomy_nodes:[{...nodes[0],system_id:'other'}]},
      {taxonomy_systems:systems,taxonomy_nodes:Array(20001).fill(nodes[0])},
      {taxonomy_systems:systems,taxonomy_nodes:Array(2000).fill({...nodes[0],name:'字'.repeat(512)})},
    ]){
      await processor.plan({folders:selection,taxonomy},signal);
      assert.deepEqual(request.taxonomy,{});
    }
    const plan=await processor.plan({folders:selection,taxonomy:{taxonomy_systems:systems.map(s=>({...s,hidden:true})),
      taxonomy_nodes:nodes.map(n=>({...n,other:'忽略'})),other:true}},signal);
    assert.deepEqual(request.taxonomy,{taxonomy_systems:systems,taxonomy_nodes:nodes});
    assert.deepEqual(plan.taxonomyNotes,['题型分析 · 1 题','力学 · 碰撞']);
    assert.deepEqual(plan.tagNotes,['逐题打标预览 · 1 题','例1 · 动量']);
    assert.deepEqual(request.folders.find(f=>f.folder===full('甲/资料/高二/动量')).protectedDocuments,['讲义.docx']);
    assert.equal(request.folders[0].protectedDocuments,undefined);
    assert.deepEqual(plan.books.map(f=>f.folder),['资料/高二/动量']);
    const [item]=await processor.apply({id:plan.id,titles:['高二动量']},signal);
    assert.equal(item.view.folder,'资料/高二/动量');
    assert.equal(item.view.lecture,'高二动量');
    roots=[a];
    let calls=0;
    await assert.rejects(processor.folders({get aborted(){return ++calls>24;}}),/CANCELLED/);
    assert.equal((await processor.folders(signal)).folders.length,3);
    processor.clear();
    for(let i=0;i<65;i++)await file('大批/'+i+'/例题.docx');
    for(let i=0;i<129;i++)await file('大批/超限/'+i+'.docx');
    roots=[full('大批')];
    const many=await processor.folders(signal);
    assert.equal(many.folders.length,65);
    assert(many.warnings.join().includes('超过单目录上限'));
    await assert.rejects(processor.plan({folders:many.folders},signal),/CHANGED/);
    const preview=createProcessor({appRoot:dir,choose:async()=>[b],detect:async()=>({})});
    await file('乙/资料/例1.mp4');
    await file('乙/资料/例2.mp4');
    const picked=(await preview.folders(signal,{recursive:false})).folders[0];
    const one={id:picked.id,documents:['末卷.DOCX'],videos:['例2.mp4']};
    const parse=async()=>({questions:[{kind:'example',number:2}],warnings:[]});
    const result=await preview.review(one,signal,parse);
    assert.deepEqual(result.view.videos.map(v=>v.file),['例2.mp4']);
    assert.deepEqual((await preview.review({...one,videos:[]},signal,parse)).view.videos,[]);
    for(const change of [{id:'other'},{documents:['其他.docx']},{videos:['../外部/例2.mp4']}]){
      await assert.rejects(preview.review({...one,...change},signal,parse),/CHANGED/);
    }
    // A portable folder can be resumed without selecting a JSON file. Only
    // checked clips are carried over and the original matches stay untouched.
    const record=path.join(b,'.gewu-lecture.json');
    const previous=JSON.stringify({version:1,lectures:[{
      file:'末卷.DOCX',lecture:'先前归属',sha256:'a'.repeat(64),
      videos:[1,2].map(number=>({file:'例'+number+'.mp4',sha256:'b'.repeat(64),kind:'example',group:1,number}))
    }]});
    await fs.writeFile(record,previous,'utf8');
    const restored=await preview.plan({folders:[one]},signal);
    assert.equal(restored.confirm,true);
    assert.deepEqual(restored.books[0].clips,['例2.mp4 → 例2']);
    const [recorded]=await preview.apply({id:restored.id,titles:['动量讲义']},signal);
    assert.equal(recorded.view.lecture,'动量讲义');
    assert.equal(recorded.view.videoCount,1);
    assert.equal(recorded.book.videos[0].number,2);
    assert.equal(await fs.readFile(record,'utf8'),previous);
    preview.clear();
    await assert.rejects(preview.review(one,signal,parse),/CHANGED/);
    // A single picker can be reused for either or both roles. Both roots
    // contain the same clip name; only the selected file may reach upload.
    const {openBook,verifyClip}=require('../public/studyLectureBatch');
    const digest=require('../public/studyLanFiles').sha(Buffer.from('fixture'));
    const external=full('成片');
    await file('成片/例2.mp4');
    await file('成片/逐题/例3.mp4');
    let damage='',scans=[];
    roots=[b,external,a];
    const split=createProcessor({appRoot:dir,choose:async()=>roots,
      detect:async(_,options)=>{scans.push(options.skipFFmpeg);return options.skipFFmpeg?{}:{ffmpeg:true};},
      run:async(_,mode,data,tools)=>{
        const source=data.folders[0];
        const folder=source.folder;
        if(mode==='plan'){
          request=data;
          assert.equal(!!tools.ffmpeg,Boolean(source.videos.length));
          const videos=source.videos.map(file=>({file,label:'例2',group:1,sha256:digest}));
          return {plan:{version:1,folders:[{folder,videoFolder:damage==='plan'?a:source.videoFolder,
            lectures:[{file:source.documents[0],lecture:'新归属',sha256:digest,videos}]}]}};
        }
        const lectures=source.lectures.map(book=>({...book,videos:book.videos.map(v=>({
          kind:'example',number:2,group:1,sha256:v.sha256,file:damage==='file'?'例1.mp4':v.file,
        }))}));
        const manifest={version:1,lectures};
        const targets=lectures.map(book=>({file:book.file,videos:book.videos.map(v=>v.file)}));
        if(!source.videoFolder && targets[0].videos.length)
          await fs.writeFile(path.join(folder,'.gewu-lecture.json'),JSON.stringify(manifest),'utf8');
        return {ok:true,applied:true,folders:[{folder,targets,videoFolder:damage==='apply'?a:source.videoFolder,
          manifest:damage==='missing'?undefined:manifest}]};
      }});
    const choose=async kind=>(await split.folders(signal,{kind,recursive:false})).folders;
    await assert.rejects(choose('invalid'),/CHANGED/);
    const mixed=await choose('mixed');
    assert.deepEqual(mixed.map(row=>[row.documents.length,row.videos.length]),[[1,2],[0,2],[1,0]]);
    const [shared,clips,plain]=mixed;
    assert.deepEqual(await choose('word'),[shared,plain]);
    assert.deepEqual(await choose('video'),[shared,clips]);
    assert.deepEqual(await choose('mixed'),mixed);
    assert.deepEqual(scans,[false,true,false,false]);
    const cross={...one,id:shared.id,videoId:clips.id};
    const review=await split.review(cross,signal,parse);
    assert.deepEqual(review.view.videos.map(v=>v.file),['例2.mp4']);
    assert.equal((await verifyClip([...review.ids.values()][0])).file,path.join(external,'例2.mp4'));
    const sub=await split.review({...cross,videos:['逐题/例3.mp4']},signal,parse);
    assert.equal((await verifyClip([...sub.ids.values()][0])).file,path.join(external,'逐题/例3.mp4'));
    assert.equal(split.resolveSelection(cross).videoDir,external);
    clips.videos.push('例1.mp4'); // Returned lists are not the authorization record.
    const renamed=path.join(external,'移走.mp4');
    await fs.rename(path.join(external,'例2.mp4'),renamed);
    await assert.rejects(split.review(cross,signal,parse),/CHANGED/);
    await fs.rename(renamed,path.join(external,'例2.mp4'));
    for(const change of [{videoId:'other'},{videoId:b},{videoId:null},{videos:['例1.mp4']},{videos:['../例2.mp4']},
      {documents:['不存在.docx']},{id:clips.id}]){
      await assert.rejects(split.review({...cross,...change},signal,parse),/CHANGED/);
      await assert.rejects(split.plan({folders:[{...cross,...change}]},signal),/CHANGED/);
    }
    await assert.rejects(split.plan({folders:[cross,{...cross,id:plain.id}]},signal),/CHANGED/);
    for(damage of ['plan','apply','file','missing','']){
      const run=async()=>{
        const p=await split.plan({folders:[cross]},signal);
        assert.equal(request.folders[0].videoFolder,external);
        assert.equal(request.folders[0].folder,b);
        assert(!JSON.stringify(p).includes(JSON.stringify(dir).slice(1,-1)));
        return split.apply({id:p.id,titles:['跨目录']},signal);
      };
      if(damage)await assert.rejects(run(),/CHANGED|MANIFEST_INVALID/);
      else {
        const [fresh]=await run();
        const loaded=await openBook(fresh,dir,signal,async doc=>{
          assert.equal(doc,path.join(b,'末卷.DOCX'));
          return {questions:[{kind:'example',number:2,group:1}]};
        });
        assert.equal((await verifyClip([...loaded.ids.values()][0])).file,path.join(external,'例2.mp4'));
        assert.equal(loaded.view.videos[0].file,'例2.mp4');
      }
      assert.equal(await fs.readFile(record,'utf8'),previous);
    }
    await assert.rejects(split.review(cross,signal,parse),/CHANGED/);
    // A generated clip may be opened only below its own book's output
    // directory on the video side. An unrelated existing clip is rejected.
    const cut=createProcessor({appRoot:dir,choose:async()=>[b,external],detect:async()=>({ffmpeg:true}),
      run:async(_,mode,data)=>{
        const {folder,videoFolder}=data.folders[0];
        const book={file:'末卷.DOCX',sha256:digest,lecture:'剪辑'};
        if(mode==='plan'){
          const sources=[{file:'例2.mp4',sourceSha256:digest,clips:[{label:'T1',group:1,ranges:[[2,5]]}]}];
          return {plan:{version:1,folders:[{folder,videoFolder,lectures:[{...book,sources}]}]}};
        }
        const name=(damage?'其他':'末卷')+'（逐题）/例2-第1组-T1.mp4';
        const videos=[{file:name,number:1,group:1,kind:'exercise',sha256:digest}];
        return {ok:true,applied:true,folders:[{folder,videoFolder,targets:[{file:book.file,videos:[name]}],
          manifest:{version:1,lectures:[{...book,videos}]}}]};
      }});
    const [bookDir,videoDir]=(await cut.folders(signal,{kind:'mixed',recursive:false})).folders;
    const planned=await cut.plan({folders:[{...cross,id:bookDir.id,videoId:videoDir.id}]},signal);
    const accept=()=>cut.apply({id:planned.id,titles:['剪辑']},signal);
    damage='cut';
    await assert.rejects(accept(),/CHANGED/);
    damage='';
    const [generated]=await accept();
    assert.equal(generated.videoDir,external);
    assert.equal(generated.view.videoCount,1);
    roots=[b];
    const word=(await choose('word'))[0];
    const noVideo=await split.plan({folders:[{id:word.id,documents:word.documents,videos:[]}]},signal);
    assert.equal(noVideo.confirm,undefined);
    assert.deepEqual(scans.slice(-2),[true,true]);
    assert.equal(Object.hasOwn(request.folders[0],'videoFolder'),false);
    const [fresh]=await split.apply({id:noVideo.id,titles:['只读 Word']},signal);
    assert.equal(fresh.view.videoCount,0);
    assert.equal(await fs.readFile(record,'utf8'),previous);
    // Local, matched clips retain the original disk-manifest path.
    const local=full('同目录');
    await file('同目录/讲义.docx');
    await file('同目录/例2.mp4');
    roots=[local];
    const [both]=await choose('mixed');
    const sharedPlan=await split.plan({folders:[both]},signal);
    assert.equal(Object.hasOwn(request.folders[0],'videoFolder'),false);
    const [saved]=await split.apply({id:sharedPlan.id,titles:['同目录']},signal);
    assert.equal(saved.videoDir,local);
    assert.equal(saved.view.videoCount,1);
    assert.equal(JSON.parse(await fs.readFile(path.join(local,'.gewu-lecture.json'),'utf8')).lectures[0].lecture,'同目录');

    const bridge=createStudyLan({appRoot:dir,choose:async()=>[a]});
    await assert.rejects(bridge.localFolders({recursive:'false'}),/CHANGED/);
    const shallow=await bridge.localFolders({recursive:false});
    assert.deepEqual(shallow.folders.map(f=>f.folder),['资料']);
    const deep=await bridge.localFolders({recursive:true});
    assert.deepEqual(deep.folders.map(f=>f.folder),['资料/高三/动量','资料/高二/动量']);
    bridge.reset();
    console.log('Recursive discovery, role reuse, split folders, Word-only import, tamper rejection, clip scope, cancellation and subset apply passed.');
  } finally {
    assert.equal(path.dirname(dir),tmp);
    assert.ok(path.basename(dir).startsWith('gewu-walk-'));
    if(linked)await fs.unlink(link);
    await fs.rm(dir,{recursive:true});
  }
}
test().catch(e=>{console.error(e);process.exitCode=1;});
