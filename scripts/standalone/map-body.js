// Runs inside Maps' boot function, before any session or relay setup.
{
  const canvas=els.boardCanvas, shell=els.boardShell, ctx=canvas.getContext('2d');
  const bar=document.createElement('nav');
  document.body.replaceChildren(bar,shell);
  shell.replaceChildren(canvas);
  document.body.style.cssText='display:flex;flex-direction:column;height:100dvh;background:#102c37';
  shell.style.cssText='flex:1;position:relative;width:100%;min-height:0';
  canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;touch-action:none';
  bar.style.cssText='display:flex;gap:5px;padding:6px;flex-wrap:wrap;align-items:center;color:white';
  const key='northwatch-v1';
  const storage=window.parent.appStorage;
  const saved=JSON.parse(storage.getItem(key)||'null');
  const map=new Image();
  map.src=window.northwatch();await map.decode();
  state.project=makeDefaultProject('Northwatch');
  const scene=getActiveScene();
  const colors=['#fcbe29','#ea6675','#4ed0b5','#ac91ff','#93cbff','#faa568'];
  const selected=new Set(),touches=new Map();
  let drag,line,pinch,mode='Move';
  const view=state.sceneViews[scene.id]={x:400,y:280,zoom:1};
  function initialize(){
    scene.objects=['Mira','Finn','Aya','Jax','Eli','Rin'].map((label,i)=>
      normalizeObject({type:'token',id:label,label,w:48,h:48,x:300+(i%3)*80,y:380+Math.floor(i/3)*64},i));
    selected.clear();line=null;
    fit();
  }
  function persist(){
    storage.setItem(key,JSON.stringify({view,positions:scene.objects.map(({x,y})=>({x,y}))}));
  }
  function fit(){
    resizeCanvasIfNeeded();
    Object.assign(view,{x:400,y:280,zoom:Math.min(state.canvasMetrics.width/800,state.canvasMetrics.height/560)});
  }
  function btn(label,action){
    const b=document.createElement('button');b.textContent=label;b.onclick=action;
    b.style.cssText='min-height:40px;min-width:40px;padding:6px 9px;border-radius:4px;color:white;background:#264756;font:14px system-ui';
    bar.append(b);return b;
  }
  const modes=['Move','Multi','Measure'].map(name=>btn(name,()=>{mode=name;line=null;draw()}));
  btn('+',()=>zoom(1.25));btn('-',()=>zoom(.8));
  btn('Fit',()=>{fit();draw();persist()});
  btn('Reset Map',()=>{if(confirm('Reset Northwatch positions and view?')){initialize();draw();persist()}});
  btn('Close',()=>window.frameElement.remove());
  const status=document.createElement('output');bar.append(status);
  function draw(){
    resizeCanvasIfNeeded();
    const {width,height,dpr}=state.canvasMetrics;
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#153940';ctx.fillRect(0,0,width,height);
    ctx.save();applyWorldTransform(ctx);ctx.drawImage(map,0,0);
    scene.objects.forEach((o,i)=>{
      ctx.fillStyle='#142430';ctx.beginPath();ctx.arc(o.x,o.y,24,0,Math.PI*2);ctx.fill();
      drawTokenObject(ctx,{...o,label:view.zoom<.85?o.label[0]:o.label});
      ctx.strokeStyle=colors[i];ctx.lineWidth=4;ctx.beginPath();ctx.arc(o.x,o.y,23,0,Math.PI*2);ctx.stroke();
      if(selected.has(o)){ctx.strokeStyle='white';ctx.lineWidth=3/view.zoom;ctx.beginPath();ctx.arc(o.x,o.y,29,0,Math.PI*2);ctx.stroke()}
    });
    if(line){
      ctx.strokeStyle='#fff';ctx.lineWidth=3/view.zoom;
      ctx.beginPath();ctx.moveTo(line.a.x,line.a.y);ctx.lineTo(line.b.x,line.b.y);ctx.stroke();
    }
    ctx.restore();
    modes.forEach(b=>b.style.background=b.textContent===mode?'#087861':'#264756');
    status.textContent=line?(distanceBetweenWorldPoints(line.a,line.b)/40).toFixed(1)+' squares':selected.size+' selected';
  }
  function zoom(scale){
    view.zoom=Math.max(.25,Math.min(6,view.zoom*scale));draw();persist();
  }
  initialize();
  if(saved){
    Object.assign(view,saved.view);
    scene.objects.forEach((o,i)=>Object.assign(o,saved.positions[i]));
  }
  function gap(){return distanceBetweenWorldPoints(...touches.values())}
  let pointerSeen=false;
  function down(e){
    if(e.pointerId!==undefined && !canvas.hasPointerCapture(e.pointerId) && e.buttons) {
      try {canvas.setPointerCapture(e.pointerId)} catch {}
    }
    touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(touches.size>1){drag=null;pinch=gap();return}
    const p=screenToWorld(e.clientX,e.clientY);
    const hit=scene.objects.find(o=>objectContainsPoint(o,p.x,p.y));
    if(mode==='Measure')line={a:p,b:p};
    else if(hit){
      if(e.ctrlKey||mode==='Multi'){
        if(selected.has(hit)){selected.delete(hit);draw();return}
      }else if(!selected.has(hit))selected.clear();
      selected.add(hit);
    }else if(mode!=='Multi')selected.clear();
    drag={x:e.clientX,y:e.clientY,hit};draw();
  };
  function move(e){
    if(!touches.has(e.pointerId))return;
    touches.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(touches.size===2){const g=gap();if(pinch)zoom(g/pinch);pinch=g;return}
    if(!drag)return;
    const dx=(e.clientX-drag.x)/view.zoom,dy=(e.clientY-drag.y)/view.zoom;
    if(mode==='Measure')line.b=screenToWorld(e.clientX,e.clientY);
    else if(drag.hit) for(const t of selected){t.x=clamp(t.x+dx,24,776);t.y=clamp(t.y+dy,24,536)}
    else{view.x-=dx;view.y-=dy}
    drag.x=e.clientX;drag.y=e.clientY;draw();
  };
  function up(e){touches.delete(e.pointerId);drag=null;persist()}
  canvas.onpointerdown=e=>{pointerSeen=true;down(e)};
  canvas.onpointermove=move;
  canvas.onpointerup=canvas.onpointercancel=up;
  canvas.onmousedown=e=>{if(!pointerSeen)down(e)};
  window.addEventListener('mousemove',e=>{if(!pointerSeen)move(e)});
  window.addEventListener('mouseup',e=>{if(!pointerSeen&&touches.size)up(e)});
  canvas.onwheel=e=>{e.preventDefault();zoom(e.deltaY<0?1.1:1/1.1)};
  new ResizeObserver(draw).observe(shell);
  draw();
}
