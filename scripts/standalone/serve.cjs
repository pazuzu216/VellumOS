const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve('dist/VellumOS');
const types={js:'text/javascript',mjs:'text/javascript',css:'text/css',html:'text/html',json:'application/json',svg:'image/svg+xml',wasm:'application/wasm',png:'image/png',jpg:'image/jpeg',woff2:'font/woff2'};
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const file=path.resolve('dist','.'+decodeURI(url.pathname)+(url.pathname.endsWith('/')?'index.html':''));
  if(!file.startsWith(root+path.sep)||!fs.statSync(file,{throwIfNoEntry:false})?.isFile()){
    res.writeHead(404);return res.end();
  }
  res.setHeader('Content-Type',types[path.extname(file).slice(1)]||'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
module.exports=server;
if(require.main===module) server.listen(4175,'127.0.0.1',()=>console.log('http://127.0.0.1:4175/VellumOS/'));
