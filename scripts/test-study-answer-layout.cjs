'use strict';

// Usage: node scripts/test-study-answer-layout.cjs <天体运动.docx>
// Use the lecture's actual annotation and image bytes, without contacting the service.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { studyMathAsset } = require('../cloud-business-api/src/studyMathAssets');

const root = path.resolve(__dirname, '..');
const site = path.join(root, 'cloud-business-api/src/studyWeb');
const out = path.join(root, 'output/study-verification');

function exercise77(filename) {
  assert(filename && /\.docx$/iu.test(filename), 'Expected the original astronomy lecture .docx');
  const bundled = path.join(root, 'runtime/python/python.exe');
  const python = process.env.GEWU_PYTHON || (fs.existsSync(bundled) ? bundled : 'python');
  const result = spawnSync(python, ['-B', '-X', 'utf8', path.join(root, 'modules/question-bank/parsers/parse_word.py'),
    path.resolve(filename), 'lecture'], { windowsHide: true, encoding: 'utf8', timeout: 180000, maxBuffer: 180 * 1024 ** 2 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.slice(0, 450));
  const data = JSON.parse(result.stdout);
  assert(data.success);
  const found = data.questions.filter(q => q.lecture_source?.kind === 'exercise' && q.lecture_source.number === 77);
  assert.equal(found.length, 1, 'Expected exactly one exercise 77');
  const { assets, rich_content: richContent } = found[0];
  const img = richContent.sections.answer.content.flatMap(p => p.content).find(node => node.type === 'image');
  assert(img, 'Exercise 77 must have a Word annotation drawing');
  assert.deepEqual([img.attrs.width, img.attrs.height], [122, 109], 'Word annotation drawing dimensions changed');
  return {
    question: { id: 'exercise-77', richContent },
    media: new Map(assets.map(asset => [asset.content_hash, asset])),
  };
}

async function measure(solution) {
  return solution.evaluate(async node => {
    await document.fonts.ready;
    const rect = el => el.getBoundingClientRect();
    const img = node.querySelector('img');
    await img.decode();
    const formulas = [...node.querySelectorAll('.question-formula .katex-html')];
    if (formulas.length !== 3) throw new Error('Expected three KaTeX formulas, got ' + formulas.length);
    const chars = [];
    const mathItalicLoaded = [...document.fonts].some(face =>
      face.family.includes('KaTeX_Math') && face.style === 'italic' && face.status === 'loaded');
    for (const formula of formulas) {
      const walker = document.createTreeWalker(formula, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const style = getComputedStyle(text.parentElement);
        for (const letter of text.data) chars.push({
          letter, italic: style.fontStyle === 'italic', mathFace: style.fontFamily.includes('KaTeX_Math'),
        });
      }
    }
    const variables = chars.filter(c => /[GM]/.test(c.letter));
    const upright = chars.filter(c => /[sinco\d]/.test(c.letter));
    // KaTeX stacks its fraction layers inside vlist-t. The outer mfrac's
    // inline text rectangle alone excludes the raised numerator.
    const roots = [...formulas.at(-1).querySelectorAll('.sqrt')];
    if (roots.length !== 2) throw new Error('Expected two nested radicals in the third answer');
    const [outer, inner] = roots.map(root =>
      [...root.querySelectorAll('svg')].find(svg => svg.closest('.sqrt') === root));
    const fraction = roots[0].querySelector('.mfrac > .vlist-t');
    const bar = outer?.querySelector('path');
    if (!fraction || !bar || !inner) throw new Error('Missing fraction or SVG radical in the third answer');
    const overflows = [document.documentElement, node, ...node.querySelectorAll('.rich')]
      .map(el => el.scrollWidth - el.clientWidth);
    return {
      image: [rect(img).width, rect(img).height],
      source: [img.naturalWidth, img.naturalHeight],
      formulas: formulas.length,
      vars: variables.map(c => c.letter).join(''),
      mathItalicLoaded,
      italic: variables.filter(c => c.italic && c.mathFace).length,
      upright: upright.every(c => !c.italic) && upright.map(c => c.letter).join('').replace(/\d/g, '') === 'sincos',
      roots: roots.length,
      barHeight: rect(outer).height,
      innerHeight: rect(inner).height,
      gap: rect(fraction).top - rect(bar).top,
      leftSpace: rect(fraction).left - rect(outer).left,
      rightSpace: rect(outer).right - rect(fraction).right,
      bottomSpace: rect(outer).bottom - rect(fraction).bottom,
      overflow: Math.max(...overflows),
    };
  });
}

async function run() {
  const { question, media } = exercise77(process.argv[2]);
  const display = fs.readFileSync(path.join(root, 'shared/studyQuestionDisplay.js'), 'utf8');
  const portal = fs.readFileSync(path.join(site, '../studyPortal.js'), 'utf8');
  const csp = portal.match(/'Content-Security-Policy',\s*"([^"]+)"/)?.[1];
  assert(csp, 'Expected the study portal Content-Security-Policy');
  const browser = await chromium.launch({ headless: true });
  const errors = [], results = [];
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => {
      if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) errors.push(msg.text());
    });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://lecture.invalid') return route.abort();
      const name = url.pathname.slice(1);
      if (name.startsWith('math/')) {
        const math = await studyMathAsset(name);
        if (math) return route.fulfill(math);
        errors.push('Missing math asset ' + name);
        return route.abort();
      }
      if (!name) return route.fulfill({ path: path.join(site, 'index.html'), headers: { 'Content-Security-Policy': csp } });
      if (['style.css', 'app.js'].includes(name)) return route.fulfill({ path: path.join(site, name) });
      if (name === 'question-display.js') return route.fulfill({
        contentType: 'application/javascript', body: '(function(){const module={exports:{}};\n' + display + '\nwindow.questionDisplay=module.exports;})();',
      });
      const filters = { year: [], grade: [], term: [], topic: [], kind: [], number: [] };
      if (name === 'api/me') return route.fulfill({ json: { ok: true, user: { login: 'test', role: 'student' } } });
      if (name === 'api/question-filters') return route.fulfill({ json: { ok: true, filters } });
      if (name === 'api/questions') return route.fulfill({ json: { ok: true, filters, questions: [question], hasMore: false } });
      const asset = media.get(name.match(/^api\/questions\/exercise-77\/assets\/([a-f0-9]{64})$/)?.[1]);
      if (!asset) return route.abort();
      return route.fulfill({ contentType: asset.mime_type, body: Buffer.from(asset.data_url.split(',')[1], 'base64') });
    });
    await page.goto('https://lecture.invalid/');
    await page.locator('#query').fill('天体运动');
    await page.locator('#query').press('Enter');
    await page.getByRole('button', { name: '答案与解析' }).click();
    const solution = page.locator('#results .solution');
    await solution.locator('img').waitFor();
    fs.mkdirSync(out, { recursive: true });
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      const measured = await measure(solution);
      console.log(JSON.stringify({ width, ...measured }));
      results.push(measured);
      const screenshot = await solution.screenshot({ animations: 'disabled' });
      assert(screenshot.length < 256 * 1024, 'Unexpected screenshot size');
      fs.writeFileSync(path.join(out, 'answer-77-' + width + '.png'), screenshot);
    }
  } finally { await browser.close(); }
  assert.deepEqual(errors, []);
  for (const r of results) {
    assert.deepEqual(r.source, [850, 770]);
    assert(Math.abs(r.image[0] - 122) <= 1 && Math.abs(r.image[1] - 109) <= 2, 'Annotation drawing is not Word-sized');
    assert.equal(r.vars, 'GMGMGM');
    assert(r.mathItalicLoaded, 'KaTeX italic math webfont must load');
    assert.equal(r.italic, 6);
    assert(r.upright, 'Function names and numbers should be upright');
    assert(r.barHeight > r.innerHeight && r.innerHeight > 0, 'Radical must scale with its content');
    assert(r.gap >= 1 && r.leftSpace > 0 && r.rightSpace >= 0 && r.bottomSpace >= -1,
      'Radical must clear and enclose its fraction');
    assert.equal(r.overflow, 0);
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
