// 画布输入。on 提供 click、hover、begin（返回 true 表示当前工具接管拖拽）、drag、end、cancel、anchor、wheel、menu。
export function bind(canvas,view,on){
 const points=new Map()
 let start,menu,drawing=false,scroll=0
 const distance=()=>{
  const [a,b]=points.values()
  return b?Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY):0
 }
 const stop=()=>{if(drawing){drawing=false;on.cancel()}}
 canvas.oncontextmenu=e=>e.preventDefault()
 canvas.onpointerdown=e=>{
  canvas.setPointerCapture(e.pointerId)
  stop()
  points.set(e.pointerId,e)
  view.glow(e.clientX,e.clientY)
  start=points.size===1&&e.button===0?e:null
  menu=points.size===1&&e.button===2?e:null
 }
 canvas.onpointermove=e=>{
  const p=points.get(e.pointerId)
  const {clientX:x,clientY:y}=e
  // 指针或手指扫过的物体提亮。
  view.glow(x,y)
  if(!p)return on.hover(x,y)
  // 拖拽铺管时再按下右键：在当前位置加一个折点。
  if(drawing&&e.button===2&&e.buttons&2)return on.anchor()
  const origin=start??menu
  if(origin&&Math.hypot(x-origin.clientX,y-origin.clientY)<5)return
  if(start&&points.size===1)drawing=on.begin(start.clientX,start.clientY,start.pointerType)
  start=menu=null
  if(drawing)return on.drag(x,y)
  const before=distance()
  points.set(e.pointerId,e)
  if(before){
   const [a,b]=points.values()
   view.move((a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2,(x-p.clientX)/2,(y-p.clientY)/2,distance()/before)
  }else if(e.buttons===2)view.rotate((x-p.clientX)*.012)
  else view.move(x,y,x-p.clientX,y-p.clientY)
 }
 canvas.onpointerup=e=>{
  if(start&&start.pointerId===e.pointerId)click(e)
  else if(menu&&menu.pointerId===e.pointerId)on.menu()
  else if(drawing){drawing=false;on.end()}
  start=menu=null;points.delete(e.pointerId)
  if(e.pointerType!=='mouse')view.glow()
 }
 function click(e){on.click(e.clientX,e.clientY,e.pointerType)}
 canvas.onpointercancel=e=>{points.delete(e.pointerId);start=menu=null;stop();view.glow()}
 canvas.onpointerleave=()=>{on.hover();view.glow()}
 canvas.onwheel=e=>{
  e.preventDefault()
  if(!drawing)return view.move(e.clientX,e.clientY,0,0,Math.exp(-e.deltaY*.0013))
  // 铺管途中滚轮换层，触控板的小步长累计到一格再触发。
  scroll+=e.deltaY
  if(Math.abs(scroll)>=50){on.wheel(scroll<0?1:-1);scroll=0}
 }
}
