'use strict';
const { randomBytes, randomInt, createHash, timingSafeEqual, scrypt } = require('node:crypto');
const derive = require('node:util').promisify(scrypt);
const COOKIE = '__Secure-gewu-study';
const failure = (status, message) => Object.assign(new Error(message), { studyStatus: status });
const denied = () => failure(401, '账号或密码不正确，或账号已停用');
const conflict = () => failure(409, '账号状态已更新，请重新登录');
const normalize = value => typeof value === 'string' ? value.normalize('NFKC').trim() : '';
const digest = token => createHash('sha256').update(token).digest('hex');
const studentLogin = /^GW\d{10}$/i;
const publicAccount = row => row && ({
  login:row.login, nickname:row.nickname || '', enabled:row.enabled, mustChange:row.must_change
});
async function encode(password, salt = randomBytes(16).toString('hex')) {
  const hash = await derive(password, salt, 32, { N:32768, r:8, p:2, maxmem:64*1024*1024 });
  return salt + '.' + hash.toString('hex');
}
function session(req) {
  const value = (req.get('cookie') || '').split(/;\s*/).find(item => item.startsWith(COOKIE + '='));
  const token = value?.slice(COOKIE.length + 1);
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token) : null;
}
function cookieOptions(req) {
  return { httpOnly:true, secure:true, sameSite:'strict',
    path:(req.get('x-forwarded-prefix') === '/cloud-business' ? '/cloud-business' : '') + '/study/' };
}
function createStudyAccounts({ query, tenantId, owner }) {
  const publicUser = row => ({
    role:row.student_id ? 'student' : 'owner', login:row.login || owner.login,
    nickname:row.nickname || '', mustChange:row.must_change
  });
  const one = async (sql, args) => (await query(sql, [tenantId,...args])).rows[0];
  const live = "a.enabled AND (a.subject='owner' OR EXISTS (SELECT 1 FROM business.students s WHERE s.tenant_id=a.tenant_id AND s.id=a.student_id AND NOT s.legacy_deleted))";
  const find = 'SELECT a.* FROM business.study_accounts a WHERE a.tenant_id=$1 AND ' + live;
  const attempts = new Map();
  let busy = 0;
  async function limited(req, work) {
    const ip = req.get('x-real-ip') || req.socket.remoteAddress;
    const now = Date.now();
    for (const [key, row] of attempts) {
      if (row.until > now) break;
      attempts.delete(key);
    }
    const counter = attempts.get(ip) || { until: now + 300000, count:0 };
    if (busy >= 3 || counter.count >= 20 || (!attempts.has(ip) && attempts.size >= 2048)) {
      throw failure(429,'请求过于频繁，请稍后再试');
    }
    counter.count++;
    attempts.set(ip,counter);
    busy++;
    try {
      const value = await work();
      counter.count--;
      return value;
    } finally { busy--; }
  }
  async function check(row, password) {
    if (typeof password !== 'string' || !password || password.length > 1024) throw denied();
    if (row?.subject === 'owner' && !row.credential) {
      if (await owner.verify(password)) return;
      throw denied();
    }
    const stored = row?.credential;
    const actual = await encode(password, stored?.split('.')[0]);
    if (!stored || stored.length !== actual.length || !timingSafeEqual(Buffer.from(stored), Buffer.from(actual))) throw denied();
  }
  async function issue(req, res, row, remember) {
    const token = randomBytes(32).toString('base64url');
    const lifetime = row.must_change ? 1800000 : remember ? 7*86400000 : 12*3600000;
    const updated = await one(
      "UPDATE business.study_accounts a SET session_digest=$3,expires_at=now()+$4::int*interval '1 millisecond',revision=revision+1 "
      + 'WHERE tenant_id=$1 AND subject=$2 AND revision=$5 AND ' + live + ' RETURNING a.*',
      [row.subject,digest(token),lifetime,row.revision]);
    if (!updated) throw conflict();
    res.cookie(COOKIE,token,{ ...cookieOptions(req), ...(remember && !row.must_change ? {maxAge:lifetime} : {}) });
    return res.json({ ok:true, user:publicUser(updated) });
  }
  async function login(req,res) {
    return limited(req,async () => {
      const name = normalize(req.body?.login);
      if (!name || name.length > 128 || name.includes('\0')) throw denied();
      const byPhone = name === owner.login;
      const row = await one(find + (byPhone ? " AND a.subject='owner'" :
        studentLogin.test(name) ? ' AND a.login=upper($2)' : ' AND lower(a.nickname)=lower($2)'),byPhone ? [] : [name]);
      await check(row || (byPhone ? {subject:'owner'} : null),req.body.password);
      if ((!row || row.subject === 'owner') && !await owner.active()) throw denied();
      const account = row || await one("INSERT INTO business.study_accounts(tenant_id,subject,must_change) VALUES($1,'owner',false) ON CONFLICT DO NOTHING RETURNING *",[]);
      if (!account) throw conflict();
      return issue(req,res,account,req.body.remember === true);
    });
  }
  async function auth(req,res,next) {
    const hash = session(req);
    const row = hash && await one(find + ' AND session_digest=$2 AND expires_at>now()',[hash]);
    if (!row || (row.subject === 'owner' && !await owner.active())) throw failure(401,'请重新登录');
    req.studyAccount = row;
    next();
  }
  async function logout(req,res) {
    const hash = session(req);
    if (hash) await one('UPDATE business.study_accounts SET session_digest=NULL,expires_at=NULL,revision=revision+1 WHERE tenant_id=$1 AND session_digest=$2',[hash]);
    res.clearCookie(COOKIE,cookieOptions(req));
    res.json({ok:true});
  }

  async function profile(req,res) {
    return limited(req,async () => {
      const row = req.studyAccount;
      const {password, nickname, newPassword} = req.body || {};
      try { await check(row,password); } catch { throw failure(400,'当前密码不正确'); }
      const nick = nickname === undefined ? row.nickname : normalize(nickname);
      if (nickname !== undefined && (!/^[\p{Script=Han}A-Za-z0-9_.-]{2,24}$/u.test(nick)
        || /^[0-9]+$/.test(nick) || studentLogin.test(nick))) throw failure(400,'请输入有效昵称，请勿使用纯数字或系统账号');
      if (row.must_change || newPassword !== undefined) {
        if (typeof newPassword !== 'string' || newPassword.length < 10 || newPassword.length > 128
          || !newPassword.trim() || newPassword === password) throw failure(400,'请设置与当前密码不同的 10 至 128 位新密码');
      } else if (nick === row.nickname) throw failure(400,'请修改昵称或密码');
      const credential = newPassword ? await encode(newPassword) : row.credential;
      let updated;
      try {
        updated = await one('UPDATE business.study_accounts SET nickname=$4,credential=$5,must_change=false,revision=revision+1,session_digest=NULL,expires_at=NULL '
          + 'WHERE tenant_id=$1 AND subject=$2 AND revision=$3 AND enabled AND expires_at>now() RETURNING *',
          [row.subject,row.revision,nick,credential]);
      } catch (error) {
        if (error.code === '23505') throw failure(409,'该昵称已被使用');
        throw error;
      }
      if (!updated) throw conflict();
      return issue(req,res,updated,false);
    });
  }
  async function student(req,res) {
    const id = req.params.id;
    if (!await one('SELECT 1 FROM business.students WHERE tenant_id=$1 AND id=$2 AND NOT legacy_deleted',[id])) throw failure(404,'未找到学生');
    if (req.method === 'GET' || req.method === 'HEAD') {
      const row = await one('SELECT login,nickname,enabled,must_change FROM business.study_accounts WHERE tenant_id=$1 AND student_id=$2',[id]);
      return res.json({ok:true,account:publicAccount(row) || null});
    }
    const action = req.body?.action;
    let row, initialPassword;
    if (action === 'create' || action === 'reset') {
      initialPassword = randomBytes(15).toString('base64url');
      const credential = await encode(initialPassword);
      if (action === 'create') {
        const login = 'GW' + String(randomInt(1e10)).padStart(10,'0');
        row = await one("INSERT INTO business.study_accounts (tenant_id,subject,student_id,login,credential) VALUES($1,'student:'||$2,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *",[id,login,credential]);
        if (!row) throw failure(409,'账号已存在或生成失败，请刷新后重试');
      } else {
        row = await one('UPDATE business.study_accounts SET credential=$3,must_change=true,session_digest=NULL,expires_at=NULL,revision=revision+1 WHERE tenant_id=$1 AND student_id=$2 RETURNING *',[id,credential]);
      }
    } else if (action === 'enable' || action === 'disable') {
      row = await one('UPDATE business.study_accounts SET enabled=$3,session_digest=NULL,expires_at=NULL,revision=revision+1 WHERE tenant_id=$1 AND student_id=$2 RETURNING *',[id,action==='enable']);
    } else throw failure(400,'未知账号操作');
    if (!row) throw failure(404,'尚未生成账号');
    res.json({ok:true,account:publicAccount(row),initialPassword});
  }
  return { login, logout, auth, profile, student, me:(req,res)=>res.json({ok:true,user:publicUser(req.studyAccount)}) };
}
module.exports = {createStudyAccounts, failure};
