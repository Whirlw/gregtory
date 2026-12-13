import {grid} from './pixel.js'
const $=id=>document.getElementById(id)
// 连接圆盘：修改模式下点管道弹出，六个扇区对应六个方向，亮着的是已打开的连接。
// 上、下固定在正上和正下，四个水平方向按它们在镜头里的朝向分到四个斜角。
// 点扇区，或从圆心朝某个方向拖出去再松手，切换那个方向的连接。尺寸以界面像素计。
const names=['东','南','西','北','上','下'],R=32,HOLE=9
const paint={rim:[11,14,23],hub:[22,28,44],off:[44,56,88],offAim:[61,77,120],on:[63,210,255],onAim:[168,236,255]}
export function wheel(view,registry,toggle){
 const {chunks}=view,el=$('disc'),canvas=el.querySelector('canvas'),ctx=canvas.getContext('2d')
 const labels=names.map(()=>el.appendChild(document.createElement('span')))
 let cell=-1,slots=[],aim=-1,centre=[0,0]
 // 扇区 k 的中心角是 k × 60° − 90°，即从正上方起顺时针排。
 function sector(dx,dy){
  if(Math.hypot(dx,dy)<HOLE)return -1
  return (Math.round((Math.atan2(dy,dx)*180/Math.PI+90)/60)+6)%6
 }
 function draw(){
  const links=chunks.links[cell],image=ctx.createImageData(R*2,R*2)
  for(let y=0;y<R*2;y++)for(let x=0;x<R*2;x++){
   const dx=x+.5-R,dy=y+.5-R,r=Math.hypot(dx,dy)
   if(r>R)continue
   const k=sector(dx,dy),turn=(Math.atan2(dy,dx)*180/Math.PI+120)/60
   // 圆周、圆心孔的边和扇区之间的分隔线都是 1 像素的描边色。
   const edge=r>R-1||Math.abs(r-HOLE)<.5||r>HOLE&&Math.abs(turn-Math.round(turn))*r*Math.PI/3<.6
   const on=k>=0&&links>>slots[k]&1
   const c=edge?paint.rim:k<0?paint.hub:on?k===aim?paint.onAim:paint.on:k===aim?paint.offAim:paint.off
   image.data.set([...c,255],(y*R*2+x)*4)
  }
  ctx.putImageData(image,0,0)
  slots.forEach((d,k)=>labels[k].classList.toggle('on',!!(links>>d&1)))
 }
 function close(){cell=-1;aim=-1;el.hidden=true}
 function open(i){
  cell=i;aim=-1
  slots=[4,0,0,5,0,0]
  for(let d=0;d<4;d++){
   const [x,y]=view.heading(d)
   slots[x>=0?y<0?1:2:y<0?5:4]=d
  }
  slots.forEach((d,k)=>{
   const a=(k*60-90)*Math.PI/180
   labels[k].textContent=names[d]
   labels[k].style.left=Math.round(R+21*Math.cos(a)-6)+'px';labels[k].style.top=Math.round(R+21*Math.sin(a)-6)+'px'
  })
  // 圆盘居中在管道上，位置取整到界面像素。
  centre=view.screen(i)
  const frame=el.parentElement.getBoundingClientRect()
  el.style.left=Math.round((centre[0]-frame.left)/grid.u)-R+'px';el.style.top=Math.round((centre[1]-frame.top)/grid.u)-R+'px'
  el.hidden=false;draw()
 }
 function point(x,y){
  const next=sector((x-centre[0])/grid.u,(y-centre[1])/grid.u)
  if(next!==aim){aim=next;draw()}
 }
 function fire(){
  if(cell>=0&&aim>=0)toggle(cell,slots[aim])
  aim=-1;if(cell>=0)draw()
 }
 el.onpointerdown=e=>{el.setPointerCapture(e.pointerId);point(e.clientX,e.clientY)}
 el.onpointermove=e=>point(e.clientX,e.clientY)
 el.onpointerup=e=>{point(e.clientX,e.clientY);fire()}
 el.onpointerleave=el.onpointercancel=()=>{if(aim>=0){aim=-1;draw()}}
 el.oncontextmenu=e=>{e.preventDefault();close()}
 return {
  open,close,fire,
  active:()=>cell>=0,
  aim:point,
  // 世界变了以后重画；管道被拆掉就收起。
  refresh(){
   if(cell<0)return
   if(registry[chunks.cells[cell]]?.pipe)draw();else close()
  },
 }
}
