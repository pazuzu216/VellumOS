'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const { verifyCandidate, sha256 } = require('./vellumos-release-lib.cjs');

async function pack() {
  const root = path.resolve(process.argv[2]);
  const out = path.resolve(process.argv[3]);
  verifyCandidate(root);
  const manifest = JSON.parse(fs.readFileSync(path.join(root,'vellumos-release.json')));
  if (manifest.distribution !== 'public-preview') throw Error('Not a preview');
  const zip = 'VellumOS-Source.zip', kit = 'VellumOS-Windows-Preview.zip', pdf = 'VellumOS-Installation-Guide.pdf';
  fs.mkdirSync(out);
  const stage = path.join(out,'windows');
  fs.mkdirSync(stage);
  const archive = (name,cwd,files) => execFileSync('tar.exe',['-a','-cf',path.join(out,name),...files],{cwd,windowsHide:true});
  const list = path.join(stage,'source-list.txt');
  fs.writeFileSync(list,[...Object.keys(manifest.files),'vellumos-release.json'].join('\n')+'\n');
  archive(zip,root,['-T',list]);
  fs.unlinkSync(list);
  const hash = f => sha256(fs.readFileSync(path.join(out,f)));
  fs.copyFileSync(path.join(out,zip),path.join(stage,zip));
  const files = ['Install.cmd','Tools.cmd','Start.cmd','Configure.cmd','Upgrade.cmd','windows.cjs','READ-ME.txt'];
  for (const f of files) {
    const s = fs.readFileSync(path.join(root,'release/windows',f),'utf8').replace('__HASH__', hash(zip));
    fs.writeFileSync(path.join(stage,f),s.replace(/\r?\n/g,'\r\n'));
  }
  const browser = await require('playwright').chromium.launch();
  try {
    const page = await browser.newPage();
    const guide = fs.readFileSync(path.join(stage,'READ-ME.txt'),'utf8');
    await page.setContent('<style>body{font:14px/1.45 Arial;color:#183343}h1{color:#176955}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>'+
      guide.split(/\r?\n\r?\n/).map(s=>{
        const tag = s.startsWith('##')?'h2':s.startsWith('#')?'h1':s.startsWith('    ')?'pre':'p';
        return '<'+tag+'>'+s.replace(/^#+ /,'').replaceAll('&','&amp;').replaceAll('<','&lt;')+'</'+tag+'>';
      }).join(''));
    await page.pdf({path:path.join(out,pdf),format:'A4',margin:{left:'16mm',right:'16mm',top:'16mm',bottom:'16mm'}});
  } finally { await browser.close(); }
  fs.copyFileSync(path.join(out,pdf),path.join(stage,pdf));
  archive(kit,stage,[...files,zip,pdf]);
  const check = path.join(out,'check');
  fs.mkdirSync(check);
  const unpack = (file,dest) => execFileSync('tar.exe',['-xf',file,'-C',dest],{windowsHide:true});
  unpack(path.join(out,kit),check);
  const expected = [...files,zip,pdf].sort();
  require('node:assert/strict').deepEqual(fs.readdirSync(check).sort(),expected);
  for (const f of expected) {
    if (hash('check/'+f) !== hash('windows/'+f)) throw Error('Archive mismatch: '+f);
  }
  const extracted = path.join(check,'VellumOS');
  fs.mkdirSync(extracted);
  unpack(path.join(check,zip),extracted);
  verifyCandidate(extracted);
  execFileSync(process.execPath,['scripts/check-public-readiness.cjs'],{cwd:extracted,stdio:'inherit'});
  execFileSync(process.execPath,['--check',path.join(check,'windows.cjs')]);
  fs.writeFileSync(path.join(out,'SHA256SUMS.txt'),[zip,kit,pdf].map(f=>hash(f)+'  '+f+'\n').join(''));
}
pack().catch(e=>{console.error(e.message);process.exitCode=1;});
