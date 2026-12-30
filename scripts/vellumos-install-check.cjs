'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function assess(info) {
  const checks = [
    ['Windows x64', info.platform === 'win32' && info.arch === 'x64'],
    ['Node.js 22', /^v?22\./.test(info.node || '')],
    ['npm 10.8.1', info.npm === '10.8.1'],
    ['Python 3.8 or newer (3.12 recommended)', /^3\./.test(info.python || '') && Number(info.python.split('.')[1]) >= 8],
    ['Visual Studio 2022 C++ x64 tools and MSBuild', !!info.compiler && !!info.msbuild],
    ['Windows 10/11 SDK headers and x64 libraries', !!info.sdk]
  ].map(([name, ok]) => ({ name, ok }));
  return { ok: checks.every(check => check.ok), checks };
}

function collect() {
  const info = { platform: process.platform, arch: process.arch, node: process.version };
  if (process.platform !== 'win32') return info;
  const run = (file, args) => {
    try { return execFileSync(file, args, { encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
    catch { return ''; }
  };
  // Ask the same npm selected by this terminal, without changing global tools.
  info.npm = run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm --version']);
  const forcedPython = process.env.NODE_GYP_FORCE_PYTHON || process.env.npm_config_python || process.env.PYTHON;
  const python = forcedPython ? run(forcedPython, ['--version']) :
    (run('py.exe', ['-3', '--version']) || run('python.exe', ['--version']));
  info.python = python.match(/^Python (\d+\.\d+\.\d+)/)?.[1];
  const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio/Installer/vswhere.exe');
  let installations = [];
  try { installations = JSON.parse(run(vswhere, ['-products', '*', '-version', '[17.0,18.0)', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-format', 'json'])); }
  catch { /* Missing installer/tools are reported as failed checks below. */ }
  for (const installation of installations) {
    const root = installation.installationPath;
    if (!root || installation.isComplete === false) continue;
    const versionFile = path.join(root, 'VC/Auxiliary/Build/Microsoft.VCToolsVersion.default.txt');
    if (!fs.existsSync(versionFile)) continue;
    const version = fs.readFileSync(versionFile, 'utf8').trim();
    const compiler = path.join(root, 'VC/Tools/MSVC', version, 'bin/Hostx64/x64/cl.exe');
    const msbuild = path.join(root, 'MSBuild/Current/Bin/MSBuild.exe');
    if (fs.existsSync(compiler) && fs.existsSync(msbuild)) { info.compiler = true; info.msbuild = true; break; }
  }
  const roots = new Set([path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits/10')]);
  for (const view of ['64', '32']) {
    const value = run('reg.exe', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots', '/v', 'KitsRoot10', '/reg:' + view]);
    const root = value.match(/KitsRoot10\s+REG_SZ\s+(.+)/)?.[1]?.trim();
    if (root) roots.add(root);
  }
  for (const root of roots) {
    const includes = path.join(root, 'Include');
    if (!fs.existsSync(includes)) continue;
    for (const version of fs.readdirSync(includes).filter(value => /^10\.0\.\d+\.0$/.test(value))) {
      const required = ['Include/' + version + '/um/Windows.h', 'Include/' + version + '/shared/sdkddkver.h',
        'Include/' + version + '/ucrt/stdio.h', 'Lib/' + version + '/um/x64/kernel32.lib', 'Lib/' + version + '/ucrt/x64/ucrt.lib'];
      if (required.every(file => fs.existsSync(path.join(root, file)))) info.sdk = version;
    }
  }
  return info;
}

module.exports = { assess, collect };
if (require.main === module) {
  const info = collect();
  const result = assess(info);
  for (const check of result.checks) console.log((check.ok ? 'OK   ' : 'FAIL ') + check.name);
  console.log('Selected Node: ' + process.execPath + '; npm: ' + (info.npm || 'not found'));
  console.log('This checks prerequisites only; npm ci and npm run build must still succeed.');
  if (!result.ok) console.error('See docs/vellumos-install-windows.md. No tools, configuration or services were changed.');
  process.exitCode = result.ok ? 0 : 1;
}
