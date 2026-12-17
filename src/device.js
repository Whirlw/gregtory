const $=id=>document.getElementById(id)
const names=['东 +X','南 +Y','西 −X','北 −Y','上 +Z','下 −Z']
const modes=['关闭','输入','输出','双向']
function row(parent,title,value,icon){
 const div=document.createElement('div'),span=document.createElement('span')
 span.textContent=value;div.append(...icon?[icon]:[],title,span);parent.append(div)
}
// held() 返回工厂库存（资源 ID 到数量），沙盒里是 null：有库存时物品后面跟「取」「放」按钮。room(id) 是库存还放得下几件。
export function inspector(reg,send,art,chunks,held,room){
 // spots 是面板里能配置的位置：没有舱位的机器是锚点格的六个面，有舱位的机器是它的各个舱位。
 let latest,spots=[],socketed=false,shown
 const hatches=reg.hatches??{}
 // 端口不写资源就是通用物品口：这台机器有槽位的物品都走它。
 const name=r=>r?reg.resources[r].name:'任意物品'
 const amount=(id,n)=>id&&reg.resources[id].unit==='ml'?n/1000+' L':n+' 件'
 const carries=id=>reg.resources[id].unit==='ml'?'fluid':'item'
 // 多格机器的状态里 ports 是 [格, 六面] 的列表，单格是六面数组。
 const port=(cell,face)=>(Array.isArray(latest.ports[0])?latest.ports.find(p=>p[0]===cell)?.[1]:latest.ports)?.[face]
 const spot=()=>spots[$('face').selectedIndex]
 // 多格机器的位置标出所在占地格相对锚点的偏移。
 function label({cell,face}){
  if(cell===latest.anchor)return names[face]
  const a=chunks.point(latest.anchor),c=chunks.point(cell)
  return names[face]+' · 格 ('+c.map((v,k)=>v-a[k]).join(', ')+')'
 }
 function face(){
  const s=spot(),p=port(s.cell,s.face),def=hatches[s.hatch],slots=Object.keys(latest.slots)
  $('hatchRow').hidden=!socketed
  if(socketed){
   const allowed=s.accepts??Object.keys(hatches)
   $('hatch').replaceChildren(new Option('空舱位',''),...allowed.map(id=>new Option(hatches[id].name,id)))
   $('hatch').value=s.hatch??'';$('hatch').disabled=s.builtin
  }
  // 舱室定死了方向和资源种类：模式只留关闭和舱室的方向，资源只列单位相符的。
  const fixed=def&&(def.mode==='in'?1:2)
  for(const o of $('mode').options)o.disabled=socketed&&+o.value!==0&&+o.value!==fixed
  const fit=def?slots.filter(r=>carries(r)===def.carries):slots
  const loose=(!def||def.carries==='item')&&slots.some(r=>carries(r)==='item')
  $('resource').replaceChildren(...loose?[new Option(name(),'')]:[],...fit.map(r=>new Option(name(r),r)))
  $('mode').value=p?.mode??0
  $('resource').value=p?p.resource??'':fit[0]
  $('rate').value=p?.rate??def?.rate??16
  $('rate').max=def?.rate??4294967295
 }
 $('ports').onclick=()=>{
  $('portList').replaceChildren()
  for(const s of spots){
   const p=port(s.cell,s.face),text=p?name(p.resource)+' · '+modes[p.mode]+' · '+amount(p.resource,p.rate)+'/秒':'关闭'
   row($('portList'),label(s),socketed?(s.hatch?hatches[s.hatch].name+(s.builtin?'（自带）':'')+' · '+text:'空舱位'):text,p?.resource&&art.icon(p.resource))
  }
  $('face').replaceChildren(...spots.map(s=>new Option(label(s),s.face+(s.cell===latest.anchor?'':'@'+s.cell))))
  $('configTitle').textContent=socketed?'舱室':'六面端口'
  $('configNote').textContent=socketed?'端口只开在装了舱室的舱位上。自带的舱室不能拆换，方向由舱室决定。':'方向以世界坐标为准。双向端口共享收发额度。'
  face();$('config').showModal()
 }
 $('face').onchange=face
 $('apply').onclick=()=>{
  const s=spot()
  if(socketed){
   // 换了舱室就只发装拆，端口由核心按舱位默认值配好；没装舱室的舱位没有端口可配。
   const want=$('hatch').value||null
   if(!s.builtin&&want!==(s.hatch??null)){
    if(send({op:'hatch',index:s.cell,face:s.face,hatch:want}))$('config').close()
    return
   }
   if(!s.hatch)return $('config').close()
  }
  const rate=+$('rate').value,mode=+$('mode').value
  if(mode&&(!rate||!$('rate').reportValidity()))return
  const config=mode?{mode,rate,...$('resource').value&&{resource:$('resource').value}}:null
  if(send({op:'port',index:s.cell,face:s.face,config}))$('config').close()
 }
 $('stop').onclick=()=>send({op:'stop',index:latest.index})
 return (s,item)=>{
  latest=s
  $('device').hidden=!item||!s.slots
  if($('device').hidden)return
  const j=s.job
  s.anchor??=s.index
  socketed=!!item.sockets
  spots=socketed?s.sockets??[]:names.map((_,face)=>({cell:s.anchor,face}))
  $('title').textContent=item.name
  $('progress').hidden=!j
  $('ports').hidden=!Object.keys(s.slots).length||!spots.length
  $('ports').textContent=socketed?'舱室':'六面端口'
  $('stop').hidden=!j
  $('stop').textContent=s.stopped?'恢复生产':'本批后停机'
  // 状态每秒来几次：行只在换了设备或库存开关变了时重建，平时只改数字，免得按钮在按下和松开之间被换掉。
  const ids=Object.keys(s.slots),bag=held(),key=s.anchor+' '+ids+' '+!!bag
  if(key!==shown||item.pipe){
   shown=key;$('inventory').replaceChildren()
   for(const id of ids){
    row($('inventory'),name(id),'',art.icon(id))
    if(bag&&reg.resources[id].unit==='item')for(const [op,text,label] of [['take','取','取出到库存'],['put','放','从库存放入']]){
     const b=document.createElement('button')
     b.textContent=text;b.value=op;b.title=label;b.setAttribute('aria-label',label+' '+name(id))
     b.onclick=()=>send({op,index:latest.anchor,resource:id})
     $('inventory').lastChild.append(b)
    }
   }
  }
  ids.forEach((id,k)=>{
   const slot=s.slots[id],div=$('inventory').children[k]
   div.querySelector('span').textContent=amount(id,slot.stock)+' / '+amount(id,slot.cap)+(slot.reserved?' · 预留 '+amount(id,slot.reserved):'')
   for(const b of div.querySelectorAll('button'))b.disabled=b.value==='take'?!slot.stock||!room(id):!bag[id]||slot.stock+slot.reserved>=slot.cap
  })
  let status='库存'
  if(j){
   $('progress').value=j.remaining?1-j.remaining/j.duration:0
   const [reason,id,n]=j.reason||[]
   status=j.remaining?(s.stopped?'收尾中':'加工中')+' · 剩 '+(j.remaining/20).toFixed(1)+' 秒':s.stopped?'已停机':reason?(reason==='blocked'?'空间不足 · ':'缺少 ')+name(id)+' '+amount(id,n):'准备开工'
   status+=' · '+j.batches+' 批'
  }else if(item.pipe){
   const fluid=item.pipe.carries==='fluid',show=n=>fluid?n/1000+' L':n+' 件'
   status=(fluid?'运流体':'运物品')+' · '+show(item.pipe.rate)+'/秒'
   if(s.flow!==undefined)row($('inventory'),'上次调度',show(s.flow))
  }else if(!Object.keys(s.slots).length)status='展示设施 · 未接入电网'
  $('state').textContent=status
  // 多格机器把各占地格的连接掩码并起来看。
  const mask=s.masks?s.masks.reduce((m,[,v])=>m|v,0):s.mask
  const links=names.filter((_,i)=>mask&(1<<i))
  $('faces').textContent=links.length?'已接通　'+links.join('　'):item.pipe?'还没接通任何一面':'无相容连接'
 }
}
