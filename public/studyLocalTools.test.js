'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path').win32;
const { localTools } = require('./studyLocalTools');

const app = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0_x64__test';
const gui = path.join(app, 'app/resources/codex.exe');
const npm = 'C:\\User\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
const legacy = 'C:\\Custom npm\\node_modules\\@openai\\codex\\vendor\\aarch64-pc-windows-msvc\\codex\\codex.exe';
const shipped = 'C:\\App\\runtime\\ffmpeg\\ffmpeg.exe';
const tool = 'D:\\\u89c6\u9891\u62c6\u5206\u5de5\u5177\\.build\\ffmpeg.exe';
const help = [
  '  -i, --image <FILE>...', '  -s, --sandbox <SANDBOX_MODE>', '      --ephemeral',
  '      --ignore-user-config', '      --output-schema <FILE>', '  -o, --output-last-message <FILE>',
  '      --skip-git-repo-check',
];
const missing = { codex: '', ffmpeg: '', codexVersion: '', loggedIn: false };

async function detect(programs, settings = {}) {
  const calls = [];
  const deps = {
    platform: 'win32', skipFFmpeg: settings.skipFFmpeg, cwd: 'D:\\Lessons',
    env: { SystemRoot: 'C:\\Windows', APPDATA: 'C:\\User\\Roaming', LOCALAPPDATA: 'C:\\User\\Local',
      Path: 'D:\\Lessons;.;relative;;\\\\server\\share;C:\\Custom npm;C:\\Tools', ...settings.env },
    fs: {
      async realpath(file) {
        if (!Object.hasOwn(programs, file)) throw Error('ENOENT');
        return programs[file].symlink || file;
      },
      async stat(file) { return { isFile: () => !programs[file].directory }; },
      async readdir(dir) {
        return (settings.directories?.[dir] || []).map(name => ({ name, isDirectory: () => true }));
      },
    },
    async execFile(file, args, options) {
      calls.push({ file, args, options });
      if (file.endsWith('powershell.exe')) {
        if (settings.noShell) throw Error('policy');
        return { stdout: settings.app === false ? '' : app + '\r\n' };
      }
      const data = programs[file];
      if (!data || data.broken) throw Error('bad executable');
      if (args[0] === '-version') return { stdout: data.invalid ? 'not ffmpeg' : 'ffmpeg version 7.0' };
      if (args[0] === '--version') return { stdout: data.invalid ? 'unsupported' : 'codex-cli 0.180.0-alpha.5.1' };
      if (args[0] === 'exec') return { stdout: (data.help || help).join('\r\n') };
      if (data.timeout) throw Error('ETIMEDOUT');
      return { stderr: data.signedOut ? 'Not logged in' : 'Logged in using ChatGPT' };
    },
  };
  const result = await localTools('C:\\App', deps);
  for (const { file, args, options } of calls) {
    if (settings.skipFFmpeg) assert.notEqual(args[0], '-version');
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.equal(options.cwd, 'C:\\Windows\\System32');
    assert.ok(options.timeout > 0 && options.timeout <= 4500);
    assert.match(file, /^[a-z]:\\.+\.exe$/i);
    assert.doesNotMatch(file, /\\Lessons\\|\\evil\\/i);
    if (file.endsWith('powershell.exe')) {
      assert.equal(file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
      assert.match(args.at(-1), /Get-AppxPackage -Name OpenAI\.Codex/);
      assert.doesNotMatch(args.at(-1), /Lessons|Custom npm/);
    } else assert.ok(['--version', 'exec --help', 'login status', '-version'].includes(args.join(' ')));
  }
  return result;
}

test('missing CLI, GUI only, invalid binaries, unsupported platform and untrusted paths', async () => {
  assert.deepEqual(await localTools(undefined, { platform: 'linux' }), missing);
  assert.deepEqual(await detect({}, { app: false }), missing);
  assert.deepEqual(await detect({}), missing);
  assert.deepEqual(await detect({ [gui]: { broken: true }, [npm]: { invalid: true }, [shipped]: { invalid: true } }), missing);
  assert.deepEqual(await detect({
    'C:\\Tools\\codex.exe': {}, 'C:\\Tools\\codex.cmd': {}, 'C:\\Tools\\codex.ps1': {},
    'D:\\Lessons\\ffmpeg.exe': {}, 'C:\\Tools\\ffmpeg.exe': { symlink: 'D:\\Lessons\\ffmpeg.exe' },
    '\\\\server\\share\\ffmpeg.exe': {}, 'C:\\evil\\ffmpeg.cmd': {},
  }, { env: { GEWU_FFMPEG: 'C:\\evil\\ffmpeg.cmd' } }), missing);
});

test('each required option must be declared, even if mentioned in the help text', async () => {
  for (let i = 0; i < help.length; i++) {
    const subset = help.filter((_, index) => index !== i).concat('See also ' + help[i]);
    const result = await detect({ [gui]: { help: subset } });
    assert.deepEqual(result, { ...missing, codexVersion: '0.180.0-alpha.5.1' });
  }
});

test('Appx, bundled ffmpeg, native npm fallback, sign-in and timeout states', async () => {
  assert.deepEqual(await detect({ [gui]: {}, [npm]: {}, [shipped]: {} }),
    { codex: gui, codexVersion: '0.180.0-alpha.5.1', loggedIn: true, ffmpeg: shipped });
  for (const state of [{ signedOut: true }, { timeout: true }]) {
    assert.deepEqual(await detect({ [gui]: state }), { ...missing, codex: gui, codexVersion: '0.180.0-alpha.5.1' });
  }
  assert.equal((await detect({ [gui]: { signedOut: true }, [npm]: {} })).codex, npm);
  assert.equal((await detect({ [legacy]: {} }, { noShell: true })).codex, legacy);
});

test('Word-only processing detects Codex without launching FFmpeg', async () => {
  assert.deepEqual(await detect({ [gui]: {}, [shipped]: {} }, { skipFFmpeg: true }),
    { ...missing, codex: gui, codexVersion: '0.180.0-alpha.5.1', loggedIn: true });
});

test('ffmpeg explicit path, PATH, WinGet extraction and local splitter', async () => {
  const explicit = 'C:\\Custom FFmpeg\\ffmpeg.exe';
  const viaPath = 'C:\\Tools\\ffmpeg.exe';
  const packages = 'C:\\User\\Local\\Microsoft\\WinGet\\Packages';
  const folder = 'Gyan.FFmpeg_Microsoft.Winget.Source_123';
  const pkg = path.join(packages, folder);
  const winget = path.join(pkg, 'ffmpeg-8.0-full_build', 'bin', 'ffmpeg.exe');
  const directories = { [packages]: [folder], [pkg]: ['ffmpeg-8.0-full_build'] };
  const programs = { [tool]: {}, [explicit]: {}, [viaPath]: {}, [winget]: {} };
  assert.equal((await detect(programs, { env: { GEWU_FFMPEG: explicit } })).ffmpeg, explicit);
  assert.equal((await detect(programs)).ffmpeg, viaPath);
  assert.equal((await detect({ [winget]: {}, [tool]: {} }, { directories })).ffmpeg, winget);
  assert.equal((await detect({ [tool]: {} })).ffmpeg, tool);
});
