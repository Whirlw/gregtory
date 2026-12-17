import {createView} from './view.js'
import {createStream} from './stream.js'
import {createFake} from './fake.js'
import {tones} from './far.js'
import {endless,REACH} from './grid.js'
import {bind} from '../input.js'
import {planner} from '../route.js'
import {minimap} from '../minimap.js'
import {ambient} from '../ambient.js'
import {wheel} from '../wheel.js'
import * as icons from '../icons.js'
// 开放世界画面的试验页（网址带 ?open）：和游戏同一套渲染、镜头、铺管、小地图，内容来自假数据源，不接模拟，不读写存档。
// open=x,y 是开场看的格，shift=x,y 把整个世界平移这么多格，slow=毫秒 让每包回应随机晚到，pose= 同游戏里的。
const $=id=>document.getElementById(id)
export async function open({registry,reg,art,models,query}){
 const pair=k=>{const v=(query.get(k)??'').split(',').map(Number);return v.length===2&&v.every(Number.isSafeInteger)?v:null}
 const shift=pair('shift')??[0,0],start=pair('open')??shift
 const source=createFake(reg,{shift,slow:Number(query.get('slow'))||0}),on={},tone=tones(reg)
 let send
 const stream=createStream({send:c=>send(c),registry,reg,tone,on})
 send=source.connect(b=>stream.packet(b))
 const {layers,kinds}=await stream.opened
 const space=endless(layers);space.base=start
 const view=createView($('map'),space,registry,art,models,n=>$('calls').textContent='本帧 '+n+' 次绘制',null,{kinds}),{state,chunks}=view
 state.layer=0
 for(const s of ['header','#modes','#dock','#gather','#motion','#gesture','#facts p:first-child'])document.querySelector(s).style.display='none'
 $('holdName').textContent='位置'
 let timer,hovered=-1,item=0,aim=null
 const notify=text=>{clearTimeout(timer);$('message').textContent=text;timer=setTimeout(()=>$('message').textContent='',3000)}
 const refuse=()=>{notify('试验页不接模拟，只看画面');return true}
 const plan=planner(view,registry,refuse,notify,()=>'',(cost,n)=>n?Object.entries(cost??{}).map(([id,c])=>reg.resources[id].name+' '+c*n).join('、')+' · ':'')
 const disc=wheel(view,registry,refuse),mini=minimap($('mini'),view,tone,stream)
 // 选中的东西记绝对坐标和 Id，格号离镜头远了会重号，每次用之前现换。命令和详情订阅用的也是这个。
 const target=i=>{const o=chunks.root(i),[x,y,z]=chunks.point(o);return {at:{x,y,z},id:chunks.machine(o)?.id??null}}
 const handle=t=>t&&Math.max(Math.abs(t.at.x-space.x),Math.abs(t.at.y-space.y))<REACH?chunks.index(t.at.x,t.at.y,t.at.z):-1
 function select(i){
  const spot=i>=0&&chunks.spot(i)
  aim=i>=0&&(chunks.cells[i]||spot)?target(spot?chunks.origin(i):i):null
  stream.inspect(aim?.id?{id:aim.id}:null)
  describe();view.draw()
 }
 function describe(){
  state.selected=handle(aim)
  const i=state.selected,name=i<0?'':chunks.spot(i)?.name??registry[chunks.cells[i]]?.name??'还没载入'
  $('place').textContent=aim?name+(aim.id?' '+aim.id:''):'试验页'
  $('tracked').textContent=aim?aim.at.x+', '+aim.at.y+' · L'+(aim.at.z+1):'—'
 }
 function survey(i){
  const [a,b,c]=i<0?[]:chunks.point(i)
  $('coords').textContent=i<0?'—':a+', '+b+' · L'+(c+1)
  $('soil').textContent=i<0?'—':chunks.floor(a,b)?.name??'还没载入'
 }
 // 要放的机器的虚影，规则和游戏里一样：被占的、立不住的、还没载入的格都不能放。
 function ghost(){
  if(plan.active()||hovered<0||!item||registry[item].pipe)return plan.active()||view.preview([])
  const cover=chunks.cover(hovered,registry[item],0),soil=chunks.grounded(cover??[],registry[item]),bad=(cover??[hovered]).filter(c=>!chunks.known(c)||chunks.cells[c]||chunks.spot(c)||soil.bad.includes(c))
  view.preview([[hovered,false,registry[item],0,0],...bad.map(c=>[c,true,null,0])],!cover||bad.length>0||soil.miss)
  return !bad.length
 }
 function sync(){
  const {layer}=state
  $('level').classList.add('tall')
  $('level').innerHTML='<span>'+(layer+1)+'</span>'+icons.gauge(Array.from({length:layers},(_,z)=>chunks.built[z]>0),layer)
  $('up').disabled=layer>=layers-1;$('down').disabled=layer<=0
  $('above').setAttribute('aria-pressed',!!state.above)
  stream.layer();view.draw()
 }
 function layer(z){state.layer=Math.min(layers-1,Math.max(0,z));hovered=-1;disc.close();plan.level(state.layer);sync()}
 function hold(id){plan.cancel();item=item===id?0:id;state.grid=!!item;for(const b of $('trialTools').children)b.setAttribute('aria-pressed',+b.dataset.id===item);ghost();view.draw()}
 function jump(x,y){aim=null;disc.close();plan.cancel();view.go(x,y);describe()}
 $('above').innerHTML=icons.eye;$('up').innerHTML=icons.up;$('down').innerHTML=icons.down
 $('above').onclick=()=>{state.above=!state.above;sync()}
 $('up').onclick=()=>layer(state.layer+1);$('down').onclick=()=>layer(state.layer-1)
 $('rotate').onclick=()=>view.rotate(Math.PI/2);$('home').onclick=view.home
 let routes=false
 $('flows').onclick=()=>{routes=!routes;$('flows').setAttribute('aria-pressed',routes);view.routes(routes)}
 const panel=$('corner').appendChild(Object.assign(document.createElement('article'),{id:'trial',className:'glass'}))
 panel.innerHTML='<form class="row"><input id="trialX" aria-label="东西坐标" size="11"><input id="trialY" aria-label="南北坐标" size="11"><button>跳转</button></form><div class="row" id="trialTools"></div><small id="trialState"></small>'
 panel.querySelector('form').onsubmit=e=>{
  e.preventDefault()
  const [x,y]=['trialX','trialY'].map(k=>Math.trunc(Number($(k).value)))
  Number.isFinite(x)&&Number.isFinite(y)?jump(x,y):notify('坐标要是整数')
 }
 for(const name of ['base:item_pipe','base:fluid_pipe','base:miner']){
  const id=registry.findIndex(m=>m?.id===name),b=$('trialTools').appendChild(document.createElement('button'))
  b.textContent=registry[id].name;b.dataset.id=id;b.onclick=()=>hold(id)
 }
 state.moved=()=>{describe();mini.draw()}
 state.pointed=survey
 on.run=()=>{}
 bind($('map'),view,{
  hover(x,y){hovered=x==null?-1:view.pick(x,y);survey(hovered);ghost()},
  click(x,y){const i=view.pick(x,y,'any');if(!item){select(i);if(registry[chunks.cells[i]]?.pipe)disc.open(i);else disc.close()}},
  begin:(x,y)=>!!registry[item]?.pipe&&plan.begin(item,view.cell(x,y)),
  drag:(x,y)=>plan.to(view.cell(x,y)),
  end:()=>plan.commit(),cancel:()=>plan.cancel(),anchor:()=>plan.anchor(),
  wheel:s=>layer(state.layer+s),menu:()=>hold(item),middle(){},held:()=>false,turn(){},camera(){},
 })
 const keys={w:[0,-1],s:[0,1],a:[-1,0],d:[1,0],arrowup:[0,-1],arrowdown:[0,1],arrowleft:[-1,0],arrowright:[1,0]}
 window.onkeydown=e=>{
  if(e.target.tagName==='INPUT')return
  const k=e.key.toLowerCase()
  if(keys[k])view.pan(...keys[k].map(v=>v*(e.shiftKey?32:2)))
  else if(k==='e'||k==='pageup')layer(state.layer+1)
  else if(k==='q'||k==='pagedown')layer(state.layer-1)
  else if(k==='v')$('above').click()
  else if(k==='r')view.rotate(Math.PI/2)
  else if(k===' '){e.preventDefault();plan.anchor()}
  else if(k==='escape')hold(item)
 }
 setInterval(()=>{
  const {stats}=stream
  $('trialState').textContent='块 '+stream.blocks.size+' · 等 '+stream.waiting+' · '+(stats.bytes/2**20).toFixed(0)+' MB'
  const {machines,pipes}=chunks.census();$('census').textContent=machines+' 台 · 管 '+pipes+' 格'
 },250)
 stream.attach(view)
 view.animate(!matchMedia('(prefers-reduced-motion: reduce)').matches)
 const pose=query.get('pose')?.split(',').map(Number)
 if(pose?.length===5&&pose.every(Number.isFinite))view.pose(pose)
 sync();describe()
 $('revision').textContent='试验页就绪'
 // 浏览器测试从这里进来。
 window.trial={view,stream,source,registry,reg,plan,jump,layer,hold,select,target,ambient,ghost,hovered:()=>hovered,aim:()=>aim}
}
