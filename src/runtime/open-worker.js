// 开放世界的模拟 Worker：外壳，逻辑在 open.js 和 backup.js。第一条消息带来 {core:core.wasm 的地址, name:数据库名}。
// 命令 {id,op,args} 的回应是 {id,value} 或 {id,error}，中间可能有几条 {id,progress}；{cancel:id} 取消一条导出或导入。
// 状态变了主动发 {state}。命令和错误码的总表见 docs/architecture/open-world-store.md。
// 视口另走一条路，开着世界才能用：{sight:true} 接上，{sight:false} 是先别发了（页面藏起来时和 sleep 一起用），{view:[命令…]} 是视口的命令；
// 发回来的是 {view:一包,tick}，tick 是这一包里的内容属于哪一 Tick。接着视口时还有 {tick,still}，每秒至多 5 次。
import {Core,Game,TICK,survey} from './open.js'
import {Shelf,toBlob,toHandle} from './backup.js'
import {peek} from './file.js'
import {Store,host} from './store/client.js'
let game,core,fresh,aside,shelf
const controls=new Map()
// 目录、诊断、导入这些另开一个存储 Worker，不影响正在玩的世界，用到才开。
const shelved=()=>shelf??=new Shelf({store:aside(),core:fresh})
// 先写进内存里的 Blob 再交给页面下载，或者直接写进页面给的 FileSystemFileHandle（局域网网页没有这个）。
const sink=({handle,...options})=>({...options,open:handle?toHandle(handle):toBlob})
const ops={
 create:({world,packs,setup,land,name})=>game.create(world,packs,setup,land,name),
 open:({world,...options})=>game.open(world,options),
 command:({op,...args})=>game.command(op,args),
 query:({op,...args})=>game.query(op,args),
 step:({ticks})=>game.step(ticks),
 speed:how=>game.drive(how),
 sleep:()=>game.sleep(),
 wake:()=>game.wake(),
 digest:()=>game.digest(),
 state:()=>game.state,
 save:()=>game.save(),
 mark:({name})=>game.mark(name),
 unmark:({name})=>game.unmark(name),
 about:()=>game.about(),
 backup:()=>game.backup(),
 unexport:({job})=>game.unexport(job),
 // label 是名签里要换掉的，比如 {name}。
 branch:({world,name,from=name===undefined?{}:{name},to,label})=>world===undefined?game.branch(name,to,label):shelved().branch(world,from,to,label),
 // 改名签：change 是 {name}、{add:地点} 或 {drop:地点}。
 label:({world,change})=>world===undefined?game.relabel(change):shelved().label(world,change),
 export:({world,name,from=name===undefined?{}:{name},...options},more)=>world===undefined?game.export({name,...sink(options),...more}):shelved().export(world,{from,...sink(options),...more}),
 peek:({file})=>peek(file),
 import:({file,...options},more)=>shelved().import(file,{...options,...more}),
 list:({packs})=>shelved().list(packs),
 upgrade:options=>shelved().upgrade(options),
 measure:({world})=>shelved().measure(world),
 remove:({world,force})=>shelved().remove(world,{force}),
 diagnose:({world})=>shelved().diagnose(world),
 survey:async options=>{const store=aside();try{return await survey({...options,core:fresh,store})}finally{store.close()}},
 check:()=>game.check(),
 close:options=>game.close(options)
}
async function start({core:url,name}){
 const module=await WebAssembly.compileStreaming(fetch(url))
 fresh=()=>new Core(new WebAssembly.Instance(module).exports)
 const connect=options=>{
  const spawn=host({name}),store=new Store(spawn,options),close=store.close.bind(store)
  store.close=()=>{close();spawn.stop()}
  return store
 }
 aside=()=>connect()
 let timer
 const run=on=>{clearInterval(timer);if(on)timer=setInterval(()=>{game.pulse();look()},TICK)}
 core=fresh()
 game=new Game({core,connect,run,report:state=>self.postMessage({state})})
}
// 取包。每次执行完命令、每次推进之后，还有接着视口时每 TICK 毫秒都调一次：世界静止时也有到点才发的消息。
// 一轮最多 SLICE 毫秒，没做完的排到后面，让 Tick、命令和存档先走。
const SLICE=4,CLOCK=200
let session=0,sight=false,beat,queued=false,told=null,at=0
const later=new MessageChannel()
later.port1.onmessage=()=>{queued=false;look()}
function look(){
 if(!sight||queued)return
 const start=performance.now(),{tick=null,pending}=core.now??{},still=pending===null
 for(let p;(p=core.look(performance.now()))!==null;){
  if(p!==true)self.postMessage({view:p,tick:Number(tick)},[p])
  if(performance.now()-start>SLICE){queued=true;later.port2.postMessage(0);break}
 }
 if(tick+' '+still!==told&&start-at>=CLOCK){told=tick+' '+still;at=start;self.postMessage({tick:Number(tick),still})}
}
function see(on){
 sight=on
 clearInterval(beat)
 if(!on)return
 if(!session)core.watch(++session)
 beat=setInterval(look,TICK)
 look()
}
let ready
// 命令以外的几样同步做：出了错要让页面的 onerror 听见，不能变成没人接的 Promise。
self.onmessage=({data})=>{
 if(!ready){ready=start(data);return}
 if(data.sight!==undefined)return see(data.sight)
 if(data.view){core.ask(data.view);return look()}
 if(data.cancel!==undefined)return controls.get(data.cancel)?.abort()
 run(data)
}
async function run({id,op,args}){
 const control=new AbortController()
 controls.set(id,control)
 // 进度报得太勤没有用。
 let told=0
 const progress=n=>{const now=performance.now();if(now-told>100){told=now;self.postMessage({id,progress:n})}}
 try{
  await ready
  if(!Object.hasOwn(ops,op))throw Error('不认识的命令 '+op)
  self.postMessage({id,value:await ops[op](args??{},{signal:control.signal,progress})})
  // 命令已经回应过了，取包出的错不归它：另起一步，没人接住就到页面的 onerror。
  queueMicrotask(look)
 }catch(e){
  const {message,code,reason,missing,key,why,place,published,about,items}=e
  self.postMessage({id,error:{message,code:code??reason??'crash',missing,key,why,place,published,about,items}})
 }finally{controls.delete(id)}
}
