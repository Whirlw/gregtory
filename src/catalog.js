import {createShots} from './render/shots.js'
import {pair,SHOT} from './render/art.js'
import {itemModel,fist} from './render/items.js'
import {watch,lift,node} from './tip.js'
// 管道排在最前，设备按生产、流体、仓储、电力的顺序排，自定义模型排在最后。
const order=['pipe','miner','crusher','washer','press','kiln','assembler','pump','tank','purifier','crate','generator','transformer','station','battery']
const rank=m=>(order.indexOf(m.type)+order.length+1)%(order.length+1)
// 能摆到地图上的东西的目录：名字、说明、造价、缩略图，和合成窗口「建筑」页的格子。
// things 里每样东西：id 是内容 ID，value 是建造时用的值（机器和管道是注册表编号，舱室是它的 ID）。
// economy 为真时建造要扣库存：说明里写造价，格子上标库存够造几个。take(东西) 把它拿在手里；pin(东西,元素) 是沙盒里把它拖到了哪个元素上。
export function catalog(registry,reg,art,models,economy,take,pin){
 const amount=(id,n)=>reg.resources[id].name+' '+(reg.resources[id].unit==='ml'?n/1000+' L':n+' 件')
 const amounts=a=>Object.entries(a).map(([id,n])=>amount(id,n)).join('、')
 function detail(item){
  if(item.pipe)return (item.pipe.carries==='fluid'?'运流体 · '+item.pipe.rate/1000+' L':'运物品 · '+item.pipe.rate+' 件')+'/秒 · 拖拽铺设，不自动相连'
  // 有几个配方的机器（如石炉）按装进去的料自动挑一个，说明里列出前三个。
  const rs=Object.values(reg.recipes).filter(r=>r.machine===item.id)
  if(rs.length)return rs.slice(0,3).map(r=>(amounts(r.inputs)||'采集')+' → '+amounts(r.outputs)+' · '+r.duration_ticks/20+' 秒').join('；')+(rs.length>3?'；等 '+rs.length+' 种':'')
  if(Object.values(reg.crafts??{}).some(c=>c.station===item.id))return '手工合成的工位 · 摆在地图上，要它的配方才能做'
  const slots=Object.keys(item.slots??{})
  return slots.length?'储存 '+slots.slice(0,5).map(id=>reg.resources[id].name).join('、')+(slots.length>5?' 等 '+slots.length+' 种':''):'展示设施 · 未接入电网'
 }
 // 缩略图按界面像素渲染两种大小，小格子和大格子各一张（SHOT），行内另要 16 的。只用一件物品造的东西，那件物品没写图标时就用它的缩略图。
 const {picture,sequence,start}=createShots(models),things=[],packed=new Map()
 const shoot=(item,model,size,pad)=>picture(size,(t,c)=>t.draw(item,c,model?.(),size,pad))
 function thing(id,value,name,text,item,model,cost={},unlock=[]){
  const shots=SHOT.map(size=>shoot(item,model,size))
  const list=Object.entries(cost),[[r,n]=[]]=list
  if(list.length===1&&n===1&&!reg.resources[r].icon){art.put(r,shoot(item,model,16),shots);packed.set(r,id)}
  things.push({id,value,name,text,price:economy&&list.length&&!packed.has(r)?'造价 '+amounts(cost):'',cost:list,unlock,shots})
 }
 registry.map((m,i)=>[m,i]).slice(1).sort((a,b)=>rank(a[0])-rank(b[0])).forEach(([m,i])=>thing(m.id,i,m.name,detail(m),m,null,m.cost,m.unlock))
 for(const [id,h] of Object.entries(reg.hatches??{})){
  const fluid=h.carries==='fluid'
  thing(id,id,h.name,(fluid?'流体':'物品')+(h.mode==='in'?'输入':'输出')+' · '+(fluid?h.rate/1000+' L':h.rate+' 件')+'/秒 · 装在机器泛绿光的舱位上',null,()=>models.hatch(id),h.cost,h.unlock)
 }
 // 其余物品各有自己的小模型，同一套材质和镜头。格子里四周多空 2 个像素，底下放得下耐久条。
 for(const id in reg.resources)if(!packed.has(id)){
  let built
  const model=()=>built??=itemModel(models,art,reg.resources,id,reg.materials),kind=reg.resources[id].icon
  const swing=economy&&['pickaxe','axe','shovel'].includes(kind)?sequence((t,c,i)=>t.swing(model(),kind,c,i)):null
  art.put(id,shoot(null,model,16),SHOT.map(size=>shoot(null,model,size,2)),swing)
 }
 if(economy)art.fist=sequence((t,c,i)=>t.punch(fist(models),c,i))
 const find=id=>things.find(t=>t.id===id)
 const image=t=>pair(t.shots)
 // 库存够造几个，没有造价的是 -1。
 let held={},known=()=>true,value=-1,on=true
 const count=t=>economy&&t.cost.length?Math.min(...t.cost.map(([id,c])=>Math.floor((held[id]??0)/c))):-1
 const many=n=>n<0?'':n>99?'99+':n

 const visible=t=>t&&known(t.cost.map(([id])=>id),t.unlock)
 function draw(){
  for(const c of cells){
   const n=count(c.thing)
   c.hidden=!on||!visible(c.thing);c.lastChild.textContent=n>0?many(n):'';c.toggleAttribute('data-short',n===0);c.setAttribute('aria-pressed',c.thing.value===value)
  }
 }
 // 有库存时，能先做成物品的从手持栏摆，这里只剩直接花材料造的（默认包里没有，别的包可以这么写）。
 const cells=things.filter(t=>!economy||!t.cost.some(([r])=>packed.get(r)===t.id)).map(t=>{
  const b=document.createElement('button')
  b.className='cell';b.thing=t;b.append(image(t),node('i'));b.setAttribute('aria-label','拿起 '+t.name)
  b.onclick=()=>take(t)
  watch(b,()=>[node('b',t.name),node('span',t.text),...t.price?[node('span',t.price)]:[],node('small',economy?'点一下拿在手里':'点一下拿在手里，拖到手持栏或按数字键放进去')])
  if(!economy)lift(b,()=>image(t),at=>pin(t,at))
  return b
 })
 draw()
 return {
  cells,find,image,start,
  // 这件物品摆到地图上是什么，不能摆的是 undefined。
  packed:id=>find(packed.get(id)),
  info:v=>things.find(t=>t.value===v),
  // 有库存时还没见过材料的东西不出现：f(材料, 门槛) 由 main.js 按见过的物品判断。
  reveal(f){known=f;draw()},
  select(v){value=v;draw()},
  show(v){on=v;draw()},
  stock(next){held=next;draw()},
 }
}
