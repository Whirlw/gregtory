const $=id=>document.getElementById(id)
// 拖拽铺管：按下处是起点，管线跟到指针所在格，先走先拉动的方向再拐一次弯。
// 途中可加折点或换层，换层处两端自动换成立管。松手时整批提交。
export function planner(view,registry,send,notify){
 const {chunks,state}=view
 let points=null,turns,tip,lead,pipe,lift,edits,errors,blame
 const active=()=>points!==null
 function cancel(){
  if(!active())return
  points=null;view.preview([]);$('draft').hidden=true
 }
 function preview(){
  const plan=new Map(),trail=[],route=[...points],order=[...turns]
  if(route.at(-1)!==tip){route.push(tip);order.push(lead)}
  const add=(i,vertical)=>{
   if(trail.at(-1)!==i)trail.push(i)
   if(vertical||!plan.has(i))plan.set(i,vertical?lift:pipe)
  }
  for(let k=0;k<route.length;k++){
   const [x,y,z]=chunks.point(route[k])
   let [a,b,c]=chunks.point(route[Math.max(0,k-1)])
   add(route[Math.max(k-1,0)],false)
   while(c!==z){
    add(chunks.index(a,b,c),true)
    c+=Math.sign(z-c)
    add(chunks.index(a,b,c),true)
   }
   const alongX=()=>{while(a!==x){a+=Math.sign(x-a);add(chunks.index(a,b,c),false)}}
   const alongY=()=>{while(b!==y){b+=Math.sign(y-b);add(chunks.index(a,b,c),false)}}
   if(order[k]){alongY();alongX()}else{alongX();alongY()}
  }
  const steps=[1,chunks.w,-1,-chunks.w],near=new Map(trail.map(i=>[i,[]]))
  for(let k=1;k<trail.length;k++){
   const d=steps.indexOf(trail[k]-trail[k-1])
   if(d>=0){near.get(trail[k-1]).push(d);near.get(trail[k]).push((d+2)%4)}
  }
  edits=[];const markers=[],layers=new Set()
  let direction=3
  errors=0
  function compatible(i){
   const start=i===trail[0]
   if(!start&&i!==trail.at(-1))return false
   if(trail.length===1)return true
   const neighbor=start?trail[1]:trail.at(-2)
   const face=[...steps,chunks.w*chunks.h,-chunks.w*chunks.h].indexOf(neighbor-i)
   const port=chunks.ports.get(i)?.[face]
   if(port?.resource!==registry[pipe].pipe.resource)return false
   direction&=start?port.mode:((port.mode&1)<<1)|(port.mode>>1)
   return !!direction
  }
  const wrong=[]
  for(const [i,id] of plan){
   const current=chunks.cells[i],item=registry[current]
   layers.add(chunks.point(i)[2]+1)
   const ok=!current||item.pipe?.resource===registry[pipe].pipe.resource&&(id!==lift||item.pipe.vertical)||!item.pipe&&compatible(i)
   const bad=!ok||id<1
   if(bad){
    const [x,y,z]=chunks.point(i)
    wrong.push('L'+(z+1)+' ('+x+', '+y+') '+(item?item.name+(ok||id!==lift||!item.pipe?'':'（此处要换成立管）'):'缺少立管'))
    errors++
   }else if(!current)edits.push([i,id])
   markers.push([i,bad,!current&&id>0?registry[id]:null,[...new Set(near.get(i))].sort()])
  }
  blame=wrong.join('、')
  $('summary').textContent='L'+[...layers].sort((a,b)=>a-b).join(' / L')+' · 新建 '+edits.length+' 格 · 冲突 '+errors
  $('draft').querySelector('p').textContent=errors?blame:'松手建造 · 空格或右键加折点 · 滚轮换层'
  view.preview(markers)
 }
 function anchor(){
  if(!active()||points.at(-1)===tip)return
  points.push(tip);turns.push(lead);lead=false;preview()
 }
 return {
  active,cancel,anchor,
  begin(id,i){
   const def=registry[id]?.pipe
   if(!def||i<0)return false
   pipe=def.vertical?registry.findIndex(m=>m?.pipe?.resource===def.resource&&!m.pipe.vertical):id
   lift=def.vertical?id:registry.findIndex(m=>m?.pipe?.resource===def.resource&&m.pipe.vertical)
   if(pipe<1){notify('此管道缺少水平管定义');return false}
   points=[i];turns=[false];tip=i;lead=false
   $('draft').hidden=false;preview()
   return true
  },
  to(i){
   if(!active()||i<0||i===tip)return
   const [ax,ay]=chunks.point(points.at(-1)),[ox,oy]=chunks.point(tip),[x,y]=chunks.point(i)
   if(ox===ax&&oy===ay)lead=Math.abs(y-ay)>Math.abs(x-ax)
   tip=i;preview()
  },
  // 换层：当前位置落成折点，指针移到新层的同一格，中间补立管。
  level(z){
   if(!active())return
   anchor()
   const [x,y]=chunks.point(tip)
   tip=chunks.index(x,y,z);preview()
  },
  commit(){
   if(!active())return
   if(errors)notify('无法铺设：'+blame)
   else if(edits.length&&!send({op:'edit',edits}))notify('等待上次操作完成')
   cancel()
  },
  refresh(){if(active())preview()},
 }
}
