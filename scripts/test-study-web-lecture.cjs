'use strict';

// node scripts/test-study-web-lecture.cjs <lecture.docx | parsed.json | ->
// '-' accepts JSON via stdin. A flat array of { canonical_latex } checks only
// the supplied formulas; parse_word output also exercises all question images.
// All HTTP requests are intercepted. No login, network, or disk fixtures needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const site = path.join(root, 'cloud-business-api/src/studyWeb');
function parseDocument(file) {
  if (file === '-' || /\.json$/i.test(file)) return JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, ''));
  const child = spawnSync(path.join(root, 'runtime/python/python.exe'), [
    path.join(root, 'modules/question-bank/parsers/parse_word.py'), path.resolve(file), 'lecture',
  ], {
    windowsHide: true, encoding: 'utf8', maxBuffer: 300 * 1024 * 1024, timeout: 240000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr.slice(0, 1000));
  return JSON.parse(child.stdout);
}

function fixture(input) {
  if (!Array.isArray(input)) {
    assert(input.success && input.questions.length === input.count);
    assert.equal(input.quality_report.formula_import.needs_review, 0, 'Unresolved Word formula conversions');
    return input.questions;
  }
  return input.map((f, index) => {
    const formula = { type: 'formula', attrs: { canonicalLatex: f.canonical_latex } };
    const stem = { type: 'doc', content: [{ type: 'paragraph', content: [formula] }] };
    return { id: String(index), formulas: [f], rich_content: { version: 1, type: 'question-document', sections: { stem } } };
  });
}

// Independent text and structure expectations for the Word physics corpus.
// An unrecognized command is a test failure, not a stripped token.
function expected(latex) {
  assert(latex && !/[_^]\{\s*\}/.test(latex), 'Empty formula or script');
  const symbols = { times: '×', prime: '′', sqrt: '√', ge: '≥', to: '→', vec: '\u20d7', lim: 'lim', _: '_', '{': '{', '}': '}' };
  Object.assign(symbols, { '%': '%', '#': '#', le: '\u2264', pm: '\u00b1', infty: '\u221e', sum: '\u2211',
    cdot: '\u00b7', cos: 'cos', sin: 'sin', tan: 'tan' });
  const formatting = /^(?:left|right|overline|bar|overset|frown|mathrm|text|operatorname|frac|limits|boxed|xrightarrow|\\)$/;
  const count = pattern => (latex.match(pattern) || []).length;
  const text = latex.replace(/\\begin\{cases\}/g, '\\{').replace(/\\begin\{array\}\{[clr|]+\}/g, '')
    .replace(/\\(?:begin|end)\{(?:cases|array|matrix|aligned)\}|\\(?:left|right)\./g, '')
    .replace(/\\sqrt\[([^\]]+)\]/g, '$1\\sqrt')
    .replace(/\\vec\{([^{}]*)\}/g, '$1\u20d7')
    .replace(/\\([a-zA-Z]+|.)|[{}_^&]/g, (_, key) => {
      if (!key || formatting.test(key)) return '';
      assert(Object.hasOwn(symbols, key), 'No audit reference for ' + key);
      return symbols[key];
    });
  return [
    text.replace(/[ \n\t\r\u00a0]/g, ''), count(/(?<!\\)_/g), count(/\^|\\sqrt\[/g),
    count(/\\frac/g), count(/\\sqrt/g), count(/\\overset/g), count(/\\(?:bar|overline)/g),
    count(/\\boxed/g), count(/\\xrightarrow/g), count(/\\limits/g), count(/\\begin\{(?:array|matrix|cases|aligned)\}/g),
  ];
}

function imageRefs(node, found) {
  if (node?.type === 'image' && node.attrs?.assetKey) found.push(node.attrs.assetKey);
  if (node && typeof node === 'object') for (const value of Object.values(node)) imageRefs(value, found);
}

async function audit(input) {
  const questions = fixture(input);
  const assets = new Map(), refs = [], errors = [], fetched = [];
  const expectedRows = questions.map(q => {
    for (const asset of q.assets || []) {
      if (asset.mime_type.startsWith('image/')) assets.set(asset.content_hash, asset);
    }
    imageRefs(q.rich_content, refs);
    delete q.assets;
    return (q.formulas || []).map(f => JSON.stringify(expected(f.canonical_latex))).sort();
  });
  const formulas = expectedRows.flat().length;
  assert(formulas > 0);
  if (!Array.isArray(input)) assert.equal(formulas, input.quality_report.formula_import.total);
  const display = fs.readFileSync(path.join(root, 'shared/studyQuestionDisplay.js'), 'utf8');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url()), name = url.pathname.slice(1);
      if (url.origin !== 'https://lecture.invalid') return route.abort();
      if (['', 'style.css', 'app.js'].includes(name)) return route.fulfill({ path: path.join(site, name || 'index.html') });
      if (name === 'question-display.js') return route.fulfill({
        contentType: 'application/javascript', body: '(function(){const module={exports:{}};\n' + display + '\nwindow.questionDisplay=module.exports;})();',
      });
      if (name === 'api/me') return route.fulfill({ json: { ok: true, user: { login: 'test', role: 'student' } } });
      if (name === 'api/questions') return route.fulfill({ json: { ok: true, questions, hasMore: false } });
      const key = name.match(/^api\/questions\/[^/]+\/assets\/([a-f0-9]{64})$/)?.[1];
      if (!assets.has(key)) return route.abort();
      fetched.push(key);
      const asset = assets.get(key);
      return route.fulfill({ contentType: asset.mime_type, body: Buffer.from(asset.data_url.split(',')[1], 'base64') });
    });
    await page.goto('https://lecture.invalid/');
    await page.locator('#query').fill('物理');
    await page.locator('#query').press('Enter');
    await page.locator('#results article').first().waitFor();
    assert.equal(await page.locator('#results article').count(), questions.length);
    await page.locator('#results .actions button').evaluateAll(elements => elements.forEach(e => e.click()));
    await page.waitForFunction(count => document.querySelectorAll('#results img').length === count, refs.length, { timeout: 90000 });
    assert.deepEqual(fetched.sort(), refs.sort());
    await page.locator('#results img').evaluateAll(async images => {
      // Decoding hundreds at once exceeds Chromium's parallel decode budget.
      for (const img of images) await img.decode();
    });
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 844 });
      const results = await page.evaluate(() => {
        const all = (node, selector) => [...node.querySelectorAll(selector)];
        const visible = node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
        const issues = [];
        const rows = all(document, '#results article').map((article, i) => all(article, '.question-formula').map(e => {
          const count = sel => all(e, sel).length;
          for (const node of [e, ...all(e, '*')]) {
            if (!node.textContent.trim()) continue;
            const css = getComputedStyle(node);
            if (!visible(node) ||
                (node.matches('.question-formula-numerator') && !parseFloat(css.borderBottomWidth)) ||
                (node.matches('.question-formula-radicand, .question-formula-box') && !parseFloat(css.borderTopWidth)) ||
                (node.matches('.question-formula-arc, .question-formula-overline') && !parseFloat(getComputedStyle(node, '::before').borderTopWidth)) ||
                (node.matches('.question-formula-arrow') && !parseFloat(getComputedStyle(node, '::after').borderRightWidth))) issues.push(i + 1);
          }
          if (count('.question-formula-unsupported') || e.textContent.includes('\\')) issues.push(i + 1);
          return JSON.stringify([
            e.textContent.replace(/[ \n\t\r\u00a0]/g, ''), count('sub'), count('sup'), count('.question-formula-fraction'),
            count('.question-formula-radicand'), count('.question-formula-arc'), count('.question-formula-overline'),
            count('.question-formula-box'), count('.question-formula-arrow'), count('.question-formula-limit'), count('.question-formula-grid'),
          ]);
        }).sort());
        const images = all(document, '#results img').filter(img => img.complete && img.naturalWidth && visible(img)).length;
        return { rows, issues: [...new Set(issues)], images };
      });
      assert.deepEqual(errors, []);
      assert.equal(results.images, refs.length);
      assert.deepEqual(results.issues, []);
      for (const [i, row] of results.rows.entries()) assert.deepEqual(row, expectedRows[i], 'Formula mismatch in row ' + (i + 1));
      console.log(JSON.stringify({ kind: Array.isArray(input) ? 'formulas' : 'lecture', width, rows: questions.length, formulas, images: results.images, issues: 0 }));
    }
  } finally { await browser.close(); }
}

if (require.main === module) {
  assert(process.argv[2], 'Expected a lecture .docx, parsed .json, or stdin (-)');
  audit(parseDocument(process.argv[2])).catch(error => { console.error(error); process.exitCode = 1; });
}
