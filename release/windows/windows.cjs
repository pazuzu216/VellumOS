'use strict';
const { execFileSync } = require('node:child_process');

function check() {
  let npm = 'not found or failed';
  try {
    npm = execFileSync(process.env.ComSpec, ['/d','/c','npm.cmd --version'],
      { encoding: 'utf8', timeout: 15000 }).trim();
  } catch {}
  console.log('Node.js found: %s %s; required: 22 x64', process.version, process.arch);
  console.log('npm found: %s; required: 10.8.1', npm);
  if (!process.version.startsWith('v22.') || process.arch !== 'x64' || npm !== '10.8.1') {
    console.error('See READ-ME.txt for local tools. No global change is needed.');
    process.exitCode = 1;
  }
}

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.join(__dirname,'VellumOS');
const state = path.join(__dirname,'.install-progress.json');
const zip = path.join(__dirname,'VellumOS-Source.zip');
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function space(dir, gib) {
  const disk = fs.statfsSync(dir);
  if (disk.bavail * disk.bsize < gib * 1024 ** 3) throw Error('Need at least '+gib+' GiB free before this step');
}
function run(exe,...args) {
  execFileSync(exe,args,{cwd:root,stdio:'inherit',windowsHide:true});
}
function guard() {
  if (!fs.existsSync(root)) return;
  for (const dir of [root,path.join(root,'packages'),path.join(root,'packages/server')]) {
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw Error('Linked installation not supported');
  }
  for (const name of ['config.json','data','users','.tsim-private']) {
    if (fs.existsSync(path.join(root,'packages/server',name))) throw Error('Existing configuration or data. Use Start.cmd or Configure.cmd; do not reinstall.');
  }
}
function checkpoint(progress) {
  const tmp = state+'.'+crypto.randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(progress),{flag:'wx'});
  fs.renameSync(tmp,state);
}
function confirm(prompt) {
  const result = require('node:child_process').spawnSync('choice.exe',['/C','YN','/M',prompt],{stdio:'inherit'});
  return result.status === 1;
}
async function install() {
  const source = hash(zip);
  if (source !== process.env.SOURCE_HASH) throw Error('Incorrect SOURCE ZIP checksum');
  guard();
  let progress = {source,step:0};
  if (fs.existsSync(state)) {
    progress = JSON.parse(fs.readFileSync(state));
    if (progress.source !== source || !Number.isInteger(progress.step) || progress.step < 0 || progress.step > 5)
      throw Error('Different source or invalid progress. Use a new folder.');
    if (progress.step && hash(path.join(root,'vellumos-release.json')) !== progress.manifest)
      throw Error('Changed manifest. Use a new folder.');
    if (!confirm('Resume at step '+(progress.step+1)+'?')) throw Error('Cancelled');
  } else if (fs.existsSync(root)) throw Error('Unknown installation. Use a new folder.');
  const npm = cmd => run(process.env.ComSpec,'/d','/c','npm.cmd '+cmd);
  const steps = [
    ['Extract verified source',()=>{
      space(__dirname,3);
      if (fs.existsSync(root)) throw Error('Use a new folder');
      const tmp = fs.mkdtempSync(path.join(__dirname,'.unpack-'));
      execFileSync('tar.exe',['-xf',zip,'-C',tmp],{stdio:'inherit'});
      progress.manifest = hash(path.join(tmp,'vellumos-release.json'));
      fs.renameSync(tmp,root);
    }],
    ['Check source',()=>{
      run(process.execPath,'scripts/vellumos-release.cjs','verify','--root=.');
      run(process.execPath,'scripts/check-public-readiness.cjs');
    }],
    ['Check build tools',()=>run(process.execPath,'scripts/vellumos-install-check.cjs')],
    ['Install dependencies (native builds may take several minutes)',()=>{space(root,2); npm('ci');}],
    ['Build and verify',()=>{space(root,1); npm('run build'); npm('run vellumos:check');}],
    ['Configure',()=>{
      run(process.execPath,'scripts/setup-tsim.cjs');
      fs.accessSync(path.join(root,'packages/server/config.json'));
    }]
  ];
  while (progress.step < steps.length) {
    guard();
    const [name,work] = steps[progress.step];
    console.log('Step '+(progress.step+1)+'/'+steps.length+': '+name);
    try { work(); }
    catch (error) {
      console.error(error.message);
      if (!confirm('Retry this step?')) throw Error('Stopped at '+name);
      continue;
    }
    progress.step++;
    if (progress.step < steps.length) checkpoint(progress);
  }
  fs.unlinkSync(state);
  console.log('Installation complete. Run Start.cmd.');
}
if (require.main === module) {
  if (process.argv[2] === 'install') install().catch(e=>{console.error(e.message);process.exitCode=1;});
  else check();
}
