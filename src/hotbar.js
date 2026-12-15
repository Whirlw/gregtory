import {thumbnails} from './render/thumb.js'
const $=id=>document.getElementById(id)
// 管道排在最前，设备按生产、流体、仓储、电力的顺序排，自定义模型排在最后。
const order=['pipe','miner','crusher','washer','press','kiln','assembler','pump','tank','purifier','crate','generator','transformer','station','battery']
const rank=m=>(order.indexOf(m.type)+order.length+1)%(order.length+1)
// 物品栏：管道、机器和舱室排成一排格子，点选后进入建造模式并成为当前要建的东西。
// 机器的格子值是注册表里的编号，舱室的是它的 ID。
// economy 为真时建造要扣库存：说明里写造价，格子上标库存够造几个。
export function hotbar(registry,reg,art,models,pick,economy){
 const amount=(id,n)=>reg.resources[id].name+' '+(reg.resources[id].unit==='ml'?n/1000+' L':n+' 件')
 const amounts=a=>Object.entries(a).map(([id,n])=>amount(id,n)).join('、')
 function detail(item){
  if(item.pipe)return (item.pipe.carries==='fluid'?'运流体 · '+item.pipe.rate/1000+' L':'运物品 · '+item.pipe.rate+' 件')+'/秒 · 拖拽铺设，不自动相连'
  // 有几个配方的机器（如石炉）按装进去的料自动挑一个，说明里都列出来。
  const rs=Object.values(reg.recipes).filter(r=>r.machine===item.id)
  if(rs.length)return rs.map(r=>(amounts(r.inputs)||'采集')+' → '+amounts(r.outputs)+' · '+r.duration_ticks/20+' 秒').join('；')
  if(Object.values(reg.crafts??{}).some(c=>c.station===item.id))return '手工合成的工位 · 摆在地图上，要它的配方才能做'
  const slots=Object.keys(item.slots??{})
  return slots.length?'储存 '+slots.map(id=>reg.resources[id].name).join('、'):'展示设施 · 未接入电网'
 }
 const price=cost=>economy&&Object.keys(cost??{}).length?' · 造价 '+amounts(cost):''
 const thumbs=thumbnails(models),small=thumbnails(models,16),slots=[]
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
 function slot(id,name,text,item,model,cost,unlock){
  const button=document.createElement('button'),canvas=document.createElement('canvas')
  button.className='slot';button.value=id
  button.setAttribute('aria-label',name);button.setAttribute('aria-pressed','false')
  thumbs.draw(item,canvas,model)
  button.append(canvas,document.createElement('kbd'),document.createElement('i'))
  button.onclick=()=>pick(id)
  button.cost=Object.entries(cost??{});button.unlock=unlock??[]
  // 造价只是一件同名物品的机器：这件物品没写图标时，图标就是这台机器的缩略图。
  const [[r,n]=[]]=button.cost
  if(item&&button.cost.length===1&&n===1&&!reg.resources[r].icon){
   const c=document.createElement('canvas')
   small.draw(item,c);art.put(r,c)
  }
  tip(button,name,text+price(cost))
  slots.push(button)
 }
 registry.forEach((item,id)=>{if(id)slot(id,item.name,detail(item),item,null,item.cost,item.unlock)})
 slots.sort((a,b)=>rank(registry[a.value])-rank(registry[b.value]))
 for(const [id,h] of Object.entries(reg.hatches??{})){
  const fluid=h.carries==='fluid'
  slot(id,h.name,(fluid?'流体':'物品')+(h.mode==='in'?'输入':'输出')+' · '+(fluid?h.rate/1000+' L':h.rate+' 件')+'/秒 · 装在机器泛绿光的舱位上',null,models.hatch(id),h.cost,h.unlock)
 }
 thumbs.dispose();small.dispose()
 $('slots').append(...slots)
 // 数字键按看得见的格子编号。
 const number=()=>slots.filter(b=>!b.hidden).forEach((b,n)=>b.querySelector('kbd').textContent=n<9?n+1:n===9?0:'')
 number()
 return {
  // 有库存时还没见过材料的东西不出现：known(材料, 门槛) 由 main.js 按见过的物品判断。
  reveal(known){
   for(const b of slots)b.hidden=!known(b.cost.map(([id])=>id),b.unlock)
   number()
  },
  select(tool){for(const b of slots)b.setAttribute('aria-pressed',b.value===String(tool))},
  // 库存变了：重算每格够造几个。没有造价的东西不标数。
  stock(held){
   for(const b of slots){
    const n=b.cost.length?Math.min(...b.cost.map(([id,c])=>Math.floor((held[id]??0)/c))):-1
    b.querySelector('i').textContent=n<0?'':n>99?'99+':n
    b.toggleAttribute('data-short',n===0)
   }
  },
  // 数字键选第 n 格。
  key(n){slots.filter(b=>!b.hidden)[n]?.click()},
 }
}
