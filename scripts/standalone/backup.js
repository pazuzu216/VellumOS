// Portable data only: never export credentials, executable settings or server profiles.
window.localDocuments = (() => {
  const home=()=> 'home/'+window.userManager.getCurrentUser()+'/';
  const allowed=path=>/^(Documents|Pictures|Desktop|Downloads|Music|Videos)\/[^\\:]+$/.test(path)
    && path.split('/').every(p=>p && !p.startsWith('.') && !p.includes('..'));
  const encode=blob=>new Promise((resolve,reject)=>{
    const r=new FileReader();
    r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(r.error);
    r.readAsDataURL(blob);
  });
  async function backup(){
    const files=[];
    const prefix=home();
    for(const item of await virtualFS.getAllMetadataForPrefix(prefix)){
      const path=item.path.slice(prefix.length);
      if(item.isDir || !allowed(path))continue;
      const {blob}=await virtualFS.readBlob(item.path);
      files.push({path,data:await encode(blob),type:blob.type});
    }
    document.querySelectorAll('[id^="notepadTextarea_"]').forEach((el,i)=>
      files.push({path:'Documents/Note-'+(i+1)+'.txt',data:btoa(unescape(encodeURIComponent(el.value))),type:'text/plain'}));
    document.querySelectorAll('canvas[id^="paintCanvas_"]').forEach((el,i)=>
      files.push({path:'Pictures/Paint-'+(i+1)+'.png',data:el.toDataURL().split(',')[1],type:'image/png'}));
    return {format:'vellum-documents-v1',files,map:JSON.parse(appStorage.getItem('northwatch-v1')||'null')};
  }
  async function restore(data){
    if(data.format!=='vellum-documents-v1'||!Array.isArray(data.files)||data.files.some(f=>typeof f.path!=='string'||!allowed(f.path)||typeof f.data!=='string'))throw Error('Invalid backup');
    const root=home()+'Documents/Restored-'+Date.now();
    const dirs=new Set();
    for(const f of data.files){
      let folder=root;
      const parts=f.path.split('/'),name=parts.pop();
      for(const dir of [root,...parts]){
        if(dir!==root)folder+='/'+dir;
        if(!dirs.has(folder)){await virtualFS.mkdir(folder,'standalone');dirs.add(folder)}
      }
      const bytes=Uint8Array.from(atob(f.data),c=>c.charCodeAt(0));
      const type=String(f.type||'application/octet-stream');
      await virtualFS.write(folder+'/'+name,type==='text/plain'?new TextDecoder().decode(bytes):bytes,'standalone',type);
    }
    if(data.map){
      const {view,positions}=data.map;
      if(positions?.length!==6 || ![view,...positions].every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)) ||
        !Number.isFinite(view.zoom)||view.zoom<=0)throw Error('Invalid view');
      appStorage.setItem('northwatch-v1',JSON.stringify({view:{x:view.x,y:view.y,zoom:view.zoom},positions:positions.map(({x,y})=>({x,y}))}));
    }
    return root;
  }
  return {backup,restore};
})();
