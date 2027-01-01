'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const ts = require('typescript');

const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'output/playwright/schedule-editor');
const entry = 'src/pages/ScheduleCalendar.tsx';
const modules = {};
const dependencies = {};

function collect(id) {
  if (modules[id]) return;
  const filename = path.join(root, id);
  const source = fs.readFileSync(filename, 'utf8');
  modules[id] = id.endsWith('.js') ? source : ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: id,
  }).outputText;
  dependencies[id] = {};
  for (const [, specifier] of modules[id].matchAll(/require\(["']([^"']+)["']\)/g)) {
    if (!specifier.startsWith('.') || specifier.endsWith('.css')) continue;
    const base = path.join(path.dirname(filename), specifier);
    const resolved = [base, base + '.ts', base + '.tsx', base + '.js', path.join(base, 'index.ts')]
      .find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
    assert(resolved, specifier);
    const dependency = path.relative(root, resolved).replaceAll('\\', '/');
    dependencies[id][specifier] = dependency;
    collect(dependency);
  }
}

const course = {
  id: 'course', name: '初二物理提高', display_name: '初二物理提高', teacher_id: 'teacher',
  teacher_name: '刘老师', type: 1, active: true, default_duration_minutes: 90,
  room_id: 'room', room_name: '和睦', billing_unit: 2,
  student_pricings: [
    { student_id: 'a', tuition: 220, teacher_fee: 110, status: 1 },
    { student_id: 'b', tuition: 200, teacher_fee: 100, status: 1 },
  ],
};

async function expectValue(locator, value) {
  assert.equal(await locator.inputValue(), value);
}

(async () => {
  collect(entry);
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Shanghai' });
    page.setDefaultTimeout(6000);
    await page.clock.install({ time: new Date('2026-12-27T23:59:40+08:00') });
    await page.clock.pauseAt(new Date('2026-12-27T23:59:50+08:00'));
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    page.on('console', message => { if (message.type() === 'error') { errors.push(message.text()); console.error(message.text()); } });
    await page.route('http://localhost:9876/', route => route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>课程表</title><div id="root"></div></html>',
    }));

    await page.route('**/calendar-mountains.png', route => route.fulfill({ path: path.join(root, 'src/pages/calendar-mountains.png') }));

    async function load(activeCourse = course, context) {
      await page.goto('http://localhost:9876/');
      for (const script of [
        'react/umd/react.production.min.js', 'react-dom/umd/react-dom.production.min.js',
        'dayjs/dayjs.min.js', 'dayjs/plugin/weekOfYear.js', 'dayjs/plugin/isoWeek.js', 'antd/dist/antd.min.js', '@ant-design/icons/dist/index.umd.min.js',
      ]) await page.addScriptTag({ path: path.join(root, 'node_modules', script) });
      for (const style of ['src/index.css', 'src/pages/ScheduleCalendar.css', 'src/layout/EditorModal.css', 'src/pages/ScheduleEditor.css']) {
        await page.addStyleTag({ path: path.join(root, style) });
      }
      await page.evaluate(({ modules, dependencies, entry, course, context }) => {
        const external = {
          react: window.React, 'react-dom': window.ReactDOM, antd: window.antd, '@ant-design/icons': window.icons, dayjs: window.dayjs,
          'dayjs/plugin/weekOfYear': window.dayjs_plugin_weekOfYear,
          'dayjs/plugin/isoWeek': window.dayjs_plugin_isoWeek,
          uuid: { v4: () => crypto.randomUUID() },
        };
        const cache = new Map();
        function loadModule(id) {
          if (cache.has(id)) return cache.get(id).exports;
          const module = { exports: {} };
          cache.set(id, module);
          const require = specifier => {
            if (specifier.endsWith('.css')) return;
            if (Object.hasOwn(external, specifier)) return external[specifier];
            const dependency = dependencies[id][specifier];
            if (!dependency) throw Error('Unknown module: ' + specifier);
            return loadModule(dependency);
          };
          new Function('require', 'module', 'exports', modules[id])(require, module, module.exports);
          return module.exports;
        }
        const saved = () => JSON.parse(localStorage.getItem('primary-schedule-fixture') || '[]');
        window.dbService = {
          getAllSchedules: saved,
          replaceSchedules: rows => {
            localStorage.setItem('primary-schedule-fixture', JSON.stringify(rows));
            return saved();
          },
          getAllCourses: () => [course],
          getAllTeachers: () => [{ id: 'teacher', name: '刘老师' }, { id: 'other', name: '林老师' }],
          getAllRooms: () => [{ id: 'room', name: '和睦' }],
          getAllStudents: () => [{ id: 'a', name: '张同学' }, { id: 'b', name: '李同学' }],
        };
        const Calendar = loadModule(entry).default;
        window.ReactDOM.createRoot(document.getElementById('root')).render(window.React.createElement(Calendar, { context }));
      }, { modules, dependencies, entry, course: activeCourse, context });
      await page.getByRole('button', { name: /^排\s*课$/ }).waitFor();
    }

    async function select(dialog, field, option) {
      const combo = dialog.getByRole('combobox', { name: field, exact: true });
      await combo.locator('xpath=ancestor::div[contains(@class,"ant-select-selector")]').click();
      const listId = await combo.getAttribute('aria-controls');
      const options = page.locator('.ant-select-dropdown').filter({ has: page.locator('[id="' + listId + '"]') })
        .locator('.ant-select-item-option-content');
      await options.filter({ hasText: new RegExp('^' + option + '$') }).click();
    }

    async function waitForDialogMotion() {
      await page.waitForFunction(() => {
        const dialog = document.querySelector('.schedule-editor[role="dialog"]');
        if (!dialog || /-(appear|enter|leave)( |-|$)/.test(dialog.className)) return false;
        const style = getComputedStyle(dialog);
        return style.opacity === '1' && style.transform === 'none';
      });
    }

    async function assertFooterLayout(dialog) {
      const footer = dialog.locator('.ant-modal-footer');
      const area = await footer.boundingBox();
      const buttons = footer.getByRole('button');
      assert.equal(await buttons.count(), 2);
      const cancel = await buttons.nth(0).boundingBox();
      const save = await buttons.nth(1).boundingBox();
      assert(cancel && save && area);
      assert.equal(cancel.width, save.width, 'both actions have the same width');
      assert.equal(save.x - cancel.x - cancel.width, 28, 'the actions have a visible gap');
      assert(Math.abs((cancel.x + save.x + save.width) / 2 - (area.x + area.width / 2)) < 1,
        'the action pair is centered within the footer');
    }

    async function assertMoneyUnits(dialog, unit) {
      const cells = dialog.locator('.schedule-editor__money');
      const amounts = await cells.evaluateAll(entries => entries.map(cell => {
        const input = cell.querySelector('input');
        const unitLabel = cell.querySelector('.editor-modal__amount-unit');
        const box = cell.querySelector('.ant-input-number-affix-wrapper').getBoundingClientRect();
        const inputRect = input.getBoundingClientRect();
        const unitRect = unitLabel.getBoundingClientRect();
        const centerY = el => { const rect = el.getBoundingClientRect(); return rect.top + rect.height / 2; };
        const rowCenter = centerY(cell.parentElement);
        return {
          inputOffset: centerY(input) - rowCenter,
          unitOffset: centerY(unitLabel) - rowCenter,
          value: input.value,
          width: input.clientWidth,
          textWidth: input.scrollWidth,
          unit: unitLabel.textContent,
          gap: unitRect.left - inputRect.right,
          boxWidth: box.width,
          groupOffset: (inputRect.left + unitRect.right - box.left - box.right) / 2,
        };
      }));
      assert.equal(amounts.length, 4);
      for (const amount of amounts) {
        assert.equal(amount.unit, unit);
        assert(amount.gap > 0 && amount.textWidth <= amount.width, JSON.stringify(amount));
        assert(Math.abs(amount.inputOffset) < 1 && Math.abs(amount.unitOffset) < 1, JSON.stringify(amount));
        assert(amount.boxWidth <= 106 && Math.abs(amount.groupOffset) < 1, JSON.stringify(amount));
      }
    }

    const readSaved = () => page.evaluate(() => window.dbService.getAllSchedules());
    const todayColumn = page.locator('[data-date]').filter({ hasText: '今天 ·' });
    const selectedDate = page.locator('.schedule-toolbar__jump-date input');
    const firstColumn = page.locator('[data-date]').first();
    await load(course, { date: '2026-12-27', highlightToday: true });
    await expectValue(selectedDate, '2026-12-27');
    assert.equal(await todayColumn.getAttribute('data-date'), '2026-12-27');
    await page.clock.fastForward(11000);
    await page.clock.resume();
    await page.locator('[data-date="2026-12-28"]').getByText(/今天 ·/).waitFor();
    await expectValue(selectedDate, '2026-12-28');
    assert.equal(await firstColumn.getAttribute('data-date'), '2026-12-28');
    assert.equal(await todayColumn.evaluate(el => el.style.borderColor), 'rgb(250, 173, 20)');

    await page.clock.setFixedTime(new Date('2026-12-29T08:00:00+08:00'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.locator('[data-date="2026-12-29"]').getByText(/今天 ·/).waitFor();
    await expectValue(selectedDate, '2026-12-29');
    await page.clock.setFixedTime(new Date('2026-12-30T00:01:00+08:00'));
    await page.evaluate(() => window.dispatchEvent(new Event('authority-projection-refreshed')));
    await page.locator('[data-date="2026-12-30"]').getByText(/今天 ·/).waitFor();
    await expectValue(selectedDate, '2026-12-30');
    await page.getByRole('button', { name: '上一周' }).click();
    await page.clock.setFixedTime(new Date('2027-01-04T08:00:00+08:00'));
    await page.evaluate(() => window.dispatchEvent(new Event('authority-projection-refreshed')));
    assert.equal(await firstColumn.getAttribute('data-date'), '2026-12-21');
    assert.equal(await todayColumn.count(), 0);
    await page.getByRole('button', { name: /^本\s*周$/ }).click();
    await page.locator('[data-date="2027-01-04"]').getByText(/今天 ·/).waitFor();
    assert.equal(await firstColumn.getAttribute('data-date'), '2027-01-04');
    assert.deepEqual(await readSaved(), []);
    console.log('Calendar midnight, week rollover, focus, refresh and manual navigation passed.');
    await page.clock.setFixedTime(new Date('2026-11-24T03:00:00Z'));
    await load(course, { date: '2026-12-21' });
    const monday = page.locator('[data-date="2026-12-21"] [data-day-body]');
    const lessons = [
      ['09:00', '09:40'], ['09:45', '10:15'], ['10:15', '11:15'],
      ['11:30', '12:30'], ['12:25', '13:05'], ['13:10', '14:10'],
    ].map(([start, end], i) => ({
      id: 'lesson-' + i, course_id: course.id, course_name: course.display_name, status: 1,
      start_time: '2026-12-21T' + start + ':00+08:00', end_time: '2026-12-21T' + end + ':00+08:00',
    }));
    const refreshLessons = rows => page.evaluate(rows => {
      window.dbService.replaceSchedules(rows);
      window.dispatchEvent(new Event('authority-projection-refreshed'));
    }, rows);
    await refreshLessons(lessons);
    await monday.locator('[data-schedule-id="lesson-5"]').waitFor();
    const boxes = await monday.locator('[data-schedule-id]').evaluateAll(cards => cards.map(el => {
      const box = el.getBoundingClientRect();
      return { x: box.x, right: box.right, y: box.y, bottom: box.bottom, width: box.width };
    }));
    const fullWidth = (await monday.boundingBox()).width - 8;
    for (const i of [0, 1, 2, 5]) {
      assert.equal(boxes[i].width, fullWidth, 'non-overlapping lesson ' + i + ' should fill the column');
    }
    assert(boxes[0].bottom < boxes[1].y, 'a five-minute break remains visible');
    assert(boxes[1].bottom <= boxes[2].y, 'back-to-back lessons must not cover one another');
    assert(boxes[3].right <= boxes[4].x, 'real overlap must still use separate lanes');
    assert(boxes[4].bottom < boxes[5].y, 'short final lesson in a cluster must not cover the next lesson');
    const dayLabel = page.locator('[data-date="2026-12-21"] [data-day-menu]');
    assert.equal(await dayLabel.innerText(), '12月21日');
    await dayLabel.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /09:00–09:40/ }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menuitem', { name: /09:00–09:40/ }).waitFor({ state: 'hidden' });
    const source = monday.locator('[data-schedule-id="lesson-1"]');
    const target = page.locator('[data-date="2026-12-23"] [data-day-body]');
    const secondWeek = page.locator('[data-date="2026-12-30"] [data-day-body]');
    const savedCount = count => page.waitForFunction(n => window.dbService.getAllSchedules().length === n, count);
    await source.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '复制课程（Ctrl+C）' }).click();
    await target.click({ button: 'right', position: { x: 20, y: 15 } });
    await page.getByRole('menuitem', { name: '粘贴课程（Ctrl+V）' }).click();
    await savedCount(7);
    const copy = (await readSaved()).find(row => !lessons.some(original => original.id === row.id));
    assert.equal(copy.start_time, '2026-12-23T01:45:00.000Z');
    assert.equal(copy.end_time, '2026-12-23T02:15:00.000Z');
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await savedCount(6);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await savedCount(7);
    await monday.locator('[data-schedule-id="lesson-0"]').click();
    assert.equal(await monday.locator('[aria-pressed="true"]').getAttribute('data-schedule-id'), 'lesson-0');
    await page.locator('.schedule-workspace__toolbar').screenshot({ path: path.join(output, 'history-icons.png') });
    await page.locator('[data-date="2026-12-21"]').screenshot({ path: path.join(output, 'single-selection.png') });
    await page.keyboard.press('Control+c');
    await secondWeek.click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Control+v');
    await savedCount(8);
    const afterPaste = await readSaved();
    assert(afterPaste.some(row => row.start_time === '2026-12-30T01:00:00.000Z' &&
      row.end_time === '2026-12-30T01:40:00.000Z'));
    await page.keyboard.press('Control+v');
    await page.getByText(/时间冲突，未粘贴/).waitFor();
    assert.deepEqual(await readSaved(), afterPaste);
    await load(course, { date: '2026-12-21' });
    await target.locator('[data-schedule-id]').waitFor();
    await secondWeek.locator('[data-schedule-id]').waitFor();
    assert.deepEqual(await readSaved(), afterPaste);
    console.log('Single lesson menu, shortcuts, original time, conflict, undo, redo and reload passed.');
    const adjacent = [
      ['09:00', '09:45'], ['09:45', '10:15'], ['10:15', '11:15'],
      ['11:20', '11:40'], ['11:40', '12:00'], ['12:00', '12:30'],
    ].map(([start, end], i) => ({
      ...lessons[i], id: 'adjacent-' + i,
      start_time: '2026-12-21T' + start + ':00+08:00', end_time: '2026-12-21T' + end + ':00+08:00',
    }));
    await refreshLessons(adjacent.reverse());
    await monday.locator('[data-schedule-id="adjacent-5"]').waitFor();
    const columns = await monday.locator('[data-schedule-id]').evaluateAll(cards => cards.map(card => {
      const { left, width, top, bottom } = card.getBoundingClientRect();
      return { left, width, top, bottom };
    }));
    assert.equal(columns.length, 6);
    for (const [i, card] of columns.entries()) {
      assert.equal(card.left, columns[0].left);
      assert.equal(card.width, fullWidth);
      if (i) assert(columns[i - 1].bottom <= card.top);
    }
    await page.locator('[data-date="2026-12-21"]').screenshot({ path: path.join(output, 'adjacent.png') });
    console.log('Six consecutive lessons, including short lessons and a five-minute break, use one full-width column.');
    await refreshLessons([]);
    await monday.locator('[data-schedule-id]').first().waitFor({ state: 'detached' });
    console.log('Calendar lesson widths, breaks, touching times and overlaps passed.');
    await load();
    const refresh = page.getByRole('button', { name: '批量更新排课', exact: true });
    const undo = page.getByRole('button', { name: '撤销', exact: true });
    const redo = page.getByRole('button', { name: '重做', exact: true });
    for (const button of [undo, redo]) {
      assert(await button.isDisabled());
      assert.equal(await button.locator('svg').count(), 1);
      assert.equal(await button.innerText(), '');
    }
    const firstDay = page.getByRole('textbox', { name: '开始日期' });
    assert.equal(await firstDay.isVisible(), false);
    await refresh.click();
    await expectValue(firstDay, '2026-11-23');
    await firstDay.click();
    await page.locator('.ant-picker-dropdown:visible [title="2026-11-24"]').click();
    await expectValue(firstDay, '2026-11-24');
    await expectValue(page.getByRole('textbox', { name: '截止日期' }), '2026-12-06');
    const beforeRefresh = await readSaved();
    const unexpectedDialog = async dialog => { await dialog.dismiss(); throw Error('no eligible lessons'); };
    page.once('dialog', unexpectedDialog);
    await page.getByRole('button', { name: '确认日期范围' }).click();
    page.off('dialog',unexpectedDialog);
    assert.deepEqual(await readSaved(), beforeRefresh);
    await firstDay.waitFor({ state: 'hidden' });
    const notice = page.getByRole('status').filter({ hasText: '所选日期内没有可更新的排课' });
    await notice.waitFor();
    assert.equal(await page.locator('.ant-message-notice').count(), 0);
    for (const width of [1200, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      const bounds = await notice.evaluate(el => {
        const card = el.closest('.schedule-workspace__toolbar');
        return {
          text: el.getBoundingClientRect().toJSON(),
          controls: [...card.querySelectorAll('.schedule-toolbar button, .schedule-toolbar .ant-picker')]
            .map(control => control.getBoundingClientRect().toJSON()),
        };
      });
      assert(bounds.text.width > 0 && bounds.text.left >= 0 && bounds.text.right <= width);
      for (const box of bounds.controls) {
        assert(bounds.text.left >= box.right || bounds.text.top >= box.bottom, 'refresh feedback overlaps a control');
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const jump = page.locator('.schedule-toolbar__jump-date');
    assert((await jump.boundingBox()).width <= 36);
    await jump.getByRole('textbox', { name: '选择日期' }).focus();
    await page.keyboard.press('Enter');
    await page.locator('.ant-picker-dropdown:visible [title="2026-11-30"]').click();
    await page.locator('[data-date="2026-11-30"]').first().waitFor();
    assert.equal(await page.locator('[data-date]').first().getAttribute('data-date'), '2026-11-30');
    await page.getByRole('button', { name: /^本\s*周$/ }).click();
    const teacherSwitch = page.locator('.calendar-title__teacher');
    await teacherSwitch.click();
    await page.locator('.ant-select-item-option-content').getByText('林老师', { exact: true }).click();
    await page.getByText('暂无未结课程', { exact: true }).waitFor();
    await teacherSwitch.getByTitle('林老师', { exact: true }).waitFor();
    await teacherSwitch.click();
    await page.locator('.ant-select-item-option-content').getByText('刘老师', { exact: true }).click();
    await page.locator('.calendar-course-list [draggable=true]').waitFor();
    await page.getByRole('button', { name: /^排\s*课$/ }).click();
    const create = page.getByRole('dialog', { name: '新建排课' });
    await waitForDialogMotion();
    await select(create, '老师', '刘老师');
    await select(create, '课程', course.display_name);
    await create.getByRole('table', { name: '学生', exact: true }).waitFor();
    assert.equal(await create.locator('#room').locator('..').locator('..').locator('.ant-select-selection-item').innerText(), '和睦');
    assert.match(await create.getByRole('row', { name: /张同学/ }).innerText(), /正常出勤/);
    await expectValue(create.getByLabel('张同学 学费'), '220');
    await expectValue(create.getByLabel('张同学 课时费'), '110');
    assert(!(await create.getByLabel('张同学 学费').isEditable()));
    await select(create, '张同学 出勤', '取消');
    await create.getByLabel('开始时间').click();
    const timePopup = page.locator('.ant-picker-dropdown:not(.ant-picker-dropdown-hidden)');
    await timePopup.locator('.ant-picker-time-panel-column').nth(0).getByText('14', { exact: true }).click();
    await timePopup.locator('.ant-picker-time-panel-column').nth(1).getByText('00', { exact: true }).click();
    await timePopup.getByRole('button', { name: 'OK', exact: true }).click();
    await expectValue(create.getByLabel('开始时间'), '14:00');
    const dateStep = create.getByLabel('间隔天数', { exact: true });
    const decrease = create.getByRole('button', { name: '减少间隔天数' });
    const increase = create.getByRole('button', { name: '增加间隔天数' });
    assert(await decrease.isDisabled());
    await increase.click();
    await expectValue(dateStep, '2');
    await decrease.click();
    await expectValue(dateStep, '1');
    await dateStep.fill('2');
    await dateStep.press('Tab');
    const addDate = create.getByRole('button', { name: '添加日期' });
    await addDate.click();
    await addDate.click();
    const dateEntries = create.locator('.schedule-editor__date-list .schedule-editor__date-entry');
    const firstTwoOffsets = await dateEntries.evaluateAll(entries => entries.map(entry => entry.offsetLeft));
    await addDate.click();
    assert.deepEqual(await dateEntries.evaluateAll(entries => entries.slice(0, 2).map(entry => entry.offsetLeft)), firstTwoOffsets);
    await waitForDialogMotion();
    const desktopDates = await dateEntries.evaluateAll(entries => {
      const row = entries[0].parentElement.getBoundingClientRect();
      return entries.map(entry => {
        const date = entry.getBoundingClientRect();
        return { left: date.left - row.left, top: date.top, width: date.width };
      });
    });
    assert.equal(desktopDates.length, 3);
    const [firstDate, secondDate, thirdDate] = desktopDates;
    assert(desktopDates.every(date => date.top === firstDate.top && date.width === 128), 'three date controls retain their width in one row');
    assert(Math.abs(firstDate.left) < 1, 'the first date starts at the left edge of the row');
    const firstGap = secondDate.left - firstDate.left;
    const secondGap = thirdDate.left - secondDate.left;
    assert(firstGap > firstDate.width && Math.abs(firstGap - secondGap) < 1, 'dates are spaced evenly across the row');
    const getTableWidths = dialog => dialog.getByRole('columnheader')
      .evaluateAll(headers => headers.map(header => header.getBoundingClientRect().width));
    const createTableWidths = await getTableWidths(create);
    await assertMoneyUnits(create, '元/次');
    await assertFooterLayout(create);
    for (const date of await dateEntries.all()) {
      const picker = date.locator('.ant-picker');
      const remove = date.locator('.schedule-editor__date-remove');
      const pickerBox = await picker.boundingBox();
      const removeBox = await remove.boundingBox();
      assert(removeBox.width >= 24 && removeBox.height >= 24, 'the cross has a 24px target');
      assert(removeBox.x > pickerBox.x + pickerBox.width / 2 && removeBox.y < pickerBox.y, 'the cross sits on the upper-right corner');
    }
    assert(await create.locator('.schedule-editor__time-fields .ant-picker-suffix svg').first().isVisible(), 'the main date keeps its calendar icon');
    assert.equal(await create.locator('.schedule-editor__time-fields .schedule-editor__date-remove').count(), 0, 'the main date stays in the form');
    assert.equal(await dateEntries.locator('.ant-picker-suffix svg').count(), 0, 'added dates have no calendar icon');
    await addDate.blur();
    await create.screenshot({ path: path.join(output, 'new-batch.png'), animations: 'disabled' });
    const lastDate = dateEntries.last().locator('input');
    await lastDate.click();
    const calendar = page.locator('.ant-picker-dropdown:not(.ant-picker-dropdown-hidden) .ant-picker-date-panel');
    await calendar.locator('[title="2026-11-29"]').click();
    await expectValue(lastDate, '2026-11-29');
    await calendar.waitFor({ state: 'hidden' });
    await create.getByRole('button', { name: '删除第 4 个日期' }).click();
    const duplicateDate = create.getByLabel('第 3 个上课日期');
    await duplicateDate.fill('2026-11-26');
    await duplicateDate.press('Enter');
    await expectValue(duplicateDate, '2026-11-26');
    assert.match(await create.innerText(), /共 3 节课程/);
    await create.getByRole('button', { name: /^保\s*存$/ }).click();
    await create.waitFor({ state: 'hidden' });
    await page.getByText(/时间重叠：2026-11-26/).waitFor();
    const created = await readSaved();
    assert.equal(created.length, 2);
    assert.deepEqual(created.map(item => new Date(item.start_time).getUTCDate()), [24, 26]);
    await undo.click();
    await page.waitForFunction(() => window.dbService.getAllSchedules().length === 0);
    await redo.click();
    await page.waitForFunction(() => window.dbService.getAllSchedules().length === 2);
    assert.deepEqual(await readSaved(), created);
    await refresh.click();
    let confirmation='';
    page.once('dialog', async dialog => { confirmation=dialog.message(); await dialog.dismiss(); });
    await page.getByRole('button', { name: '确认日期范围' }).click();
    assert.match(confirmation,/所有老师.*2 节排课[\s\S]*学费、老师课时费、出勤状态和课程明细可能被覆盖/);
    assert.deepEqual(await readSaved(), created);
    const newPricings = [{ ...course.student_pricings[0], status: 3 }, course.student_pricings[1]];
    for (const lesson of created) {
      assert.deepEqual(lesson.student_pricings, newPricings);
      assert.equal(lesson.calculated_tuition, 200);
      assert.equal(lesson.calculated_teacher_fee, 100);
    }
    await page.evaluate(() => window.dbService.replaceSchedules(window.dbService.getAllSchedules().map((row, i) => i === 0 ? { ...row, notes: '历史备注' } : row)));
    await load();

    const card = page.locator(`[data-schedule-id="${created[0].id}"]`);
    await card.dblclick();
    const detail = page.getByRole('dialog', { name: '排课明细' });
    await detail.waitFor();
    await waitForDialogMotion();
    await expectValue(detail.getByLabel('张同学 学费'), '220');
    assert.match(await detail.getByRole('row', { name: /张同学/ }).innerText(), /取消/);
    await select(detail, '张同学 出勤', '请假');
    const tuition = detail.getByLabel('张同学 学费');
    const teacherFee = detail.getByLabel('李同学 课时费');
    await tuition.fill('1241.25');
    await tuition.press('Tab');
    await expectValue(tuition, '1241.25');
    await teacherFee.fill('85.5');
    await teacherFee.press('Tab');
    await expectValue(teacherFee, '85.5');
    assert.equal(await detail.getByLabel('备注').count(), 0);
    await detail.getByRole('button', { name: /^保\s*存$/ }).click();
    await detail.waitFor({ state: 'hidden' });
    const [updated, other] = await readSaved();
    assert.deepEqual(updated.student_pricings, [
      { student_id: 'a', tuition: 1241.25, teacher_fee: 110, status: 4 },
      { student_id: 'b', tuition: 200, teacher_fee: 85.5, status: 1 },
    ]);
    assert.equal(updated.calculated_tuition, 200);
    assert.equal(updated.calculated_teacher_fee, 85.5);
    assert.equal(updated.notes, '历史备注');

    assert.deepEqual(other, created[1]);

    await load();
    await card.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '查看排课明细' }).click();
    await detail.waitFor();
    await expectValue(detail.getByLabel('张同学 学费'), '1241.25');
    await expectValue(detail.getByLabel('李同学 课时费'), '85.5');
    assert.match(await detail.getByRole('row', { name: /张同学/ }).innerText(), /请假/);
    await waitForDialogMotion();
    assert.equal((await detail.boundingBox()).width, 560);
    assert.deepEqual(await getTableWidths(detail), createTableWidths);
    assert.equal(await detail.getByRole('table', { name: '学生', exact: true }).count(), 1);
    await assertMoneyUnits(detail, '元/次');
    assert.equal(await detail.getByRole('heading', { name: '学生', exact: true }).count(), 0);
    assert.equal(await detail.locator('caption').count(), 0);
    const title = await detail.locator('.ant-modal-title').evaluate(el => {
      const style = getComputedStyle(el);
      return [style.fontSize, style.fontWeight, style.textAlign];
    });
    assert.deepEqual(title, ['18px', '600', 'center']);
    const leave = detail.getByRole('combobox', { name: '张同学 出勤', exact: true });
    await leave.focus();
    assert.equal(await leave.evaluate(el =>
      getComputedStyle(el.closest('.ant-select').querySelector('.ant-select-selector')).backgroundColor), 'rgb(251, 239, 222)');
    await leave.blur();
    assert(await detail.locator('.schedule-editor__label-end .ant-form-item-label').evaluateAll(labels =>
      labels.length === 2 && labels.every(label => {
        const text = document.createRange();
        text.selectNodeContents(label.querySelector('label'));
        return Math.abs(label.getBoundingClientRect().right - text.getBoundingClientRect().right) < 1;
      })));
    assert.deepEqual(await detail.getByRole('columnheader').allTextContents(), ['学生', '出勤', '学费', '课时费']);
    assert(await detail.locator('.schedule-editor__field-groups .ant-form-item-row').evaluateAll(rows =>
      rows.every(row => {
        const label = row.querySelector('.ant-form-item-label');
        const control = row.querySelector('.ant-form-item-control');
        return Math.round(control.getBoundingClientRect().left - label.getBoundingClientRect().left) === 79;
      })));
    const [courseColumn, timeColumn] = await detail.locator('.schedule-editor__field-groups > div').evaluateAll(columns =>
      columns.map(column => {
        const bounds = column.getBoundingClientRect();
        const control = column.querySelector('.ant-form-item-control').getBoundingClientRect();
        return { width: bounds.width, trailingSpace: bounds.right - control.right };
      }));
    assert(Math.abs(courseColumn.width - timeColumn.width) < 1, 'course and time columns have equal width');
    assert(Math.abs(courseColumn.trailingSpace - timeColumn.trailingSpace) < 1, 'both columns leave the same space after controls');
    const widths = await detail.locator('.schedule-editor__field-groups .ant-select, .schedule-editor__field-groups .ant-picker')
      .evaluateAll(controls => controls.map(control => control.getBoundingClientRect().width));
    assert.equal(widths.length, 8);
    assert(widths.every(width => width === 128), 'desktop detail controls share a compact column width');
    assert(await detail.getByRole('columnheader').evaluateAll(headers =>
      headers.length === 4 && headers.every(header => getComputedStyle(header).textAlign === 'center')));
    assert(await detail.locator('tbody th, tbody td:nth-child(2), tbody td:nth-child(2) .ant-select-selection-item')
      .evaluateAll(cells => cells.length > 0 && cells.every(cell => getComputedStyle(cell).textAlign === 'center')));
    assert(await detail.locator('.schedule-editor__money input').evaluateAll(inputs => inputs.length > 0 &&
      inputs.every(input => getComputedStyle(input).textAlign === 'center' && input.scrollWidth <= input.clientWidth)));
    const courseValue = detail.locator('.schedule-editor__course-fields .ant-select-selection-item').nth(1);
    assert.equal(await courseValue.innerText(), course.display_name);
    assert(await courseValue.evaluate(label => label.scrollWidth <= label.clientWidth));
    assert(await detail.locator('#schedule-first-date').evaluate(input => input.scrollWidth <= input.clientWidth));
    assert(await detail.locator('.schedule-editor__field-groups label').evaluateAll(labels =>
      labels.every(label => {
        const line = document.createRange();
        line.selectNodeContents(label);
        return line.getClientRects().length === 1;
      })), 'desktop labels stay on one line');
    await assertFooterLayout(detail);
    await detail.screenshot({ path: path.join(output, 'saved-detail.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 420, height: 700 });
    assert((await detail.boundingBox()).width <= 420);
    const saveBox = await detail.getByRole('button', { name: /^保\s*存$/ }).boundingBox();
    assert(saveBox.y >= 0 && saveBox.y + saveBox.height <= 700);
    await assertFooterLayout(detail);
    const attendance = detail.locator('.schedule-editor__table tbody tr:last-child .ant-select-selection-item');
    assert(await attendance.evaluate(el => el.scrollWidth <= el.clientWidth), 'attendance text fits at 420px');
    await assertMoneyUnits(detail, '元/次');
    await page.screenshot({ path: path.join(output, 'narrow.png') });
    await detail.getByRole('button', { name: /^取\s*消$/ }).click();
    await page.getByRole('button', { name: /^排\s*课$/ }).click();
    await select(create, '老师', '刘老师');
    await select(create, '课程', course.display_name);
    assert.equal(await create.locator('#room').locator('..').locator('..').locator('.ant-select-selection-item').innerText(), '和睦');
    assert.match(await create.getByRole('row', { name: /张同学/ }).innerText(), /正常出勤/);
    await expectValue(create.getByLabel('张同学 学费'), '220');
    await expectValue(create.getByLabel('张同学 课时费'), '110');
    await addDate.click();
    await addDate.click();
    await addDate.click();
    const narrowDates = await dateEntries.evaluateAll(entries => entries.map(entry => entry.offsetTop));
    assert.equal(narrowDates.length, 3);
    assert.equal(narrowDates[0], narrowDates[1]);
    assert(narrowDates[1] < narrowDates[2], 'the third additional date wraps at 420px');
    const mainDate = create.getByLabel('上课日期', { exact: true });
    const originalDate = await mainDate.inputValue();
    const removeAddedDate = dateEntries.locator('.schedule-editor__date-remove').first();
    for (let i = 0; i < narrowDates.length; i++) {
      await removeAddedDate.click();
    }
    assert.equal(await dateEntries.count(), 0);
    await expectValue(mainDate, originalDate);
    assert.match(await create.innerText(), /共 1 节课程/);
    await load({
      ...course,
      billing_unit: 1,
      student_pricings: [{ ...course.student_pricings[0], tuition: 1241.25 }, course.student_pricings[1]],
    });
    await page.getByRole('button', { name: /^排\s*课$/ }).click();
    await select(create, '老师', '刘老师');
    await select(create, '课程', course.display_name);
    await waitForDialogMotion();
    await expectValue(create.getByLabel('张同学 学费'), '1241.25');
    await assertMoneyUnits(create, '元/小时');
    assert.deepEqual(errors, []);
    console.log('Schedule editor: batch dates, default preview, per-lesson edit, reload and narrow layout passed.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
