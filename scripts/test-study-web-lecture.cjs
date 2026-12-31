'use strict';

// node scripts/test-study-web-lecture.cjs <lecture.docx | parsed.json | - | --symbols>
// '-' accepts JSON via stdin. A flat array of { canonical_latex } checks only
// the supplied formulas; parse_word output also exercises all question images.
// All HTTP requests are intercepted. No login, network, or disk fixtures needed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');
const katex = require('katex');
assert.equal(require('../cloud-business-api/package.json').dependencies.katex, katex.version,
  'The portal and desktop must ship the same KaTeX release');
const { createKaTeXPhysicsOptions } = require('../shared/physicsKaTeX');
const { studyMathAsset } = require('../cloud-business-api/src/studyMathAssets');

const root = path.resolve(__dirname, '..');
const site = path.join(root, 'cloud-business-api/src/studyWeb');
// The nine Word equation samples are isolated rendering cases, not questions
// to import. Keep them out of the full lecture's counts and answer matching.
function symbolSamples() {
  return [
    String.raw`\lim\limits_{Δt→0}`,
    String.raw`E_{感}=\left\{\begin{matrix}\frac{k}{2}r(r<a) \\ \frac{ka^{2}}{2r}(r\ge a)\end{matrix}\right.`,
    String.raw`\boxed{\begin{array}{l}其他形式 \\ 的能量\end{array}}`,
    String.raw`\xrightarrow{\text{克服安培力做功}}`,
    String.raw`\boxed{电能}`,
    String.raw`\xrightarrow{\text{电流做功}}`,
    String.raw`\boxed{\begin{array}{l}焦耳热或其他 \\ 形式的能量\end{array}}`,
    String.raw`\begin{cases}v_{1}＝\_\_\_\_\_\_\_\_ \\ v_{2}＝\_\_\_\_\_\_\_\_\end{cases}`,
    String.raw`\begin{cases}a_{1}＝\_\_\_\_\_\_ \\ a_{2}＝\_\_\_\_\_\_ \\ I＝\_\_\_\_\_\_\end{cases}`,
  ].map(canonical_latex => ({ canonical_latex }));
}

function parseDocument(file) {
  if (file === '--symbols') return symbolSamples();
  if (file === '-' || /\.json$/i.test(file)) return JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, ''));
  const bundled = path.join(root, 'runtime/python/python.exe');
  const python = process.env.GEWU_PYTHON || (fs.existsSync(bundled) ? bundled : 'python');
  const child = spawnSync(python, ['-B', '-X', 'utf8',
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

// Render the source with the desktop package in Node. The page under test
// independently uses the minified browser build via the local asset handler.
function desktopFormula(latex) {
  assert(latex && !/[_^]\{\s*\}/.test(latex), 'Empty formula or script');
  return katex.renderToString(latex, {
    ...createKaTeXPhysicsOptions(false), trust: false, throwOnError: true,
  });
}

// Executed in Chromium. Normalize browser serialization of style attributes
// before comparing glyphs, layout, SVG paths and all nested formula classes.
async function checkPage({ desktop, expectedRows }) {
  await document.fonts.ready;
  const all = (node, selector) => [...node.querySelectorAll(selector)];
  const visible = node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
  const issues = new Set();
  const signature = node => {
    if (node.nodeType === Node.TEXT_NODE) return node.data;
    const attrs = [...node.attributes]
      .filter(a => !(a.name === 'class' && !a.value) && !(a.name === 'xmlns' && a.value === node.namespaceURI))
      .map(a => [a.name, a.name === 'style' ? node.style.cssText : a.value]).sort();
    return [node.namespaceURI, node.localName, attrs, [...node.childNodes].map(signature)];
  };
  const reference = new Map(desktop.map(([latex, html]) => {
    const template = document.createElement('template');
    template.innerHTML = html;
    const math = template.content.querySelector('.katex');
    if (/\\overset\s*\{\s*\\frown\s*\}/.test(latex)) {
      for (const mark of all(math, '.op-limits > .vlist-t > .vlist-r > .vlist > span:last-child')) {
        if (mark.textContent === '⌢' && mark.querySelector(':scope > .sizing')) mark.classList.add('question-arc-mark');
      }
    }
    return [latex, JSON.stringify(signature(math))];
  }));
  const articles = all(document, '#results article');
  if (articles.length !== expectedRows.length) issues.add('Article count changed');
  if (document.documentElement.scrollWidth > window.innerWidth + 1) issues.add('Viewport overflow');
  let matched = 0, scrollable = 0;
  articles.forEach((article, i) => {
    const formulas = all(article, '.question-formula');
    const sources = formulas.map(e => e.dataset.latex).sort();
    const fail = reason => issues.add('Row ' + (i + 1) + ': ' + reason);
    if (JSON.stringify(sources) !== JSON.stringify(expectedRows[i])) fail('formula sources or count differ');
    for (const e of formulas) {
      const math = e.querySelector('.katex');
      if (!math || e.querySelectorAll('.katex').length !== 1 || e.querySelector('.katex-error')) {
        fail('missing or broken KaTeX');
        continue;
      }
      if (!visible(e) || !visible(math)) fail('invisible formula');
      if (e.textContent !== math.textContent) fail('text outside KaTeX');
      for (const glyph of all(math, 'svg, .fbox, span:not(:has(*))')) {
        // The stretched arc replaces its original fixed-width glyph with a CSS curve.
        if (glyph.closest('.question-arc-mark')) continue;
        if (!glyph.matches('svg, .fbox') && !glyph.textContent.replace(/[\s\u200b]/g, '')) continue;
        if (!visible(glyph)) fail('hidden formula content');
        if (glyph.matches('.fbox') && !parseFloat(getComputedStyle(glyph).borderTopWidth)) fail('missing box');
      }
      // render() can create adjacent one-character nodes, e.g. for lim.
      const copy = math.cloneNode(true);
      copy.normalize();
      if (JSON.stringify(signature(copy)) === reference.get(e.dataset.latex)) matched++;
      else fail('desktop KaTeX mismatch for ' + String(e.dataset.latex).slice(0, 60));
      for (const node of all(math, '.mathnormal')) {
        if (!node.textContent.trim()) continue;
        const css = getComputedStyle(node);
        if (!visible(node) || !css.fontFamily.includes('KaTeX_Math') || css.fontStyle !== 'italic') fail('variable font');
      }
      for (const mark of all(math, '.question-arc-mark')) {
        if (!parseFloat(getComputedStyle(mark, '::after').borderTopWidth)) fail('missing arc');
      }
      for (const rule of all(math, '.frac-line, .overline-line')) {
        if (!parseFloat(getComputedStyle(rule).borderBottomWidth)) fail('missing rule');
      }
    }
    for (const block of all(article, '.rich, .question-formula')) {
      if (block.scrollWidth <= block.clientWidth + 1) continue;
      const overflow = getComputedStyle(block).overflowX;
      if (['hidden', 'clip'].includes(overflow)) fail('clipped content');
      if (['auto', 'scroll'].includes(overflow)) scrollable++;
    }
  });
  const images = all(document, '#results img').filter(img => img.complete && img.naturalWidth && visible(img)).length;
  const fonts = [...document.fonts].filter(f => f.family.includes('KaTeX') && f.status === 'loaded');
  if (!fonts.length) issues.add('No local KaTeX font loaded');
  return { issues: [...issues], images, matched, scrollable, fonts: fonts.length };
}

function imageRefs(node, found) {
  if (node?.type === 'image' && node.attrs?.assetKey) found.push(node.attrs.assetKey);
  if (node && typeof node === 'object') for (const value of Object.values(node)) imageRefs(value, found);
}

async function audit(input) {
  const questions = fixture(input);
  const assets = new Map(), refs = [], errors = [], fetched = [];
  const desktop = new Map();
  const expectedRows = questions.map(q => {
    for (const asset of q.assets || []) {
      if (asset.mime_type.startsWith('image/')) assets.set(asset.content_hash, asset);
    }
    imageRefs(q.rich_content, refs);
    delete q.assets;
    return (q.formulas || []).map(({ canonical_latex: latex }) => {
      if (!desktop.has(latex)) desktop.set(latex, desktopFormula(latex));
      return latex;
    }).sort();
  });
  const formulas = expectedRows.flat().length;
  assert(formulas > 0);
  if (!Array.isArray(input)) assert.equal(formulas, input.quality_report.formula_import.total);
  const display = fs.readFileSync(path.join(root, 'shared/studyQuestionDisplay.js'), 'utf8');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    page.on('pageerror', e => errors.push(e.message));
    await page.context().route('**/*', async route => {
      const url = new URL(route.request().url()), name = url.pathname.slice(1);
      if (url.origin !== 'https://lecture.invalid') {
        errors.push('Unexpected request to ' + url.origin);
        return route.abort();
      }
      if (name.startsWith('math/')) {
        const asset = await studyMathAsset(name);
        if (asset) return route.fulfill(asset);
        errors.push('Missing asset ' + name);
        return route.abort();
      }
      if (['', 'style.css', 'app.js'].includes(name)) return route.fulfill({ path: path.join(site, name || 'index.html') });
      if (name === 'question-display.js') return route.fulfill({
        contentType: 'application/javascript', body: '(function(){const module={exports:{}};\n' + display + '\nwindow.questionDisplay=module.exports;})();',
      });
      if (name === 'api/me') return route.fulfill({ json: { ok: true, user: { login: 'test', role: 'student' } } });
      const filters = { year: [], grade: [], term: [], topic: [], kind: [], number: [] };
      if (name === 'api/question-filters') return route.fulfill({ json: { ok: true, filters } });
      if (name === 'api/questions') return route.fulfill({ json: { ok: true, filters, questions, hasMore: false } });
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
      const results = await page.evaluate(checkPage, { desktop: [...desktop], expectedRows });
      assert.deepEqual(errors, []);
      assert.deepEqual(results.issues.slice(0, 12), []);
      assert.equal(results.images, refs.length);
      assert.equal(results.matched, formulas);
      console.log(JSON.stringify({
        kind: Array.isArray(input) ? 'formulas' : 'lecture', width, rows: questions.length, formulas,
        images: results.images, issues: results.issues.length, matched: results.matched,
        fonts: results.fonts, scrollable: results.scrollable,
      }));
    }
  } finally { await browser.close(); }
}

if (require.main === module) {
  assert(process.argv[2], 'Expected a lecture .docx, parsed .json, stdin (-), or --symbols');
  audit(parseDocument(process.argv[2])).catch(error => { console.error(error); process.exitCode = 1; });
}
