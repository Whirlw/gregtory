import {grid} from './pixel.js'
// 小地图：每格画成 k×k 个界面像素。地形、资源点和岩体只在世界变了之后重算，镜头框每次画面重画时跟着挪。
// 方向跟着镜头走，取最近的 90°：上边就是画面的上边，四个字标出东南西北；镜头斜着的那一点由红框的倾斜表现出来。
const SOIL={grass:0x5d8a3a,dirt:0x895737,sand:0xcfae70,rock:0x6d7684,water:0x1c86ac},BARE=0x3a3f48
export function minimap(el,view,[w,h,n],registry,reg,land){
 const canvas=el.querySelector('canvas'),ctx=canvas.getContext('2d'),marks=[...el.querySelectorAll('i')],{chunks}=view
 const base=document.createElement('canvas'),ink=base.getContext('2d')
 base.width=w;base.height=h
 let k=1,stale=true,last=''
 const soil=land&&Uint32Array.from(land.cells,c=>SOIL[land.kinds[c].look]??BARE)
 // 矿点用它出产的东西的颜色，树是深绿。
 const hue=s=>s.class==='wood'?0x2f5527:reg.resources[Object.keys(s.yields)[0]]?.tint??0x9aa0aa
 const shade=(c,f)=>[c>>16&255,c>>8&255,c&255].map(v=>Math.max(0,Math.min(255,v*f)))
 function survey(){
  const area=w*h,img=ink.createImageData(w,h)
  for(let i=0;i<area;i++){
   let rgb=shade(soil?soil[i]:BARE,1)
   const g=chunks.ground.get(i)
   if(g!=null){const s=chunks.spots.get(g);if(!s.rock)rgb=shade(hue(s),1)}
   // 从上往下找第一样东西：设备亮青，管道照它的颜色，山越高越亮。
   for(let z=n-1;z>=0;z--){
    const j=i+z*area,c=chunks.cells[j]
    if(c){rgb=shade(registry[c].pipe?registry[c].pipe.carries==='fluid'?0xa9b4c2:0xe0a03c:0x60cdff,1);break}
    const s=chunks.spots.get(j)
    if(s?.rock){rgb=shade(s.cap==='sand'||/hill/.test(s.id??'')?0xc09a66:0x8b93a0,.72+z*.07);break}
   }
   img.data.set([...rgb,255],i*4)
  }
  ink.putImageData(img,0,0)
 }
 function draw(){
  const [angle]=view.pose(),q=((Math.round(angle/(Math.PI/2))%4)+4)%4,quad=view.frame()
  const key=q+'|'+quad+'|'+k
  if(key===last&&!stale)return
  last=key
  if(stale){stale=false;survey()}
  // 画面的右和下对应世界里的哪个方向，照 view.pan 的算法取整到 90°。
  const c=[1,0,-1,0][q],s=[0,1,0,-1][q],W=canvas.width,H=canvas.height
  const at=(x,y)=>[W/2+((x+.5-w/2)*c-(y+.5-h/2)*s)*k,H/2+((x+.5-w/2)*s+(y+.5-h/2)*c)*k]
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
  k=Math.max(1,Math.floor((document.documentElement.classList.contains('big')?128:64)/Math.max(w,h)))
  canvas.width=w*k;canvas.height=h*k;last='';draw()
 }
 // 点一下或按着拖，镜头跳到那里。
 el.onpointerdown=el.onpointermove=e=>{
  if(!(e.buttons&1))return
  el.setPointerCapture(e.pointerId)
  const r=canvas.getBoundingClientRect(),q=((Math.round(view.pose()[0]/(Math.PI/2))%4)+4)%4,c=[1,0,-1,0][q],s=[0,1,0,-1][q]
  const u=((e.clientX-r.left)/grid.u-canvas.width/2)/k,v=((e.clientY-r.top)/grid.u-canvas.height/2)/k
  view.go(u*c+v*s+w/2-.5,-u*s+v*c+h/2-.5)
 }
 addEventListener('resize',fit)
 fit()
 return {draw,patch(){stale=true;draw()}}
}
