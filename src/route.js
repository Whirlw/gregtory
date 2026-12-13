const $=id=>document.getElementById(id)
export function planner(view,registry,send,notify){
 const {chunks,state}=view
 let points=null,pipe,lift,edits
 const active=()=>points!==null
 function cancel(){
  points=null;view.preview([]);$('draft').hidden=true;$('route').setAttribute('aria-pressed','false')
 }
 function preview(){
  const plan=new Map(),trail=[]
  const add=(i,vertical)=>{
   if(trail.at(-1)!==i)trail.push(i)
   if(vertical||!plan.has(i))plan.set(i,vertical?lift:pipe)
  }
  for(let k=0;k<points.length;k++){
   const [x,y,z]=chunks.point(points[k])
   let [a,b,c]=chunks.point(points[Math.max(0,k-1)])
   add(points[Math.max(k-1,0)],false)
   while(c!==z){
    add(chunks.index(a,b,c),true)
    c+=Math.sign(z-c)
    add(chunks.index(a,b,c),true)
   }
   while(a!==x||b!==y){
    if(a!==x)a+=Math.sign(x-a)
    else b+=Math.sign(y-b)
    add(chunks.index(a,b,c),false)
   }
  }
  edits=[];const markers=[],layers=new Set()
  let errors=0,direction=3
  function compatible(i){
   const start=i===trail[0]
   if(!start&&i!==trail.at(-1))return false
   if(trail.length===1)return true
   const neighbor=start?trail[1]:trail.at(-2)
   const face=[1,chunks.w,-1,-chunks.w,chunks.w*chunks.h,-chunks.w*chunks.h].indexOf(neighbor-i)
   const port=chunks.ports.get(i)?.[face]
   if(port?.resource!==registry[pipe].pipe.resource)return false
   direction&=start?port.mode:((port.mode&1)<<1)|(port.mode>>1)
   return !!direction
  }
  for(const [i,id] of plan){
   const current=chunks.cells[i],item=registry[current]
   layers.add(chunks.point(i)[2]+1)
   const ok=!current||item.pipe?.resource===registry[pipe].pipe.resource&&(id!==lift||item.pipe.vertical)||!item.pipe&&compatible(i)
   if(!ok||id<1)errors++
   else if(!current)edits.push([i,id])
   markers.push([i,!ok||id<1])
  }
  $('summary').textContent=points.length?'L'+[...layers].sort((a,b)=>a-b).join(' / L')+' · 新建 '+edits.length+' 格 · 冲突 '+errors:'点选起点 · 再选终点或折点'
  $('summary').title=markers.filter(m=>m[1]).map(([i])=>{
   const [x,y,z]=chunks.point(i)
   return 'L'+(z+1)+' ('+x+', '+y+') '+(registry[chunks.cells[i]]?.name??'缺少立管')
  }).join('、')
  const [x,y]=chunks.point(points.at(-1)??0)
  $('draft').querySelector('p').textContent=errors?$('summary').title:points.length?'当前 ('+x+', '+y+') · 切层后可同位延伸':'点地图增加折点，切层后可沿原位升降'
  $('commit').disabled=!!errors||!edits.length
  $('vertical').disabled=!points.length
  $('back').disabled=!points.length
  view.preview(markers)
 }
 function add(i){if(i>=0&&points.at(-1)!==i){points.push(i);preview()}}
 $('route').onclick=()=>{
  if(active())return cancel()
  const id=+$('tool').value,def=registry[id].pipe
  pipe=def.vertical?registry.findIndex(m=>m?.pipe?.resource===def.resource&&!m.pipe.vertical):id
  lift=def.vertical?id:registry.findIndex(m=>m?.pipe?.resource===def.resource&&m.pipe.vertical)
  if(pipe<1)return notify('此管道缺少水平管定义')
  points=[];state.selected=-1;view.draw();$('device').hidden=true
  $('route').setAttribute('aria-pressed','true');$('draft').hidden=false;preview()
 }
 $('vertical').onclick=()=>{const [x,y]=chunks.point(points.at(-1));add(chunks.index(x,y,state.layer))}
 $('cancel').onclick=cancel
 $('back').onclick=()=>{points.pop();preview()}
 $('commit').onclick=()=>{if(send({op:'edit',edits}))cancel()}
 return {active,starting:()=>points?.length===0,add,cancel,refresh(){if(active())preview()}}
}
