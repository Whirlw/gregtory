const $=id=>document.getElementById(id)
const names=['东 +X','南 +Y','西 −X','北 −Y','上 +Z','下 −Z']
const modes=['关闭','输入','输出','双向']
function row(parent,title,value,icon){
 const div=document.createElement('div'),span=document.createElement('span')
 span.textContent=value;div.append(...icon?[icon]:[],title,span);parent.append(div)
}
export function inspector(reg,send,art){
 let latest
 const name=r=>reg.resources[r].name
 const amount=(id,n)=>reg.resources[id].unit==='ml'?n/1000+' L':n+' 件'
 names.forEach((s,i)=>$('face').add(new Option(s,i)))
 function face(){
  const p=latest.ports[+$('face').value]
  $('mode').value=p?.mode??0
  $('resource').value=p?.resource??Object.keys(latest.slots)[0]
  $('rate').value=p?.rate??16
 }
 $('ports').onclick=()=>{
  $('portList').replaceChildren()
  latest.ports.forEach((p,i)=>row($('portList'),names[i],p?name(p.resource)+' · '+modes[p.mode]+' · '+amount(p.resource,p.rate)+'/秒':'关闭',p&&art.icon(p.resource)))
  $('resource').replaceChildren(...Object.keys(latest.slots).map(r=>new Option(name(r),r)))
  face();$('config').showModal()
 }
 $('face').onchange=face
 $('apply').onclick=()=>{
  const rate=+$('rate').value,mode=+$('mode').value
  if(mode&&(!rate||!$('rate').reportValidity()))return
  const config=mode?{mode,rate,resource:$('resource').value}:null
  if(send({op:'port',index:latest.index,face:+$('face').value,config}))$('config').close()
 }
 $('stop').onclick=()=>send({op:'stop',index:latest.index})
 return (s,item)=>{
  latest=s
  $('device').hidden=!item||!s.slots
  if($('device').hidden)return
  const j=s.job
  $('title').textContent=item.name
  $('progress').hidden=!j
  $('ports').hidden=!Object.keys(s.slots).length
  $('stop').hidden=!j
  $('stop').textContent=s.stopped?'恢复生产':'本批后停机'
  $('inventory').replaceChildren()
  for(const [id,slot] of Object.entries(s.slots)){
   row($('inventory'),name(id),amount(id,slot.stock)+' / '+amount(id,slot.cap)+(slot.reserved?' · 预留 '+amount(id,slot.reserved):''),art.icon(id))
  }
  let status='库存'
  if(j){
   $('progress').value=j.remaining?1-j.remaining/j.duration:0
   const [reason,id,n]=j.reason||[]
   status=j.remaining?(s.stopped?'收尾中':'加工中')+' · 剩 '+(j.remaining/20).toFixed(1)+' 秒':s.stopped?'已停机':reason?(reason==='blocked'?'空间不足 · ':'缺少 ')+name(id)+' '+amount(id,n):'准备开工'
   status+=' · '+j.batches+' 批'
  }else if(item.pipe){
   const fluid=item.pipe.carries==='fluid',show=n=>fluid?n/1000+' L':n+' 件'
   status=(fluid?'运流体':'运物品')+' · '+show(item.pipe.rate)+'/秒'
   row($('inventory'),'上次调度',show(s.flow))
  }else if(!Object.keys(s.slots).length)status='展示设施 · 未接入电网'
  $('state').textContent=status
  const links=names.filter((_,i)=>s.mask&(1<<i))
  $('faces').textContent=links.length?'已接通　'+links.join('　'):item.pipe?'还没接通任何一面':'无相容连接'
 }
}
