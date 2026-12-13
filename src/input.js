export function bind(canvas,view,click){
 const points=new Map()
 let start
 const distance=()=>{
  const [a,b]=points.values()
  return b?Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY):0
 }
 canvas.oncontextmenu=e=>e.preventDefault()
 canvas.onpointerdown=e=>{
  canvas.setPointerCapture(e.pointerId)
  points.set(e.pointerId,e)
  start=points.size===1&&e.button===0?e:null
 }
 canvas.onpointermove=e=>{
  const p=points.get(e.pointerId)
  if(!p)return
  const {clientX:x,clientY:y}=e
  if(start&&Math.hypot(x-start.clientX,y-start.clientY)<5)return
  start=null
  const before=distance()
  points.set(e.pointerId,e)
  if(before){
   const [a,b]=points.values()
   view.move((a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2,(x-p.clientX)/2,(y-p.clientY)/2,distance()/before)
  }else if(e.buttons===2)view.rotate((x-p.clientX)*.012)
  else view.move(x,y,x-p.clientX,y-p.clientY)
 }
 canvas.onpointerup=e=>{
  if(start&&start.pointerId===e.pointerId)click(e.clientX,e.clientY)
  start=null;points.delete(e.pointerId)
 }
 canvas.onpointercancel=e=>{points.delete(e.pointerId);start=null}
 canvas.onwheel=e=>{
  e.preventDefault()
  view.move(e.clientX,e.clientY,0,0,Math.exp(-e.deltaY*.0013))
 }
}
