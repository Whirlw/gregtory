import * as T from 'three'
import {Application,Sprite,Texture} from 'pixi.js'
import {world,tile} from './world.js'
const $=s=>document.querySelector(s), map=$('#map'), hud=$('#hud'),ctx=hud.getContext('2d')
const gpu=new T.WebGLRenderer({alpha:true,antialias:false,preserveDrawingBuffer:true})
gpu.setClearColor(0,0)
const pix=new Application()
await pix.init({preference:'webgl',autoStart:false,backgroundAlpha:0,antialias:false})
map.append(gpu.domElement,pix.canvas)
const scene=new T.Scene(),group=new T.Group(),light=new T.DirectionalLight(0xfff5df,2.35)
light.position.set(-4,8,3)
scene.add(group,light,new T.HemisphereLight(0xe9f6ff,0x809ab7,1.85))
const pitch=1.16
let mode=0,z=2,zoom=1,ox=0,oy=0,angle=0,sel=world[2].get('4,-2'),trace=false,screenOn=false,paused=false
let W,H,S,X,Y,cs,sn,k,l,dirty=true,clock=0,last=0,targets=[]
const caches=[new Map(),null,new Map()]
const project=(x,y,h=0,level=z)=>[X+S*(cs*(x-ox)-sn*(y-oy)),Y+S*(k*(sn*(x-ox)+cs*(y-oy))-(h+level*pitch)*l)]
function inverse(x,y){
 let a=(x-X)/S,b=(y-Y)/S/k
 return [ox+a*cs+b*sn,oy-a*sn+b*cs]
}
function camera(w,h,x,y){
 const c=new T.OrthographicCamera(-w/2,w/2,h/2,-h/2,.1,150)
 c.position.set(x+sn*l/Math.hypot(k,l)*60,60*k/Math.hypot(k,l),y+cs*l/Math.hypot(k,l)*60)
 c.lookAt(x,0,y)
 c.zoom=1
 c.top/=Math.hypot(k,l);c.bottom=-c.top;c.updateProjectionMatrix()
 return c
}
function baked(mesh){
 const cache=caches[mode]
 if(!cache.has(mesh)){
  group.clear();group.add(mesh)
  gpu.render(scene,camera(3,3,0,0))
  const c=document.createElement('canvas');c.width=c.height=192
  c.getContext('2d').drawImage(gpu.domElement,0,0)
  const t=Texture.from(c);t.source.scaleMode='nearest';cache.set(mesh,t)
 }
 return cache.get(mesh)
}
// Keep static batches across camera changes. Invalidate on topology edits.
let repeat=1
let batchKey=''
function clearScene(){
 for(const mesh of group.children)if(mesh.isInstancedMesh)mesh.dispose()
 group.clear()
 batchKey=''
}
function resizeGPU(w,h){
 if(gpu.domElement.width!==w||gpu.domElement.height!==h)gpu.setSize(w,h,false)
}
function render(){
 W=map.clientWidth;H=map.clientHeight
 const mobile=innerWidth<=920&&H>430
 X=W*.5;Y=H*.5-(mobile?62:39)
 let a=mode===0?0:mode===1?angle+.32:Math.PI/4
 cs=Math.cos(a);sn=Math.sin(a)
 k=[1,.79,.5][mode];l=[.38,Math.sqrt(1-k*k),Math.sqrt(.75)][mode]
 S=Math.max(mobile?21:20,Math.min((W-(mobile?24:100))/(13*Math.abs(cs)+7*Math.abs(sn)+.8),(H-(mobile?204:178))/((13*Math.abs(sn)+7*Math.abs(cs))*k+1+2*pitch*l)))*zoom
 Y+=S*pitch*l
 const d=Math.min(devicePixelRatio,2)
 if(hud.width!==W*d||hud.height!==H*d){hud.width=W*d;hud.height=H*d;}ctx.setTransform(d,0,0,d,0,0)
 gpu.domElement.hidden=mode!==1;pix.canvas.hidden=mode===1
 const bottom=screenOn?z:0
 const key=[bottom,z,world[0].size].join('/')
 if(mode===1){
  resizeGPU(Math.round(W/2),Math.round(H/2))
  if(batchKey===key){
   const [x,y]=inverse(W/2,H/2)
   gpu.render(scene,camera(W/S,H/S,x,y))
   $('#percent').textContent=Math.round(zoom*100)+'%'
   dirty=false
   return
  }
 }
 clearScene();pix.stage.removeChildren().forEach(s=>s.destroy())
 if(mode!==1){resizeGPU(192,192);pix.renderer.resize(W,H)}
 const cells=[]
 for(let x=-(13*repeat>>1);x<=(13*repeat>>1);x++)for(let y=-(7*repeat>>1);y<=(7*repeat>>1);y++)cells.push({x,y})
 const depth=v=>v.x*sn+v.y*cs
 cells.sort((a,b)=>depth(a)-depth(b))
 // One ground plane. The optional opaque cut plane replaces everything below it.
 const batches=new Map()
 function place(mesh,v,level,h=0){
  if(mode===1){
   const id=[mesh.id,Math.floor((v.x+19)/39),Math.floor((v.y+10)/21)].join('/')
   if(!batches.has(id))batches.set(id,{mesh,positions:[]})
   batches.get(id).positions.push([v.x,level*pitch+h,v.y])
  }else{
   const sprite=new Sprite(baked(mesh));sprite.anchor.set(.5)
   const [x,y]=project(v.x,v.y,h,level)
   sprite.position.set(Math.round(x),Math.round(y));sprite.width=sprite.height=S*3
   pix.stage.addChild(sprite)
  }
 }
 for(const v of cells)place(tile(null,world[bottom].get(v.x+','+v.y)?.type),v,bottom)
 for(let level=bottom;level<=z;level++){
  const parts=Array.from(world[level].values()).sort((a,b)=>depth(a)-depth(b))
  if(level>bottom)for(const v of parts){
   if(v.type==='lift')place(tile({type:'riser',tint:v.tint}),v,level,-.62)
  }
  for(const v of parts)place(tile(v),v,level)
 }
 if(mode===1){
  const matrix=new T.Matrix4()
  for(const {mesh,positions} of batches.values()){
   const batch=new T.InstancedMesh(mesh.geometry,mesh.material,positions.length)
   positions.forEach((p,i)=>batch.setMatrixAt(i,matrix.makeTranslation(...p)))
   group.add(batch)
  }
  batchKey=key
  const [x,y]=inverse(W/2,H/2);gpu.render(scene,camera(W/S,H/S,x,y))}
 else pix.render()
 $('#percent').textContent=Math.round(zoom*100)+'%'
 dirty=false
}
const mint='#70f0c0',gold='#ffbd56'
function outline(x,y,color,h=.03,r=.49){
 ctx.beginPath()
 for(let [dx,dy] of [[-r,-r],[r,-r],[r,r],[-r,r]])ctx.lineTo(...project(x+dx,y+dy,h))
 ctx.closePath();ctx.strokeStyle=color;ctx.stroke()
}
function pill(x,y,text,color,v){
 ctx.font='bold 12px monospace'
 const w=ctx.measureText(text).width+16
 ctx.fillStyle='#0b161df5';ctx.strokeStyle=color;ctx.lineWidth=1
 ctx.beginPath();ctx.roundRect(x-w/2,y-11,w,22,5);ctx.fill();ctx.stroke()
 ctx.fillStyle=color;ctx.textAlign='center';ctx.fillText(text,x,y+4)
 targets.push({x,y,w,v})
}
function draw(){
 ctx.clearRect(0,0,W,H);targets=[]

 for(const v of world[z].values()){
  const {x,y,type}=v,[u,t]=project(x,y,.72)
  if(u<-S||u>W+S||t<-S||t>H+S)continue
  if(trace&&v.water){ctx.lineWidth=2;outline(x,y,mint,.12)}
  if(type==='fan'||type==='wash'){
   const [a,b]=project(x,y-.04,.76)
   ctx.save();ctx.translate(a,b);ctx.scale(1,k);ctx.rotate(clock*(type==='fan'?2:.45))
   ctx.fillStyle='#d8f4ff'
   for(let i=0;i<4;i++){ctx.rotate(Math.PI/2);ctx.fillRect(.062*S,-.024*S,.13*S,.056*S)}
   ctx.restore()
  }
  if(type==='motor')for(let i=0;i<4;i++){
   const p=(clock*.56+i/4)%1,[a,b]=project(x+.23,y-.27,.96+p*.78)
   ctx.fillStyle='rgba(209,236,244,'+(.46*(1-p))+')'
   ctx.fillRect(a+S*(.12*p-.04),b,S*(.06+p*.1),S*(.06+p*.1))
  }
  if(type!=='pipe'){
   const [a,b]=project(x+.32,y+.32,.58)
   ctx.fillStyle=type==='wash'?gold:mint;ctx.shadowColor=ctx.fillStyle;ctx.shadowBlur=6
   ctx.fillRect(a-2,b-2,4,4);ctx.shadowBlur=0
  }
 }
 ctx.lineWidth=2.5
 if(sel.z===z)outline(sel.x,sel.y,mint,.18,.54)
 for(const v of world[z].values()){
  if(v.target&&(trace||v===sel||v.type==='lift')){
   const [x,y]=project(v.x,v.y,1+.32/l)
   pill(x,y-13,(z?'↓ ':'↑ ')+'L'+v.target,v.type==='wash'?gold:mint,v)
  }
 }
 if(z===1){const [a,b]=project(2,0,0);pill(a,b+27,'60 / 60 L/min',gold,world[1].get('2,0'))}
}
function ui(){
 dirty=true
 document.querySelectorAll('nav button').forEach((b,i)=>b.classList.toggle('on',i===mode))
 document.querySelectorAll('#layers button').forEach((b,i)=>b.classList.toggle('on',i===3?screenOn:i===2-z))
 $('#screenOn').disabled=z===0
 $('#screenOn').classList.toggle('on',screenOn&&z>0)
 $('#rotate').hidden=mode!==1
 $('#floor').textContent=['L1  生产层','L2  回水层','L3  配电层'][z]+(z?(screenOn?' · 已隔离':' · 显示 L1–L'+(z+1)):'')
 $('#engine').textContent=['PixiJS · 正交精灵','Three.js · 右键拖动旋转','PixiJS · 2:1 等距精灵'][mode]
 $('#name').textContent=sel.name
 $('#pos').textContent='L'+(sel.z+1)+' ['+(sel.x+6)+','+(sel.y+3)+']'
 $('#info').textContent=sel.info
 const warn=sel.type==='wash'||sel.water&&sel.type==='pipe'
 $('#state').textContent=warn?(sel.z?'◆ 满载':'◆ 输出受阻'):'● 正常'
 $('#state').style.color=warn?gold:mint
 $('#trace').classList.toggle('on',trace);$('#trace').textContent=trace?'退出追踪':'追踪回水'
 $('#jump').textContent=sel.z!==z?'定位 L'+(sel.z+1):sel.target?'跳转 L'+sel.target:'定位设备'
 $('#pause').textContent=paused?'▶':'Ⅱ'
}
function jump(v){
 z=v.target?v.target-1:v.z;sel=world[z].get(v.x+','+v.y)||v
 ox=v.x;oy=v.y;if(trace&&v.target){ox=innerWidth<550?0:2;oy=innerWidth<550?0:-1.5}ui()
}
function scale(f,x=X,y=H*.5-(innerWidth<=920&&H>430?62:39)){
 const [a,b]=inverse(x,y+S*pitch*l),old=zoom
 zoom=Math.min(4,Math.max(.4,zoom*f))
 ox=a+(ox-a)*old/zoom;oy=b+(oy-b)*old/zoom;Y+=S*pitch*l*(zoom/old-1);S*=zoom/old;dirty=true
}
const modes=[...document.querySelectorAll('nav button')],layers=[...document.querySelectorAll('#layers button')]
modes.forEach((b,i)=>b.onclick=()=>{mode=i;ui()})
layers.slice(0,3).forEach((b,i)=>b.onclick=()=>{z=2-i;ui()})
$('#screenOn').onclick=()=>{screenOn=!screenOn;ui()}
$('#pause').onclick=()=>{paused=!paused;ui()}
$('#rotate').onclick=()=>{angle+=Math.PI/2;ui()}
$('#home').onclick=()=>{angle=ox=oy=0;zoom=1;ui()}
$('#plus').onclick=()=>scale(1.25);$('#minus').onclick=()=>scale(.8)
$('#jump').onclick=()=>jump(sel.z===z?sel:{...sel,target:null})
$('#trace').onclick=()=>{trace=!trace;if(trace){if(z===2)z=1;sel=world[z].get('0,0');ox=1.5;oy=-1;zoom=1}ui()}
const dialog=$('dialog')
$('#help').onclick=()=>dialog.showModal();$('dialog button').onclick=()=>dialog.close()
window.onkeydown=e=>{
 if(dialog.open||e.ctrlKey||e.metaKey)return
 const key=e.key.toLowerCase()
 if(key===' '){e.preventDefault();$('#pause').click()}
 if(key==='r'&&mode===1)$('#rotate').click()
 modes['abc'.indexOf(key)]?.click();layers['321'.indexOf(key)]?.click()
}
function pick(x,y){
 for(const t of targets)if(Math.abs(x-t.x)<t.w/2&&Math.abs(y-t.y)<13){
  if(t.v.target)jump(t.v);else {sel=t.v;ui()}return
 }
 let best=.65
 for(const v of world[z].values()){
  const [a,b]=project(v.x,v.y,v.type==='pipe'?.19:.44)
  const dist=Math.hypot(x-a,(y-b)/Math.max(.8,k))/S
  if(dist<best){sel=v;best=dist}
 }
 ui()
}
const pointers=new Map(),point=e=>[e.clientX,e.clientY-map.getBoundingClientRect().top]
let start,orbit=false
function gesture(){
 const [a,b]=pointers.values()
 return b?[(a[0]+b[0])/2,(a[1]+b[1])/2,Math.hypot(a[0]-b[0],a[1]-b[1])]:a
}
map.onpointerdown=e=>{
 orbit=mode===1&&e.button===2;map.setPointerCapture(e.pointerId);pointers.set(e.pointerId,point(e));start=pointers.size===1?point(e):null
}
map.onpointermove=e=>{
 if(!pointers.has(e.pointerId))return
 const [x,y,d]=gesture(),p=point(e)
 pointers.set(e.pointerId,p)
 const [a,b,r]=gesture()
 if(start&&Math.hypot(start[0]-a,start[1]-b)>5)start=null
 if(orbit){angle+=(a-x)*.012;dirty=true;return}
 const [u,v]=inverse(x,y),[q,t]=inverse(a,b)
 ox+=u-q;oy+=v-t
 if(d&&r)scale(r/d,a,b)
 dirty=true
}
map.oncontextmenu=e=>e.preventDefault()
map.onpointerup=e=>{if(start&&!orbit)pick(...point(e));start=null;pointers.delete(e.pointerId)}
map.onpointercancel=e=>{start=null;pointers.delete(e.pointerId)}
map.onwheel=e=>{e.preventDefault();scale(Math.exp(-e.deltaY*.0013),...point(e))}
window.onresize=()=>dirty=true
function loop(now){
 if(!paused)clock+=(now-last)/1000
 last=now
 if(dirty)render()
 draw();requestAnimationFrame(loop)
}
if(typeof BENCHMARK==='undefined'){ui();requestAnimationFrame(loop)}
