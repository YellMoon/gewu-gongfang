'use strict';

// Main process only. Never accept a search directory or an executable from
// the renderer, a lecture manifest or the contents of a recording folder.
const fs = require('node:fs/promises');
const path = require('node:path').win32;
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

const appxCommand = '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
  '(Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue).InstallLocation';
const requiredFlags = ['--ignore-user-config', '--sandbox', '--ephemeral', '--output-schema',
  '--output-last-message', '--skip-git-repo-check', '-i'];
const empty = () => ({ codex: '', ffmpeg: '', codexVersion: '', loggedIn: false });

function drivePath(value) {
  // In particular, ignore empty PATH entries, drive-relative paths, shell
  // aliases and UNC paths, even if an SMB lecture share is currently open.
  if (typeof value !== 'string') return '';
  const name = value.trim().replace(/^"([^"]+)"$/, '$1');
  if (!/^[A-Za-z]:[\\/]/.test(name) || /[<>:"|?*\x00-\x1f]/.test(name.slice(2))) return '';
  return path.normalize(name);
}

function children(parent, ...parts) {
  return parent ? path.join(parent, ...parts) : '';
}

function unique(paths) {
  const seen = new Set();
  return paths.filter(file => {
    if (!file || seen.has(file.toLowerCase())) return false;
    seen.add(file.toLowerCase());
    return true;
  });
}

function supportsAnalysis(help) {
  // Check option declarations, not incidental mentions in descriptions.
  const flags = new Set();
  for (const line of help.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:(-[a-z]),\s*)?(--[a-z-]+)(?=\s|$)/i);
    if (match) { flags.add(match[1]); flags.add(match[2]); }
  }
  return requiredFlags.every(flag => flags.has(flag));
}

async function localTools(appRoot = path.dirname(__dirname), deps = {}) {
  if ((deps.platform || process.platform) !== 'win32') return empty();
  const env = deps.env || process.env;
  const disk = deps.fs || fs;
  const run = deps.execFile || execFile;
  const system = children(drivePath(env.SystemRoot), 'System32');
  if (!system) return empty();
  const cwd = drivePath(deps.cwd || process.cwd()).toLowerCase();
  const dirs = unique((env.Path || env.PATH || '').split(';').map(drivePath))
    .filter(dir => dir.toLowerCase() !== cwd).slice(0, 128);
  const local = drivePath(env.LOCALAPPDATA);
  const deadline = Date.now() + 15000;
  const result = empty();

  async function probe(file, args) {
    const remaining = deadline - Date.now();
    if (!file || remaining <= 0) return '';
    try {
      // No cmd.exe, PowerShell scripts or npm wrappers. Appx discovery is
      // a fixed Windows cmdlet invocation with no substituted arguments.
      const { stdout, stderr } = await run(file, args, {
        cwd: system, shell: false, windowsHide: true, encoding: 'utf8',
        timeout: Math.min(remaining, 4500), maxBuffer: 128 * 1024,
      });
      return (stdout || '') + '\n' + (stderr || '');
    } catch { return ''; } // No command output or login diagnostics in logs.
  }

  async function executable(file) {
    if (!file || !/\.exe$/i.test(file) || Date.now() >= deadline) return '';
    try {
      const resolved = drivePath(await disk.realpath(file));
      if (!/\.exe$/i.test(resolved) || path.dirname(resolved).toLowerCase() === cwd) return '';
      return (await disk.stat(resolved)).isFile() ? resolved : '';
    } catch { return ''; }
  }

  async function discoverCodex() {
    const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const installed = await probe(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive',
      '-WindowStyle', 'Hidden', '-Command', appxCommand]);
    const candidates = installed.split(/\r?\n/).map(drivePath).filter(Boolean)
      .map(root => path.join(root, 'app', 'resources', 'codex.exe'));
    // Some enterprise installations restrict PowerShell but expose the
    // packaged directory on PATH. Never execute an arbitrary codex.exe there.
    for (const dir of dirs) {
      if (/\\WindowsApps\\OpenAI\.Codex_[^\\]+\\app\\resources\\?$/i.test(dir))
        candidates.push(path.join(dir, 'codex.exe'));
    }
    const prefixes = unique([children(drivePath(env.APPDATA), 'npm'), drivePath(env.npm_config_prefix || env.NPM_CONFIG_PREFIX),
      drivePath(path.dirname(process.execPath)), ...dirs]);
    for (const prefix of prefixes) {
      if (prefix.toLowerCase() === cwd) continue;
      const scope = path.basename(prefix) === '.bin' ? path.join(path.dirname(prefix), '@openai')
        : path.join(prefix, 'node_modules', '@openai');
      const pkg = path.join(scope, 'codex');
      for (const [arch, triple] of [['x64', 'x86_64'], ['arm64', 'aarch64']]) {
        const native = 'codex-win32-' + arch;
        for (const base of [path.join(pkg, 'node_modules', '@openai', native), path.join(scope, native), pkg])
          for (const sub of ['bin', 'codex'])
            candidates.push(path.join(base, 'vendor', triple + '-pc-windows-msvc', sub, 'codex.exe'));
      }
    }
    const seen = new Set();
    for (const file of unique(candidates)) {
      if (Date.now() >= deadline) break;
      const bin = await executable(file);
      if (!bin || seen.has(bin.toLowerCase())) continue;
      seen.add(bin.toLowerCase());
      const version = (await probe(bin, ['--version'])).match(/^codex-cli\s+(\d+\.\d+\.\d+[-+.\w]*)\s*$/im)?.[1];
      if (!version) continue;
      if (!result.codexVersion) result.codexVersion = version; // Disambiguate an upgrade from a missing install.
      if (!supportsAnalysis(await probe(bin, ['exec', '--help']))) continue;
      const loggedIn = /^Logged in(?:\s|$)/im.test(await probe(bin, ['login', 'status']));
      if (!result.codex || loggedIn) Object.assign(result, { codex: bin, codexVersion: version, loggedIn });
      if (loggedIn) return;
    }
  }

  async function discoverFFmpeg() {
    const seen = new Set();
    async function check(file) {
      const bin = await executable(file);
      if (!bin || seen.has(bin.toLowerCase())) return false;
      seen.add(bin.toLowerCase());
      if (!/^ffmpeg version\s+\S+/im.test(await probe(bin, ['-version']))) return false;
      result.ffmpeg = bin;
      return true;
    }
    const winget = children(local, 'Microsoft', 'WinGet');
    const candidates = [drivePath(env.GEWU_FFMPEG), children(drivePath(appRoot), 'runtime', 'ffmpeg', 'ffmpeg.exe'),
      ...dirs.map(dir => path.join(dir, 'ffmpeg.exe')), children(winget, 'Links', 'ffmpeg.exe')];
    for (const file of unique(candidates)) if (await check(file)) return;
    async function subdirectories(parent, pattern) {
      if (!parent || Date.now() >= deadline) return [];
      try {
        return (await disk.readdir(parent, { withFileTypes: true }))
          .filter(d => d.isDirectory() && pattern.test(d.name)).slice(0, 16)
          .map(d => path.join(parent, d.name));
      } catch { return []; }
    }
    const packages = children(winget, 'Packages');
    for (const dir of await subdirectories(packages, /^[\w-]+\.FFmpeg[._-]/i)) {
      for (const base of [dir, ...await subdirectories(dir, /^ffmpeg(?:[-_.]|$)/i)]) {
        if (await check(path.join(base, 'bin', 'ffmpeg.exe')) || await check(path.join(base, 'ffmpeg.exe'))) return;
      }
    }
    await check('D:\\\u89c6\u9891\u62c6\u5206\u5de5\u5177\\.build\\ffmpeg.exe');
  }

  // A disconnected mapped drive can stall realpath itself, before the child
  // process timeout would apply. Return a snapshot even in that case.
  let timer;
  try {
    await Promise.race([Promise.all([discoverCodex(), deps.skipFFmpeg ? undefined : discoverFFmpeg()]),
      new Promise(resolve => { timer = setTimeout(resolve, Math.max(1, deadline - Date.now())); })]);
    return { ...result };
  } finally { clearTimeout(timer); }
}

module.exports = { localTools };
