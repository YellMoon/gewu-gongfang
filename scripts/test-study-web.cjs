'use strict';

// Run with node scripts/test-study-web.cjs after installing the project and
// cloud-business-api dev dependencies and Playwright's Chromium browser.
// All endpoints bind only to loopback. Credentials, TLS and media are ephemeral.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');
const express = require('express');
const selfsigned = require('selfsigned');
const { renderLatex, renderLegacyRichText } = require('../shared/studyQuestionDisplay');
const { studyFixture } = require('../cloud-business-api/src/studyFixture.testHelper');
const { registerStudyPortal } = require('../cloud-business-api/src/studyPortal');
const { sha } = require('../cloud-business-api/src/studyMediaRelay');
const { BLOCK, hashFile, writeVerified } = require('../public/studyLanFiles');
const { createStorageAgentService } = require('../cloud-business-api/src/storageAgentService');
const { createStorageCloudClient } = require('../storage-agent/src/cloudClient');
const { createObjectStore } = require('../storage-agent/src/objectStore');
const { createStorageWorker } = require('../storage-agent/src/worker');

// Generate a small playable MP4 instead of committing a fixture or installing
// an external codec. Drawing distinct frames also verifies real decoding.
async function recordClip(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    document.body.append(canvas);
    const ctx = canvas.getContext('2d', { alpha: false });
    const stream = canvas.captureStream(25);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=vp9' });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(500);
    for (let i = 0; i < 48; i++) {
      ctx.fillStyle = 'rgb(42,77,' + i * 4 + ')';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#fff';
      ctx.fillText(String(i), 50, 50);
      stream.getVideoTracks()[0].requestFrame();
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    recorder.stop();
    await done;
    stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  });
  const clip = Buffer.from(bytes);
  assert.equal(clip.subarray(4, 8).toString(), 'ftyp');
  return clip;
}

// Word lecture extracts. Exercise the structured and legacy paths together.
async function seedFormulaQuestions(db) {
  const formula = canonicalLatex => ({type:'formula', attrs:{canonicalLatex}});
  const doc = (...children) => ({type:'doc',content:[{type:'paragraph',content:
    children.map(c => typeof c === 'string' ? {type:'text',text:c} : c)}]});
  const sections = {
    stem: doc('如图，有一硬质导线 ', formula('Oabc'), '，其中 ', formula('\\overset{\\frown}{abc}'),
      ' 是半径为 ', formula('R'), ' 的半圆弧，', formula('b'), ' 为圆弧的中点。'),
    options: [{label:'A',content:doc(formula('\\varphi_{a}=BR^{2}\\omega'))}],
  };
  await db.exec(`RESET ROLE;
    INSERT INTO business.questions(tenant_id,id,subject) VALUES ('t','q4','物理'),('t','q5','物理');`);
  await db.query(`INSERT INTO business.question_contents(tenant_id,question_id,stem,rich_content_json)
    VALUES ('t','q4','匀强磁场中的硬质导线',$1), ('t','q5',$2,NULL)`, [
      JSON.stringify({version:1,type:'question-document',sections}),
      '细导线旋转切割磁场产生的电动势 $E=BL\\overline{v}$，$\\overline{v}$ 表示导线旋转切割时的平均速度大小，$L$ 表示导线在磁场中的有效长度。',
    ]);
  await db.exec('SET ROLE gewu_cloud_schedule_reader');
}

async function run() {
  const arc = '\\overset{\\frown}{abc}';
  assert.equal(renderLatex(arc), '<span class="question-formula-arc">abc</span>');
  assert.equal(renderLegacyRichText(arc), '<span class="question-formula">' + renderLatex(arc) + '</span>');
  assert.match(renderLatex('\\overset{\\frown}{a_{1}bc}'), /arc">a<sub>1<\/sub>bc/);
  assert.doesNotMatch(renderLatex('\\overset{\\frown}{<img src=x>}'), /<img/);
  assert.match(renderLatex('\\overset{x}{y}'), /question-formula-unsupported/);
  assert.match(renderLatex('\\mathrm{V}'), /question-formula-upright">V/);
  assert.equal(renderLatex('0.5\\mathrm{\u2009m}').replace(/<[^>]+>/g, ''), '0.5\u2009m');
  assert.equal(renderLatex('10\\mathrm{\u2009}\\mathrm{cm}^{2}').replace(/<[^>]+>/g, ''), '10\u2009cm2');
  assert.equal(renderLatex('\\bar{v}'), renderLatex('\\overline{v}'));
  const eqExamples = [
    ['{}_{6}^{12}C', /scripts"><sub>6<\/sub><sup>12<\/sup><\/span>C/],
    ['v^{2}_{0}', /scripts"><sup>2<\/sup><sub>0<\/sub>/],
    ['\\begin{cases}a\\begin{cases}x\\\\y\\end{cases}\\\\b\\end{cases}',
      /cases-brace.*cell">a.*cases-brace.*cell">x.*cell">y.*cell">b/],
    ['\\begin{matrix}x\\&y&z\\end{matrix}', /grid.*cell">x&amp;y.*cell">z/],
    ['\\mathrm{50\\%}\\#\\#x\\le F', /50%.*##x\u2264 F/],
    ['\\lim\\limits_{Δt→0}', /limit"><span class="question-formula-function">lim<\/span><sub>Δt→0/],
    ['\\boxed{W}', /box">W/],
    ['\\boxed{\\begin{array}{l}a \\\\ b\\end{array}}', /box"><span class="question-formula-grid">.*cell">a.*question-formula-row.*cell">b/],
    ['\\xrightarrow{\\text{\u7535\u6d41\u505a\u529f}}', /arrow"><span class="question-formula-upright">\u7535\u6d41\u505a\u529f/],
    ['v_{1}=\\_\\_\\_\\_', /<sub>1<\/sub>=____/],
    ['E=\\left\\{\\begin{matrix}a \\\\ b\\end{matrix}\\right.', /cases-brace">&#123;.*cell">a.*cell">b.*<\/span>$/],
    ['\\{a\\}', /^\{a\}$/],
  ];
  for (const [latex, pattern] of eqExamples) {
    const html = renderLatex(latex);
    assert.match(html, pattern);
    assert.doesNotMatch(html, /question-formula-unsupported|<table|\\[a-z]+/);
    assert.equal(renderLegacyRichText('$' + latex + '$'), '<span class="question-formula">' + html + '</span>');
  }
  assert.doesNotMatch(renderLatex('\\boxed{\\xrightarrow{<img src=x>}}'), /<img/);
  const { db, options } = await studyFixture();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gewu-study-web-'));
  const errors = [];
  let server, gateway, browser, pump, stopped = false;
  try {
    await seedFormulaQuestions(db);
    const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
    const key = publicKey.export({ type: 'spki', format: 'der' });
    const agentId = 'test-web';
    const token = crypto.randomBytes(24).toString('hex');
    const storageAgent = createStorageAgentService({
      agentId, token, repository: { leaseNext() {}, downloadRelay() {}, complete() {} },
    });
    const app = express();
    app.use(express.json());
    app.use('/api/storage-agent/question-asset-deliveries', express.raw({ type: 'application/octet-stream', limit: '4mb' }));
    registerStudyPortal({
      app, ...options, storageAgent, timeoutMs: 10000,
      storageAgentPublicKey: key.toString('base64url'), storageAgentKeyFingerprint: sha(key),
    });
    app.post('/api/storage-agent/lease', (_, res) => res.json({ ok: true, task: null }));
    app.post('/api/storage-agent/artifact-deliveries/lease', (_, res) => res.json({ ok: true, delivery: null }));
    app.post('/api/storage-agent/question-asset-deliveries/lease', (_, res) => res.json({ ok: true, delivery: null }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;

    // Exercise the actual cookie path, HTTPS Origin and relative URLs under
    // the cloud-business prefix. The temporary certificate stays in memory.
    const proxy = express();
    proxy.use('/cloud-business', (req, res, next) => {
      req.headers['x-forwarded-prefix'] = '/cloud-business';
      next();
    }, app);
    const cert = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
      days: 1, keySize: 2048, algorithm: 'sha256',
    });
    gateway = https.createServer({ key: cert.private, cert: cert.cert }, proxy).listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const web = 'https://127.0.0.1:' + gateway.address().port + '/cloud-business/study/';
    const client = createStorageCloudClient({
      cloudBaseUrl: 'https://test.invalid', agentId, token,
      fetch: (url, req) => fetch(base + new URL(url).pathname, req),
    });
    const worker = createStorageWorker({
      client, agentPrivateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
      questionImportParser: { parse() { assert.fail(); } }, objectStore: createObjectStore({ nasRoot: temp }),
    });
    async function admin(route, data) {
      const res = await fetch(base + '/api/business/study/' + route, {
        method: 'POST', headers: { 'Content-Type': Buffer.isBuffer(data) ? 'video/mp4' : 'application/json' },
        body: Buffer.isBuffer(data) ? data : JSON.stringify(data),
      });
      const result = await res.json();
      assert.equal(result.ok, true, result.error || result.code);
      return result;
    }
    const { account, initialPassword } = await admin('students/s1', { action: 'create' });
    assert(account.mustChange);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, timezoneId: 'America/Los_Angeles', ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    let rangeResponse = false;
    page.on('response', response => {
      if (response.url().endsWith('/video') && response.status() === 206) rangeResponse = true;
      if (response.status() >= 500) errors.push(response.status() + ' ' + new URL(response.url()).pathname);
    });
    const bytes = await recordClip(page);
    const steps = [];
    pump = (async () => {
      while (!stopped) {
        const { state } = await worker.runOnce();
        if (state !== 'idle') steps.push(state);
        await delay(30);
      }
    })().catch(error => errors.push(error.message));
    // Build a 92 MiB MP4 from the captured clip and a valid free-space box.
    // The identical padding blocks are stored just once in the local NAS fixture.
    const length = 46 * BLOCK;
    assert.ok(bytes.length + 8 <= BLOCK);
    const first = Buffer.alloc(bytes.length + 8);
    bytes.copy(first);
    first.writeUInt32BE(length - bytes.length, bytes.length);
    first.write('free', bytes.length + 4);
    const file = path.join(temp, 'example.mp4');
    fs.writeFileSync(file, first, { flag: 'wx' });
    fs.truncateSync(file, length);
    const manifest = await hashFile(file, () => {});
    const { ticket, proof } = await admin('questions/q1/video/prepare', manifest);
    const local = path.join(temp, 'objects');
    fs.mkdirSync(local, { recursive: true });
    await writeVerified(local, file, manifest, proof, () => {});
    fs.unlinkSync(file);
    assert.equal(fs.readdirSync(path.join(local, 'obj_study_video_lan', '1')).length, 3);
    await admin('questions/q1/video/complete', { ticket });
    await admin('questions/q1', { shared: true });
    await admin('questions/q4', { shared: true });
    await admin('questions/q5', { shared: true });
    const { revision } = await (await fetch(base + '/api/business/study/questions/q1')).json();
    assert.match(revision, /^[a-f0-9]{64}$/);
    const placements = [
      { lecture: '2025年秋季高二同步讲义 · 动量专题', kind: 'exercise', number: 5, group: 1 },
      { lecture: '2026届选考复习讲义 · 动量专题', kind: 'example', number: 3, group: 1 },
    ];
    const result = await admin('lecture/placements', { rows: [{ questionId: 'q1', revision, placements }] });
    assert.equal(result.verified, 2);
    // q2 stays private. q4 and q5 give the student different grades and topics.
    for (const [questionId,lecture,number] of [
      ['q2','2024年暑期高一同步讲义 · 电路专题',8],
      ['q4','2025年春季高一同步讲义 · 磁场专题',9],
      ['q5','2025年秋季高二同步讲义 · 电磁感应专题',3],
    ]) {
      const current = await (await fetch(base + '/api/business/study/questions/' + questionId)).json();
      const placed = await admin('lecture/placements', { rows: [{
        questionId, revision:current.revision, placements:[{lecture,kind:'exercise',number,group:1}],
      }] });
      assert.equal(placed.verified, 1);
    }

    const fill = (id, value) => page.locator('#' + id).fill(value);
    const click = id => page.locator('#' + id).click();
    const login = async (name, secret) => {
      await fill('account', name);
      await fill('password', secret);
      await page.locator('#login button[type=submit]').click();
    };
    const logout = async () => {
      await click('account-menu');
      await click('logout');
      await page.waitForSelector('#login');
      assert.equal(await page.locator('article, video, .lesson').count(), 0);
    };
    const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const filter = key => page.locator('#filter-' + key);
    const values = key => filter(key).evaluate(field => Array.from(field.options, o => o.value).filter(Boolean).sort());
    const awaitOption = (key, value) => filter(key).locator('option[value="' + value + '"]').waitFor({state:'attached'});
    const waitForSearch = (key, value) => page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.pathname.endsWith('/api/questions') && url.searchParams.get(key) === value;
    });
    const choose = async (key, value, expectedIds) => {
      const [response] = await Promise.all([waitForSearch(key, value), filter(key).selectOption(value)]);
      assert.equal(response.status(), 200);
      const payload = await response.json();
      assert.deepEqual(payload.questions.map(q => q.id).sort(), expectedIds);
      await page.waitForFunction(n => document.querySelectorAll('#results article').length === n, expectedIds.length);
      await fits();
      return payload;
    };
    const resetFilters = async () => {
      await click('reset-filters');
      await awaitOption('kind','例题');
      assert.equal(await page.locator('#query').inputValue(), '');
      for (const key of ['year','grade','term','topic','kind','number']) assert.equal(await filter(key).inputValue(), '');
      assert.equal(await page.locator('article,video').count(), 0);
    };
    const captureFilters = async tag => {
      if (process.env.GEWU_STUDY_FILTER_SCREENSHOTS === '1') {
        await page.locator('#bank').screenshot({ path: 'output/study-verification/question-filters-' + tag + '.png' });
      }
    };
    const search = async query => {
      await fill('query', query);
      const [response] = await Promise.all([waitForSearch('q', query), page.locator('#query').press('Enter')]);
      assert.equal(response.status(), 200);
      await page.locator('article').first().waitFor();
      await fits();
      return new URL(response.url()).searchParams;
    };
    const checkAccents = async () => {
      await search('导线 磁场');
      await page.locator('.question-formula-arc').waitFor();
      assert.equal(await page.locator('article').count(), 2);
      assert.equal(await page.locator('.question-formula-unsupported').count(), 0);
      assert.deepEqual(await page.locator('.question-formula-arc, .question-formula-overline').allTextContents(), ['abc','v','v']);
      assert.equal(await page.locator('article .options sup').innerText(), '2');
      assert.equal(await page.locator('.question-formula-overline var').count(), 2);
      assert.equal(await page.locator('var').filter({hasText:/^BL$/}).count(), 1);
      assert.equal(await page.locator('.question-formula-arc').evaluate(node => getComputedStyle(node).fontStyle), 'italic');
      const marks = await page.locator('.question-formula-arc, .question-formula-overline').evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node, '::before');
        return {
          stroke: parseFloat(style.borderTopWidth) >= 1 && style.borderTopStyle === 'solid',
          curved: parseFloat(style.borderTopLeftRadius) > 0,
          spansBase: Math.abs(parseFloat(style.width) - node.getBoundingClientRect().width) < 1,
        };
      }));
      assert.deepEqual(marks, [true, false, false].map(curved => ({stroke:true,curved,spansBase:true})));
    };
    const expectStatus = async (route, status) => {
      const response = await page.request.get(web + route);
      assert.equal(response.status(), status, route);
    };

    // The lesson's Shanghai date must stay correct in a different timezone.
    await page.clock.setFixedTime(new Date('2026-12-26T04:00Z'));
    await page.goto(web.slice(0, -1));
    assert.equal(page.url(), web);
    await page.waitForSelector('#login');
    await expectStatus('calendar-mountains.png', 200);
    await expectStatus('api/questions?q=小球', 401);
    await expectStatus('api/question-filters', 401);
    await login(account.login, initialPassword);
    await page.waitForSelector('#settings[open]');
    await page.keyboard.press('Escape');
    assert(await page.locator('#settings').isVisible());
    await expectStatus('api/questions?q=小球', 403);
    await expectStatus('api/question-filters', 403);
    await fill('current', initialPassword);
    await fill('alias', '小明');
    await fill('new-password', 'test-pw-103');
    await fill('confirm', 'test-pw-103');
    await page.locator('#profile button[type=submit]').click();
    await page.waitForSelector('#query');
    await fits();
    assert(!(await page.locator('#tabs').isVisible()));
    await expectStatus('api/schedule?from=2026-12-21&to=2026-12-28', 403);
    await logout();
    await login('小明', 'test-pw-103');
    await awaitOption('kind','例题');
    assert.equal(await page.locator('article').count(), 0);
    assert.deepEqual(await values('year'), ['2025','2026']);
    assert.deepEqual(await values('kind'), ['例题','练习题']);
    assert.deepEqual(await values('number'), ['3','5','9']);
    const allowed = await (await page.request.get(web + 'api/question-filters')).text();
    assert.doesNotMatch(allowed, /电路专题|暑期|2024|同步讲义|选考复习讲义|lecturePlacements/);
    await choose('year','2025',['q1','q4','q5']);
    assert.equal(await page.getByRole('button',{name:'视频讲解'}).count(), 1);
    assert.deepEqual(await values('kind'), ['练习题']);
    await choose('grade','高二',['q1','q5']);
    assert.deepEqual(await values('term'), ['秋学期']);
    await choose('term','秋学期',['q1','q5']);
    assert.deepEqual(await values('topic'), ['动量专题','电磁感应专题']);
    await choose('topic','动量专题',['q1']);
    await choose('kind','练习题',['q1']);
    assert.deepEqual(await values('number'), ['5']);
    const found = await choose('number','5',['q1']);
    assert.doesNotMatch(JSON.stringify(found), /同步讲义|选考复习讲义|lecturePlacements/);
    assert.equal(await page.locator('#query').inputValue(), '');
    const params = await search('斜面 摩擦力');
    for (const [key,value] of Object.entries({year:'2025',grade:'高二',term:'秋学期',topic:'动量专题',kind:'练习题',number:'5'})) {
      assert.equal(params.get(key), value);
    }
    await captureFilters('student-390');
    await page.setViewportSize({width:320,height:720});
    await fits();
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'视频讲解'}).click();
    await page.waitForFunction(() => document.querySelector('video')?.currentTime > 0);
    assert.match(await page.locator('video').getAttribute('src'), /questions\/q1\/video$/);
    await fill('query', '磁场 导线');
    await page.locator('#query').press('Enter');
    await page.locator('#feedback').filter({hasText:'没有找到'}).waitFor();
    assert.equal(await page.locator('article,video').count(), 0);
    assert.equal(await filter('number').inputValue(), '5');
    await fill('query', '');
    await page.locator('article').waitFor();
    assert.equal(await page.locator('article').count(), 1);
    assert.equal(await filter('grade').inputValue(), '高二');
    await resetFilters();
    // Number 3 belongs to q1 as an example and q5 as an exercise.
    await choose('number','3',['q1','q5']);
    assert.equal(await filter('number').locator('option:checked').innerText(), '第3题');
    assert.deepEqual(await values('kind'), ['例题','练习题']);
    await choose('kind','例题',['q1']);
    assert.deepEqual(await values('year'), ['2026']);
    await choose('kind','练习题',['q5']);
    assert.equal(await filter('number').inputValue(), '3');
    assert.deepEqual(await values('year'), ['2025']);
    await resetFilters();
    await checkAccents();
    await search('斜面 摩擦力');
    assert.equal(await page.locator('article').count(), 1);
    assert.doesNotMatch(await page.locator('#query').getAttribute('placeholder'), /讲义/);
    assert.equal(await page.locator('.lecture-placements').count(), 0);
    const studentQuestions = await (await page.request.get(web + 'api/questions?q=斜面')).json();
    assert.equal(studentQuestions.questions.length, 1);
    assert.ok(!('lecturePlacements' in studentQuestions.questions[0]));
    const hiddenLecture = await (await page.request.get(web + 'api/questions?q=动量专题')).json();
    assert.deepEqual(hiddenLecture.questions, []);
    if (process.env.GEWU_STUDY_SCREENSHOTS === '1') {
      await page.locator('#bank').screenshot({ path: 'output/study-verification/lecture-labels-student.png' });
    }
    await page.getByText('答案与解析').click();
    await page.locator('.solution').waitFor();
    assert.match(await page.locator('.solution').innerText(), /摩擦力/);
    await page.getByText('视频讲解').click();
    await page.waitForFunction(() => document.querySelector('video').currentTime > 0);
    assert.equal(await page.locator('.screen span').innerText(), account.login);
    await page.getByRole('combobox',{name:'播放速度'}).selectOption('1.5');
    assert.equal(await page.locator('video').evaluate(video => video.playbackRate), 1.5);
    await fits();
    await page.getByText('视频讲解').click();
    assert.equal(await page.locator('video').count(), 0);
    assert(rangeResponse);
    assert(!steps.includes('verified') && steps.filter(state => state === 'question_asset_delivery_uploaded').length >= 2);
    await search('斜面 小球');
    assert.equal(await page.locator('article').count(), 1);
    await logout();
    await expectStatus('api/questions/q1/video', 401);

    await page.setViewportSize({ width: 1366, height: 768 });
    await login(options.owner.login, 'demo-only-owner');
    await page.waitForSelector('.lesson');
    await fits();
    assert.match(await page.locator('.lesson').innerText(), /物理课/);
    assert.match(await page.locator('.lesson').innerText(), /09:00/);
    await click('next');
    await page.getByText('当天没有课程').waitFor();
    await click('today');
    await page.waitForSelector('.lesson');
    await click('questions');
    await awaitOption('year','2024');
    assert.ok((await values('topic')).includes('电路专题'));
    await choose('term','暑期',['q2']);
    assert.equal(await page.getByRole('button',{name:'视频讲解'}).count(), 0);
    await resetFilters();
    await choose('topic','动量专题',['q1']);
    assert.deepEqual(await values('number'), ['3','5']);
    await choose('kind','例题',['q1']);
    assert.deepEqual(await values('number'), ['3']);
    await choose('number','3',['q1']);
    await captureFilters('owner-1366');
    await resetFilters();
    await checkAccents();
    await search('斜面 小球');
    assert.equal(await page.locator('article').count(), 2);
    assert.match(await page.locator('#query').getAttribute('placeholder'), /讲义/);
    await search('选考复习讲义 斜面');
    assert.equal(await page.locator('article').count(), 1);
    const tags = page.getByRole('list', { name: '讲义归属' }).locator('li');
    assert.deepEqual((await tags.allTextContents()).sort(), [
      '2025年秋季高二同步讲义 · 动量专题 · 练习第5题',
      '2026届选考复习讲义 · 动量专题 · 例题第3题',
    ]);
    for (const width of [1366,390]) {
      await page.setViewportSize({ width, height: 768 });
      await fits();
      assert.ok(await tags.evaluateAll(nodes => nodes.every(node => node.checkVisibility() &&
        node.clientWidth >= node.scrollWidth && node.clientHeight >= node.scrollHeight)));
      if (process.env.GEWU_STUDY_SCREENSHOTS === '1') {
        await page.locator('#bank').screenshot({ path: 'output/study-verification/lecture-labels-owner-' + width + '.png' });
      }
    }
    const secondTab = await context.newPage();
    await secondTab.goto(web);
    await secondTab.waitForSelector('#schedule');
    await logout();
    await secondTab.waitForSelector('#login');
    assert.equal(await secondTab.locator('article, video, .lesson').count(), 0);
    await secondTab.close();
    assert.deepEqual(errors, []);
    console.log('Study web passed: HTTPS, roles, profile, cascading filters, multi-keyword search, owner lecture labels, calendar, 92 MiB LAN MP4 Range and storage agent.');
  } finally {
    stopped = true;
    await pump;
    await browser?.close();
    for (const instance of [server, gateway]) {
      instance?.close();
      instance?.closeAllConnections();
    }
    await db.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
