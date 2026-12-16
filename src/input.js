// 滚轮每转过一格返回 1 或 -1，其余时候返回 0：触控板的小步长累计到一格再算。
export const notch=()=>{let sum=0;return d=>{sum+=d;if(Math.abs(sum)<50)return 0;const s=Math.sign(sum);sum=0;return s}}
// 画布输入。on 提供 click、hover、begin（返回 true 表示当前工具接管拖拽）、drag、end、cancel、anchor、wheel、menu、middle（中键点一下），
// held（手里有东西没有）和 turn（手里有东西时滚轮转过一格），以及 camera：镜头手势变化时传 pan、turn、lean 或 null。
export function bind(canvas,view,on){
 const points=new Map()
 const roll=notch()
 let start,menu,middle,drawing=false,pair
 const stop=()=>{if(drawing){drawing=false;on.cancel()}}
 canvas.oncontextmenu=e=>e.preventDefault()
 canvas.onpointerdown=e=>{
  canvas.setPointerCapture(e.pointerId)
  stop()
  points.set(e.pointerId,e)
  clearTimeout(pair?.timer)
  pair=points.size===2?{start:[...points.values()],time:performance.now()}:null
  // 两指停够时间还没拖：先亮出俯角图标，提示现在拖是调俯角。
  if(pair){const p=pair;p.timer=setTimeout(()=>{if(pair===p&&!p.mode)on.camera('lean')},300)}
  // 第二指按下即进入镜头手势，不再提亮。
  points.size>1?view.glow():view.glow(e.clientX,e.clientY)
  start=points.size===1&&e.button===0?e:null
  menu=points.size===1&&e.button===2?e:null
  middle=points.size===1&&e.button===1?e:null
 }
 canvas.onpointermove=e=>{
  const p=points.get(e.pointerId)
  const {clientX:x,clientY:y}=e
  // 指针或单指扫过的物体提亮；双指转镜头时画面整个在动，不提亮。
  if(points.size<2)view.glow(x,y)
  if(!p)return on.hover(x,y)
  // 拖拽铺管时再按下右键：在当前位置加一个折点。
  if(drawing&&e.button===2&&e.buttons&2)return on.anchor()
  const origin=start??menu??middle
  if(origin&&Math.hypot(x-origin.clientX,y-origin.clientY)<5)return
  if(start&&points.size===1)drawing=on.begin(start.clientX,start.clientY,start.pointerType)
  start=menu=middle=null
  if(drawing)return on.drag(x,y)
  if(points.size>1){
   const [a,b]=points.values()
   points.set(e.pointerId,e)
   return twin(a,b,...points.values())
  }
  points.set(e.pointerId,e)
  if(e.buttons===2){on.camera('turn');view.rotate((x-p.clientX)*.012)}
  else{on.camera('pan');view.move(x,y,x-p.clientX,y-p.clientY)}
 }
 canvas.onpointerup=e=>{
  if(start&&start.pointerId===e.pointerId)click(e)
  else if(menu&&menu.pointerId===e.pointerId)on.menu()
  else if(middle&&middle.pointerId===e.pointerId)on.middle()
  else if(drawing){drawing=false;on.end()}
  start=menu=middle=null;points.delete(e.pointerId);end()
  if(e.pointerType!=='mouse')view.glow()
 }
 // 双指：两指按下后停 300 毫秒再拖是调俯角（上推放平、下拉俯视），这一下只调俯角；
 // 按下就拖则平移、捏合缩放和拧转同时进行，都以两指中点为中心。任一指移动 8 像素时定下是哪种。
 function twin(a0,b0,a,b){
  if(!pair)return
  const vx=b.clientX-a.clientX,vy=b.clientY-a.clientY,d=Math.hypot(vx,vy)
  const mx=(a.clientX+b.clientX)/2,my=(a.clientY+b.clientY)/2
  const ay=a.clientY-a0.clientY,by=b.clientY-b0.clientY
  // 从 a0、b0 两指位置到现在的平移、缩放和拧转，都以中点为中心。
  const gesture=(a0,b0)=>{
   const ux=b0.clientX-a0.clientX,uy=b0.clientY-a0.clientY,d0=Math.hypot(ux,uy)
   let turn=Math.atan2(vy,vx)-Math.atan2(uy,ux)
   turn-=Math.round(turn/(2*Math.PI))*2*Math.PI
   view.move(mx,my,mx-(a0.clientX+b0.clientX)/2,my-(a0.clientY+b0.clientY)/2,d0?d/d0:1,turn)
  }
  if(!pair.mode){
   const [s,t]=pair.start
   if(Math.max(Math.hypot(a.clientX-s.clientX,a.clientY-s.clientY),Math.hypot(b.clientX-t.clientX,b.clientY-t.clientY))<8)return
   pair.mode=performance.now()-pair.time>=300?'lean':'map'
   on.camera(pair.mode==='lean'?'lean':'turn')
   // 补上定方式前那几步。
   if(pair.mode==='lean')return view.lean((a.clientY-s.clientY+b.clientY-t.clientY)/2*.006)
   return gesture(s,t)
  }
  if(pair.mode==='lean')view.lean((ay+by)/2*.006)
  else gesture(a0,b0)
 }
 // 手势结束：抬起任一指都重新开始，剩下的手指再拖时重新判定。
 function end(){clearTimeout(pair?.timer);pair=null;on.camera(null)}
 function click(e){on.click(e.clientX,e.clientY,e.pointerType)}
 canvas.onpointercancel=e=>{points.delete(e.pointerId);end();start=menu=middle=null;stop();view.glow()}
 canvas.onpointerleave=()=>{on.hover();view.glow()}
 canvas.onwheel=e=>{
  e.preventDefault()
  // 铺管途中滚轮换层；手里有东西时换手持栏的格子；空着手或按住 Ctrl 是缩放。
  if(drawing){const s=roll(e.deltaY);if(s)on.wheel(-s)}
  else if(!e.ctrlKey&&on.held()){const s=roll(e.deltaY);if(s)on.turn(s)}
  else view.move(e.clientX,e.clientY,0,0,Math.exp(-e.deltaY*.0013))
 }
}
