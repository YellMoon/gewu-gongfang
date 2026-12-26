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

    const source = fs.readFileSync(path.join(__dirname, 'StudyManagement.tsx'), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText;
    await page.evaluate(code => {
      const services = {
        readDesktopAuthorizationSession: () => ({ authContext: { activeRole: window.role } }),
      };
      const modules = { react: window.React, antd: window.antd, '@ant-design/icons': window.icons,
        '../services/desktopAuthorizationSession.mjs': services };
      const ui = {};
      new Function('require', 'exports', code)(name => modules[name], ui);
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
          if (request.resource !== 'questions' || request.id !== 'q1') throw Error('Wrong resource');
          if (request.action === 'share') shared = request.shared;
          if (request.action === 'upload') hasVideo = request.video instanceof File && request.video.size === 4;
          if (request.action === 'unbind') hasVideo = false;
          return { shared, hasVideo };
        },
      };
      function App() {
        if (!ui.useStudyAdmin()) return React.createElement('span', null, 'read-only');
        return React.createElement('div', null,
          React.createElement(ui.StudyStudentButton, { id: 's1', name: '测试学生' }),
          React.createElement(ui.StudyQuestionButton, { id: 'q1' }));
      }
      ReactDOM.createRoot(document.querySelector('#root')).render(React.createElement(App));
    }, compiled);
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
    await click('开放与讲解');
    await see('未开放');
    await click('向学生开放');
    await confirm();
    await see('已开放');
    const input = page.locator('input[type=file]');
    const clip = { name: 'sample.mp4', mimeType: 'video/mp4', buffer: Buffer.from('clip') };
    await input.setInputFiles({ ...clip, name: 'other.txt' });
    await page.getByText(/非空 MP4/).waitFor();
    await input.setInputFiles(clip);
    await click('上传并绑定');
    await see('已绑定');
    await see('讲解视频已更新');
    await checkLayout();
    await input.setInputFiles(clip);
    await click('上传并替换');
    await confirm();
    await see('讲解视频已更新');
    await click('解除绑定');
    await confirm();
    await see('未绑定');
    await click('取消开放');
    await confirm();
    await see('未开放');
    await close();
    assert.deepEqual(await page.evaluate(() => window.commands), [
      'get', 'create', 'get', 'reset', 'disable', 'enable', 'get', 'share', 'upload', 'upload', 'unbind', 'share',
    ]);
    assert.deepEqual(errors, []);
    console.log('Study management browser passed: roles, explicit copy, password lifetime, access and MP4 controls');
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
