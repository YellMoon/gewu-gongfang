'use strict';
// Exercise the Electron main-process bridge and embedded Python with real
// DOCX/MP4 fixtures. No cloud, NAS, Codex CLI or logged-in user is required.
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {test} = require('node:test');
const {promisify} = require('node:util');
const {createStudyLan} = require('../public/studyLan');

const appRoot = path.resolve(__dirname, '..');
const python = path.join(appRoot, 'runtime', 'python', 'python.exe');
async function fixture(kind, file) {
  const program = [
    'import sys,runpy,pathlib',
    'sys.path.insert(0, str(pathlib.Path("scripts").resolve()))',
    'helpers=runpy.run_path("scripts/study_codex.test.py")',
    'target=pathlib.Path(sys.argv[2])',
    'if sys.argv[1]=="word":',
    ' helpers["lecture"](target, helpers["A"])',
    'else:',
    ' helpers["movie"](target)',
    ' print(helpers["video"].engine())',
  ].join('\n');
  const {stdout} = await promisify(execFile)(python, ['-I', '-B', '-X', 'utf8', '-c', program, kind, file],
    {cwd: appRoot, windowsHide: true, timeout: 30000});
  return stdout.trim();
}

test('desktop imports Word alone, then binds a finished clip from a separate folder', async t => {
  const parent = await fs.realpath(__dirname);
  const tmp = await fs.mkdtemp(path.join(parent, 'tmp-study-flow-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(tmp)), parent);
    await fs.rm(tmp, {recursive: true, force: true, maxRetries: 3});
  });
  const word = path.join(tmp, '2026 高二秋季');
  const video = path.join(tmp, '视频');
  await fs.mkdir(word);
  await fs.mkdir(video);
  const file = '运动.docx', clip = '运动-T1.mp4';
  const list = path.join(word, '.gewu-lecture.json');
  const stale = '{"version":1,"lectures":[{"file":"未选讲义.docx"}]}';
  await fs.writeFile(list, stale);
  await fixture('word', path.join(word, file));

  let picked = [word], ffmpeg = '';
  // createStudyLan resolves its processor lazily, after tool detection is stubbed.
  const detect = t.mock.method(require('../public/studyLocalTools'), 'localTools',
    async () => ({loggedIn:false, ffmpeg}));
  const bridge = createStudyLan({appRoot, choose: async kind => {
    assert.equal(kind, 'localFolders');
    return picked;
  }, request: async () => assert.fail('unexpected cloud request')});
  t.after(() => bridge.reset());
  async function processSelection(selection) {
    const plan = await bridge.localPlan({folders:[selection]});
    assert.equal(plan.books.length, 1);
    assert.equal(plan.books[0].lecture, '2026 高二秋季 · 运动');
    const {books} = await bridge.localApply({id:plan.id, titles:plan.books.map(book => book.lecture)});
    assert.equal(books.length, 1);
    assert.equal(books[0].videoCount, selection.videos.length);
    const opened = await bridge.lecture(books[0].id);
    assert.equal(opened.questions.length, 1);
    assert.equal(opened.sourceFileName, file);
    assert.equal(await fs.readFile(list, 'utf8'), stale);
    return opened;
  }

  const first = await bridge.localFolders({kind:'mixed', recursive:false});
  const [doc] = first.folders;
  assert.equal(first.tools.ffmpeg, false);
  const wordOnly = await processSelection({id:doc.id, documents:doc.documents, videos:[]});
  assert.ok(detect.mock.calls.length && detect.mock.calls.every(call => call.arguments[1].skipFFmpeg));
  assert.deepEqual(wordOnly.videos, []);
  assert.deepEqual((await fs.readdir(word)).sort(), ['.gewu-lecture.json', file]);

  const target = path.join(video, clip);
  ffmpeg = await fixture('movie', target);
  // An identically named non-video in the Word folder must never be used.
  await fs.writeFile(path.join(word, clip), 'wrong directory');
  picked = [word, video];
  const {folders} = await bridge.localFolders({kind:'mixed', recursive:false});
  const w = folders.find(f => f.documents.includes(file));
  const v = folders.find(f => !f.documents.length && f.videos.includes(clip));
  const opened = await processSelection({id:w.id, documents:w.documents, videoId:v.id, videos:v.videos});
  assert.equal(opened.videos.length, 1);
  const [bound] = opened.videos;
  assert.deepEqual([bound.file,bound.kind,bound.number], [clip,'exercise',1]);
  const original = await fs.readFile(target);
  assert.equal(bound.sha256, createHash('sha256').update(original).digest('hex'));
  const hashed = await bridge.selectAndHash({batchId:opened.batchId, id:bound.id,
    revision:'a'.repeat(64), questionId:'local-fixture'}, () => {});
  assert.equal(hashed.bytes, original.length);
  assert.deepEqual(await fs.readdir(video), [clip]);
  assert.deepEqual((await fs.readdir(word)).sort(), ['.gewu-lecture.json', clip, file]);
});
