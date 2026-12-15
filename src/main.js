import {grid} from './pixel.js'
import {connect} from './runtime/client.js'
import {createView} from './render/view.js'
import {createModels} from './render/models.js'
import {loadArt} from './render/art.js'
import {bind} from './input.js'
import {loadLab} from './lab.js'
import {planner} from './route.js'
import {inspector} from './device.js'
import {hotbar} from './hotbar.js'
import {conjurer} from './creative.js'
import {createSound} from './sound.js'
import {ambient} from './ambient.js'
import {wheel} from './wheel.js'
import * as icons from './icons.js'
import './style.css'

const $=id=>document.getElementById(id)
const fail=e=>{$('message').textContent=e.message;throw e}
const {size,registry,packs,scenario,reg,world}=await loadLab().catch(fail)
const art=await loadArt(reg.resources).catch(fail)
const models=createModels(art,reg.resources,reg.hatches)
// 网址带 ?debug 时在左上角显示镜头参数，点一下复制；带 pose=转角,俯角,缩放,x,y 时按它还原镜头。用来把出问题的那一帧原样交给别人复现。
// 带 ?lab 时是材质测试场景（src/swatch.js）：同一套渲染和镜头，地上摆材质试样，不连模拟、不碰本机存档。
const query=new URLSearchParams(location.search),lab=query.has('lab'),debug=query.has('debug')&&document.body.appendChild(Object.assign(document.createElement('div'),{id:'pose',title:'点击复制'}))
if(debug){
 debug.style.cssText='position:fixed;left:8px;top:76px;z-index:9;padding:4px;overflow:auto;font:inherit;color:#c5c9d2;background:#1c1f26;border:1px solid #3f4551;cursor:pointer;white-space:pre;text-align:left'
 debug.onclick=()=>navigator.clipboard?.writeText(debug.dataset.pose)
}
// 镜头参数下面是各遍的读数（见 view.js 的 createMeter）：每遍一行，列是绘制次数、三角形、最近一次和最近 60 次里最长的毫秒数。
// 最后是阴影图和整个画面的重画次数：画面静止时两个数都不该涨，看着流体时画面每秒约 10 次、阴影图不动。
const probe=debug&&(()=>{
 const el=(tag,parent,text='')=>parent.appendChild(Object.assign(document.createElement(tag),{textContent:text}))
 const pose=el('div',debug),title=el('div',debug),grid=el('div',debug),foot=el('div',debug)
 title.style.marginTop='4px';grid.style.cssText='display:grid;grid-template-columns:repeat(5,auto);justify-content:start;column-gap:12px;text-align:right'
 for(const h of ['','绘制','三角形','最近','最高'])el('span',grid,h)
 const cells=['编号缓冲','阴影图','主画面','叠加层','网格和虚影','整帧','CPU'].map(name=>{
  const row=[el('span',grid,name),el('span',grid),el('span',grid),el('span',grid),el('span',grid)]
  row[0].style.textAlign='left'
  return row
 })
 grid.firstChild.style.textAlign='left'
 const ms=v=>v==null?'-':v.toFixed(2),k=n=>n>=1e4?Math.round(n/1e3)+'k':n
 // 面板不盖右边的层级栏和底下的物品栏（手机横屏时放不下）：超出的部分截掉，可以滚动。
 const fit=()=>{const f=v=>Math.max(24,Math.floor(v/4)*4)+'px',u=document.body.getBoundingClientRect().width/document.body.offsetWidth;debug.style.maxWidth=f($('levels').getBoundingClientRect().left/u-12);debug.style.maxHeight=f($('dock').getBoundingClientRect().top/u-80)}
 const watch=new ResizeObserver(fit);watch.observe(document.body);watch.observe($('dock'))
 return Object.assign(o=>{
  title.textContent='计时：'+(o.gpu?'GPU 查询':'finish 估算')+'，毫秒'
  o.rows.forEach((r,i)=>{
   const c=cells[i]
   if(i===6)for(const s of c)s.hidden=!o.gpu
   c[1].textContent=i<6?r.calls:'';c[2].textContent=i<6?k(r.tris):''
   c[3].textContent=i===1&&!o.shadow.drawn?'未重画':ms(r.last);c[4].textContent=ms(r.max)
  })
  foot.textContent='阴影图共重画 '+o.shadow.count+' 次\n画面共重画 '+o.paints+' 次，最近 1 秒 '+o.recent+' 次'
 },{pose})
})()
// 地面：场景里每格一种地板。kinds 是数据包里的地板（带上 id），cells 是每格的地板在 kinds 里的下标；没有地面的场景是 undefined。
const land=scenario.floor&&{kinds:Object.entries(reg.floors).map(([id,f])=>({...f,id})),cells:Uint8Array.from(scenario.floor.rows.join(''),c=>Object.keys(reg.floors).indexOf(scenario.floor.legend[c]))}
const view=createView($('map'),size,registry,art,models,calls=>{
 $('calls').textContent=calls+' 次绘制'
 if(!debug||!view)return
 const [a,t,z,x,y,w,h]=view.pose()
 debug.dataset.pose='pose='+[a,t,z,x,y].map(v=>+v.toFixed(5)).join()+' 画布='+w+'x'+h+' dpr='+devicePixelRatio
 probe.pose.textContent='转角 '+a.toFixed(4)+'  俯角 '+t.toFixed(4)+'\n缩放 '+(+z.toFixed(4))+'  中心 '+x.toFixed(2)+','+y.toFixed(2)+'\n画布 '+(+w.toFixed(1))+'×'+(+h.toFixed(1))+'  dpr '+devicePixelRatio
},probe,land)
if(query.has('pose'))view.pose(query.get('pose').split(',').map(Number))
const {state,chunks}=view
// 本机设置，和存档分开存：动画开关（流体流动、指示灯闪烁）、物流线路层的开关和音量。动画没存过时默认开，系统要求减少动态效果时默认关。
// 测试场景里按钮收起，由面板上自己的开关管（见 swatch.js）。
const prefs='factory.settings.v1',settings=(()=>{try{return JSON.parse(localStorage.getItem(prefs))??{}}catch{return {}}})()
const keep=()=>{try{localStorage.setItem(prefs,JSON.stringify(settings))}catch{}}
const sound=createSound(settings.sound={on:true,all:80,music:60,ui:60,world:80,...settings.sound},keep)
const din=lab?null:ambient(sound,view,registry,reg,land)
function motion(on){
 $('motion').setAttribute('aria-pressed',on)
 if(!lab)view.animate(on)
}
motion(settings.motion??!matchMedia('(prefers-reduced-motion: reduce)').matches)
$('motion').onclick=()=>{
 settings.motion=$('motion').getAttribute('aria-pressed')!=='true'
 keep();sound.cue(settings.motion?'on':'off')
 motion(settings.motion)
}
// 物流线路层（管道上的线、节点和排队的圆点）是按需打开的辅助视图，默认关。
function routes(on){
 $('flows').setAttribute('aria-pressed',on)
 view.routes(on)
}
routes(!!settings.flows)
$('flows').onclick=()=>{
 settings.flows=$('flows').getAttribute('aria-pressed')!=='true'
 keep();sound.cue(settings.flows?'on':'off')
 routes(settings.flows)
}
// 沙盒里三种模式：修改（看设备、改端口和管道连接）、建造（放物品栏里选中的东西）、破坏（拆除），Tab 按此顺序循环。
// 有库存的场景里模式跟着手里的东西走：空手只能查看，物品栏里选中的东西是建造，工具各有各的模式：
// 斧和镐能采集也能拆，扳手能拆除也能改接。
const economy=!!scenario.stock
const order=['modify','build','destroy'],names=economy?{modify:'查看',build:'建造',destroy:'拆除',link:'改接',gather:'采集'}:{modify:'修改',build:'建造',destroy:'破坏'}
// rot 是待放置机器的朝向：俯视顺时针转过几个 90°，管道不转。
// item 是物品栏里选中的东西：机器和管道是注册表编号，舱室是它的 ID（字符串），没选是 0。
// hand 是手里那种工具的资源 ID，空手是 null。同种有几把时先用最旧的。
let ready=false,mode='modify',item=0,hovered=-1,dialing=false,rot=0,hand=null
const hatch=()=>typeof item==='string'?reg.hatches[item]:null
const works=id=>reg.resources[id]?.tool?.works??[]
// 资源点：spot(i) 是这格上的资源点定义，没有是 undefined。classes 是地图上出现的资源点类型，能对付其中之一的工具才有采集模式。
const buried=i=>chunks.rock(i)&&!chunks.bare(i)
const spot=i=>chunks.spot(i),classes=new Set(Object.values(reg.spots??{}).map(s=>s.class))
const avail=()=>!economy?order:item?['build']:!hand?['modify']:[...works(hand).some(c=>classes.has(c))?['gather']:[],'destroy',...works(hand).includes('machine')?['link']:[]]
// 对付这种类型要用哪几种工具，写进提示里。
const toolFor=kind=>Object.values(reg.resources).filter(r=>r.tool?.works.includes(kind)).map(r=>r.name).join('或')||'别的工具'
// 查看和改接都能点选设备；连接圆盘在沙盒里归修改模式，有库存时只归改接。
const look=()=>mode==='modify'||mode==='link',dial=()=>economy?mode==='link':mode==='modify'
const hints={look:'点设备看库存和端口，取放物品　空手能慢慢摘树　采集、拆除和改接要从工具栏拿工具',gather:'左键点树、石头或矿点开始采，工具越好越快，采完耗一点耐久　Tab 换模式　右键放下工具',wreck:'左键拆除，每次耗一点耐久　Tab 换模式　右键放下工具',link:'点管道后朝六个方向拖动，改那一面的连接　Tab 换模式　右键放下工具',hatch:'点泛绿光的面装上舱室　拆换在机器的舱室面板里　右键退出',build:'左键放置　R 旋转　拖拽铺管　空格折点　滚轮或 E/Q 换层　右键退出',destroy:'左键拆除　右键退出',modify:'点设备看库存和端口　点管道后朝六个方向拖动，改那一面的连接'}
// 哪些层建了东西，给层级条用。只在世界变了之后重数一遍。
let storeys=null
function sync(){
 // 八层以内的世界，层级图标一层一块板，不标层号：当前层亮蓝，下层亮，上层显示时暗、隐藏时更暗。
 // 更高的世界换成层号加一根层级条，条上点哪儿跳到哪层。
 const {layer}=state,level=$('level'),tall=size[2]>8
 if(tall&&!storeys){
  storeys=Array(size[2]).fill(false)
  const area=size[0]*size[1]
  chunks.cells.forEach((c,i)=>{if(c)storeys[Math.floor(i/area)]=true})
 }
 level.classList.toggle('tall',tall)
 level.innerHTML=tall?'<span>'+(layer+1)+'</span>'+icons.gauge(storeys,layer):icons.stack(Array.from({length:size[2]},(_,z)=>z===layer?'#60cdff':z<layer?'#8a909d':state.above?'#555c6b':'#353a45'))
 level.dataset.layer=layer+1;level.setAttribute('aria-label','当前层 L'+(layer+1))
 $('up').disabled=layer>=size[2]-1;$('down').disabled=layer<=0
 $('above').setAttribute('aria-pressed',!!state.above)
 const i=state.selected,far=i>=0&&chunks.point(i)[2]!==layer
 // 选中的东西在别的层：状态栏那行字可以点，点了跳到它那层（F 也行）。
 $('info').classList.toggle('far',far);$('info').title=far?'F 或点这里，跳到这一层':''
 if(i>=0){
  const [x,y,z]=chunks.point(i)
  $('info').textContent=(z===state.layer?'':'已选 · ')+(registry[chunks.cells[i]]?.name??'空格')+' · L'+(z+1)+'  ('+x+', '+y+')'
 }else $('info').textContent=look()?'点选设备或管道':mode==='gather'?'点选要采集的资源点':mode==='destroy'?'点选要拆除的设备或管道':hatch()?'安装 '+hatch().name:item?'放置 '+registry[item].name:'从物品栏选要建的东西'
 view.draw()
}
// 每个场景一份存档：沙盒车间用原来的键，其他场景在后面接场景名。
const storage='factory.local.v1'+(world==='workshop'?'':'.'+world)
// 工厂库存：资源 ID 到数量，建造从这里扣、拆除退回这里。沙盒里一直是 null，建造不要钱。
// 库存按格子算：每种物品每满一堆占一格，零头再占一格，格数有上限。格子自动排，不能手摆。
// 工具不成堆，一把占一格；wear 是每种工具各把还剩的耐久，最旧的在前。
let stock=null,held,used=0,wear={}
const slots=scenario.slots??24,pile=id=>reg.resources[id].tool?1:reg.resources[id].stack??64
// 这种物品还放得下几件：补满它最后一堆，再加上所有空格。
const room=id=>(slots-used)*pile(id)+(pile(id)-(stock[id]??0)%pile(id))%pile(id)
// 工具的图标是界面像素图标，按物品的主色上色；图集里没有工具的贴图。
function sign(id){
 const r=reg.resources[id],svg=icons.tools[r.icon]
 if(!svg)return art.icon(id)
 const s=document.createElement('span')
 s.className='icon';s.innerHTML=svg;s.style.color='#'+(r.tint??0xc5c9d2).toString(16).padStart(6,'0')
 return s
}
// 耐久条：满的时候 24 像素，按 4 像素一档缩短。
function gauge(id,left){
 const u=document.createElement('u'),part=left/reg.resources[id].tool.uses
 u.style.width=Math.max(1,Math.ceil(part*6))*4+'px';u.toggleAttribute('data-low',part<=.25)
 return u
}
// 工具栏：四格，记的是工具的种类，存在本机。在库存里点工具把它放进来或拿下去；点工具栏的格子把它拿在手里，再点一次放下。
const beltKey=storage+'.belt'
let belt=(()=>{try{return JSON.parse(localStorage.getItem(beltKey))??[]}catch{return []}})().filter(id=>reg.resources[id]?.tool)
function stow(id){
 if(!works(id).length)return notify(reg.resources[id].name+'只在合成时用，不用拿在手里')
 if(belt.includes(id)){belt=belt.filter(b=>b!==id);if(hand===id)grab(id)}
 else if((belt=belt.filter(b=>stock[b])).length<4)belt.push(id)
 else return notify('工具栏满了，先拿下一把')
 sound.cue('pick')
 try{localStorage.setItem(beltKey,JSON.stringify(belt))}catch{}
 held='';ledger(stock)
}
function strap(){
 if(!stock)return
 // 用坏了、库存里已经没有的工具不显示，但仍记着：读档或再做一把时它回到原来的格子；放新工具时才腾掉。
 const shown=belt.filter(id=>stock[id])
 $('tools').hidden=false
 $('tools').replaceChildren(...Array.from({length:4},(_,k)=>{
  const b=document.createElement('button'),id=shown[k]
  b.className='cell';b.disabled=!id
  if(!id){b.setAttribute('aria-label','空的工具格');return b}
  const r=reg.resources[id],i=document.createElement('i'),left=wear[id]?.[0]??r.tool.uses
  i.textContent=stock[id]>1?stock[id]:''
  b.append(sign(id),i,gauge(id,left))
  b.setAttribute('aria-label',r.name);b.setAttribute('aria-pressed',hand===id)
  b.title=r.name+' · 耐久 '+left+' / '+r.tool.uses
  b.onclick=()=>grab(id)
  return b
 }))
}
function grab(id){
 sound.cue(hand===id?'drop':'pick')
 hand=hand===id?null:id;item=0
 pick(avail()[0],0,true)
}
function ledger(next,worn){
 if(!next)return
 stock=next;wear=worn??wear;bar.stock(stock);mint?.stock(stock)
 const text=JSON.stringify([stock,wear])
 if(text===held)return
 held=text;$('bag').hidden=false
 const cells=[]
 for(const [id,n] of Object.entries(stock)){
  if(reg.resources[id].tool)for(const left of wear[id]??[])cells.push([id,left,n])
  else for(let left=n;left>0;left-=pile(id))cells.push([id,Math.min(left,pile(id)),n])
 }
 used=cells.length
 const note=()=>$('stockNote').textContent='已用 '+used+' / '+slots+' 格'
 $('stockList').replaceChildren(...Array.from({length:Math.max(slots,used)},(_,k)=>{
  const b=document.createElement('button'),c=cells[k]
  b.className='cell';b.disabled=!c
  if(!c)return b
  const [id,n,total]=c,i=document.createElement('i'),name=reg.resources[id].name,tool=reg.resources[id].tool
  if(tool){
   // 工具格：图标下面是耐久条，点一下放进工具栏或拿下来。
   const on=belt.includes(id)
   b.append(sign(id),gauge(id,n));b.setAttribute('aria-label',name+' 耐久 '+n+' / '+tool.uses);b.setAttribute('aria-pressed',on)
   b.onclick=()=>stow(id)
   b.onpointerenter=b.onfocus=()=>$('stockNote').textContent=name+' 耐久 '+n+' / '+tool.uses+'，点一下'+(on?'从工具栏拿下':'放进工具栏')
   b.onpointerleave=b.onblur=note
   return b
  }
  i.textContent=n;b.append(art.icon(id),i);b.setAttribute('aria-label',name+' '+n+' 件')
  // 格子里只有图标和数量，指到或点到时在下面写出名字和总数。
  b.onpointerenter=b.onfocus=()=>$('stockNote').textContent=name+' 共 '+total+' 件'
  b.onpointerleave=b.onblur=note
  return b
 }))
 note();plan.refresh();recipes()
 // 手里的工具用坏了又没有第二把：回到空手。
 if(hand&&!stock[hand])pick('modify',0)
 else strap()
}
// 见过的物品：有库存时，机器、舱室和配方要等它的材料里有一样进过库存才出现，数据包写的门槛（unlock）要全都进过。
// 沙盒里 seen 一直是 null，什么都不藏；创造模式也不藏。
// 门槛也可以是任务树里完成了的任务（done）。
let seen=null,learned,done=new Set
const known=(materials,gates=[])=>!seen||scenario.creative||gates.every(id=>seen.has(id)||done.has(id))&&(!materials.length||materials.some(id=>seen.has(id)))
const craftable=c=>known([...Object.keys(c.inputs),...c.tools??[]],c.unlock)
function learn(list,q=[...done]){
 if(!list||list.length===seen?.size&&q.length===done.size)return
 const before=done
 seen=new Set(list);done=new Set(q)
 bar.reveal(known)
 // 新出现的东西和完成的任务报一声；开局和读档时不报。
 const names=[...registry.filter(m=>m&&known(Object.keys(m.cost??{}),m.unlock)).map(m=>m.name),...crafts.filter(craftable).map(title)]
 const fresh=learned&&names.filter(n=>!learned.has(n)),ended=learned&&quests.filter(x=>done.has(x.id)&&!before.has(x.id))
 learned=new Set(names)
 const next=ended?.length&&quests.filter(x=>open(x)&&ended.some(e=>x.after?.includes(e.id)))
 const news=[ended?.length&&'任务完成：'+ended.map(x=>x.name).join('、')+(next.length?'，下一个：'+next.map(x=>x.name).join('、'):''),fresh?.length&&'新的设备和配方：'+fresh.join('、')].filter(Boolean)
 if(news.length)notify(news.join('　'),ended?.length?'quest':'news')
 listed='';recipes();tasks()
}
// 任务树：前置都完成了才开启。开着的任务列出目标和进度，有库存就数库存，要造的数地图上有几台；要交付的任务有「交付」按钮，交出去的东西从库存扣掉。
const quests=Object.values(reg.quests??{}),depth={}
const deep=q=>depth[q.id]??=1+Math.max(0,...(q.after??[]).map(id=>deep(reg.quests[id])))
quests.sort((a,b)=>deep(a)-deep(b)||(a.id<b.id?-1:1))
const open=q=>!done.has(q.id)&&(q.after??[]).every(id=>done.has(id))
// 多格机器每个占地格都记着编号，按占地格数折回台数。
const built=id=>{const k=kind(id),[w,d,h]=reg.machines[id].size??[1,1,1];let n=0;for(const c of chunks.cells)n+=c===k;return n/(w*d*h)}
const goals=q=>[...Object.entries(q.have??{}).map(([id,n])=>[reg.resources[id].name,stock?.[id]??0,n]),...Object.entries(q.build??{}).map(([id,n])=>[reg.machines[id].name,built(id),n])]
let tasked
function tasks(){
 if(!seen||!quests.length)return
 const now=quests.filter(open),all=now.map(goals),state=JSON.stringify([[...done],all])
 if(state===tasked)return
 tasked=state;$('task').hidden=false
 $('questList').replaceChildren(...now.map((q,k)=>{
  const card=document.createElement('div'),name=document.createElement('b'),list=document.createElement('ul')
  card.className='quest';name.textContent=q.name;card.append(name)
  if(q.text){const text=document.createElement('small');text.textContent=q.text;card.append(text)}
  list.append(...all[k].map(([label,have,need])=>{
   const li=document.createElement('li');li.textContent=(q.deliver?'交 ':'')+label+' '+Math.min(have,need)+' / '+need;li.toggleAttribute('data-met',have>=need)
   return li
  }))
  card.append(list)
  if(q.deliver){
   const b=document.createElement('button');b.textContent='交付';b.setAttribute('aria-label','交付 '+q.name)
   b.disabled=!all[k].every(([,have,need])=>have>=need)
   b.onclick=()=>{if(!send({op:'deliver',quest:q.id}))notify('等待上次操作完成')}
   card.append(b)
  }
  return card
 }))
 const later=quests.length-done.size-now.length
 $('questNote').textContent=!now.length&&!later?'任务全部完成':[done.size&&'已完成 '+done.size+' 个',later&&'后面还有 '+later+' 个'].filter(Boolean).join('，')
}
// 手工合成：配方列表在合成面板里，点一下排一件进队列，库存里有的材料当场扣掉，缺的中间产物自动排在前面，一件一件按时间做出来；点队列里的格子取消，没做的退料。
const crafts=Object.values(reg.crafts??{}),waits={station:'工位被拆了，在等',tool:'缺工具，在等',full:'库存放不下，在等',lack:'前面该做出来的材料不在库存里，在等'}
const tiers=['工具','材料','零件','组件','机器','其他'],grade=id=>{const r=reg.resources[id],k=['material','part','component','machine'].indexOf(r.layer);return r.tool?0:k<0?5:k+1},tier=c=>grade(first(c))
const first=c=>Object.keys(c.outputs)[0],title=c=>reg.resources[first(c)].name+(c.outputs[first(c)]>1?' ×'+c.outputs[first(c)]:'')
const kind=id=>registry.findIndex(m=>m?.id===id)
// 这个配方缺工位或缺工具时做不了，说明缺哪样；都不缺是 undefined。
function idle(c){
 if(c.station&&!chunks.cells.includes(kind(c.station)))return '要先在地图上放一台'+reg.machines[c.station].name
 const tool=(c.tools??[]).find(id=>!stock?.[id])
 if(tool)return '库存里要有'+reg.resources[tool].name
}
// 和核心排订单用同一套算法，只为了提前告诉玩家排不排得了：每样材料先用库存，再用前面的订单多做出来的，
// 还缺就找第一条能手工做它的配方排在前面。按 id 的顺序找配方、按 id 的顺序过材料，和核心一致。
const makers=[...crafts].sort((a,b)=>a.id<b.id?-1:1)
function budget(c,n,p){
 p.path.push(c)
 for(const id of Object.keys(c.inputs).sort()){
  let need=c.inputs[id]*n
  for(const from of [p.real,p.made]){const k=Math.min(need,from[id]??0);from[id]=(from[id]??0)-k;need-=k}
  if(!need)continue
  const m=makers.find(m=>m.outputs[id]&&craftable(m)&&!idle(m))
  if(!m||p.path.includes(m)){p.short[id]=(p.short[id]??0)+need;continue}
  budget(m,Math.ceil(need/m.outputs[id]),p);p.made[id]-=need
 }
 for(const id in c.outputs)p.made[id]=(p.made[id]??0)+c.outputs[id]*n
 p.path.pop()
 return p
}
// 这个配方现在为什么排不了：缺工位、缺工具，或者有手工做不出来的材料不够，都不缺是空串。
function blocked(c,n=1){
 const why=idle(c)
 if(why)return why
 const short=Object.entries(budget(c,n,{real:{...stock},made:{},path:[],short:{}}).short).map(([id,k])=>reg.resources[id].name+' '+k+' 件').join('、')
 return short&&'材料不足：还缺 '+short
}
let queue=[],lined,listed
function recipes(){
 if(!stock||!crafts.length)return
 // 配方按产物的层分组：工具、材料、零件、组件、机器，没写层的排在最后。
 const shown=crafts.filter(craftable).sort((a,b)=>tier(a)-tier(b)),state=shown.map(c=>c.id+!blocked(c))
 if(String(state)===listed)return
 listed=String(state);$('make').hidden=false
 $('craftList').replaceChildren(...shown.flatMap((c,k)=>{
  const row=document.createElement('div'),b=document.createElement('button'),more=document.createElement('button'),text=document.createElement('span'),name=document.createElement('b'),note=document.createElement('small')
  const needs=Object.entries(c.inputs).map(([id,n])=>reg.resources[id].name+' '+n).join('、')
  name.textContent=title(c)
  note.textContent=needs+' · '+c.time/20+' 秒'+(c.station?' · 在'+reg.machines[c.station].name+'上':'')+((c.tools??[]).length?' · 用'+c.tools.map(id=>reg.resources[id].name).join('、'):'')
  text.append(name,note);b.className='craft';b.append(sign(first(c)),text);b.toggleAttribute('data-short',!state[k])
  b.setAttribute('aria-label','合成 '+title(c))
  more.textContent='×5';more.setAttribute('aria-label','合成 5 次 '+title(c))
  const order=n=>()=>{
   const why=blocked(c,n)
   if(why)notify(why)
   else if(!send({op:'craft',craft:c.id,count:n}))notify('等待上次操作完成')
  }
  b.onclick=order(1);more.onclick=order(5)
  row.append(b,more)
  if(k&&tier(shown[k-1])===tier(c))return row
  const head=document.createElement('p')
  head.textContent=tiers[tier(c)]
  return [head,row]
 }))
}
// 手工做着东西时，隔四到七秒锯一下；队列空了或卡住了就不响。
let saw=0,left
function toil(wait){
 const now=performance.now(),o=queue[0],going=o&&!wait&&o.left!==left
 left=o?.left
 if(!o||wait)saw=0
 else if(going&&!saw)saw=now+400
 else if(going&&now>saw){sound.cue('craft');saw=now+4000+Math.random()*3000}
}
function line(next,wait){
 if(!next)return
 queue=next;toil(wait)
 const text=JSON.stringify([queue,wait])
 if(text===lined)return
 lined=text
 const total=queue.reduce((n,o)=>n+o.count,0)
 $('make').textContent='合成'+(total?' '+total:'')
 $('queue').replaceChildren(...queue.map((o,k)=>{
  const c=reg.crafts[o.craft],b=document.createElement('button'),i=document.createElement('i'),u=document.createElement('u')
  b.className='cell';i.textContent=o.count>1?o.count:''
  // 只有第一格在做：条从空涨到满，等着的时候变成琥珀色。
  u.style.width=(k?0:Math.round((1-o.left/c.time)*6)*4)+'px';u.className=!k&&wait?'held':'busy'
  b.append(sign(first(c)),i,u);b.setAttribute('aria-label','取消 '+title(c)+' '+o.count+' 件');b.title='点一下取消，没做的退料'
  b.onclick=()=>{if(!send({op:'cancel',at:k}))notify('等待上次操作完成')}
  return b
 }))
 $('queueNote').textContent=!queue.length?'队列是空的，点下面的配方开始做':wait?waits[wait]:'正在做 '+title(reg.crafts[queue[0].craft])+'，点格子取消'
}
// 采集要时间：正在采的资源点头顶一根进度条，随状态更新，4 档、每档 4 像素。
// 整页按 grid.u 缩放过，页面坐标要换算回界面像素。
let swing=null
function reap(p){
 const r=$('reap');r.hidden=!p
 strike(p)
 if(!p)return
 const [w,d]=chunks.spots.get(p.cell)?.size??[1,1],[x,y]=view.screen(p.cell,[(w-1)/2,(d-1)/2]),f=r.parentElement.getBoundingClientRect()
 r.style.left=Math.round((x-f.left)/grid.u)+'px';r.style.top=Math.round((y-f.top)/grid.u)+'px'
 r.firstChild.style.width=Math.round((1-p.left/p.time)*4)*4+'px'
}
// 采着的时候每 0.7 秒一下：斧子砍木头，空手扯树枝，徒手能采的黏土和砾石是挖，其余是敲石头。模拟停住时不响。
function strike(p){
 if(!p){if(swing)clearInterval(swing.timer);swing=null;return}
 const key=p.cell+(p.tool??'')
 if(swing?.key===key){swing.left=p.left;return}
 clearInterval(swing?.timer)
 const s=chunks.spots.get(p.cell),cue=s?.class==='wood'?p.tool?'chop':'pull':s?.hand?'dig':'mine',one=swing={key,left:p.left}
 const hit=()=>{if(one.left!==one.was){one.was=one.left;sound.cue(cue)}}
 hit();one.timer=setInterval(hit,700)
}
// 采完一份：进了库存就报采到什么；库存满了或工具没了，这一份作废。
function reaped(h){
 if(!h)return
 // 岩体采一次就没了：从画面上拿掉，埋在它后面的邻格露出来。
 if(h.gone){chunks.dig(h.cell);ghost()}
 const s=reg.spots[h.spot],got='+ '+Object.entries(s.yields).map(([id,n])=>reg.resources[id].name+' '+n).join('、')
 notify(h.error==='full'?'库存放不下，这份'+s.name+'没采到':h.error?'工具不在了，这份'+s.name+'没采到':h.broke?got+'　'+reg.resources[h.broke].name+'用坏了':got,h.error?'blocked':h.broke?'broke':s.class==='wood'?'wood':'stone')
}
// 造 n 个还缺什么，不缺或不计造价时是空串。
const lack=(cost,n=1)=>!stock?'':Object.entries(cost??{}).filter(([id,c])=>(stock[id]??0)<c*n).map(([id,c])=>reg.resources[id].name+' '+(c*n-(stock[id]??0))+' 件').join('、')
let timeout,speed=1
// 提示多半是说为什么做不成，所以默认配「不行」的声音。
function notify(text,cue='blocked'){
 sound.cue(cue)
 clearTimeout(timeout)
 $('message').textContent=text
 timeout=setTimeout(()=>$('message').textContent='',3000)
}
const errors={locked:'还没解锁',quest:'这个任务现在交不了',spot:'资源点和岩体上不能建造',buried:'埋在山里的岩体够不着，从露在外面的一格采起',floor:'水面上立不住东西，从上一层跨过去',relief:'场景的山体无效',gather:'沙盒里不用采集',creative:'只有创造模式能随意拿取物品',cost:'材料不足',full:'库存放不下了，先腾出格子',carry:'这种东西不能用手取放',tool:'手里或库存里没有对的工具',craft:'这个配方做不了',queue:'合成队列排满了',station:'要先放下配方需要的工位',inventory:'场景的初始库存无效',empty:'这里是空格',occupied:'该格已被占用',links:'只有管道能改连接',history:'没有可撤销的操作',stock:'请先转移库存，再拆除设备',running:'加工中，请先选择本批后停机',save:'存档不兼容',port:'端口配置无效',bounds:'超出地图范围',anchor:'请点机器本体再拆除',rot:'朝向无效',socket:'这个舱位装不了这种舱室'}
const post=lab?()=>false:connect(data=>{
 if(data.save){
  try{localStorage.setItem(storage,JSON.stringify(data.save));notify('已保存到本机','saved')}
  catch{notify('保存失败，请检查浏览器存储空间')}
  return
 }
 // 命令做成了，放它的声音；被核心拒绝的走下面的报错，配「不行」的声音。
 if(doing)sound.cue(doing)
 doing=null
 if(data.stopped)return
 // 排队和取消合成的回执：库存、工具和队列。
 if(data.crafting){
  ledger(data.stock,data.tools);line(data.queue,data.wait)
  // 交付的回执多带完成了的任务。
  if(data.quests)learn([...seen],data.quests)
  return
 }
 // 开始采集的回执：正在采哪一格，采完的结果随状态来。
 if('gathering' in data)return reap(data.gathering)
 // 手动取放的回执：只带库存和搬了几件。
 if(data.moved!=null){
  ledger(data.stock)
  if(!data.moved)notify('一件也没搬动')
  return
 }
 ledger(data.stock,data.tools)
 if(data.base===null){
  plan.cancel();disc.close();state.selected=-1;$('device').hidden=true
  // 开局或读档：重新认一遍见过的物品，这次不报新解锁。
  if(data.seen){seen=null;learned=null;done=new Set;learn(data.seen,data.quests)}
 }
 const count=chunks.patch({...data,spots:data.spots?.map(([i,id])=>[i,reg.spots[id]])})
 storeys=null;din?.patch(data.base===null)
 view.calm(data.edits.map(e=>e[0]))
 $('revision').textContent='v'+data.version+' · 更新 '+count+' 块'
 $('revision').title='拓扑检查 '+data.visited+' 格'
 $('undo').disabled=!data.undo
 $('message').textContent=''
 if(data.broke)notify(reg.resources[data.broke].name+'用坏了','broke')
 ready=true;sync();plan.refresh();disc.refresh();ghost();marks()
 // 工位建了或拆了，配方能不能做跟着变。
 listed='';recipes()
},err=>(doing=null,notify)(err==='ground'?'这台设备要有一格落在'+(reg.floors[registry[item]?.floor]?.name??'它要的地面')+'上':errors[err]??err),(s,pace)=>{
 if(s.flows)view.flows(s.flows)
 if(s.busy)din?.busy(s.busy)
 // 队列里的件数在状态里变少，就是刚做好了一件；取消的回执不走这里。
 const due=s.queue?.reduce((n,o)=>n+o.count,0)
 if(due<queue.reduce((n,o)=>n+o.count,0))sound.cue('made')
 ledger(s.stock,s.tools);line(s.queue,s.wait);reap(s.gathering);reaped(s.harvest);learn(s.seen,s.quests);tasks()
 view.run(pace>0);din?.run(pace>0)
 const tracked=Object.entries(s.inventory??{})[0]
 if(tracked){
  const r=reg.resources[tracked[0]]
  $('tracked').replaceChildren(art.icon(tracked[0]),r.name+' '+tracked[1]+(r.unit==='ml'?' mL':' 件'))
 }else $('tracked').replaceChildren()
 const seconds=Math.floor(s.tick/20)
 $('time').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')
 if(s.index===state.selected&&!plan.active())display(s,registry[chunks.cells[state.selected]])
})
// 拆东西和采集带上手里的工具，核心据此判断拆不拆得动、采不采得了、扣谁的耐久。
// 每种命令做成了放什么声音，等回执到了才放。
let doing=null
// 占两格以上的机器落地沉得多；木头做的（工作台）还是普通的一声。
const heavy=m=>m.class!=='wood'&&(m.size??[1]).reduce((a,b)=>a*b,1)>1
const noise=({op,edits,hatch})=>op==='edit'?edits.every(e=>!e[1])?'remove':edits.every(([i,id])=>chunks.cells[i]===id)?'link':edits.some(([,id])=>id&&heavy(registry[id]))?'thud':'place':op==='hatch'?hatch?'place':'remove':{port:'link',stop:'mode',undo:'undo',take:'take',put:'put',give:'take',void:'put',craft:'queue',cancel:'cancel'}[op]
function send(cmd){
 const sent=post(hand&&['edit','hatch','gather'].includes(cmd.op)?{...cmd,tool:hand}:cmd)
 // 选中和调速没有回执。按钮上的命令不再补按键声。
 if(sent&&!['select','speed'].includes(cmd.op)){doing=noise(cmd);if(doing)sound.hush()}
 return sent
}
const display=inspector(reg,send,art,chunks,()=>stock,room)
const plan=planner(view,registry,send,notify,lack)
function select(i){
 state.selected=i;$('device').hidden=true;sync()
 send({op:'select',index:i<0?null:i})
}
// 修改模式下切换管道一个方向的连接。对面若是同种管道，两头一起开合，保证接上或断开。
const disc=wheel(view,registry,(i,d)=>{
 const id=chunks.cells[i],links=chunks.links[i]^1<<d,edits=[[i,id,links]]
 const j=chunks.neighbor(i,d),other=j>=0&&registry[chunks.cells[j]]
 if(other?.pipe?.carries===registry[id].pipe.carries){
  const bit=1<<[2,3,0,1,5,4][d],next=links>>d&1?chunks.links[j]|bit:chunks.links[j]&~bit
  if(next!==chunks.links[j])edits.push([j,chunks.cells[j],next])
 }
 if(!send({op:'edit',edits}))notify('等待上次操作完成')
})
state.moved=disc.close
// 拿着舱室时，看得见的各层里还空着、装得下它的舱位罩上绿光。
function marks(){
 view.sockets(mode==='build'&&hatch()?chunks.free(item).filter(([c])=>state.above||chunks.point(c)[2]<=state.layer):[])
}
// 指针下的建造虚影：空格显示待放置的模型，占用格整个叠红，待拆格显示红框。
// 多格机器以指针所在格为西北下角：占地里有格被占或出界时虚影整个变红，被占的物体叠红。
function ghost(){
 if(plan.active())return
 if(mode==='gather')return view.preview(spot(hovered)&&!buried(hovered)?[[chunks.ground.get(hovered),'frame',null,0]]:[])
 if(hovered<0||look()||mode==='build'&&(!item||hatch()))return view.preview([])
 if(mode==='destroy')return view.preview(chunks.cells[hovered]?[[chunks.root(hovered),'frame',null,0]]:[])
 const turn=registry[item].pipe?0:rot,cover=chunks.cover(hovered,registry[item],turn),soil=chunks.grounded(cover??[],registry[item]),taken=(cover??[hovered]).filter(c=>chunks.cells[c]||spot(c)||soil.bad.includes(c))
 const single=cover?.length===1&&taken.length
 // 落在水面上的格和被占的格一样叠红；机器要的地板一格没踩到（补水泵没挨着水）时虚影整个变红。
 view.preview([[hovered,false,single?null:registry[item],0,turn],...taken.map(c=>[c,true,null,0])],!cover||taken.length>0||soil.miss)
}
// 建造模式下把待放置的机器顺时针转 90°。
function spin(){
 if(mode!=='build'||!item||hatch()||registry[item].pipe)return
 rot=(rot+1)%4;ghost();sound.cue('turn')
}
// keep 为真时不放下手里的工具：只有换模式和拿工具本身这么调。
function pick(next,id=item,keep){
 plan.cancel();disc.close()
 if(!keep)hand=null
 mode=next;item=id
 // 选中物品后才显示模式按钮和分层遮板；Esc、右键或再点一次选中的格子取消选中。
 // 舱室装在机器的面上，不分层，不铺遮板。
 state.grid=!!item&&!hatch();$('tool').hidden=!item&&!economy
 $('tool').toggleAttribute('data-solo',avail().length<2)
 $('tool').dataset.mode=mode;$('toolIcon').innerHTML=icons.modes[mode];$('toolName').textContent=names[mode]
 $('spin').hidden=mode!=='build'||!item||!!hatch()||!!registry[item].pipe
 bar.select(mode==='build'?item:-1)
 $('hint').textContent=hints[mode==='build'&&hatch()?'hatch':economy&&mode==='modify'?'look':economy&&mode==='destroy'?'wreck':mode]
 if(look())sync()
 else select(-1)
 ghost();marks();strap()
}
const bar=hotbar(registry,reg,art,models,id=>{
 const off=mode==='build'&&id===item
 sound.cue(off?'drop':'pick');pick(off?'modify':'build',off?0:id)
},!!scenario.stock)
// 创造模式的物品面板，平时是 null。要在物品栏之后建：机器物品的图标是物品栏画出来的缩略图。
const mint=scenario.creative?conjurer(reg,sign,cmd=>send(cmd)||notify('等待上次操作完成'),pile,grade,tiers):null
// 左边的面板：创造、库存、合成、任务、声音，各有一个顶栏按钮和一个关闭按钮。窄屏放不下两块，开一块就收起别的。
const narrow=()=>document.documentElement.classList.contains('narrow')
const panels={mint:['openMint','closeMint'],stock:['bag','closeStock'],craft:['make','closeCraft'],quest:['task','closeQuest'],sound:['openSound','closeSound']}
function panel(id,open){
 $(id).hidden=!open;$(panels[id][0]).setAttribute('aria-pressed',open)
 if(open&&narrow())for(const other in panels)if(other!==id)panel(other,false)
}
for(const [id,[toggle,close]] of Object.entries(panels)){
 $(toggle).onclick=()=>{sound.cue($(id).hidden?'open':'close');panel(id,$(id).hidden)}
 $(close).onclick=()=>{sound.cue('close');panel(id,false)}
}
// 带任务树的世界一开局就摊开任务面板，告诉玩家第一步做什么；创造模式摊开的是物品面板。窄屏上不挡地图，留给玩家自己点开。
$('openMint').hidden=!mint
if(economy&&!narrow())mint?panel('mint',true):quests.length&&panel('quest',true)
const cycle=()=>{const list=avail();if(list.length>1)sound.cue('mode');pick(list[(list.indexOf(mode)+1)%list.length],item,true)}
// 有库存的场景没有撤销：摆错了拆掉重摆，材料原价退回。
if(economy){$('modes').classList.add('kit');pick('modify',0)}
$('tool').onclick=cycle
$('spin').onclick=spin
if(!economy){$('toolIcon').innerHTML=icons.modes[mode];$('hint').textContent=hints[mode]}
$('closeDevice').onclick=()=>{sound.cue('close');select(-1)}
$('save').onclick=()=>send({op:'save'})
$('load').onclick=()=>{
 try{
  const save=JSON.parse(localStorage.getItem(storage))
  if(!save)return notify('本机还没有存档')
  if(confirm('读取本机存档？当前未保存的建造和生产进度将被替换。'))send({op:'init',packs,scenario,save})
 }catch{notify('无法读取存档')}
}
function setSpeed(){
 send({op:'speed',speed:$('pause').textContent==='继续'?0:speed})
}
$('pause').onclick=()=>{$('pause').textContent=$('pause').textContent==='暂停'?'继续':'暂停';sound.cue($('pause').textContent==='继续'?'pause':'resume');setSpeed()}
$('speed').onclick=()=>{speed=speed===1?5:speed===5?20:1;$('speed').textContent=speed+'×';setSpeed()}
send({op:'init',packs,scenario})
function layer(z){
 const old=state.layer
 state.layer=Math.min(size[2]-1,Math.max(0,z))
 if(state.layer!==old)sound.cue('layer')
 hovered=-1;disc.close();plan.level(state.layer);sync();ghost();marks()
}
// 层级条：按下或拖动，跳到指针所在高度的那一层。
$('level').onpointerdown=$('level').onpointermove=e=>{
 const bar=e.currentTarget.querySelector('.tall>svg')
 if(!bar||!e.buttons)return
 e.currentTarget.setPointerCapture(e.pointerId)
 const r=bar.getBoundingClientRect()
 layer(Math.floor((r.bottom-e.clientY)/r.height*size[2]))
}
// 跳到选中的那一格所在的层：高的机器接口在半空，一层一层按上去太慢。
function reach(){if(state.selected>=0)layer(chunks.point(state.selected)[2])}
$('info').onclick=reach
// 层级可见性：切换当前层上方各层的显示。
function above(){state.above=!state.above;sound.cue(state.above?'on':'off');sync();marks()}
// 层级栏的按钮：悬停或聚焦时在层级栏左边显示说明，与按钮顶边对齐。
for(const [id,icon,title,key,text,act] of [
 ['above',icons.eye,'切换层级可见性','V','切换当前层级<em>上方</em>造物的可见性。',above],
 ['up',icons.up,'上升一层','E','切到上一层，滚轮和 PgUp 也可以。',()=>layer(state.layer+1)],
 ['down',icons.down,'下降一层','Q','切到下一层，滚轮和 PgDn 也可以。',()=>layer(state.layer-1)],
]){
 const button=$(id),tip=$('levelTip'),bar=$('levels')
 button.innerHTML=icon;button.onclick=act
 // 触屏铺管时另一根手指按层按钮不会产生 click，按下即换层。
 if(id!=='above')button.onpointerdown=()=>{if(plan.active())act()}
 button.onpointerenter=button.onfocus=()=>{
  tip.querySelector('b').textContent=title;tip.querySelector('kbd').textContent=key;tip.querySelector('span').innerHTML=text
  tip.style.top=bar.offsetTop+button.offsetTop+'px';tip.style.right=bar.offsetParent.clientWidth-bar.offsetLeft+4+'px'
  tip.hidden=false
 }
 button.onpointerleave=button.onblur=()=>tip.hidden=true
}
$('rotate').onclick=()=>view.rotate(Math.PI/2)
$('home').onclick=view.home
$('undo').onclick=()=>send({op:'undo'})
// 放下手里的东西，回到空手。
function rest(){if(item||hand)sound.cue('drop');pick('modify',0)}
const pans={w:[0,-1],a:[-1,0],s:[0,1],d:[1,0],arrowup:[0,-1],arrowleft:[-1,0],arrowdown:[0,1],arrowright:[1,0]}
window.onkeydown=e=>{
 if(document.querySelector('dialog[open]')||e.target.matches?.('input,select'))return
 const key=e.key.toLowerCase()
 if(key==='pageup'||key==='pagedown'){e.preventDefault();layer(state.layer+(key==='pageup'?1:-1))}
 else if(e.ctrlKey||e.metaKey){if(key==='z'&&!economy){e.preventDefault();$('undo').click()}}
 else if(key==='escape')rest()
 else if(key==='m')sound.toggle()
 else if(key==='tab'){e.preventDefault();if(item||economy)cycle()}
 else if(key==='e'||key==='q')layer(state.layer+(key==='e'?1:-1))
 else if(key==='v')above()
 else if(key==='f')reach()
 else if(key==='r')spin()
 else if(key===' '){e.preventDefault();plan.anchor()}
 else if(pans[key]){e.preventDefault();view.pan(...pans[key])}
 else if(/^[0-9]$/.test(key))bar.key((+key+9)%10)
}
bind($('map'),view,{
 click(x,y,type){
  if(!ready)return
  // 拿着舱室：点泛绿光的面，把它装到那个舱位上。
  if(mode==='build'&&hatch()){
   const s=view.socketAt(x,y)
   const short=lack(hatch().cost)
   if(!s)notify('点泛绿光的面来安装舱室')
   else if(short)notify('材料不足：还缺 '+short)
   else if(!send({op:'hatch',index:s.cell,face:s.face,hatch:item}))notify('等待上次操作完成')
   return
  }
  // 修改和破坏点到多格机器的任意一格都算点中整台机器；建造时点的格是占地的西北下角。
  const at=view.pick(x,y,mode!=='build'&&'any'),i=mode==='build'?at:chunks.root(at)
  $('message').textContent=''
  // 点到资源点：采集模式用手里的工具采；空手查看时，允许徒手的资源点（树）直接采。
  const s=mode==='build'?null:spot(i)
  if(s||mode==='gather'){
   if(!s)notify('点树、石头或矿点来采集')
   else if(mode==='destroy'||mode==='link')notify('资源点拆不掉，换到采集模式')
   else if(buried(i))notify(errors.buried)
   else if(hand?!works(hand).includes(s.class):!s.hand)notify('采'+s.name+'要用'+toolFor(s.class))
   else if(!send({op:'gather',index:i}))notify('等待上次操作完成')
   return
  }
  if(look()){
   const again=i===state.selected
   select(i)
   if(i>=0&&chunks.cells[i])sound.cue('pick')
   // 点到管道：鼠标直接弹出连接圆盘；触屏先选中，再点一次才弹出。
   if(dial()&&i>=0&&registry[chunks.cells[i]]?.pipe&&(type==='mouse'||again))disc.open(i)
   else disc.close()
   return
  }
  state.selected=i;sync()
  const edit=mode==='destroy'?[i,0,0]:registry[item]?.pipe||!rot?[i,item,0]:[i,item,0,rot]
  const short=mode==='build'&&item?lack(registry[item].cost):''
  // 拆之前先看手里的工具对不对它的类型，不对就说该用什么。
  const kind=economy&&mode==='destroy'&&i>=0&&chunks.cells[i]?registry[chunks.cells[i]].class??'machine':null
  if(kind&&!works(hand).includes(kind))notify('拆它要用'+toolFor(kind))
  else if(i>=0&&short)notify('材料不足：还缺 '+short)
  else if(i>=0&&(mode==='destroy'||item)&&!send({op:'edit',edits:[edit]}))$('message').textContent='等待上次操作完成'
 },
 hover(x,y){
  if(mode==='build'&&hatch())return view.socketAt(ready?x:null,y,true)
  // 拿着管道时和按下起拖取同一格，叠红的就是会从它拉出的那格。
  const i=x==null||!ready||look()?-1:registry[item]?.pipe&&mode==='build'?view.cell(x,y):view.pick(x,y,mode==='destroy'||mode==='gather'?'any':'')
  if(i===hovered)return
  hovered=i;ghost()
 },
 // 建造模式选中管道时左键拖拽铺管；修改模式从管道上拖出去是拨圆盘；其余情况拖拽平移镜头。
 begin(x,y,type){
  if(!ready)return false
  const i=mode==='build'&&registry[item]?.pipe?view.cell(x,y):view.pick(x,y,mode==='build'?'layer':'any')
  if(mode==='build'&&registry[item]?.pipe){
   hovered=-1;state.selected=-1;sync()
   return plan.begin(item,i)
  }
  // 触屏只有从已选中的管道拖出才拨圆盘，否则照常平移镜头。
  if(dial()&&i>=0&&registry[chunks.cells[i]]?.pipe&&(type==='mouse'||i===state.selected)){
   select(i);disc.open(i)
   return dialing=true
  }
  return false
 },
 drag:(x,y)=>dialing?disc.aim(x,y):plan.to(view.cell(x,y)),
 end(){
  if(dialing){dialing=false;disc.fire()}
  else plan.commit()
 },
 cancel(){dialing=false;plan.cancel()},
 anchor:()=>plan.anchor(),
 wheel:step=>{if(!dialing)layer(state.layer+step)},
 menu:rest,
 // 正在做的镜头手势：pan、turn、lean，或 null 表示没有。
 camera(kind){
  const g=$('gesture')
  if(g.dataset.kind===(kind??''))return
  g.dataset.kind=kind??'';g.hidden=!kind
  if(kind)g.innerHTML=icons.camera[kind]
 },
})
// 开局停在场景里摆了东西的最高一层，空场景从地面层建起：世界可以很高，不能一开局就停在空无一物的顶层。
state.layer=Math.min(size[2]-1,Math.max(0,...[...scenario.fixtures,...scenario.nodes.map(n=>[n.cell,n.machine])].map(([i,id])=>Math.floor(i/(size[0]*size[1]))+(reg.machines[id]?.size?.[2]??1)-1)))
sync()
// 测试场景的代码按需加载，平时不请求。
if(lab)import('./swatch.js').then(m=>m.open(view,models,registry,query)).catch(fail)
