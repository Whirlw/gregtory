import {createStream} from '../render/stream.js'
import {endless} from '../render/grid.js'
import {tones} from '../render/far.js'
import {createRemote} from './remote.js'
import {chooseWorld} from './worlds.js'
import {rescue} from './rescue.js'
import {ask,risky,say,sayHold,sayLoose} from './ask.js'
import {createLink} from './link.js'
import {createKeep} from './keep.js'
import {createPlaces} from './places.js'
import {SCENE} from './scene.js'
import {barOf,jot,modes,note,rememberLast,titleOf} from './book.js'
// 开放世界的入口：先挑一个世界，打开以后把 main.js 要的东西都备好。
// ?worlds=ID 直接打开，back 记原场景的查询串。确认接管后只让这一页重载时用一次，复制网址不会把写权抢过来。
const $=id=>document.getElementById(id)
const url=(query,world='')=>{
 const q=new URLSearchParams(query)
 q.set('worlds',world);q.delete('take')
 return location.pathname+'?'+q
}
export async function enter({registry,reg,packs,query}){
 const root=document.documentElement,tone=tones(reg),tell=text=>{$('worldsState').textContent=text}
 let world=query.get('worlds')||null,take=world&&history.state?.world===world?history.state.take:null,name='',setup=null,trouble='',bad=null
 let on,hooks,early,remote,stream,opened,base
 if(take||query.has('take'))history.replaceState(null,'',url(query,world??''))
 $('openWorlds').hidden=true
 for(;;){
  const ears=on={}
  remote=createRemote({view:(...a)=>ears.view?.(...a),state:s=>{ears.last=s;ears.state?.(s)},clock:c=>ears.clock?.(c)})
  if(bad){
   const {code}=bad
   bad=null;$('worlds').hidden=false
   // 坏了的先想办法，开出来的副本接着打开；没开就回列表。
   if(world&&(code==='damaged'||code==='record'))world=await rescue(remote,world,{packs,tell,rules:code==='record'}).catch(e=>{trouble=say(e);return null})
   else world=null
   name=''
  }
  if(!world){
   history.replaceState(null,'',url(query))
   const r=await chooseWorld(remote,{packs,trouble});
   ({world,name,setup=null}=r)
  }
  trouble='';$('worlds').hidden=false;$('worlds').toggleAttribute('data-busy',true);tell((setup?'正在建':'正在打开')+(name?'「'+name+'」…':'世界…'))
  try{
   opened=setup?await remote.call('create',{world,packs,setup,name}):await remote.call('open',{world,packs,...SCENE,...take?{force:true,...take==='force'?{}:{expect:take}}:{}})
   hooks={};early=[]
   const mine=stream=createStream({send:c=>remote.view(c),registry,reg,tone,on:hooks}),packets=early
   // 画面建好之前到的包先存着，接上以后从头再放一遍：库存这些只在变了的时候发，漏了就没有下一次。
   ears.view=(b,t)=>{packets.push([b,t]);mine.packet(b)}
   remote.sight(true)
   base=await Promise.race([stream.opened,remote.death])
   break
  }catch(e){
   trouble=say(e);bad=e;stream?.close();stream=null;remote.stop()
   if(setup)world=setup=null
  }finally{$('worlds').removeAttribute('data-busy');take=null}
 }
 history.replaceState(null,'',url(query,world))
 // 模式、名字和地点都听存档的，本机记的只是镜头这些小事。
 const {mode=setup?.mode,label={name,places:[]}}=opened,{pose,layer}=note(world),{layers,kinds}=base,space=endless(layers)
 space.base=[0,0]
 const link=createLink({remote,stream,space,registry,reg,sandbox:mode==='sandbox'})
 Object.assign(hooks,link.on);on.clock=link.clock
 let view=null,keep=null,leaving=false,gone=false
 // 镜头停在哪、看的是哪一层，跟着世界记在本机，下次打开接着看。
 const remember=()=>{if(view&&!gone)jot(world,{pose:view.pose().slice(0,5).map(v=>+v.toFixed(4)),layer:view.state.layer})}
 // 走之前先存好。有没存上的就问，玩家点头之前不丢东西。存的时候界面锁住：这时再做的事存不进去。
 async function leave({to='',take}={}){
  if(leaving)return
  leaving=true
  const main=document.querySelector('main'),slow=setTimeout(()=>keep.hold('正在存好，准备离开…'),500)
  main.inert=true
  let why=null
  try{
   const {writing,fault}=keep.now
   if(writing&&!fault)try{await remote.call('close')}catch(e){why=e}
   const s=keep.now
   if(s.unsaved){
    const crash=s.fault==='crash'||why?.code==='crash',r=await ask({title:'还没有存上',text:[!s.fault&&why&&sayHold(why.code),sayLoose(s)+'现在离开，没存上的部分就没有了。'+(crash?'':'可以先导出一份。')],
     buttons:[['先不走',null],...crash?[]:[['导出','out']],['仍然离开','go','bad']]})
    if(r==='out')return void keep.save()
    if(r!=='go')return
   }
   remember();gone=true
   // 点了头不要没存上的：放开写权再走，不然页面关掉的途中还会接着存。放不开也不多等。
   if(s.unsaved)await Promise.race([remote.call('close',{abandon:true}).catch(()=>{}),new Promise(go=>setTimeout(go,1000))])
   remote.stop()
   if(take&&to===world){history.replaceState({world,take},'',url(query,to));location.reload()}
   else location.href=url(query,to)
  }finally{
   clearTimeout(slow)
   if(!gone){keep.hold('');main.inert=false;leaving=false}
  }
 }
 // 页面藏起来：世界停下、存好，画面也先不发。回来时 Worker 先核对写权，再照原来的速度接着走。
 const hide=()=>{if(gone)return;remember();remote.sight(false);remote.call('sleep').catch(()=>{})}
 const wake=()=>{if(gone)return;remote.sight(true);remote.call('wake').catch(()=>{})}
 document.addEventListener('visibilitychange',()=>document.hidden?hide():wake())
 addEventListener('pagehide',hide)
 // 从浏览器的前进后退缓存里回来，不一定有上面那个事件。
 addEventListener('pageshow',e=>{if(e.persisted)gone?location.reload():wake()})
 addEventListener('beforeunload',e=>{if(!gone&&keep&&risky(keep.now))e.preventDefault()})
 return {
  space,stream,link,mode,pose,layer,kinds,
  name:titleOf(label.name),label:modes[mode]+'世界',storage:barOf(world),
  // 画面和界面都建好以后接上。jump(x,y,层) 跳过去看，flip(窗口) 开关窗口，changed() 是画面里的东西变了。
  ready(v,{jump,flip,notify,changed}){
   view=v;hooks.change=link.on.change=changed
   link.attach(v);stream.attach(v)
   on.view=link.packet
   for(const p of early.splice(0))link.packet(...p)
   if(pose)v.pose(pose)
   keep=createKeep({remote,world,name:label.name,packs,epoch:opened.epoch,notify,flip,leave})
   createPlaces({remote,places:label.places,notify,go:jump,here:()=>{const [,,,x,y]=v.pose();return [Math.round(x)||0,Math.round(y)||0,v.state.layer]}})
   $('leave').onclick=()=>leave()
   on.state=s=>{link.state(s);keep.state(s)}
   on.state(on.last??opened)
   // 有没有没存上的还照最后听说的算；最后那一批的下落再也问不到了。
   remote.death.catch(()=>{const s=keep.now;on.state({...s,fault:'crash',published:s.unsaved?null:true})})
   root.classList.remove('lobby');$('worlds').hidden=true
   setInterval(remember,5000)
   // 世界打开时是停着的。
   if(opened.writing)remote.call('speed',{speed:1}).catch(()=>{})
   if(document.hidden)hide()
   if(keep.now.writing&&!keep.now.fault)rememberLast(world)
   // 浏览器测试从这里读状态。
   window.wild={view:v,stream,link,remote,world,keep,registry}
  },
  refresh:()=>keep?.refresh(),
 }
}
