import {thumbnails} from './render/thumb.js'
const $=id=>document.getElementById(id)
const groups=[['设备',m=>m.type!=='pipe'&&m.type!=='lift'],['管道',m=>m.type==='pipe'],['立管',m=>m.type==='lift']]
// 设备页按生产、流体、仓储、电力的顺序排，自定义模型排在最后。
const order=['miner','crusher','washer','press','kiln','assembler','pump','tank','purifier','crate','generator','transformer','station','battery']
const rank=m=>(order.indexOf(m.type)+order.length+1)%(order.length+1)
// 物品栏：机器和管道按页签排成格子，点选后成为当前建造工具。
export function hotbar(registry,reg,art,models,pick){
 const amount=(id,n)=>reg.resources[id].name+' '+(reg.resources[id].unit==='ml'?n/1000+' L':n+' 件')
 const amounts=a=>Object.entries(a).map(([id,n])=>amount(id,n)).join('、')
 function detail(item){
  if(item.pipe)return amount(item.pipe.resource,item.pipe.rate)+'/秒'+(item.pipe.vertical?' · 贯通上下层':'')
  if(item.type==='pipe'||item.type==='lift')return '电网外观 · 暂不通电'
  const r=Object.values(reg.recipes).find(r=>r.machine===item.id)
  if(r)return (amounts(r.inputs)||'采集')+' → '+amounts(r.outputs)+' · '+r.duration_ticks/20+' 秒'
  const slots=Object.keys(item.slots??{})
  return slots.length?'储存 '+slots.map(id=>reg.resources[id].name).join('、'):'展示设施 · 未接入电网'
 }
 let tab=0
 const thumbs=thumbnails(models),slots=[]
 function tip(target,title,text){
  target.onpointerenter=target.onfocus=()=>{
   const b=document.createElement('b'),span=document.createElement('span')
   b.textContent=title;span.textContent=text
   $('tip').replaceChildren(b,span);$('tip').hidden=false
   // 说明框贴着物品栏上沿，左边对齐所指的格子；位置用同一缩放下的布局坐标，保持整数。
   $('tip').style.left=Math.max(4,Math.min($('dock').clientWidth-$('tip').offsetWidth-4,target.offsetLeft))+'px'
  }
  target.onpointerleave=target.onblur=()=>$('tip').hidden=true
 }
 registry.forEach((item,id)=>{
  if(!id)return
  const button=document.createElement('button'),canvas=document.createElement('canvas')
  button.className='slot';button.value=id
  button.dataset.tab=groups.findIndex(g=>g[1](item))
  button.setAttribute('aria-label',item.name);button.setAttribute('aria-pressed','false')
  thumbs.draw(item,canvas)
  button.append(canvas,document.createElement('kbd'))
  if(item.pipe)button.append(art.icon(item.pipe.resource))
  button.onclick=()=>pick(id)
  tip(button,item.name,detail(item))
  slots.push(button)
 })
 thumbs.dispose()
 slots.sort((a,b)=>rank(registry[a.value])-rank(registry[b.value]))
 $('slots').append(...slots)
 groups.forEach(([name],i)=>{
  const button=document.createElement('button')
  button.textContent=name;button.onclick=()=>show(i)
  $('tabs').append(button)
 })
 function show(i){
  tab=i
  ;[...$('tabs').children].forEach((b,j)=>b.setAttribute('aria-pressed',i===j))
  let n=0
  for(const b of slots){
   b.hidden=+b.dataset.tab!==i
   if(!b.hidden)b.querySelector('kbd').textContent=++n<10?n:n===10?0:''
  }
  $('slots').scrollLeft=0
 }
 show(0)
 tip($('inspect'),'查看','点选设备查看库存与端口 · Q')
 tip($('remove'),'拆除','点选要拆掉的设备或管段 · X')
 tip($('undo'),'撤销','回退上一批建拆 · Ctrl+Z')
 $('inspect').onclick=()=>pick('inspect')
 $('remove').onclick=()=>pick(0)
 return {
  select(tool){
   $('inspect').setAttribute('aria-pressed',tool==='inspect')
   $('remove').setAttribute('aria-pressed',tool===0)
   for(const b of slots){
    b.setAttribute('aria-pressed',+b.value===tool)
    if(+b.value===tool&&+b.dataset.tab!==tab)show(+b.dataset.tab)
   }
  },
  // 数字键选当前页签的第 n 个。
  key(n){slots.filter(b=>!b.hidden)[n]?.click()},
 }
}
