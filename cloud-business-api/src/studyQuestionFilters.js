'use strict';
const {failure}=require('./studyAccounts');
const fields=['year','grade','term','topic','kind','number'];
const kinds=['例题','练习题'];
const grades=['初一','初二','初三','高一','高二','高三','复习'];
const terms=['春学期','暑期','秋学期','寒假'];
const normal=s=>String(s??'').normalize('NFKC').trim();
const digits={'1':'一','2':'二','3':'三'};
const yearOf=s=>s.match(/(?:^|[^\d])((?:19|20)\d{2})(?!\d)/u)?.[1] || '';
function gradeOf(s){
  const found=s.match(/[高初][一二三123]/u)?.[0];
  return found ? found[0]+(digits[found[1]]||found[1]) : (s==='复习'?'复习':'');
}
function termOf(s){
  const found=s.match(/春(?:季|学期|期|班)|暑(?:期|假|季)|秋(?:季|学期|期|班)|寒(?:假|期)|冬季/u)?.[0];
  return found?({春:'春学期',暑:'暑期',秋:'秋学期',寒:'寒假',冬:'寒假'})[found[0]]:'';
}

// Extract the topic segment. Don't fall back to private series names or notes.
function topicOf(title){
  const text=title.replace(/\.docx$/iu,'').trim();
  const parts=text.split(/[·•|｜]/u);
  let part=parts.at(-1).trim();
  const numbered=part.match(/(?:专题\s*[\d一二三四五六七八九十百]+|第\s*[\d一二三四五六七八九十百]+(?:[、,至—-][\d一二三四五六七八九十百]+)*[章讲课节])[\s._、:：—–-]*([^\d\s._、:：—–-].*)$/u);
  if(numbered) part=numbered[1].trim();
  else if(/讲义[\s._、:：—–-]+.+/u.test(part)) part=part.split(/讲义[\s._、:：—–-]+/u).at(-1).trim();
  else if(parts.length===1){
    if(/专题$/u.test(part)) part=part.replace(/^.*(?:讲义|同步课|复习课|[高初][一二三123]|春季|秋季|春学期|秋学期|暑期|暑假|寒假)[\s._、:：—–-]*/u,'');
    else if(!/^(?:运动学|力与平衡|力与运动|抛体运动|圆周运动|天体运动|功能原理|动量|机械振动|机械波|热学|光学|近代物理|电路|电磁学|电磁感应|机械能|牛顿运动定律|磁场|电场|电学实验|力学实验)$/u.test(part)) return '';
  }
  if(!part || part==='专题' || part.length>64 || /(?:讲义|内部|私有|教师|学生|电话|微信|答案|班级|[0-9]{5}|[\\/\p{Cc}\p{Cf}@<>])/u.test(part))return '';
  return part;
}
function describe(lecture){
  const text=normal(lecture);
  return {year:yearOf(text),grade:gradeOf(text),term:termOf(text),topic:topicOf(text)};
}

function selection(query){
  const result={};
  for(const key of fields){
    if(!Object.hasOwn(query,key))continue;
    const v=query[key];
    if(typeof v!=='string'||v.length>128||/[\p{Cc}\p{Cf}]/u.test(v))throw failure(400,'筛选条件无效');
    const value=normal(v);
    if(!value)continue;
    if((key==='year'&&!/^(?:19|20)\d{2}$/u.test(value)) ||
       (key==='grade'&&!grades.includes(value)) ||
       (key==='term'&&!terms.includes(value)) ||
       (key==='topic'&&value.length>64) ||
       (key==='kind'&&!kinds.includes(value)) ||
       (key==='number'&&!/^[1-9]\d{0,4}$/u.test(value)))throw failure(400,'筛选条件无效');
    result[key]=value;
  }
  return result;
}

const topicOrder=new Intl.Collator('zh-CN',{numeric:true});
const order={
  year:(a,b)=>Number(b)-Number(a),
  grade:(a,b)=>grades.indexOf(a)-grades.indexOf(b),
  term:(a,b)=>terms.indexOf(a)-terms.indexOf(b),
  topic:topicOrder.compare,
  kind:(a,b)=>kinds.indexOf(a)-kinds.indexOf(b),
  number:(a,b)=>Number(a)-Number(b)
};

// Never combine a year from one book with a number from another book.
function narrow(rows,selected){
  const titles=new Map(), lectures=new Set(), legacy=new Set();
  const options=Object.fromEntries(fields.map(key=>[key,new Set()]));
  for(const row of rows){
    let data;
    if(row.lecture!=null){
      if(!titles.has(row.lecture))titles.set(row.lecture,describe(row.lecture));
      data={...titles.get(row.lecture),kind:row.kind==='example'?'例题':row.kind==='exercise'?'练习题':'',
        number:String(row.question_number??'')};
    }else{
      const [year,grade,term]=JSON.parse(row.legacy);
      data={year:yearOf(normal(year)),grade:gradeOf(normal(grade)),term:termOf(normal(term))};
    }
    const misses=fields.filter(key=>selected[key] && data[key]!==selected[key]);
    if(!misses.length){
      if(row.lecture!=null)lectures.add(row.lecture);
      else legacy.add(row.legacy);
    }
    // Each menu retains alternatives under the other active filters.
    if(misses.length<=1) for(const key of misses.length?misses:fields){
      if(data[key])options[key].add(data[key]);
    }
  }
  const filters=Object.fromEntries(fields.map(key=>[key,[...options[key]].sort(order[key])]));
  return {filters,lectures:[...lectures],legacy:[...legacy]};
}
module.exports={selection,narrow,describe};
