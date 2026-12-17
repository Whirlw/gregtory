const $=id=>document.getElementById(id)
const opposite=[2,3,0,1,5,4]
// 拖拽铺管：按下处是起点，管线跟到指针所在格，先走先拉动的方向再拐一次弯。途中可加折点或换层。
// 管道不会自动和邻格相连：路径上每一格只朝前后两格打开连接，已有的同种管道在原有连接上追加。
// 路径两头可以落在机器上，机器不动，紧挨着的那格管道朝它打开连接。松手时整批提交。
// short(造价, 个数) 返回库存还缺什么（不缺或不计造价时是空串），缺料的线路不提交。
// 没有边界的世界里一条线最多 LONG 格，超过的不展开，也不提交；price(造价, 个数) 给出整条线要多少料，提交之前就看得到。
const LONG=1024
export function planner(view,registry,send,notify,short,price=()=>''){
 const {chunks,state}=view
 let points=null,turns,tip,lead,pipe,edits,errors,blame,lacking,unknown
 const active=()=>points!==null
 function cancel(){
  if(!active())return
  points=null;view.preview([]);$('draft').hidden=true
 }
 function preview(){
  const trail=[],route=[...points],order=[...turns]
  if(route.at(-1)!==tip){route.push(tip);order.push(lead)}
  const spots=route.map(i=>chunks.point(i)),long=1+spots.slice(1).reduce((n,p,k)=>n+p.reduce((s,v,j)=>s+Math.abs(v-spots[k][j]),0),0)
  if(chunks.grid.endless&&long>LONG){
   edits=[];errors=1;blame='一条线最多 '+LONG+' 格，这条有 '+long+' 格'
   $('summary').textContent=long+' 格';$('draft').querySelector('p').textContent=blame
   return view.preview([])
  }
  const add=i=>{if(trail.at(-1)!==i)trail.push(i)}
  for(let k=0;k<route.length;k++){
   const [x,y,z]=chunks.point(route[k])
   let [a,b,c]=chunks.point(route[Math.max(0,k-1)])
   add(route[Math.max(k-1,0)])
   while(c!==z){c+=Math.sign(z-c);add(chunks.index(a,b,c))}
   const alongX=()=>{while(a!==x){a+=Math.sign(x-a);add(chunks.index(a,b,c))}}
   const alongY=()=>{while(b!==y){b+=Math.sign(y-b);add(chunks.index(a,b,c))}}
   if(order[k]){alongY();alongX()}else{alongX();alongY()}
  }
  const want=new Map(trail.map(i=>[i,0]))
  for(let k=1;k<trail.length;k++){
   const d=[0,1,2,3,4,5].find(d=>chunks.neighbor(trail[k-1],d)===trail[k])
   want.set(trail[k-1],want.get(trail[k-1])|1<<d);want.set(trail[k],want.get(trail[k])|1<<opposite[d])
  }
  edits=[];errors=0;unknown=0
  const markers=[],layers=new Set(),wrong=[],carries=registry[pipe].pipe.carries
  let built=0,joined=0
  for(const [i,links] of want){
   // 没载入的格上有什么还不知道，不能铺。
   if(!chunks.known(i)){unknown++;errors++;continue}
   const current=chunks.cells[i],item=registry[current],[x,y,z]=chunks.point(i)
   layers.add(z+1)
   const same=item?.pipe?.carries===carries,end=trail.length>1&&(i===trail[0]||i===trail.at(-1))
   const bad=!!current&&!same&&(!!item.pipe||!end)
   const merged=same?chunks.links[i]|links:links
   if(bad){wrong.push('L'+(z+1)+' ('+x+', '+y+') '+item.name);errors++}
   else if(!current){edits.push([i,pipe,links]);built++}
   else if(same&&merged!==chunks.links[i]){edits.push([i,current,merged]);joined++}
   markers.push([i,bad,bad||current&&!same?null:registry[current||pipe],merged])
  }
  blame=[...wrong,...unknown?[unknown+' 格还没载入']:[]].join('、')
  $('summary').textContent='L'+[...layers].sort((a,b)=>a-b).join(' / L')+' · 新建 '+built+' 格 · 改接 '+joined+' 格 · 冲突 '+errors
  lacking=short(registry[pipe].cost,built)
  $('draft').querySelector('p').textContent=errors?blame:lacking?'材料不足：还缺 '+lacking:price(registry[pipe].cost,built)+'松手建造 · 空格或右键加折点 · 滚轮换层'
  view.preview(markers,errors>0)
 }
 function anchor(){
  if(!active()||points.at(-1)===tip)return
  points.push(tip);turns.push(lead);lead=false;preview()
 }
 return {
  active,cancel,anchor,
  begin(id,i){
   if(!registry[id]?.pipe||i<0)return false
   pipe=id;points=[i];turns=[false];tip=i;lead=false
   $('draft').hidden=false;preview()
   return true
  },
  to(i){
   if(!active()||i<0||i===tip)return
   const [ax,ay]=chunks.point(points.at(-1)),[ox,oy]=chunks.point(tip),[x,y]=chunks.point(i)
   if(ox===ax&&oy===ay)lead=Math.abs(y-ay)>Math.abs(x-ax)
   tip=i;preview()
  },
  // 换层：当前位置落成折点，指针移到新层的同一格，中间各层补上竖直的管段。
  level(z){
   if(!active())return
   anchor()
   const [x,y]=chunks.point(tip)
   tip=chunks.index(x,y,z);preview()
  },
  commit(){
   if(!active())return
   if(errors)notify('无法铺设：'+blame)
   else if(lacking)notify('材料不足：还缺 '+lacking)
   else if(edits.length&&!send({op:'edit',edits}))notify('等待上次操作完成')
   cancel()
  },
  refresh(){if(active())preview()},
 }
}
