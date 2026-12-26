'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { mp4Validator } = require('../shared/studyMp4');

const BLOCK = 2 * 1024 ** 2;
const RESERVE = 1024 ** 3;
const sha = data => createHash('sha256').update(data).digest('hex');
const fail = code => Object.assign(new Error(code), {code});
const unavailable = () => fail('STUDY_LAN_UNAVAILABLE');
const changed = () => fail('STUDY_LAN_FILE_CHANGED');
// The installation probe is a public, deterministic 931-byte MP4 already
// verified by the managed agent. It identifies the expected storage layout.
const PROBE='e16c7f2d064317a5ba2689ed86080143519568ec38365b042568191dd6350e81';
function check(signal) {
  if (signal?.aborted) throw fail('STUDY_LAN_CANCELLED');
}
function validShare(root, interfaces=os.networkInterfaces()) {
  if (typeof root!=='string' || !root.startsWith('\\\\') || root.length>500 ||
      /[:/*?"<>|\x00-\x1f]/.test(root)) return false;
  const [server,...parts] = root.slice(2).split('\\');
  if (parts.length<2 || parts.at(-1)!=='GewuStorageAgent' ||
      parts.some(p=>!p || /[. ]$/.test(p))) return false;
  if (!require('node:net').isIPv4(server) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(server)) return false;
  const ip = s=>s.split('.').reduce((x,n)=>(x<<8)|Number(n),0);
  return Object.values(interfaces).flat().some(n=>n && n.family==='IPv4' && !n.internal &&
    n.address!==server && ip(n.netmask)!==0 && ((ip(n.address)^ip(server)) & ip(n.netmask))===0);
}

async function directory(folder, create=false) {
  if (create) {
    try { await fs.mkdir(folder); }
    catch (error) { if (error.code!=='EEXIST') throw error; }
  }
  const st=await fs.lstat(folder);
  if (!st.isDirectory() || st.isSymbolicLink()) throw unavailable();
}
async function validObject(file,hash,length) {
  let stat;
  try {stat=await fs.lstat(file);}
  catch (error) { if (error.code==='ENOENT') return false; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size!==length) throw fail('STUDY_LAN_INTEGRITY');
  const data=await fs.readFile(file);
  if (data.length!==length || sha(data)!==hash) throw fail('STUDY_LAN_INTEGRITY');
  return true;
}
async function checkShare(root) {
  if (!validShare(root)) throw unavailable();
  await directory(root);
  const objects=path.join(root,'objects');
  await directory(objects);
  if (!await validObject(path.join(objects,'obj_study_video_'+PROBE,'1',PROBE),PROBE,931)) throw unavailable();
  return objects;
}
async function locateShare(configFile, choose) {
  let root;
  try {
    const stat=await fs.lstat(configFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size>4096) throw unavailable();
    root=JSON.parse((await fs.readFile(configFile,'utf8')).replace(/^\uFEFF/,'')).root;
  } catch (error) {
    if (error.code!=='ENOENT') throw error;
  }
  if (root) return checkShare(root);
  const picked=await choose();
  if (!picked) throw fail('STUDY_LAN_CANCELLED');
  const objects=await checkShare(picked);
  await fs.mkdir(path.dirname(configFile),{recursive:true});
  await fs.writeFile(configFile,JSON.stringify({root:picked}),{encoding:'utf8',mode:0o600,flag:'wx'});
  return objects;
}
async function space(folder, bytes) {
  const stat=await fs.statfs(folder);
  if (!stat.bsize || stat.bavail*stat.bsize < RESERVE + bytes) throw fail('STUDY_LAN_LOW_SPACE');
}

async function ensureDestination(objects) {
  const scope=path.join(objects,'obj_study_video_lan'),dir=path.join(scope,'1');
  await directory(scope,true);
  await directory(dir,true);
  return dir;
}
async function preflight(objects) {
  const dir=await ensureDestination(objects);
  await space(dir,BLOCK);
  const test=path.join(dir,'.gewu-check-'+require('node:crypto').randomUUID());
  const fh=await fs.open(test,'wx');
  try { await fh.close(); } finally {await fs.unlink(test);}
}
async function putBlock(dir,digest,data) {
  if (data.length>BLOCK || data.length===0 || sha(data)!==digest) throw changed();
  const final=path.join(dir,digest);
  if (await validObject(final,digest,data.length)) return;
  await space(dir,data.length);
  // One pending write per desktop. A restart can remove its abandoned partial
  // without sweeping the NAS or touching any finished object.
  const staging = path.join(dir,'.gewu-'+sha(os.hostname()+'|'+os.homedir()).slice(0,24)+'.partial');
  let fh;
  try {
    fh=await fs.open(staging,'wx');
  } catch(error) {
    if(error.code!=='EEXIST') throw error;
    const stat=await fs.lstat(staging);
    if(!stat.isFile() || stat.isSymbolicLink() || stat.size>BLOCK ||
        Date.now()-stat.mtimeMs<120000) throw fail('STUDY_VIDEO_BUSY');
    await fs.unlink(staging);
    fh=await fs.open(staging,'wx');
  }
  let moved=false;
  try {
    try {await fh.writeFile(data);await fh.sync();}
    finally {await fh.close();}
    if (!await validObject(staging,digest,data.length)) throw unavailable();
    if (!await validObject(final,digest,data.length)) {
      await fs.rename(staging,final);
      moved=true;
    }
    if (!await validObject(final,digest,data.length)) throw unavailable();
  } finally {
    if(!moved) await fs.unlink(staging).catch(()=>{});
  }
}

async function walk(file, size, callback, signal) {
  const handle=await fs.open(file,'r');
  try {
    const stat=await handle.stat();
    if (!stat.isFile() || stat.size!==size) throw changed();
    const buffer=Buffer.allocUnsafe(BLOCK);
    for(let offset=0; offset<size; offset+=BLOCK) {
      check(signal);
      const length=Math.min(BLOCK,size-offset);
      let read=0;
      while(read<length) {
        const part=await handle.read(buffer,read,length-read,offset+read);
        if (!part.bytesRead) throw changed();
        read+=part.bytesRead;
      }
      await callback(buffer.subarray(0,length),offset+length,offset/BLOCK);
    }
    const after=await handle.stat();
    if(after.size!==size || after.mtimeMs!==stat.mtimeMs) throw changed();
    check(signal);
  } finally {await handle.close();}
}

async function hashFile(file,progress,signal) {
  const stat=await fs.lstat(file);
  if(!stat.isFile() || stat.isSymbolicLink() || !/\.mp4$/i.test(file) ||
      !Number.isSafeInteger(stat.size) || stat.size<16) throw fail('STUDY_VIDEO_MP4_REQUIRED');
  const bytes=stat.size;
  if(bytes>50*1024**3) throw fail('STUDY_VIDEO_QUOTA_EXCEEDED');
  const validate=mp4Validator(bytes), video=createHash('sha256'), chunks=[];
  await walk(file,bytes,async (data,done)=>{
    validate(data,done===bytes);
    chunks.push(sha(data));
    video.update(data);
    progress({phase:'hash',done,total:bytes});
  },signal);
  return {bytes,sha256:video.digest('hex'),chunks};
}
function proofFor({bytes,sha256,chunks}) {
  return 'GEWU-STUDY-LAN-V1 '+sha(JSON.stringify([bytes,sha256,chunks]));
}
async function writeVerified(objects,file,manifest,proof,progress,signal) {
  check(signal);
  if(proof!==proofFor(manifest)) throw fail('STUDY_ADMIN_REQUIRED');
  const dir=await ensureDestination(objects);
  await walk(file,manifest.bytes,async(data,done,index)=>{
    await putBlock(dir,manifest.chunks[index],data);
    progress({phase:'write',done,total:manifest.bytes});
  },signal);
  check(signal);
  const marker=Buffer.from(proof,'utf8');
  await putBlock(dir,sha(marker),marker);
  check(signal);
}
module.exports={preflight,hashFile,writeVerified,validShare,locateShare,checkShare,proofFor,fail,sha,check,BLOCK};
