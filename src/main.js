import {connect} from './runtime/client.js'
import {createView} from './render/view.js'
import {bind} from './input.js'
import {loadLab} from './lab.js'
import {planner} from './route.js'
import {inspector} from './device.js'
import './style.css'

const $=id=>document.getElementById(id)
const {size,registry,packs,scenario,reg}=await loadLab().catch(e=>{
 $('message').textContent=e.message
 throw e
})
const view=createView($('map'),size,registry,calls=>$('calls').textContent=calls+' 次绘制')
const {state,chunks}=view
let ready=false
function sync(){
 for(const button of $('layers').children)button.setAttribute('aria-pressed',Number(button.value)===state.layer)
 $('screen').setAttribute('aria-pressed',state.screen)
 $('range').textContent=state.screen||!state.layer?'仅 L'+(state.layer+1):'L1 – L'+(state.layer+1)
 const i=state.selected
 if(i>=0){
  const [x,y,z]=chunks.point(i)
  $('info').textContent=(z===state.layer?'':'已选 · ')+(registry[chunks.cells[i]]?.name??'空格')+' · L'+(z+1)+'  ('+x+', '+y+')'
 }else $('info').textContent='点选当前层设备'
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
 ready=true;sync();plan.refresh()
},err=>notify(errors[err]??err),s=>{
 const tracked=Object.entries(s.inventory??{})[0]
 $('tracked').textContent=tracked?reg.resources[tracked[0]].name+' '+tracked[1]+(reg.resources[tracked[0]].unit==='ml'?' mL':' 件'):''
 const seconds=Math.floor(s.tick/20)
 $('time').textContent=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')
 if(s.index===state.selected&&!plan.active())display(s,registry[chunks.cells[state.selected]])
})
const display=inspector(reg,send)
const plan=planner(view,registry,send,notify)
function select(i){
 state.selected=i;$('device').hidden=true;sync()
 send({op:'select',index:i<0?null:i})
}
$('closeDevice').onclick=()=>select(-1)
$('tool').onchange=()=>{
 plan.cancel()
 $('route').hidden=!registry[+$('tool').value]?.pipe
 if($('tool').value!=='inspect')select(-1)
}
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
function layer(z){state.layer=Math.min(size[2]-1,Math.max(0,z));sync()}
for(let z=size[2]-1;z>=0;z--){
 const button=document.createElement('button')
 button.value=z;button.textContent='L'+(z+1);button.onclick=()=>layer(z)
 $('layers').append(button)
}
registry.forEach((item,id)=>{if(id)$('tool').add(new Option('建造 · '+item.name,id))})
$('screen').onclick=()=>{state.screen=!state.screen;sync()}
$('rotate').onclick=()=>view.rotate(Math.PI/2)
$('home').onclick=view.home
$('undo').onclick=()=>send({op:'undo'})
window.onkeydown=e=>{
 if(document.querySelector('dialog[open]'))return
 if(e.key==='PageUp'||e.key==='PageDown'){e.preventDefault();layer(state.layer+(e.key==='PageUp'?1:-1))}
 if(e.ctrlKey&&e.key.toLowerCase()==='z'){e.preventDefault();$('undo').click()}
 if(e.key==='Escape'){$('tool').value='inspect';$('tool').onchange()}
}
bind($('map'),view,(x,y)=>{
 if(!ready)return
 const tool=$('tool').value,i=view.pick(x,y,tool==='inspect'||tool==='0'||plan.starting())
 if(plan.active())return plan.add(i)
 if(tool==='inspect')select(i)
 else{state.selected=i;sync()}
 $('message').textContent=''
 if(i>=0&&tool!=='inspect'&&!send({op:'edit',edits:[[i,Number(tool)]]}))$('message').textContent='等待上次操作完成'
})
sync()
