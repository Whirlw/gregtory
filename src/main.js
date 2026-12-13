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
import './style.css'

const $=id=>document.getElementById(id)
const fail=e=>{$('message').textContent=e.message;throw e}
const {size,registry,packs,scenario,reg}=await loadLab().catch(fail)
const art=await loadArt(reg.resources).catch(fail)
const models=createModels(art,reg.resources)
const view=createView($('map'),size,registry,art,models,calls=>$('calls').textContent=calls+' 次绘制')
const {state,chunks}=view
let ready=false,tool='inspect',hovered=-1
function sync(){
 for(const button of $('layers').children)button.setAttribute('aria-pressed',Number(button.value)===state.layer)
 $('range').textContent=state.layer?'L1 – L'+(state.layer+1):'仅 L1'
 const i=state.selected
 if(i>=0){
  const [x,y,z]=chunks.point(i)
  $('info').textContent=(z===state.layer?'':'已选 · ')+(registry[chunks.cells[i]]?.name??'空格')+' · L'+(z+1)+'  ('+x+', '+y+')'
 }else $('info').textContent=tool==='inspect'?'点选当前层设备':tool?'放置 '+registry[tool].name:'点选要拆除的设备'
 view.draw()
}
const storage='factory.local.v1'
let timeout,speed=1
function notify(text){
 clearTimeout(timeout)
 $('message').textContent=text
 timeout=setTimeout(()=>$('message').textContent='',3000)
}
const errors={empty:'这里是空格',occupied:'该格已被占用',history:'没有可撤销的操作',stock:'请先转移库存，再拆除设备',running:'加工中，请先选择本批后停机',save:'存档不兼容',port:'端口配置无效'}
const send=connect(data=>{
 if(data.save){
  try{localStorage.setItem(storage,JSON.stringify(data.save));notify('已保存到本机')}
  catch{notify('保存失败，请检查浏览器存储空间')}
  return
 }
 if(data.stopped)return
 if(data.base===null){
  plan.cancel();state.selected=-1;$('device').hidden=true
 }
 const count=chunks.patch(data)
 $('revision').textContent='v'+data.version+' · 更新 '+count+' 块'
 $('revision').title='拓扑检查 '+data.visited+' 格'
 $('undo').disabled=!data.undo
 $('message').textContent=''
 ready=true;sync();plan.refresh();ghost()
},err=>notify(errors[err]??err),s=>{
 const tracked=Object.entries(s.inventory??{})[0]
 if(tracked){
  const r=reg.resources[tracked[0]]
  $('tracked').replaceChildren(art.icon(tracked[0]),r.name+' '+tracked[1]+(r.unit==='ml'?' mL':' 件'))
 }else $('tracked').replaceChildren()
 const seconds=Math.floor(s.tick/20)
 $('time').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')
 if(s.index===state.selected&&!plan.active())display(s,registry[chunks.cells[state.selected]])
})
const display=inspector(reg,send,art)
const plan=planner(view,registry,send,notify)
function select(i){
 state.selected=i;$('device').hidden=true;sync()
 send({op:'select',index:i<0?null:i})
}
// 指针下的建造虚影：空格显示待放置的模型，占用格或待拆格显示红框。
function ghost(){
 if(plan.active())return
 const taken=hovered>=0&&chunks.cells[hovered]
 view.preview(hovered<0||tool==='inspect'||!tool&&!taken?[]:[[hovered,!tool||!!taken,tool&&!taken?registry[tool]:null,[]]])
}
function pick(next){
 plan.cancel()
 tool=next;bar.select(tool)
 if(tool==='inspect')sync()
 else select(-1)
 ghost()
}
const bar=hotbar(registry,reg,art,models,pick)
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
 hovered=-1;plan.level(state.layer);sync();ghost()
}
for(let z=size[2]-1;z>=0;z--){
 const button=document.createElement('button')
 button.value=z;button.textContent='L'+(z+1);button.onclick=()=>layer(z)
 // 触屏铺管时另一根手指按层按钮不会产生 click，按下即换层。
 button.onpointerdown=()=>{if(plan.active())layer(z)}
 $('layers').append(button)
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
 else if(key==='escape')pick('inspect')
 else if(key===' '){e.preventDefault();plan.anchor()}
 else if(key==='q')pick('inspect')
 else if(key==='x')pick(0)
 else if(pans[key]){e.preventDefault();view.pan(...pans[key])}
 else if(/^[0-9]$/.test(key))bar.key((+key+9)%10)
}
bind($('map'),view,{
 click(x,y){
  if(!ready)return
  const i=view.pick(x,y,!tool||tool==='inspect')
  if(tool==='inspect')select(i)
  else{state.selected=i;sync()}
  $('message').textContent=''
  if(i>=0&&tool!=='inspect'&&!send({op:'edit',edits:[[i,tool]]}))$('message').textContent='等待上次操作完成'
 },
 hover(x,y){
  const i=x==null||!ready||tool==='inspect'?-1:view.pick(x,y,!tool)
  if(i===hovered)return
  hovered=i;ghost()
 },
 // 选中管材时左键拖拽铺管，其余工具拖拽仍是平移镜头。
 begin(x,y){
  if(!ready||!registry[tool]?.pipe)return false
  hovered=-1;state.selected=-1;sync()
  return plan.begin(tool,view.pick(x,y,true))
 },
 drag:(x,y)=>plan.to(view.pick(x,y,true)),
 end:()=>plan.commit(),
 cancel:()=>plan.cancel(),
 anchor:()=>plan.anchor(),
 wheel:step=>layer(state.layer+step),
 menu:()=>pick('inspect'),
})
sync()
