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
        await fs.writeFile(path.join(group.folder,'.gewu-lecture.json'),
          JSON.stringify({version:1,lectures:group.lectures}),'utf8');
        return {ok:true,applied:true,folders:[{folder:group.folder,targets:group.lectures}]};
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
    const bridge=createStudyLan({appRoot:dir,choose:async()=>[a]});
    await assert.rejects(bridge.localFolders({recursive:'false'}),/CHANGED/);
    const shallow=await bridge.localFolders({recursive:false});
    assert.deepEqual(shallow.folders.map(f=>f.folder),['资料']);
    const deep=await bridge.localFolders({recursive:true});
    assert.deepEqual(deep.folders.map(f=>f.folder),['资料/高三/动量','资料/高二/动量']);
    bridge.reset();
    console.log('Recursive and flat discovery, PDF filtering, generated clips, nested names, exclusions, cancellation, protected titles, limits and subset apply passed.');
  } finally {
    assert.equal(path.dirname(dir),tmp);
    assert.ok(path.basename(dir).startsWith('gewu-walk-'));
    if(linked)await fs.unlink(link);
    await fs.rm(dir,{recursive:true});
  }
}
test().catch(e=>{console.error(e);process.exitCode=1;});
