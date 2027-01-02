window.northwatch=function(){
const canvas=document.createElement('canvas');canvas.width=800;canvas.height=560;
const ctx=canvas.getContext('2d');
ctx.fillStyle='#349785';ctx.fillRect(0,0,800,560);
let seed=812; const rand=()=> (seed=seed*16807%2147483647)/2147483647;
function poly(points,color,stroke,w=1){ctx.beginPath();points.forEach(([x,y])=>ctx.lineTo(x,y));ctx.closePath();ctx.fillStyle=color;ctx.fill();if(stroke){ctx.lineWidth=w;ctx.strokeStyle=stroke;ctx.stroke()}}
function box(x,y,w,h,c){ctx.fillStyle=c;ctx.fillRect(x,y,w,h)}
for(let i=0;i<950;i++)box(rand()*800,rand()*560,rand()*15,1,'#d6fff434');
const shore=Array.from({length:110},(_,i)=>{let a=i*Math.PI/55,r=.94+.06*Math.sin(5*a)+.045*Math.sin(11*a)+rand()*.05;return [365+390*r*Math.cos(a),258+257*r*Math.sin(a)]})
for(const [scale,c] of [[1.09,'#61c5ac'],[1.05,'#a9e2be'],[1,'#80594b'],[.98,'#f6d68d'],[.91,'#94b26b']]){ctx.save();ctx.translate(365,258);ctx.scale(scale,scale);ctx.translate(-365,-258);poly(shore,c);ctx.restore()}
for(let i=0;i<1200;i++){let x=rand()*800,y=rand()*560;if(Math.hypot((x-365)/390,(y-258)/257)<.78)box(x,y,rand()*6,2,'#dce77f80')}
for(let i=0;i<23;i++)box(361,368+i*7,43,6,i%2?'#b77a48':'#d79755');
for(let i=0;i<340;i++){let x=rand()*800,y=rand()*560;if(Math.hypot((x-365)/390,(y-258)/257)>.78||x>212&&x<552&&y<390||x>320&&x<440)continue;
poly([[x-11,y+11],[x,y-18],[x+10,y+11]],'#154e43');poly([[x-9,y+5],[x,y-19],[x+7,y+5]],rand()>.5?'#30845c':'#5f9759');}
function wall(x,y,w,h){box(x+5,y+8,w,h,'#26363488');box(x,y,w,h,'#494451');box(x+3,y+3,w-6,h-6,'#f0d9af');for(let i=0;i<Math.max(w,h)-6;i+=12)box(x+3+(w>h?i:0),y+3+(w>h?0:i),w>h?2:w-6,w>h?h-6:2,'#947461')}
wall(252,126,264,21);wall(252,126,21,225);wall(495,126,21,225);wall(252,330,106,21);wall(408,330,108,21);
function roof(x,y,w,h){box(x+7,y+10,w,h,'#44354777');box(x-3,y-3,w+6,h+6,'#422e36');box(x,y,w,h,'#be4e39');poly([[x,y],[x+w,y],[x+w-h/2,y+h/2],[x+h/2,y+h/2]],'#ff9855');poly([[x,y+h],[x+w,y+h],[x+w-h/2,y+h/2],[x+h/2,y+h/2]],'#8f3541');box(x+h/2,y+h/2,w-h,3,'#f5b151')}
for(let x of [234,478])for(let y of [110,312])roof(x,y,54,54);
roof(308,170,148,78);roof(296,270,60,43);roof(412,270,60,43);
for(let i=0;i<800;i+=40)box(i,0,1,560,'#13263924');for(let i=0;i<560;i+=40)box(0,i,800,1,'#13263924');
box(26,477,256,54,'#153940');ctx.font='bold 25px Georgia';ctx.fillStyle='#ffebc2';ctx.fillText('NORTHWATCH',48,512);
return canvas.toDataURL();
};
