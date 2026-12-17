import {grid} from './pixel.js'
import {BLOCK} from './render/grid.js'
import {SIDE} from './render/far.js'
// 小地图：固定大小的地图每格画成 k×k 个界面像素，地形、资源点和岩体只重画变过的块；
// 没有边界的世界画镜头周围的一片，一个界面像素是 4 格，颜色来自区域摘要，见 render/stream.js。镜头框每次画面重画时跟着挪。
// 方向跟着镜头走，取最近的 90°：上边就是画面的上边，四个字标出东南西北；镜头斜着的那一点由红框的倾斜表现出来。
const LEVEL=2,STEP=2**LEVEL
// tone 是 render/far.js 的 tones。stream 只有没有边界的世界才给。
export function minimap(el,view,tone,stream){
 const canvas=el.querySelector('canvas'),ctx=canvas.getContext('2d'),marks=[...el.querySelectorAll('i')],{chunks}=view
 const base=document.createElement('canvas'),ink=base.getContext('2d')
 // win 是画着的一片：西北角的格、边长几个采样、一个采样几格。k 是一个采样几个界面像素。
 const win=stream?{x:0,y:0,w:0,h:0,s:STEP}:{x:0,y:0,w:chunks.grid.w,h:chunks.grid.h,s:1}
 base.width=win.w;base.height=win.h
 let k=1,stale=true,last='',seen=-1
 function survey(){
  for(const b of chunks.changed()){
   const w=Math.min(BLOCK,win.w-b.x),h=Math.min(BLOCK,win.h-b.y),img=ink.createImageData(w,h)
   for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const top=chunks.summit(b,x,y)
    img.data.set([...top?tone.item(...top):tone.soil(chunks.floor(b.x+x,b.y+y)),255],(x+y*w)*4)
   }
   ink.putImageData(img,b.x,b.y)
  }
 }
 // 镜头走出半片的一小半就把这一片挪过来，再照摘要拼一遍。
 function gather(){
  const [,,,cx,cy]=view.pose(),n=canvas.width,span=SIDE*STEP,x=Math.round(cx/STEP)*STEP-n/2*STEP,y=Math.round(cy/STEP)*STEP-n/2*STEP
  if(x===win.x&&y===win.y&&win.w===n&&seen===stream.summaries)return false
  seen=stream.summaries
  Object.assign(win,{x,y,w:n,h:n});base.width=base.height=n
  ink.fillStyle='#1c1f26';ink.fillRect(0,0,n,n)
  const list=[]
  for(let b=Math.floor(y/span);b*span<y+n*STEP;b++)for(let a=Math.floor(x/span);a*span<x+n*STEP;a++){
   const t=stream.summary(LEVEL,a,b)
   list.push([LEVEL,a,b])
   if(t)ink.putImageData(new ImageData(new Uint8ClampedArray(t.buffer,t.byteOffset,t.length),SIDE,SIDE),(a*span-x)/STEP,(b*span-y)/STEP)
  }
  stream.chart(list)
  return true
 }
 const quarter=()=>((Math.round(view.pose()[0]/(Math.PI/2))%4)+4)%4
 function draw(){
  const q=quarter(),quad=view.frame(),key=q+'|'+quad+'|'+k,moved=stream&&gather()
  if(key===last&&!stale&&!moved)return
  last=key
  if(stale){stale=false;if(!stream)survey()}
  // 画面的右和下对应世界里的哪个方向，照 view.pan 的算法取整到 90°。
  const c=[1,0,-1,0][q],s=[0,1,0,-1][q],W=canvas.width,H=canvas.height,{w,h}=win
  const at=(x,y)=>{const u=(x-win.x+.5)/win.s-w/2,v=(y-win.y+.5)/win.s-h/2;return [W/2+(u*c-v*s)*k,H/2+(u*s+v*c)*k]}
  ctx.imageSmoothingEnabled=false
  ctx.setTransform(k*c,k*s,-k*s,k*c,W/2,H/2);ctx.drawImage(base,-w/2,-h/2);ctx.setTransform(1,0,0,1,0,0)
  // 镜头框：一个界面像素宽的硬线，自己一点一点地描，画布的斜线会抗锯齿。
  ctx.fillStyle='#ff5a5a'
  const p=quad.map(([x,y])=>at(x,y))
  p.forEach(([x0,y0],i)=>{
   const [x1,y1]=p[(i+1)%4],m=Math.max(1,Math.ceil(Math.max(Math.abs(x1-x0),Math.abs(y1-y0))))
   for(let t=0;t<=m;t++)ctx.fillRect(Math.round(x0+(x1-x0)*t/m),Math.round(y0+(y1-y0)*t/m),1,1)
  })
  // 上、右、下、左四个边各是哪个方向。
  const names=['北','东','南','西']
  marks.forEach((m,i)=>m.textContent=names[(i-q+4)%4])
 }
 function fit(){
  const px=document.documentElement.classList.contains('big')?128:64
  if(stream)canvas.width=canvas.height=px
  else{
   k=Math.max(1,Math.floor(px/Math.max(win.w,win.h)))
   canvas.width=win.w*k;canvas.height=win.h*k
  }
  last='';draw()
 }
 // 点一下或按着拖，镜头跳到那里。跟着镜头走的小地图只认按下的那一点，不然按着不动也会一直跑。
 el.onpointerdown=el.onpointermove=e=>{
  if(!(e.buttons&1)||stream&&e.type!=='pointerdown')return
  el.setPointerCapture(e.pointerId)
  const r=canvas.getBoundingClientRect(),q=quarter(),c=[1,0,-1,0][q],s=[0,1,0,-1][q]
  const u=((e.clientX-r.left)/grid.u-canvas.width/2)/k,v=((e.clientY-r.top)/grid.u-canvas.height/2)/k
  view.go(win.x+(u*c+v*s+win.w/2)*win.s-.5,win.y+(-u*s+v*c+win.h/2)*win.s-.5)
 }
 addEventListener('resize',fit)
 fit()
 return {draw,patch(){stale=true;draw()}}
}
