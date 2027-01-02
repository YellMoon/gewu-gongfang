'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { chromium } = require('playwright');

async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>');
    for (const file of [
      path.join(path.dirname(require.resolve('react')), 'umd/react.production.min.js'),
      path.join(path.dirname(require.resolve('react-dom')), 'umd/react-dom.production.min.js'),
      require.resolve('dayjs'), require.resolve('antd/dist/antd.min.js'), require.resolve('@ant-design/icons/dist/index.umd.min.js'),
    ]) await page.addScriptTag({ path: file });

    const compile = file => ts.transpileModule(fs.readFileSync(path.join(__dirname, file), 'utf8'), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText;
    await page.evaluate(([code, batchCode, displayCode]) => {
      const displayModule = { exports: {} };
      new Function('module', displayCode)(displayModule);
      const services = {
        readDesktopAuthorizationSession: () => ({ authContext: { activeRole: window.role } }),
      };
      const modules = { react: window.React, antd: window.antd, '@ant-design/icons': window.icons,
        '../services/desktopAuthorizationSession.mjs': services, '../../shared/studyQuestionDisplay': displayModule.exports };
      const ui = {};
      new Function('require', 'exports', code)(name => modules[name], ui);
      const studentAndStudy = ui;
      const batch = {};
      modules['./StudyManagement'] = studentAndStudy;
      new Function('require', 'exports', batchCode)(name => modules[name], batch);
      window.failureMessage = code => ui.describeError(new Error('Error invoking remote method: Error: ' + code + ' [sensitive-path]'));
      window.cancelCount = 0;
      window.discarded = [];
      window.batchUploads = [];
      window.mode = 'normal';
      window.studyLan = {
        onProgress: cb => {
          if (window.transferProgress) throw Error('Duplicate progress listener');
          window.transferProgress = cb;
          return () => { window.transferProgress = null; };
        },
        discard: async id => { window.discarded.push(id); },
        cancel: async () => {
          window.cancelCount++;
          window.nextStep();
        },
      };
      const preview = [
        { id: 'a', file: '例3.mp4', label: '例题 3', questionId: 'abc', stem: '小车的位移' },
        { id: 'b', file: '3.mp4', label: '练习 3', questionId: 'def', stem: '电路中的电流' },
        { id: 'c', file: '4.mp4', label: '练习 4', questionId: 'ghi', stem: '斜面', hasVideo: true },
        { id: 'd', file: '5.mp4', label: '练习 5', questionId: 'dup', stem: '重复题目' },
        { id: 'e', file: '6.mp4', label: '练习 6', questionId: 'dup', stem: '重复题目' },
        { id: 'f', file: '7.mp4', label: '练习 7', stem: '', problem: '讲义中未找到此项' },
      ];
      window.role = 'teacher';
      window.commands = [];
      window.copied = '';
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.copied = text; } } });
      let account = null;
      let shared = false;
      let hasVideo = false;
      window.desktopIdentitySessionProvider = {
        manageStudy: async request => {
          window.commands.push(request.action);
          if (request.resource === 'students' && request.id === 's1') {
            if (request.action === 'create' || request.action === 'reset') {
              account = { login: 'student1', nickname: '', enabled: true, mustChange: true };
              return { account, initialPassword: request.action + '-fixture' };
            }
            if (request.action === 'enable' || request.action === 'disable') {
              account = { ...account, enabled: request.action === 'enable' };
            }
            return { account };
          }
          if (request.action === 'folder' && request.selection) {
            window.selections.push(request.selection);
            if (window.mode === 'pause-preview') await new Promise(resolve => { window.nextStep = resolve; });
            return { batchId: 'batch-1', rows: preview.slice(0, 2), warnings: [] };
          }
          if (request.action === 'folder') return { batchId: 'batch-1', rows: preview, warnings: ['有文件需要核对'] };
          if (request.batch) {
            if (request.action !== 'upload' || request.batch.batchId !== 'batch-1') throw Error('Unexpected batch call');
            window.batchUploads.push([request.batch.id, request.id, request.replace]);
            if (window.mode !== 'pause') {
              if (request.id === 'abc') throw Error('Electron: STUDY_VIDEO_CONFLICT');
              return { shared: false, hasVideo: true };
            }
          }
          if (request.resource !== 'questions' || (!request.batch && request.id !== 'q1')) throw Error('Wrong resource');
          if (request.action === 'share') shared = request.shared;
          if (request.action === 'upload') {
            request.onStage('select');
            for (const phase of ['hash', 'write']) {
              if (phase === 'write') request.onStage('write');
              window.transferProgress({ phase, done: phase === 'hash' ? 3 : 6, total: 8 });
              if (window.mode === 'pause') await new Promise(resolve => { window.nextStep = resolve; });
              if (request.signal.aborted) throw Error('Error invoking remote method: Error: STUDY_LAN_CANCELLED');
            }
            request.onStage('complete');
            hasVideo = true;
          }
          if (request.action === 'unbind') hasVideo = false;
          if (request.action === 'get') return { shared, hasVideo, lecturePlacements: [
            { lecture: '2025年秋季高二同步讲义 · 动量专题', kind: 'exercise', number: 5, group: 1 },
            { lecture: '2026届选考复习讲义 · 动量专题', kind: 'example', number: 3, group: 1 },
            { lecture: '暑期讲义 · 动量专题', kind: 'exercise', number: 7, group: 2 },
            { lecture: '补充讲义 · 动量专题', kind: 'unindexed', number: null, group: 1 },
          ] };
          return { shared, hasVideo };
        },
      };
      function App() {
        if (!ui.useStudyAdmin()) return React.createElement('span', null, 'read-only');
        return React.createElement('div', null,
          React.createElement(ui.StudyStudentButton, { id: 's1', name: '测试学生' }),
          React.createElement(ui.StudyQuestionButton, { id: 'q1' }),
          React.createElement(batch.StudyBatchVideos));
      }
      const root = ReactDOM.createRoot(document.querySelector('#root'));
      root.render(React.createElement(App));
      window.selections = [];
      window.showBinding = () => root.render(React.createElement(batch.StudyBatchBinding, {
        selection: { id: 'books', documents: ['讲义.docx'], videoId: 'movies', videos: ['例3.mp4', '3.mp4'] },
        onBusy: busy => { window.busy = busy; },
        onBack: () => root.render(React.createElement('span', null, '返回资料选择')),
      }));
    }, [compile('StudyManagement.tsx'), compile('StudyBatchVideos.tsx'),
      fs.readFileSync(path.resolve(__dirname, '../../shared/studyQuestionDisplay.js'), 'utf8')]);
    const see = text => page.getByText(text, { exact: true }).waitFor();
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const confirm = async () => {
      await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
      await page.locator('.ant-popconfirm:visible').waitFor({ state: 'hidden' });
    };
    const close = () => page.locator('.ant-modal-close').click();
    const checkLayout = async () => {
      const fit = await page.locator('.ant-modal-content').evaluate(el =>
        el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom < innerHeight);
      assert.equal(fit, true);
    };
    await see('read-only');
    assert.equal(await page.getByRole('button').count(), 0);
    await page.evaluate(() => {
      window.role = 'super_admin';
      window.dispatchEvent(new Event('desktop-identity-session-ready'));
    });
    await click('网站账号');
    await click('生成账号和密码');
    await see('create-fixture');
    await checkLayout();
    assert.equal(await page.evaluate(() => window.copied), '');
    await click('复制账号和密码');
    assert.equal(await page.evaluate(() => window.copied), 'https://physicsedu.xyz/cloud-business/study/\n账号：student1\n初始密码：create-fixture');
    await close();
    await click('网站账号');
    await see('student1');
    assert.equal(await page.getByText('create-fixture').count(), 0);
    await click('重置密码');
    await confirm();
    await see('reset-fixture');
    await click('停用账号');
    await confirm();
    await see('已停用');
    await click('启用账号');
    await see('已启用');
    await close();
    await click('讲义、视频与开放');
    await see('未开放');
    const placements = page.getByRole('list', { name: '讲义归属' }).locator('li');
    const labels = [
      '2025年秋季高二同步讲义 · 动量专题 · 练习第5题',
      '2026届选考复习讲义 · 动量专题 · 例题第3题',
      '暑期讲义 · 动量专题 · 第2组 · 练习第7题',
      '补充讲义 · 动量专题 · 未编号',
    ];
    assert.deepEqual(await placements.allTextContents(), labels);
    await checkLayout();
    if (process.env.GEWU_STUDY_SCREENSHOTS === '1') {
      await page.locator('.ant-modal-content').screenshot({path:'output/study-verification/lecture-labels-desktop.png', animations:'disabled'});
    }
    await click('向学生开放');
    await confirm();
    await see('已开放');
    assert.equal(await page.locator('input[type=file]').count(), 0);
    await page.evaluate(() => { window.mode = 'pause'; });
    await click('上传视频');
    await see('正在校验源文件');
    await see('37%');
    await click('取消上传');
    await see('已取消上传');
    await click('上传视频');
    await see('37%');
    await page.evaluate(() => window.nextStep());
    await see('正在写入并校验 NAS 文件');
    await see('75%');
    await click('取消上传');
    await see('已取消上传');
    assert.equal(await page.evaluate(() => window.cancelCount), 2);
    await page.evaluate(() => { window.mode = 'normal'; });
    await click('上传视频');
    await see('已绑定');
    await see('讲解视频已更新');
    await checkLayout();
    await click('替换视频');
    await confirm();
    await see('讲解视频已更新');
    await click('解除绑定');
    await confirm();
    await see('未绑定');
    await click('取消开放');
    await confirm();
    await see('未开放');
    assert.deepEqual(await placements.allTextContents(), labels);
    await close();
    assert.deepEqual(await page.evaluate(() => window.commands), [
      'get', 'create', 'get', 'reset', 'disable', 'enable', 'get', 'share', 'upload', 'upload', 'upload', 'upload', 'unbind', 'share',
    ]);
    assert.equal(await page.evaluate(() => window.transferProgress), null);
    for (const [code, match] of [
      ['STUDY_LAN_UNAVAILABLE', '共享目录'], ['STUDY_LAN_CANCELLED', '已取消'],
      ['STUDY_LAN_LOW_SPACE', '空间不足'], ['STUDY_LAN_FILE_CHANGED', '已更改'],
      ['STUDY_VIDEO_MP4_REQUIRED', '格式无效'], ['STUDY_VIDEO_BUSY', '其他请求'],
      ['STUDY_VIDEO_QUOTA_EXCEEDED', '存储空间'], ['STUDY_ADMIN_REQUIRED', '超级管理员'],
      ['STUDY_LAN_FOLDER_INVALID', 'Word'], ['STUDY_LAN_LECTURE_INVALID', '编号'],
      ['STUDY_LAN_INTEGRITY', '校验失败'], ['STUDY_VIDEO_CONFLICT', '重新选择'],
    ]) {
      const message = await page.evaluate(key => window.failureMessage(key), code);
      assert.ok(message.includes(match) && !message.includes('sensitive-path'), code);
    }

    await click('批量绑定讲解');
    await click('选择讲义目录');
    await see('小车的位移');
    await see('电路中的电流');
    await see('有文件需要核对');
    await see('绑定所选（2）');
    const boxes = page.locator('.ant-table-row input[type=checkbox]');
    assert.deepEqual(await boxes.evaluateAll(all => all.map(el => [el.checked, el.disabled])), [
      [true, false], [true, false], [false, false], [false, true], [false, true], [false, true],
    ]);
    await checkLayout();
    await boxes.nth(2).check();
    await click('绑定所选（3）');
    assert.deepEqual(await page.evaluate(() => window.batchUploads), []);
    await confirm();
    await see('已完成，成功 2 项，失败 1 项，跳过或取消 3 项');
    await see('预览后题目或视频已变更，请重新选择讲义目录。');
    assert.deepEqual(await page.evaluate(() => window.batchUploads), [
      ['a', 'abc', false], ['b', 'def', false], ['c', 'ghi', true],
    ]);
    await page.evaluate(() => { window.mode = 'pause'; });
    await click('选择讲义目录');
    await click('绑定所选（2）');
    await see('37%');
    await click('取消批量绑定');
    await see('已停止，成功 0 项，失败 0 项，跳过或取消 6 项');
    assert.equal(await page.evaluate(() => window.batchUploads.length), 4);
    await click('选择讲义目录');
    await see('绑定所选（2）');
    await close();
    assert.deepEqual(await page.evaluate(() => window.discarded), ['batch-1', 'batch-1', 'batch-1']);
    assert.equal(await page.evaluate(() => window.transferProgress), null);
    // The unified window owns the dialog and the native file selection.
    await page.evaluate(() => {
      window.mode = 'pause-preview';
      window.commands = [];
      window.showBinding();
    });
    await see('取消匹配');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.getByRole('button', { name: '选择讲义目录' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '返回上一步' }).isDisabled(), true);
    assert.equal(await page.evaluate(() => window.busy), true);
    await click('取消匹配');
    await see('已取消匹配');
    await page.evaluate(() => { window.mode = 'normal'; });
    await click('重新匹配');
    await see('绑定所选（2）');
    await page.evaluate(() => window.showBinding());
    await boxes.nth(0).uncheck();
    await click('绑定所选（1）');
    await see('已完成，成功 1 项，失败 0 项，跳过或取消 1 项');
    assert.deepEqual(await page.evaluate(() => window.commands), ['folder', 'folder', 'upload']);
    assert.deepEqual(await page.evaluate(() => window.selections), Array(2).fill({
      id: 'books', documents: ['讲义.docx'], videoId: 'movies', videos: ['例3.mp4', '3.mp4'],
    }));
    assert.equal(await page.evaluate(() => window.busy), false);
    assert.deepEqual(await page.evaluate(() => window.batchUploads.at(-1)), ['b', 'def', false]);
    await click('返回上一步');
    await see('返回资料选择');
    assert.deepEqual(errors, []);
    console.log('Study management browser passed: roles, explicit copy, password lifetime, LAN progress, cancellation, preview, duplicate prevention and batch binding');
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
