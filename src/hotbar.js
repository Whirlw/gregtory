import {thumbnails} from './render/thumb.js'
const $=id=>document.getElementById(id)
// 管道排在最前，设备按生产、流体、仓储、电力的顺序排，自定义模型排在最后。
const order=['pipe','miner','crusher','washer','press','kiln','assembler','pump','tank','purifier','crate','generator','transformer','station','battery']
const rank=m=>(order.indexOf(m.type)+order.length+1)%(order.length+1)
// 物品栏：管道、机器和舱室排成一排格子，点选后进入建造模式并成为当前要建的东西。
// 机器的格子值是注册表里的编号，舱室的是它的 ID。
export function hotbar(registry,reg,art,models,pick){
 const amount=(id,n)=>reg.resources[id].name+' '+(reg.resources[id].unit==='ml'?n/1000+' L':n+' 件')
 const amounts=a=>Object.entries(a).map(([id,n])=>amount(id,n)).join('、')
 function detail(item){
  if(item.pipe)return (item.pipe.carries==='fluid'?'运流体 · '+item.pipe.rate/1000+' L':'运物品 · '+item.pipe.rate+' 件')+'/秒 · 拖拽铺设，不自动相连'
  const r=Object.values(reg.recipes).find(r=>r.machine===item.id)
  if(r)return (amounts(r.inputs)||'采集')+' → '+amounts(r.outputs)+' · '+r.duration_ticks/20+' 秒'
  const slots=Object.keys(item.slots??{})
  return slots.length?'储存 '+slots.map(id=>reg.resources[id].name).join('、'):'展示设施 · 未接入电网'
 }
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
 function slot(id,name,text,item,model){
  const button=document.createElement('button'),canvas=document.createElement('canvas')
  button.className='slot';button.value=id
  button.setAttribute('aria-label',name);button.setAttribute('aria-pressed','false')
  thumbs.draw(item,canvas,model)
  button.append(canvas,document.createElement('kbd'))
  button.onclick=()=>pick(id)
  tip(button,name,text)
  slots.push(button)
 }
 registry.forEach((item,id)=>{if(id)slot(id,item.name,detail(item),item)})
 slots.sort((a,b)=>rank(registry[a.value])-rank(registry[b.value]))
 for(const [id,h] of Object.entries(reg.hatches??{})){
  const fluid=h.carries==='fluid'
  slot(id,h.name,(fluid?'流体':'物品')+(h.mode==='in'?'输入':'输出')+' · '+(fluid?h.rate/1000+' L':h.rate+' 件')+'/秒 · 装在机器泛绿光的舱位上',null,models.hatch(id))
 }
 thumbs.dispose()
 $('slots').append(...slots)
 slots.forEach((b,n)=>b.querySelector('kbd').textContent=n<9?n+1:n===9?0:'')
 return {
  select(tool){for(const b of slots)b.setAttribute('aria-pressed',b.value===String(tool))},
  // 数字键选第 n 格。
  key(n){slots[n]?.click()},
 }
}
