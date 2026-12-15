import './pixel.js'
import {connect} from './runtime/client.js'
import {createView} from './render/view.js'
import {createModels} from './render/models.js'
import {loadArt} from './render/art.js'
import {bind} from './input.js'
import {loadLab} from './lab.js'
import {planner} from './route.js'
import {inspector} from './device.js'
import {hotbar} from './hotbar.js'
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
const view=createView($('map'),size,registry,art,models,calls=>{
 $('calls').textContent=calls+' 次绘制'
 if(!debug||!view)return
 const [a,t,z,x,y,w,h]=view.pose()
 debug.dataset.pose='pose='+[a,t,z,x,y].map(v=>+v.toFixed(5)).join()+' 画布='+w+'x'+h+' dpr='+devicePixelRatio
 probe.pose.textContent='转角 '+a.toFixed(4)+'  俯角 '+t.toFixed(4)+'\n缩放 '+(+z.toFixed(4))+'  中心 '+x.toFixed(2)+','+y.toFixed(2)+'\n画布 '+(+w.toFixed(1))+'×'+(+h.toFixed(1))+'  dpr '+devicePixelRatio
},probe)
if(query.has('pose'))view.pose(query.get('pose').split(',').map(Number))
const {state,chunks}=view
// 本机设置，和存档分开存：动画开关（流体流动、指示灯闪烁）和物流线路层的开关。动画没存过时默认开，系统要求减少动态效果时默认关。
// 测试场景里按钮收起，由面板上自己的开关管（见 swatch.js）。
const prefs='factory.settings.v1',settings=(()=>{try{return JSON.parse(localStorage.getItem(prefs))??{}}catch{return {}}})()
function motion(on){
 $('motion').setAttribute('aria-pressed',on)
 if(!lab)view.animate(on)
}
motion(settings.motion??!matchMedia('(prefers-reduced-motion: reduce)').matches)
$('motion').onclick=()=>{
 settings.motion=$('motion').getAttribute('aria-pressed')!=='true'
 try{localStorage.setItem(prefs,JSON.stringify(settings))}catch{}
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
 try{localStorage.setItem(prefs,JSON.stringify(settings))}catch{}
 routes(settings.flows)
}
// 三种模式：修改（看设备、改端口和管道连接）、建造（放物品栏里选中的东西）、破坏（拆除），Tab 按此顺序循环。
const order=['modify','build','destroy'],names={modify:'修改',build:'建造',destroy:'破坏'}
// rot 是待放置机器的朝向：俯视顺时针转过几个 90°，管道不转。
// item 是物品栏里选中的东西：机器和管道是注册表编号，舱室是它的 ID（字符串），没选是 0。
let ready=false,mode='modify',item=0,hovered=-1,dialing=false,rot=0
const hatch=()=>typeof item==='string'?reg.hatches[item]:null
const hints={hatch:'点泛绿光的面装上舱室　拆换在机器的舱室面板里　右键退出',build:'左键放置　R 旋转　拖拽铺管　空格折点　滚轮或 E/Q 换层　右键退出',destroy:'左键拆除　右键退出',modify:'点设备看库存和端口　点管道后朝六个方向拖动，改那一面的连接'}
function sync(){
 // 层级图标不标层号：当前层琥珀色，下层亮，上层显示时暗、隐藏时更暗。
 const {layer}=state,level=$('level')
 level.innerHTML=icons.stack(Array.from({length:size[2]},(_,z)=>z===layer?'#60cdff':z<layer?'#8a909d':state.above?'#555c6b':'#353a45'))
 level.dataset.layer=layer+1;level.setAttribute('aria-label','当前层 L'+(layer+1))
 $('up').disabled=layer>=size[2]-1;$('down').disabled=layer<=0
 $('above').setAttribute('aria-pressed',!!state.above)
 const i=state.selected
 if(i>=0){
  const [x,y,z]=chunks.point(i)
  $('info').textContent=(z===state.layer?'':'已选 · ')+(registry[chunks.cells[i]]?.name??'空格')+' · L'+(z+1)+'  ('+x+', '+y+')'
 }else $('info').textContent=mode==='modify'?'点选设备或管道':mode==='destroy'?'点选要拆除的设备或管道':hatch()?'安装 '+hatch().name:item?'放置 '+registry[item].name:'从物品栏选要建的东西'
 view.draw()
}
// 每个场景一份存档：沙盒车间用原来的键，其他场景在后面接场景名。
const storage='factory.local.v1'+(world==='workshop'?'':'.'+world)
// 工厂库存：资源 ID 到数量，建造从这里扣、拆除退回这里。沙盒里一直是 null，建造不要钱。
// 库存按格子算：每种物品每满一堆占一格，零头再占一格，格数有上限。格子自动排，不能手摆。
let stock=null,held,used=0
const slots=scenario.slots??24,pile=id=>reg.resources[id].stack??64
// 这种物品还放得下几件：补满它最后一堆，再加上所有空格。
const room=id=>(slots-used)*pile(id)+(pile(id)-(stock[id]??0)%pile(id))%pile(id)
function ledger(next){
 if(!next)return
 stock=next;bar.stock(stock)
 const text=JSON.stringify(stock)
 if(text===held)return
 held=text;$('bag').hidden=false
 const cells=[]
 for(const [id,n] of Object.entries(stock))for(let left=n;left>0;left-=pile(id))cells.push([id,Math.min(left,pile(id)),n])
 used=cells.length
 const note=()=>$('stockNote').textContent='已用 '+used+' / '+slots+' 格'
 $('stockList').replaceChildren(...Array.from({length:Math.max(slots,used)},(_,k)=>{
  const b=document.createElement('button'),c=cells[k]
  b.className='cell';b.disabled=!c
  if(!c)return b
  const [id,n,total]=c,i=document.createElement('i'),name=reg.resources[id].name
  i.textContent=n;b.append(art.icon(id),i);b.setAttribute('aria-label',name+' '+n+' 件')
  // 格子里只有图标和数量，指到或点到时在下面写出名字和总数。
  b.onpointerenter=b.onfocus=()=>$('stockNote').textContent=name+' 共 '+total+' 件'
  b.onpointerleave=b.onblur=note
  return b
 }))
 note();plan.refresh()
}
// 造 n 个还缺什么，不缺或不计造价时是空串。
const lack=(cost,n=1)=>!stock?'':Object.entries(cost??{}).filter(([id,c])=>(stock[id]??0)<c*n).map(([id,c])=>reg.resources[id].name+' '+(c*n-(stock[id]??0))+' 件').join('、')
let timeout,speed=1
function notify(text){
 clearTimeout(timeout)
 $('message').textContent=text
 timeout=setTimeout(()=>$('message').textContent='',3000)
}
const errors={cost:'材料不足',full:'库存放不下了，先腾出格子',carry:'这种东西不能用手取放',inventory:'场景的初始库存无效',empty:'这里是空格',occupied:'该格已被占用',links:'只有管道能改连接',history:'没有可撤销的操作',stock:'请先转移库存，再拆除设备',running:'加工中，请先选择本批后停机',save:'存档不兼容',port:'端口配置无效',bounds:'超出地图范围',anchor:'请点机器本体再拆除',rot:'朝向无效',socket:'这个舱位装不了这种舱室'}
const send=lab?()=>false:connect(data=>{
 if(data.save){
  try{localStorage.setItem(storage,JSON.stringify(data.save));notify('已保存到本机')}
  catch{notify('保存失败，请检查浏览器存储空间')}
  return
 }
 if(data.stopped)return
 // 手动取放的回执：只带库存和搬了几件。
 if(data.moved!=null){
  ledger(data.stock)
  if(!data.moved)notify('一件也没搬动')
  return
 }
 ledger(data.stock)
 if(data.base===null){
  plan.cancel();disc.close();state.selected=-1;$('device').hidden=true
 }
 const count=chunks.patch(data)
 view.calm(data.edits.map(e=>e[0]))
 $('revision').textContent='v'+data.version+' · 更新 '+count+' 块'
 $('revision').title='拓扑检查 '+data.visited+' 格'
 $('undo').disabled=!data.undo
 $('message').textContent=''
 ready=true;sync();plan.refresh();disc.refresh();ghost();marks()
},err=>notify(errors[err]??err),(s,pace)=>{
 if(s.flows)view.flows(s.flows)
 ledger(s.stock)
 view.run(pace>0)
 const tracked=Object.entries(s.inventory??{})[0]
 if(tracked){
  const r=reg.resources[tracked[0]]
  $('tracked').replaceChildren(art.icon(tracked[0]),r.name+' '+tracked[1]+(r.unit==='ml'?' mL':' 件'))
 }else $('tracked').replaceChildren()
 const seconds=Math.floor(s.tick/20)
 $('time').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')
 if(s.index===state.selected&&!plan.active())display(s,registry[chunks.cells[state.selected]])
})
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
 if(hovered<0||mode==='modify'||mode==='build'&&(!item||hatch()))return view.preview([])
 if(mode==='destroy')return view.preview(chunks.cells[hovered]?[[chunks.root(hovered),'frame',null,0]]:[])
 const turn=registry[item].pipe?0:rot,cover=chunks.cover(hovered,registry[item],turn),taken=(cover??[hovered]).filter(c=>chunks.cells[c])
 const single=cover?.length===1&&taken.length
 view.preview([[hovered,false,single?null:registry[item],0,turn],...taken.map(c=>[c,true,null,0])],!cover||taken.length>0)
}
// 建造模式下把待放置的机器顺时针转 90°。
function spin(){
 if(mode!=='build'||!item||hatch()||registry[item].pipe)return
 rot=(rot+1)%4;ghost()
}
function pick(next,id=item){
 plan.cancel();disc.close()
 mode=next;item=id
 // 选中物品后才显示模式按钮和分层遮板；Esc、右键或再点一次选中的格子取消选中。
 // 舱室装在机器的面上，不分层，不铺遮板。
 state.grid=!!item&&!hatch();$('tool').hidden=!item
 $('tool').dataset.mode=mode;$('toolIcon').innerHTML=icons.modes[mode];$('toolName').textContent=names[mode]
 $('spin').hidden=mode!=='build'||!item||!!hatch()||!!registry[item].pipe
 bar.select(mode==='build'?item:-1)
 $('hint').textContent=hints[mode==='build'&&hatch()?'hatch':mode]
 if(mode==='modify')sync()
 else select(-1)
 ghost();marks()
}
const bar=hotbar(registry,reg,art,models,id=>pick(mode==='build'&&id===item?'modify':'build',mode==='build'&&id===item?0:id),!!scenario.stock)
function bag(open){$('stock').hidden=!open;$('bag').setAttribute('aria-pressed',open)}
$('bag').onclick=()=>bag($('stock').hidden)
$('closeStock').onclick=()=>bag(false)
const cycle=()=>pick(order[(order.indexOf(mode)+1)%3])
$('tool').onclick=cycle
$('spin').onclick=spin
$('toolIcon').innerHTML=icons.modes[mode]
$('hint').textContent=hints[mode]
$('closeDevice').onclick=()=>select(-1)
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
$('pause').onclick=()=>{$('pause').textContent=$('pause').textContent==='暂停'?'继续':'暂停';setSpeed()}
$('speed').onclick=()=>{speed=speed===1?5:speed===5?20:1;$('speed').textContent=speed+'×';setSpeed()}
send({op:'init',packs,scenario})
function layer(z){
 state.layer=Math.min(size[2]-1,Math.max(0,z))
 hovered=-1;disc.close();plan.level(state.layer);sync();ghost();marks()
}
// 层级可见性：切换当前层上方各层的显示。
function above(){state.above=!state.above;sync();marks()}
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
const pans={w:[0,-1],a:[-1,0],s:[0,1],d:[1,0],arrowup:[0,-1],arrowleft:[-1,0],arrowdown:[0,1],arrowright:[1,0]}
window.onkeydown=e=>{
 if(document.querySelector('dialog[open]')||e.target.matches?.('input,select'))return
 const key=e.key.toLowerCase()
 if(key==='pageup'||key==='pagedown'){e.preventDefault();layer(state.layer+(key==='pageup'?1:-1))}
 else if(e.ctrlKey||e.metaKey){if(key==='z'){e.preventDefault();$('undo').click()}}
 else if(key==='escape')pick('modify',0)
 else if(key==='tab'){e.preventDefault();if(item)cycle()}
 else if(key==='e'||key==='q')layer(state.layer+(key==='e'?1:-1))
 else if(key==='v')above()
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
  if(mode==='modify'){
   const again=i===state.selected
   select(i)
   // 点到管道：鼠标直接弹出连接圆盘；触屏先选中，再点一次才弹出。
   if(i>=0&&registry[chunks.cells[i]]?.pipe&&(type==='mouse'||again))disc.open(i)
   else disc.close()
   return
  }
  state.selected=i;sync()
  const edit=mode==='destroy'?[i,0,0]:registry[item]?.pipe||!rot?[i,item,0]:[i,item,0,rot]
  const short=mode==='build'&&item?lack(registry[item].cost):''
  if(i>=0&&short)notify('材料不足：还缺 '+short)
  else if(i>=0&&(mode==='destroy'||item)&&!send({op:'edit',edits:[edit]}))$('message').textContent='等待上次操作完成'
 },
 hover(x,y){
  if(mode==='build'&&hatch())return view.socketAt(ready?x:null,y,true)
  // 拿着管道时和按下起拖取同一格，叠红的就是会从它拉出的那格。
  const i=x==null||!ready||mode==='modify'?-1:view.pick(x,y,mode==='destroy'?'any':registry[item]?.pipe&&'layer')
  if(i===hovered)return
  hovered=i;ghost()
 },
 // 建造模式选中管道时左键拖拽铺管；修改模式从管道上拖出去是拨圆盘；其余情况拖拽平移镜头。
 begin(x,y,type){
  if(!ready)return false
  const i=view.pick(x,y,mode==='build'?'layer':'any')
  if(mode==='build'&&registry[item]?.pipe){
   hovered=-1;state.selected=-1;sync()
   return plan.begin(item,i)
  }
  // 触屏只有从已选中的管道拖出才拨圆盘，否则照常平移镜头。
  if(mode==='modify'&&i>=0&&registry[chunks.cells[i]]?.pipe&&(type==='mouse'||i===state.selected)){
   select(i);disc.open(i)
   return dialing=true
  }
  return false
 },
 drag:(x,y)=>dialing?disc.aim(x,y):plan.to(view.pick(x,y,'layer')),
 end(){
  if(dialing){dialing=false;disc.fire()}
  else plan.commit()
 },
 cancel(){dialing=false;plan.cancel()},
 anchor:()=>plan.anchor(),
 wheel:step=>{if(!dialing)layer(state.layer+step)},
 menu:()=>pick('modify',0),
 // 正在做的镜头手势：pan、turn、lean，或 null 表示没有。
 camera(kind){
  const g=$('gesture')
  if(g.dataset.kind===(kind??''))return
  g.dataset.kind=kind??'';g.hidden=!kind
  if(kind)g.innerHTML=icons.camera[kind]
 },
})
// 空场景从地面层建起。
if(!scenario.nodes.length&&!scenario.fixtures.length)state.layer=0
sync()
// 测试场景的代码按需加载，平时不请求。
if(lab)import('./swatch.js').then(m=>m.open(view,models,registry,query)).catch(fail)
