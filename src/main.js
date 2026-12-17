import {gathering} from './gathering.js'
import {connect} from './runtime/client.js'
import {createView} from './render/view.js'
import {createModels} from './render/models.js'
import {loadArt} from './render/art.js'
import {bind,notch} from './input.js'
import {loadLab} from './lab.js'
import {planner} from './route.js'
import {inspector} from './device.js'
import {catalog} from './catalog.js'
import {bag} from './bag.js'
import {conjurer} from './creative.js'
import {createSound} from './sound.js'
import {ambient} from './ambient.js'
import {wheel} from './wheel.js'
import {windows} from './windows.js'
import {minimap} from './minimap.js'
import {tones} from './render/far.js'
import * as tip from './tip.js'
import * as icons from './icons.js'
import './style.css'

const $=id=>document.getElementById(id)
const query=new URLSearchParams(location.search),entry=window.entry,home=document.documentElement.dataset.defaultEntry
const forever=new Promise(()=>{})
if(entry==='saves'){
 const {chooseLegacy}=await import('./legacy.js')
 chooseLegacy(query)
 await forever
}
if(home==='worlds'){
 $('openWorlds').textContent='开放世界'
 $('worldsNote').textContent='和旧游戏分开存'
}
if(entry==='worlds'){
 const back=query.get('back')
 // 只接受本站旧游戏的查询串。空串是从默认开局过来的。
 const from=back===''||back?.startsWith('?')&&!back.includes('#')&&window.resolveEntry(new URLSearchParams(back),'legacy')==='legacy'
 $('leaveWorlds').hidden=!from
 if(from)$('leaveWorlds').onclick=()=>{location.href=location.pathname+(back||(home==='legacy'?'':'?legacy'))}
 $('oldGames').onclick=()=>{location.href=location.pathname+'?'+new URLSearchParams({legacy:'saves',...from?{back}:{}})}
 $('retryWorlds').onclick=()=>location.reload()
}
function fail(e){
 if(entry!=='worlds'){$('message').textContent=e.message;throw e}
 $('worlds').hidden=false
 $('worldsState').textContent='开放世界启动失败。'+e.message
 $('retryWorlds').hidden=false
 $('newWorld').inert=$('createWorld').disabled=$('importWorld').disabled=true
 $('worldList').replaceChildren();$('resume').hidden=true
 return forever
}
const {size:box,registry,packs,scenario,reg,world}=await loadLab(entry,query).catch(fail)
const {art,models}=await loadArt(reg.resources).then(art=>({art,models:createModels(art,reg.resources,reg.hatches)})).catch(fail)
// 网址带 ?debug 时在左上角显示镜头参数，点一下复制；带 pose=转角,俯角,缩放,x,y 时按它还原镜头。用来把出问题的那一帧原样交给别人复现。
// 带 ?lab 时是材质测试场景（src/swatch.js）：同一套渲染和镜头，地上摆材质试样，不连模拟、不碰本机存档。
const lab=entry==='legacy'&&query.has('lab'),debug=query.has('debug')&&document.body.appendChild(Object.assign(document.createElement('div'),{id:'pose',title:'点击复制'}))
// 带 ?open 时是开放世界画面的试验页（src/render/trial.js），不接模拟，也不建下面这套游戏界面。
if(entry==='open'){await import('./render/trial.js').then(m=>m.open({registry,reg,art,models,query})).catch(fail);await forever}
// 开放世界（src/open/）和固定地图共用下面这一整套界面，不一样的地方都写成 wild 有没有。wild 给出画面的数据源、收发命令的一层和存档的界面，
// 固定地图里是 null。三种模式对应场景的两个开关：沙盒没有库存，创造能随意拿取。
const wild=entry==='worlds'?await import('./open/enter.js').then(m=>m.enter({registry,reg,packs,query})).catch(fail):null
if(wild?.mode==='sandbox')delete scenario.stock
if(wild?.mode==='creative')scenario.creative=true
const size=wild?.space??box,height=wild?.space.n??box[2]
if(debug){
 document.documentElement.classList.add('debug')
 debug.style.cssText='position:fixed;left:8px;top:88px;z-index:9;padding:4px;overflow:auto;font:inherit;color:#c5c9d2;background:#1c1f26;border:1px solid #3f4551;cursor:pointer;white-space:pre;text-align:left'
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
 // 面板不盖右边的层级栏和底下的手持栏（手机横屏时放不下）：超出的部分截掉，可以滚动。
 const fit=()=>{const f=v=>Math.max(24,Math.floor(v/4)*4)+'px',u=document.body.getBoundingClientRect().width/document.body.offsetWidth;debug.style.maxWidth=f($('levels').getBoundingClientRect().left/u-12);debug.style.maxHeight=f($('dock').getBoundingClientRect().top/u-92)}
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
const land=wild?{kinds:wild.kinds}:scenario.floor&&{kinds:Object.entries(reg.floors).map(([id,f])=>({...f,id})),cells:Uint8Array.from(scenario.floor.rows.join(''),c=>Object.keys(reg.floors).indexOf(scenario.floor.legend[c]))}
let mini=null,gather=null
const view=createView($('map'),size,registry,art,models,calls=>{
 $('calls').textContent=calls+' 次绘制'
 mini?.draw()
 gather?.place()
 if(!debug||!view)return
 const [a,t,z,x,y,w,h]=view.pose()
 debug.dataset.pose='pose='+[a,t,z,x,y].map(v=>+v.toFixed(5)).join()+' 画布='+w+'x'+h+' dpr='+devicePixelRatio
 probe.pose.textContent='转角 '+a.toFixed(4)+'  俯角 '+t.toFixed(4)+'\n缩放 '+(+z.toFixed(4))+'  中心 '+x.toFixed(2)+','+y.toFixed(2)+'\n画布 '+(+w.toFixed(1))+'×'+(+h.toFixed(1))+'  dpr '+devicePixelRatio
},probe,land)
if(query.has('pose'))view.pose(query.get('pose').split(',').map(Number))
const {state,chunks}=view
if(wild)state.layer=wild.layer
const {node}=tip
// 本机设置，和存档分开存：动画开关（流体流动、指示灯闪烁）、物流线路层的开关和音量。动画没存过时默认开，系统要求减少动态效果时默认关。
// 测试场景里按钮收起，由面板上自己的开关管（见 swatch.js）。
const prefs='factory.settings.v1',settings=(()=>{try{return JSON.parse(localStorage.getItem(prefs))??{}}catch{return {}}})()
const keep=()=>{try{localStorage.setItem(prefs,JSON.stringify(settings))}catch{}}
const sound=createSound(settings.sound={on:true,all:80,music:60,ui:60,world:80,...settings.sound},keep)
const din=lab?null:ambient(sound,view,registry,reg,land)
gather=gathering(view,art,sound)
function motion(on){
 gather.animate(on)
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
// 沙盒里三种模式：修改（看设备、改端口和管道连接）、建造（放手持栏里选中的东西）、破坏（拆除），Tab 按此顺序循环。
// 有库存的场景里模式跟着手里的东西走：空手只能查看，手持栏里选中的东西是建造，工具各有各的模式：
// 斧和镐能采集也能拆，扳手能拆除也能改接。
const economy=!!scenario.stock
const order=['modify','build','destroy'],names=economy?{modify:'查看',build:'建造',destroy:'拆除',link:'改接',gather:'采集'}:{modify:'修改',build:'建造',destroy:'破坏'}
// rot 是待放置机器的朝向：俯视顺时针转过几个 90°，管道不转。
// item 是手持栏里选中的东西：机器和管道是注册表编号，舱室是它的 ID（字符串），没选是 0。
// hand 是手里那种工具的资源 ID，空手是 null。同种有几把时先用最旧的。
let ready=false,mode='modify',item=0,hovered=-1,dialing=false,rot=0,hand=null
const hatch=()=>typeof item==='string'?reg.hatches[item]:null
const works=id=>reg.resources[id]?.tool?.works??[]
// 资源点：spot(i) 是这格上的资源点定义，没有是 undefined。classes 是地图上出现的资源点类型，能对付其中之一的工具才有采集模式。
const buried=i=>chunks.rock(i)&&!chunks.bare(i)
const spot=i=>chunks.spot(i),classes=new Set(Object.values(reg.spots??{}).map(s=>s.class))
const avail=()=>!economy?order:item?['build']:!hand?['modify']:[...works(hand).some(c=>classes.has(c))?['gather']:[],...registry.some(m=>m&&works(hand).includes(m.class??'machine'))?['destroy']:[],...works(hand).includes('machine')?['link']:[]]
// 工具按种类和材料成套：配方和任务只说要哪种（reg.tools 里的 ID），任何材料的都行；数据包里整件写出来的工具自成一种。
const sort=id=>reg.resources[id]?.tool?.kind??id,named=id=>(reg.tools?.[id]??reg.resources[id]).name
const tally=id=>reg.tools?.[id]?Object.entries(stock??{}).reduce((n,[k,v])=>n+(sort(k)===id?v:0),0):stock?.[id]??0
const rank=id=>reg.resources[id].tool?.level??1
// 对付这种类型、这个等级要用哪几种工具，写进提示里，如「青铜以上的镐」。
const toolFor=(kind,level=1)=>[...new Set(Object.values(reg.resources).filter(r=>r.tool?.works.includes(kind)&&rank(r.id)>=level).map(r=>sort(r.id)))].map(id=>{
 const low=level>1&&Object.values(reg.materials??{}).filter(m=>m.level>=level&&m.tools.includes(id)).sort((a,b)=>a.level-b.level)[0]
 return (low?low.name+'以上的':'')+named(id)
}).join('或')||'别的工具'
// 手里的工具对不对付得了这个资源点：种类和等级都要对，空手只能采写了 hand 的。不对也能采，要 10 倍时间，什么都拿不到。
const apt=s=>hand?works(hand).includes(s.class)&&rank(hand)>=(s.level??1):!!s.hand
// 查看和改接都能点选设备；连接圆盘在沙盒里归修改模式，有库存时只归改接。
const look=()=>mode==='modify'||mode==='link',dial=()=>economy?mode==='link':mode==='modify'
const hints={gather:'左键采集　Tab 换模式　右键放下',wreck:'左键拆除　Tab 换模式　右键放下',link:'点管道后朝六个方向拖动，改那一面的连接　Tab 换模式　右键放下',hatch:'点泛绿光的面装上　右键退出',build:'左键放置　R 旋转　E/Q 换层　右键退出',pipe:'拖拽铺管　空格折点　滚轮或 E/Q 换层　右键退出',destroy:'左键拆除　Tab 换模式　右键退出',modify:''}
function sync(){
 // 八层以内的世界，层级图标一层一块板，不标层号：当前层亮蓝，下层亮，上层显示时暗、隐藏时更暗。
 // 更高的世界换成层号加一根层级条，条上点哪儿跳到哪层。
 const {layer}=state,level=$('level'),tall=height>8
 // 哪些层建了东西，给层级条用。
 const storeys=tall&&Array.from({length:height},(_,z)=>chunks.built[z]>0)
 level.classList.toggle('tall',tall)
 level.innerHTML=tall?'<span>'+(layer+1)+'</span>'+icons.gauge(storeys,layer):icons.stack(Array.from({length:height},(_,z)=>z===layer?'#60cdff':z<layer?'#8a909d':state.above?'#555c6b':'#353a45'))
 level.dataset.layer=layer+1;level.setAttribute('aria-label','当前层 L'+(layer+1))
 $('up').disabled=layer>=height-1;$('down').disabled=layer<=0
 $('above').setAttribute('aria-pressed',!!state.above)
 const i=state.selected,far=i>=0&&chunks.point(i)[2]!==layer
 // 选中的东西在别的层：设备面板里那行位置可以点，点了跳到它那层（F 也行）。
 $('info').classList.toggle('far',far);$('info').title=far?'F 或点这里，跳到这一层':''
 if(i>=0){
  const [x,y,z]=chunks.point(i)
  $('info').textContent='L'+(z+1)+'  ('+x+', '+y+')'+(far?'　跳过去':'');$('info').dataset.name=registry[chunks.cells[i]]?.name??'空格'
 }else $('info').textContent=''
 view.draw()
}
// 每个场景一份存档：沙盒车间用原来的键，其他场景在后面接场景名。
const storage=wild?.storage??'factory.local.v1'+(world==='workshop'?'':'.'+world)
// 工厂库存：资源 ID 到数量，建造从这里扣、拆除退回这里。沙盒里一直是 null，建造不要钱。
// 库存按格子算：每种物品每满一堆占一格，零头再占一格，格数有上限，底部的手持栏是其中前十格。哪种放在哪格由 bag.js 排。
// 工具不成堆，一把占一格；wear 是每种工具各把还剩的耐久，最旧的在前。
let stock=null,held,used=0,wear={}
const slots=scenario.slots??24,pile=id=>reg.resources[id].tool?1:reg.resources[id].stack??64
// 这种物品还放得下几件：补满它最后一堆，再加上所有空格。
const room=id=>(slots-used)*pile(id)+(pile(id)-(stock[id]??0)%pile(id))%pile(id)
// 耐久条分六档缩短，一档多宽由样式按格子大小定。
function gauge(id,left){
 const u=document.createElement('u'),part=left/reg.resources[id].tool.uses
 u.style.setProperty('--n',Math.max(1,Math.ceil(part*6)));u.toggleAttribute('data-low',part<=.25)
 return u
}
function ledger(next,worn){
 if(!next)return
 stock=next;wear=worn??wear;kinds.stock(stock);mint?.stock(stock)
 const text=JSON.stringify([stock,wear])
 if(text===held)return
 held=text;$('bag').hidden=false;used=0
 // 每种物品拆成几格：工具一把一格，写剩下的耐久；其余每满一堆一格。
 const lists={}
 for(const [id,n] of Object.entries(stock)){
  const a=reg.resources[id].tool?wear[id]??[]:Array.from({length:Math.ceil(n/pile(id))},(_,k)=>Math.min(pile(id),n-k*pile(id)))
  if(a.length)lists[id]=a
  used+=a.length
 }
 grip.fill(lists)
 $('tracked').textContent=used+' / '+slots+' 格'
 plan.refresh();recipes();tip.refresh();card()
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
 kinds.reveal(known)
 // 新出现的东西和完成的任务报一声；开局和读档时不报。
 const names=[...registry.filter(m=>m&&known(Object.keys(m.cost??{}),m.unlock)).map(m=>m.name),...crafts.filter(craftable).map(c=>reg.resources[first(c)].name)]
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
// 开放世界里画面只装着镜头附近的，全世界有几台由核心数好送来。
const built=id=>wild?wild.link.built(id):chunks.count(kind(id))
const goals=q=>[...Object.entries(q.have??{}).map(([id,n])=>[named(id),tally(id),n]),...Object.entries(q.build??{}).map(([id,n])=>[reg.machines[id].name,built(id),n])]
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
 $('questNote').textContent=!now.length&&!later?'任务全部完成':[done.size&&'已完成 '+done.size+' 个',later&&'还剩 '+later+' 个'].filter(Boolean).join('，')
}
// 手工合成：配方是合成窗口里的一格格图标，左键排一份进队列，右键排五份，库存里有的材料当场扣掉，缺的中间产物自动排在前面，一件一件按时间做出来；点队列里的格子取消，没做的退料。
const crafts=Object.values(reg.crafts??{}),waits={station:'工位被拆了，在等',tool:'缺工具，在等',full:'库存放不下，在等',lack:'前面该做出来的材料不在库存里，在等'}
const tiers=['工具','材料','零件','组件','建筑','其他'],grade=id=>{const r=reg.resources[id],k=['material','part','component','machine'].indexOf(r.layer);return r.tool?0:k<0?5:k+1},tier=c=>grade(first(c))
const first=c=>Object.keys(c.outputs)[0],title=c=>reg.resources[first(c)].name+(c.outputs[first(c)]>1?' ×'+c.outputs[first(c)]:'')
const kind=id=>registry.findIndex(m=>m?.id===id)
// 这个配方缺工位或缺工具时做不了，说明缺哪样；都不缺是 undefined。
function idle(c){
 if(c.station&&!built(c.station))return '要先在地图上放一台'+reg.machines[c.station].name
 const tool=(c.tools??[]).find(id=>!tally(id))
 if(tool)return '库存里要有'+named(tool)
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
// 分类页签。最后一页「建筑」是能摆到地图上的东西的配方，后面接直接花材料造的。沙盒里没有合成，也没有页签，列出全部建筑。
const pages=[['all','全部',()=>true],['tool','工具',k=>k===0],['part','零件',k=>k===1||k===2||k===5],['component','组件',k=>k===3],['build','建筑',k=>k===4]]
let page=economy?'all':'build'
// 工具那组按材料的等级排，一套材料挨在一起。
const dishes=[...crafts].sort((a,b)=>tier(a)-tier(b)||rank(first(a))-rank(first(b))).map(c=>{
 const b=node('button','','cell'),id=first(c)
 const order=n=>{
  const why=blocked(c,n)
  if(why)notify(why)
  else if(!send({op:'craft',craft:c.id,count:n}))notify('等待上次操作完成')
 }
 b.craft=c;b.append(node('i',c.outputs[id]>1?String(c.outputs[id]):''));b.setAttribute('aria-label','合成 '+title(c))
 // 触屏点一下只出说明，说明框里有排一份和排五份的按钮。
 b.onclick=e=>{if(e.pointerType!=='touch')order(e.shiftKey?5:1)}
 b.oncontextmenu=e=>{e.preventDefault();if(e.pointerType!=='touch')order(5)}
 tip.watch(b,touch=>{
  const why=blocked(c),list=node('ul')
  for(const [id,n] of Object.entries(c.inputs)){
   const li=node('li',[art.icon(id),reg.resources[id].name,node('span',(stock?.[id]??0)+' / '+n)])
   li.toggleAttribute('data-short',(stock?.[id]??0)<n);list.append(li)
  }
  const how=[c.time/20+' 秒',c.station&&'在'+reg.machines[c.station].name+'上',c.tools?.length&&'用'+c.tools.map(named).join('、')].filter(Boolean).join(' · ')
  const act=n=>{const x=node('button','做 '+n+' 份');x.onclick=()=>order(n);return x}
  return [node('b',title(c)),list,node('small',how),...why?[node('em',why)]:[],touch?node('div',[act(1),act(5)],'row'):node('small','左键做 1 份，右键做 5 份')]
 })
 return b
})
function recipes(){
 if(!stock||!crafts.length)return
 const only=pages.find(p=>p[0]===page)[2],state=dishes.map(b=>craftable(b.craft)?blocked(b.craft)?1:2:0)
 if(page+state===listed)return
 listed=page+state;$('make').hidden=false
 dishes.forEach((b,k)=>{b.hidden=!state[k]||!only(tier(b.craft));b.toggleAttribute('data-short',state[k]===1)})
 tip.refresh()
}
function turnTo(id){
 page=id;$('craftList').scrollTop=0;kinds.show(id==='build')
 for(const b of $('craftTabs').children)b.setAttribute('aria-pressed',b.value===id)
 recipes()
}
function kitchen(){
 $('craftTabs').append(...pages.map(([id,name])=>{
  const b=node('button'),pic=node('span')
  b.value=id;pic.innerHTML=icons.tabs[id];b.append(pic,name)
  b.onclick=()=>turnTo(id)
  return b
 }))
 // 先按 catalog 登记的尺寸占位。
 for(const b of dishes)b.prepend(art.icon(first(b.craft),true))
 $('craftList').append(node('div',[...economy?dishes:[],...kinds.cells]))
 if(!economy){$('craftTitle').textContent=$('make').textContent='建筑';$('line').hidden=$('craftTabs').hidden=true;$('make').hidden=false}
 turnTo(page)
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
 // 第一格的条从空涨到满。只动条，不重建按钮：按到一半换掉的按钮点不中。
 const bar=o=>Math.round((1-o.left/reg.crafts[o.craft].time)*6),text=JSON.stringify([queue.map(o=>[o.id,o.craft,o.count]),wait,seen?.size])
 if(text===lined){if(queue[0])$('queue').firstChild.querySelector('u').style.setProperty('--n',bar(queue[0]));return}
 lined=text
 const total=queue.reduce((n,o)=>n+o.count,0)
 $('make').textContent='合成'+(total?' '+total:'')
 $('queue').replaceChildren(...queue.map((o,k)=>{
  const c=reg.crafts[o.craft],b=document.createElement('button'),i=document.createElement('i'),u=document.createElement('u')
  b.className='cell';i.textContent=o.count>1?o.count:''
  // 只有第一格在做，等着的时候条变成琥珀色。
  u.style.setProperty('--n',k?0:bar(o));u.className=!k&&wait?'held':'busy'
  b.append(art.icon(first(c),true),i,u);b.setAttribute('aria-label','取消 '+title(c)+' '+o.count+' 件');b.title='点一下取消，没做的退料'
  b.onclick=()=>{if(!send({op:'cancel',at:k,id:o.id}))notify('等待上次操作完成')}
  return b
 }))
 $('queueNote').textContent=!queue.length?dishes.some(b=>craftable(b.craft))?'点配方排进队列，做好的进库存':'拿到材料后，用得上它的配方会列在这里':wait?waits[wait]:''
}
// 采完一份：进了库存就报采到什么；工具不对时什么都没有；库存满了或工具没了，这一份作废。
function reaped(h){
 if(!h)return
 // 岩体采一次就没了：从画面上拿掉，埋在它后面的邻格露出来。
 if(h.gone){chunks.dig(h.cell);ghost();mini?.patch()}
 const s=reg.spots[h.spot],got=h.waste?'工具不对，'+s.name+'什么也没采到':'+ '+Object.entries(s.yields).map(([id,n])=>reg.resources[id].name+' '+n).join('、')
 if(h.cell>=0)gather.finish(h,s)
 notify(h.error==='full'?'库存放不下，这份'+s.name+'没采到':h.error?'工具不在了，这份'+s.name+'没采到':h.broke?got+'　'+reg.resources[h.broke].name+'用坏了':got,h.error||h.waste&&!h.broke?'blocked':h.broke?'broke':s.class==='wood'?'wood':'stone')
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
const errors={...wild?.link.refusals,locked:'还没解锁',quest:'这个任务现在交不了',spot:'资源点和岩体上不能建造',buried:'埋在山里的岩体够不着，从露在外面的一格采起',floor:'水面上立不住东西，从上一层跨过去',relief:'场景的山体无效',gather:'沙盒里不用采集',creative:'只有创造模式能随意拿取物品',cost:'材料不足',full:'库存放不下了，先腾出格子',carry:'这种东西不能用手取放',tool:'手里或库存里没有对的工具',craft:'这个配方做不了',queue:'合成队列排满了',station:'要先放下配方需要的工位',inventory:'场景的初始库存无效',empty:'这里是空格',occupied:'该格已被占用',links:'只有管道能改连接',history:'没有可撤销的操作',stock:'请先转移库存，再拆除设备',running:'加工中，请先选择本批后停机',save:'存档不兼容',port:'端口配置无效',bounds:'超出地图范围',anchor:'请点机器本体再拆除',rot:'朝向无效',socket:'这个舱位装不了这种舱室'}
// 正在等读档的回执。
let loading=false
// 固定地图要手动存，离开之前要知道有没有没存的：存过、读过以后又做了什么，或者接着存档玩的、工厂自己又走了五秒以上。
// based 是存档里是第几 Tick，没存过也没读过是 null。after 是存好以后要做的事。
let edited=false,based=null,ticked=0,after=null
const post=lab?()=>false:(wild?.link.connect??connect)(data=>{
 if(data.save){
  const go=after
  after=null
  try{localStorage.setItem(storage,JSON.stringify(data.save));if(economy)grip.save();notify('已保存到本机','saved');edited=false;based=ticked}
  catch{notify('保存失败，请检查浏览器存储空间');return}
  go?.()
  return
 }
 // 命令做成了，放它的声音；被核心拒绝的走下面的报错，配「不行」的声音。
 if(doing)sound.cue(doing)
 doing=null
 if(ready&&!loading)edited=true
 // 开放世界的回执：画面和库存的变化另走视口那条路。
 if(data.wild){
  // 采集刚开始时的工具提示要留到玩家看得见。
  if(data.op!=='gather')$('message').textContent=''
  if(data.broke)notify(reg.resources[data.broke].name+'用坏了','broke')
  if(data.moved===0&&['take','put'].includes(data.op))notify('一件也没搬动')
  return
 }
 if(data.stopped)return
 // 排队和取消合成的回执：库存、工具和队列。
 if(data.crafting){
  ledger(data.stock,data.tools);line(data.queue,data.wait)
  // 交付的回执多带完成了的任务。
  if(data.quests)learn([...seen],data.quests)
  return
 }
 // 开始采集的回执：正在采哪一格，采完的结果随状态来。
 if('gathering' in data)return gather.update(data.gathering)
 // 手动取放的回执：只带库存和搬了几件。
 if(data.moved!=null){
  ledger(data.stock)
  if(!data.moved)notify('一件也没搬动')
  return
 }
 // 读档：格子照存档时的排法摆。
 if(data.base===null&&loading){loading=false;edited=false;based=-1;if(economy){grip.load();held='';pick('modify',0)}}
 ledger(data.stock,data.tools)
 if(data.base===null){
  gather.clear();plan.cancel();disc.close();state.selected=-1;$('device').hidden=true
  // 开局或读档：重新认一遍见过的物品，这次不报新解锁。
  if(data.seen){seen=null;learned=null;done=new Set;learn(data.seen,data.quests)}
 }
 const count=chunks.patch({...data,spots:data.spots?.map(([i,id])=>[i,reg.spots[id]])})
 if(data.base===null)din?.reset();mini?.patch();census()
 view.calm(data.edits.map(e=>e[0]))
 $('revision').textContent='v'+data.version+' · 更新 '+count+' 块'
 $('revision').title='拓扑检查 '+data.visited+' 格'
 $('undo').disabled=!data.undo
 $('message').textContent=''
 if(data.broke)notify(reg.resources[data.broke].name+'用坏了','broke')
 ready=true;sync();plan.refresh();disc.refresh();ghost();marks();kinds.start()
 // 工位建了或拆了，配方能不能做跟着变。
 listed='';recipes()
},err=>(loading=false,doing=after=null,notify)(err==='ground'?'这台设备要有一格落在'+(reg.floors[registry[item]?.floor]?.name??'它要的地面')+'上':errors[err]??err),(s,pace)=>{
 ticked=s.tick
 if(based<0)based=ticked
 if(wild)drive(s)
 if(s.flows)view.flows(s.flows)
 if(s.busy)din?.busy(s.busy)
 // 队列里的件数在状态里变少，就是刚做好了一件；取消的回执不走这里。
 const due=s.queue?.reduce((n,o)=>n+o.count,0)
 if(due<queue.reduce((n,o)=>n+o.count,0))sound.cue('made')
 ledger(s.stock,s.tools);line(s.queue,s.wait);gather.update(s.gathering);reaped(s.harvest);learn(s.seen,s.quests);tasks()
 view.run(pace>0);din?.run(pace>0)
 const [id,n]=Object.entries(s.inventory??{})[0]??[]
 if(id&&!stock){
  const r=reg.resources[id]
  $('holdName').textContent=r.name;$('tracked').textContent=n+(r.unit==='ml'?' mL':' 件')
 }
 const seconds=Math.floor(s.tick/20)
 $('time').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')+(s.still?' 静止':'')
 // 世界里没有要发生的事时 Tick 不走，写出来，免得以为卡住了。
 if(wild)$('time').title=s.still?'工厂里没有正在进行的事，时间停着，做点什么就接着走':''
 if(s.index===state.selected&&!plan.active()){
  const shut=$('device').hidden
  display(s,wild?s.item:registry[chunks.cells[state.selected]])
  if(shut&&!$('device').hidden)wins.open($('device'))
 }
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
// 开放世界里一条线可以很长，拖的时候就写出整条要多少料。
const plan=planner(view,registry,send,notify,lack,wild&&economy?(cost,n)=>n?Object.entries(cost??{}).map(([id,c])=>reg.resources[id].name+' '+c*n+' 件').join('、')+' · ':'':undefined)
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
state.moved=wild?()=>{disc.close();if(wild.link.astray)select(-1)}:disc.close
// 拿着舱室时，看得见的各层里还空着、装得下它的舱位罩上绿光。
function marks(){
 view.sockets(mode==='build'&&hatch()?chunks.free(item).filter(([c])=>state.above||chunks.point(c)[2]<=state.layer):[])
}
// 指针下的建造虚影：空格显示待放置的模型，占用格整个叠红，待拆格显示红框。
// 多格机器以指针所在格为西北下角：占地里有格被占或出界时虚影整个变红，被占的物体叠红。
function ghost(){
 if(plan.active())return
 if(mode==='gather')return view.preview(spot(hovered)&&!buried(hovered)?[[chunks.origin(hovered),'frame',null,0]]:[])
 if(hovered<0||look()||mode==='build'&&(!item||hatch()))return view.preview([])
 if(mode==='destroy')return view.preview(chunks.cells[hovered]?[[chunks.root(hovered),'frame',null,0]]:[])
 const turn=registry[item].pipe?0:rot,cover=chunks.cover(hovered,registry[item],turn),soil=chunks.grounded(cover??[],registry[item]),taken=(cover??[hovered]).filter(c=>!chunks.known(c)||chunks.cells[c]||spot(c)||soil.bad.includes(c))
 const single=cover?.length===1&&taken.length
 // 落在水面上的格和被占的格一样叠红；机器要的地板一格没踩到（补水泵没挨着水）时虚影整个变红。
 view.preview([[hovered,false,single?null:registry[item],0,turn],...taken.map(c=>[c,true,null,0])],!cover||taken.length>0||soil.miss)
}
// 建造模式下把待放置的机器顺时针转 90°。
function spin(){
 if(mode!=='build'||!item||hatch()||registry[item].pipe)return
 rot=(rot+1)%4;ghost();sound.cue('turn')
}
// keep 为真时手里的东西和选中的格子不动：换模式和选格子时这么调。
function pick(next,id=item,keep){
 plan.cancel();disc.close()
 if(!keep){hand=null;grip.release()}
 mode=next;item=id
 // 选中物品后才显示模式按钮和分层遮板；Esc、右键或再点一次选中的格子取消选中。
 // 舱室装在机器的面上，不分层，不铺遮板。
 state.grid=!!item&&!hatch();$('tool').hidden=!item&&!economy
 $('tool').toggleAttribute('data-solo',avail().length<2)
 $('tool').dataset.mode=mode;$('toolIcon').innerHTML=icons.modes[mode];$('toolName').textContent=names[mode]
 $('spin').hidden=mode!=='build'||!item||!!hatch()||!!registry[item].pipe
 kinds.select(mode==='build'?item:-1);grip.light(economy||mode==='build')
 if(look())sync()
 else select(-1)
 ghost();marks();card()
}
// 顶部中间的信息框，写指着或拿着的是什么：先看指针下的手持栏格子，再看手里要建的，再看地图上指着的东西，最后是选中的那一格。
let aimed=null,lit=-1
function card(){
 const t=item?kinds.info(item):null,c=aimed==null?null:grip.at(aimed)
 let name='',text='',hint=''
 if(c&&!(t&&aimed===grip.sel))[name,text,hint]=about(...c)
 else if(t){
  name=t.name;text=[t.text,t.price].filter(Boolean).join('\n')
  hint=hints[hatch()?'hatch':registry[item].pipe?'pipe':'build']
 }else{
  const s=lit>=0?spot(lit):null,m=lit>=0&&registry[chunks.cells[lit]]
  hint=hints[economy&&mode==='destroy'?'wreck':mode].replace(avail().length<2?'Tab 换模式　':'','')
  if(s){
   name=s.name
   text=buried(lit)?'埋在山里，从露在外面的一格采起':(s.hand?'空手就能采，'+toolFor(s.class,s.level)+'更快':'要用'+toolFor(s.class,s.level)+'采')+' · 出'+Object.keys(s.yields).map(id=>reg.resources[id].name).join('、')+(economy&&!apt(s)?'\n'+(hand?'手里的工具不对，':'空手')+'采要 10 倍时间，什么也拿不到':'')
  }else if(m){
   const [x,y,z]=chunks.point(lit)
   name=m.name;text='L'+(z+1)+'  ('+x+', '+y+')'
   hint||=m.pipe?economy?'':hints.link.split('　')[0]:'点一下看库存和端口'
  }else if(grip.at(grip.sel))[name,text]=about(...grip.at(grip.sel))
 }
 $('card').hidden=!name
 const [b,span,small]=$('card').querySelectorAll('b,span,small')
 b.textContent=name;span.textContent=text;small.textContent=hint
}
state.pointed=i=>{lit=i;card()}
// 一格东西的名字、说明和操作。
function about(id,n,total){
 const r=reg.resources[id],b=economy?kinds.packed(id):kinds.find(id)
 if(!economy)return [b.name,b.text,'点一下拿在手里　拖动换位　右键拿掉']
 if(r.tool)return [r.name,'耐久 '+n+' / '+r.tool.uses+(works(id).some(c=>classes.has(c))?'\n等级 '+rank(id)+' · 采集 '+(r.tool.speed??1)+' 倍速':''),works(id).length?'点一下拿在手里　拖动换位':'合成时用，放在库存里就行']
 return [r.name,(b?b.text+'\n':'')+'共 '+total+' 件',b?'点一下拿在手里　拖动换位':'拖动换位']
}
// 上次拿着的东西：中键放下之后再按一次拿回来。一开始是手持栏第一格。
let last=()=>grip.choose(0,false)
// 从「建筑」页直接拿起一样东西，再点一次放下：沙盒里的全部建筑，和有库存时直接花材料造的那些。
function take(t){
 const off=mode==='build'&&t.value===item
 sound.cue(off?'drop':'pick');pick(off?'modify':'build',off?0:t.value)
 if(!off)last=()=>take(t)
}
// 选中的格子变了，手里跟着换：工具拿在手里，机器准备摆，别的东西拿不了，和空手一样。quiet 是格子里的东西自己变了，不是玩家选的。
function hold(id,quiet){
 const t=id&&(economy?kinds.packed(id):kinds.find(id)),tool=economy&&id&&works(id).length?id:null,k=grip.sel
 if(k>=10&&!t&&!tool)return false
 if(quiet&&tool===hand&&(t?.value??0)===item)return
 if(!quiet){sound.cue(k<0?'drop':'pick');if(k>=0)last=()=>grip.choose(k,false)}
 hand=tool;item=t?.value??0
 pick(economy?avail()[0]:item?'build':'modify',item,true)
}
const kinds=catalog(registry,reg,art,models,economy,take,(t,at)=>{const k=[...$('slots').children].indexOf(at?.closest('.slot'));if(k>=0)grip.put(k,t.id)})
const grip=bag({
 size:economy?Math.max(10,slots):10,economy,store:storage+'.bar',live:!!wild,hold,
 face:id=>economy?art.icon(id,true):kinds.image(kinds.find(id)),
 gauge:(id,n)=>economy&&reg.resources[id].tool?gauge(id,n):null,
 // 格子的读法；沙盒里就是建筑的名字，认不得的 ID 返回空。
 name:(id,n)=>{
  if(!economy)return kinds.find(id)?.name
  const r=reg.resources[id]
  return r&&r.name+(r.tool?' 耐久 '+n+' / '+r.tool.uses:' '+n+' 件')
 },
 tell(...c){const [name,text,hint]=about(...c);return [node('b',name),...text.split('\n').map(s=>node('span',s)),node('small',hint.replace('　','，')+'，按数字键换到手持栏')]},
 about:k=>{aimed=k;card()},
})
kitchen()
// 创造模式的物品面板，平时是 null。要在 catalog 登记图标之后建。
const mint=scenario.creative?conjurer(reg,art.icon,cmd=>send(cmd)||notify('等待上次操作完成'),pile,grade,tiers):null
// 开关面板的按钮都在顶上：创造、库存、合成、任务、菜单。库存贴在手持栏上面，其余是能拖的窗口。窄屏放不下两块，开一块就收起别的。
const narrow=()=>document.documentElement.classList.contains('narrow'),wins=windows(settings,keep)
const panels={mint:['openMint','closeMint'],stock:['bag'],craft:['make','closeCraft'],quest:['task','closeQuest'],menu:['openMenu','closeMenu'],...wild&&{keep:['openKeep','closeKeep'],places:['openPlaces','closePlaces']}}
function panel(id,open){
 $(id).hidden=!open;$(panels[id][0]).setAttribute('aria-pressed',open)
 if(open&&id!=='stock')wins.open($(id))
 if(open&&narrow())for(const other in panels)if(other!==id)panel(other,false)
 // 存档和地点摆在同一处，开一个收另一个。
 if(open&&(id==='keep'||id==='places'))panel(id==='keep'?'places':'keep',false)
 if(open&&id==='keep')wild.refresh()
}
const flip=id=>{if($(panels[id][0]).hidden)return;sound.cue($(id).hidden?'open':'close');panel(id,$(id).hidden)}
for(const [id,[toggle,close]] of Object.entries(panels)){
 $(toggle).onclick=()=>flip(id)
 if(close)$(close).onclick=()=>{sound.cue('close');panel(id,false)}
}
// 带任务树的世界一开局就摊开任务面板，告诉玩家第一步做什么；创造模式摊开的是物品面板。窄屏上不挡地图，留给玩家自己点开。
$('openMint').hidden=!mint
if(economy&&!narrow())mint?panel('mint',true):quests.length&&panel('quest',true)
// 信息栏：时间、世界、指针下的地面和坐标、建了多少、库存用了多少。
$('place').textContent=wild?wild.name:scenario.creative?'创造模式':{start:'开局地图',workshop:'沙盒车间',showcase:'林缘试摆'}[world]??world
function survey(x,y){
 const i=x==null?-1:view.pick(x,y),[a,b,c]=i<0?[]:chunks.point(i)
 $('coords').textContent=i<0?'—':a+', '+b+' · L'+(c+1)
 $('soil').textContent=i<0?'—':land?chunks.floor(a,b)?.name??'还没载入':'水泥地'
}
function census(){
 const {machines,pipes}=(wild?.link??chunks).census()
 $('census').textContent=machines+' 台 · 管 '+pipes+' 格'
}
if(!lab)mini=minimap($('mini'),view,tones(reg),wild?.stream)
// 左下角的拖动盘：按住往哪边偏，镜头就往哪边走，偏得越多越快。拿着管道时左键拖拽是铺管，触屏单指也是，这时靠它挪镜头。
// 正在做别的镜头手势时，它换成那个手势的图标。
const pad=$('gesture')
function gesture(kind='pan'){if(pad.dataset.kind!==kind||!pad.dataset.drawn){pad.dataset.kind=kind;pad.dataset.drawn=1;pad.querySelector('span').innerHTML=icons.camera[kind]}}
gesture()
let push=null
pad.onpointerdown=pad.onpointermove=e=>{
 if(!(e.buttons&1))return
 const r=pad.getBoundingClientRect(),x=(e.clientX-r.left)*2/r.width-1,y=(e.clientY-r.top)*2/r.height-1,l=Math.max(1,Math.hypot(x,y)),idle=!push
 push=[x/l,y/l];pad.setPointerCapture(e.pointerId);pad.toggleAttribute('data-on',true)
 if(!idle)return
 let last=performance.now()
 const step=now=>{
  if(!push)return
  const d=Math.min(.05,(now-last)/1e3)*view.ear()[4]*1.2
  last=now;view.pan(push[0]*d,push[1]*d);requestAnimationFrame(step)
 }
 requestAnimationFrame(step)
}
pad.onpointerup=pad.onpointercancel=()=>{push=null;pad.removeAttribute('data-on')}
// 界面上右键不弹浏览器菜单。
$('ui').addEventListener('contextmenu',e=>{if(!e.target.matches('input'))e.preventDefault()})
const cycle=()=>{const list=avail();if(list.length>1)sound.cue('mode');pick(list[(list.indexOf(mode)+1)%list.length],item,true)}
// 有库存的场景没有撤销：摆错了拆掉重摆，材料原价退回。
if(economy){$('modes').classList.add('kit');pick('modify',0)}
$('tool').onclick=cycle
$('spin').onclick=spin
if(!economy)$('toolIcon').innerHTML=icons.modes[mode]
$('closeDevice').onclick=()=>{sound.cue('close');disc.close();select(-1)}
$('save').onclick=()=>send({op:'save'})
$('load').onclick=()=>{
 try{
  const save=JSON.parse(localStorage.getItem(storage))
  if(!save)return notify('本机还没有存档')
  if(confirm('读取本机存档？当前未保存的建造和生产进度将被替换。'))loading=send({op:'init',packs,scenario,save})
 }catch{notify('无法读取存档')}
}
function setSpeed(){
 send({op:'speed',speed:$('pause').textContent==='继续'?0:speed})
}
// 去开放世界：这里没存的先问一声。回来时要回到这个场景，网址参数一起带过去。
$('openWorlds').onclick=async()=>{
 const go=()=>{location.href=location.pathname+'?'+new URLSearchParams({worlds:'',back:location.search})}
 if(!edited&&(based===null||ticked<=based+100))return go()
 const {ask}=await import('./open/ask.js')
 const r=await ask({title:'还有没保存的进度',text:'去开放世界要离开这里，没保存的建造和生产进度就没有了。',buttons:[['取消',null],['直接过去','go','bad'],['保存并过去','save','main']]})
 if(r==='go')go()
 if(r!=='save')return
 // 上一条命令还没回执就等一等。
 after=go
 while(after&&!send({op:'save'}))await new Promise(f=>setTimeout(f,50))
}
$('pause').onclick=()=>{$('pause').textContent=$('pause').textContent==='暂停'?'继续':'暂停';sound.cue($('pause').textContent==='继续'?'pause':'resume');setSpeed()}
$('speed').onclick=()=>{speed=speed===1?5:speed===5?20:1;$('speed').textContent=speed+'×';setSpeed()}
// 开放世界的这两个按钮照 Worker 说的显示，改成了才变；只能看的和停下了的按不动。
let drive=()=>{}
if(wild){
 let now={speed:0,pace:1}
 drive=s=>{now=s;$('undo').disabled=!s.able||!s.undo;$('pause').textContent=s.speed?'暂停':'继续';$('speed').textContent=s.pace+'×';$('pause').disabled=$('speed').disabled=!s.able}
 $('pause').onclick=()=>{sound.cue(now.speed?'pause':'resume');send({op:'speed',speed:now.speed?0:now.pace})}
 $('speed').onclick=()=>send({op:'speed',pace:now.pace===1?5:now.pace===5?20:1})
}
if(!wild)send({op:'init',packs,scenario})
function layer(z){
 const old=state.layer
 state.layer=Math.min(height-1,Math.max(0,z))
 if(state.layer!==old)sound.cue('layer')
 // 运转和物流只发看得见的几层，换层就要重新订。
 wild?.stream.layer()
 hovered=-1;disc.close();plan.level(state.layer);sync();ghost();marks()
}
// 层级条：按下或拖动，跳到指针所在高度的那一层。
$('level').onpointerdown=$('level').onpointermove=e=>{
 const bar=e.currentTarget.querySelector('.tall>svg')
 if(!bar||!e.buttons)return
 e.currentTarget.setPointerCapture(e.pointerId)
 const r=bar.getBoundingClientRect()
 layer(Math.floor((r.bottom-e.clientY)/r.height*height))
}
// 跳到选中的那一格所在的层：高的机器接口在半空，一层一层按上去太慢。
function reach(){if(state.selected>=0)layer(chunks.point(state.selected)[2])}
$('info').onclick=reach
// 层级可见性：切换当前层上方各层的显示。
function above(){state.above=!state.above;wild?.stream.layer();sound.cue(state.above?'on':'off');sync();marks()}
// 层级栏的按钮：悬停或聚焦时在层级栏左边显示说明，与按钮顶边对齐。
for(const [id,icon,title,key,text,act] of [
 ['above',icons.eye,'切换层级可见性','V','切换当前层级<em>上方</em>造物的可见性。',above],
 ['up',icons.up,'上升一层','E','切到上一层，PgUp 也可以，铺管途中还能用滚轮。',()=>layer(state.layer+1)],
 ['down',icons.down,'下降一层','Q','切到下一层，PgDn 也可以，铺管途中还能用滚轮。',()=>layer(state.layer-1)],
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
$('home').onclick=()=>{if(wild)afar();view.home()}
$('undo').onclick=()=>send({op:'undo'})
// 手里有没有东西：选中了空格也算，滚轮这时换格子。
const busy=()=>!!(item||hand||grip.sel>=0)
// 放下手里的东西，回到空手。
function rest(){if(busy())sound.cue('drop');pick('modify',0)}
// 中键：手里有东西就放下，空着手就拿回上次那样。滚轮在手持栏上转，不管手里有没有东西都换格子。
const toggle=()=>busy()?rest():last(),roll=notch()
$('dock').addEventListener('wheel',e=>{e.preventDefault();const s=roll(e.deltaY);if(s)grip.turn(s)},{passive:false})
// 鼠标点按钮不留焦点，不然接着按键盘时那个按钮会亮出焦点框；按下滚轮也不触发浏览器的自动滚动。
$('ui').addEventListener('mousedown',e=>{if(e.button===1||e.target.closest('button')){e.preventDefault();document.activeElement?.blur()}})
$('ui').addEventListener('auxclick',e=>{if(e.button===1)toggle()})
// 数字键：沙盒里指针停在「建筑」页的一样东西上时，把它放进那一格；其余交给格子。
function digit(n){const t=!economy&&tip.owned()?.thing;t?grip.put(n,t.id):grip.key(n)}
const pans={w:[0,-1],a:[-1,0],s:[0,1],d:[1,0],arrowup:[0,-1],arrowleft:[-1,0],arrowdown:[0,1],arrowright:[1,0]}
window.onkeydown=e=>{
 if(document.querySelector('dialog[open],main[inert]')||e.target.matches?.('input,select'))return
 const key=e.key.toLowerCase()
 if(key==='pageup'||key==='pagedown'){e.preventDefault();layer(state.layer+(key==='pageup'?1:-1))}
 else if(e.ctrlKey||e.metaKey){if(key==='z'&&!economy){e.preventDefault();if(wild)send({op:'undo'});else $('undo').click()}}
 // Esc 先放下手里的东西，空着手就收起最上面的窗口，最后收起库存。
 else if(key==='escape'){
  const w=wins.front()
  if(busy()||state.selected>=0&&!w)rest()
  else if(w?.id==='device')$('closeDevice').click()
  else if(w)flip(w.id)
  else if(!$('stock').hidden)flip('stock')
 }
 else if(key==='m')notify(sound.toggle()?'声音已打开':'已静音','on')
 else if(key==='i'&&economy)flip('stock')
 else if(key==='c')flip('craft')
 else if(key==='tab'){e.preventDefault();if(item||economy)cycle()}
 else if(key==='e'||key==='q')layer(state.layer+(key==='e'?1:-1))
 else if(key==='v')above()
 else if(key==='f')reach()
 else if(key==='r')spin()
 else if(key===' '){e.preventDefault();plan.anchor()}
 else if(pans[key]){e.preventDefault();view.pan(...pans[key])}
 else if(/^[0-9]$/.test(key))digit((+key+9)%10)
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
  // 还没载入的地方画面上什么都没有，而核心自己会按需取地形，不会替这里拦：先不让动。
  if(wild&&!look()&&at>=0){
   const turn=registry[item]?.pipe?0:rot,cells=mode==='build'&&item?chunks.cover(i,registry[item],turn)??[i]:[at]
   if(!cells.every(c=>chunks.known(c)))return notify(errors.unloaded)
  }
  // 点到资源点：采集模式用手里的工具采；空手查看时，允许徒手的资源点（树）直接采。
  const s=mode==='build'?null:spot(i)
  if(s||mode==='gather'){
   if(!s)notify('点树、石头或矿点来采集')
   else if(mode==='destroy'||mode==='link')notify('资源点拆不掉，换到采集模式')
   else if(buried(i))notify(errors.buried)
   else if(!send({op:'gather',index:i}))notify('等待上次操作完成')
   // 工具不对也照采，先说一声会白费力气。
   else if(!apt(s))notify('采'+s.name+'要用'+toolFor(s.class,s.level)+'，这样采要 10 倍时间，什么也拿不到')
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
  else if(i>=0&&(mode==='destroy'||item)&&!send({op:'edit',edits:[edit]}))notify('等待上次操作完成')
 },
 hover(x,y){
  survey(x,y)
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
 middle:toggle,held:busy,turn:s=>grip.turn(s),
 // 正在做的镜头手势：pan、turn、lean，或 null 表示没有。
 camera(kind){
  gesture(kind??'pan')
 },
})
// 开局停在场景里摆了东西的最高一层，空场景从地面层建起：世界可以很高，不能一开局就停在空无一物的顶层。
if(!wild)state.layer=Math.min(height-1,Math.max(0,...[...scenario.fixtures,...scenario.nodes.map(n=>[n.cell,n.machine])].map(([i,id])=>Math.floor(i/(size[0]*size[1]))+(reg.machines[id]?.size?.[2]??1)-1)))
sync()
if(wild)settle()
// 镜头要一下子挪到远处：手里在做的先收起来，选中和指着的东西离得太远就换不回格号了。
function afar(){plan.cancel();disc.close();select(-1);hovered=lit=-1;gather.clear();card()}
// 接上开放世界。装入、释放和改动每秒有很多次，界面上跟着变的东西攒一下再一起更新。
function settle(){
 let due=0
 const changed=()=>{due=0;mini.patch();census();plan.refresh();disc.refresh();ghost();marks();listed='';recipes();sync()}
 for(const id of ['save','load','openLab','openWorlds'])$(id).hidden=true
 $('files').hidden=true;$('wildFiles').hidden=$('mark').hidden=false
 document.documentElement.classList.add('wild')
 $('revision').textContent=wild.label
 if(economy)grip.load()
 state.layer=Math.min(height-1,wild.layer)
 const jump=(x,y,z)=>{afar();if(z!==undefined)layer(z);view.go(x,y)}
 wild.ready(view,{jump,notify,flip,changed:()=>{due||=setTimeout(changed,80)}})
 ready=true;sync();kinds.start(()=>wild.stream.waiting)
}
// 测试场景的代码按需加载，平时不请求。
if(lab)import('./swatch.js').then(m=>m.open(view,models,registry,query)).catch(fail)
