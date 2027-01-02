const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const cache=path.join(os.tmpdir(),'vel-vendors-9eb');
fs.mkdirSync(cache,{recursive:true});
function asset(url,file,hash){
  const target=path.join(cache,file);
  const valid=()=>fs.existsSync(target)&&createHash('sha256').update(fs.readFileSync(target)).digest('hex')===hash;
  if(!valid())execFileSync('curl',['--retry','3','--max-time','120','-fsSL',url,'-o',target]);
  if(!valid())throw Error('Unexpected runtime checksum: '+file);
  return target;
}
module.exports=function({write,copy,apps,legacy}){
  const deps=__dirname+'/node_modules/';
  for(const id of ['vellum-iptv','dos-machine','dragon-32','vellum-amiga']){
    const src=__dirname+'/apps/'+id+'/',dest='apps/'+id+'/';
    const manifest=JSON.parse(fs.readFileSync(src+'manifest.json'));
    const {name,description,version}=manifest;
    apps.push({name,description,version,icon:dest+'icon.svg',manifestUrl:dest+'manifest.json'});
    copy(legacy+'apps/audiobook-player-vellum/coc-app-sdk.js',dest+'coc-app-sdk.js');
    for(const f of fs.readdirSync(src)){
      if(f==='mpegts.min.js'||f==='mpegts.LICENSE')copy(src+f,dest+'vendor/mpegts/'+f);
      else copy(src+f,dest+f.replace(/\.html\.in$/,'.html'));
    }
  }
  const dos='apps/dos-machine/vendor/';
  for(const dep of ['js-dos','emulators'])copy(deps+dep+'/LICENSE',dos+dep+'-LICENSE.txt');
  copy('LICENSE','apps/dragon-32/vendor/xroar/LICENSE');
  copy(__dirname+'/SOURCES.md','apps/SOURCES.md');
  for(const f of ['js-dos.css','js-dos.js','emulators-ui-loader.png'])copy(deps+'js-dos/dist/'+f,dos+'js-dos/'+f);
  for(const f of ['wdosbox.js','wdosbox.wasm'])copy(deps+'emulators/dist/'+f,dos+'js-dos/'+f);
  copy(deps+'jszip/dist/jszip.min.js',dos+'jszip.min.js');
  copy(deps+'jszip/LICENSE.markdown',dos+'JSZip-LICENSE.txt');
  for(const f of ['LICENSE','dist/hls.min.js'])copy(deps+'hls.js/'+f,'apps/vellum-iptv/vendor/hls/'+path.basename(f));
  for(const [f,hash] of Object.entries({
    'xroar.js':'ae07dbe8fa123ed794130e2b77960027e75e969bb7cd56a609a244b935a02e37',
    'xroar.wasm':'4c74ca0047cab249b6629f662771612852fb56e86c1540d00cc3e24ac2d5692d'
  }))copy(asset('https://www.6809.org.uk/xroar/online/'+f,f,hash),'apps/dragon-32/vendor/xroar/'+f);
  const rev='a9eacd837de37b21c171b3991ed6ba268f4e8996';
  const archive=asset('https://codeload.github.com/vAmigaWeb/vAmigaWeb.github.io/tar.gz/'+rev,'amiga.tar.gz',
    '747302b8f467a766fdac069401522226d4f035e06b8ea2bbc07fee1aa3a1c0fe');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vellum-vamiga-'));
  const dest='apps/vellum-amiga/vendor/vamigaweb/';
  execFileSync('tar',['-xf',archive,'-C',dir,'--strip-components=1']);
  // Embed only the runtime, without the upstream PWA, analytics or ROMs.
  const html=fs.readFileSync(dir+'/index.html','utf8')
    .replaceAll('height=auto viewBox=', 'height=1.6em viewBox=')
    .replace(/<script>try\{function supportsExnref[\s\S]*?<\/script>/,'')
    .replace(/<script>!async function\(\)\{let e=await navigator\.serviceWorker[\s\S]*?<\/script>/,'')
    .replace(/<script src=https:\/\/cloud\.umami\.is[^>]*><\/script>/,'')
    .replace('<link href=manifest.json rel=manifest>','')
    .replace('</head>','<link href="../../vellum-embed.css" rel="stylesheet"></head>')
    .replace('<script src=vAmiga.js async>','<script src="../../vamiga-embed-bridge.js"></script><script src=vAmiga.js async>');
  if(/umami\.is|serviceWorker\.register/.test(html)||!html.includes('vamiga-embed-bridge.js'))throw Error('Unexpected Amiga shell');
  write(dest+'vellum-embed.html',html);
  for(const f of ['vAmiga.js','vAmiga.wasm','img','sounds','css/bootstrap.min.css','css/vAmiga.css','js/vAmiga_audioprocessor.js',
    ...Array.from(html.matchAll(/<script src=(js\/[\w.-]+\.js)>/g),m=>m[1])])copy(dir+'/'+f,dest+f);
};
