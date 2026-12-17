// 开放世界在真实浏览器里跑的部分：页面这一侧只发消息，模拟 Worker 和存储 Worker 都是正式的。由 open.js 打包。
import {SCENE,act,factory,feed,onward,setup,yard} from './open-kit.js'
import {join,ok,same} from './store-kit.js'
import {canonical,decode} from '../src/runtime/store/codec.js'
import {peek,unpack} from '../src/runtime/file.js'
const NAME='open-test'
// 打包时插进两个 Worker 的探子报来的：写过的事务，和现在开着几个定时器。
const spy={writes:[],timers:0}
new BroadcastChannel('spy').onmessage=({data})=>{if(data.write)spy.writes.push(data.write);else spy.timers=data.timers}
// 探子走的是另一条频道，可能比命令的回应晚到。
const heard=async(f,what)=>{for(let n=0;!f();n++){ok(n<100,what);await wait(20)}}
// 一个窗口：起模拟 Worker，把命令变成消息。
export function start(name=NAME){
 const worker=new Worker('/open-worker.js',{type:'module'}),calls=new Map(),states=[]
 let next=0
 worker.postMessage({core:'/core.wasm',name})
 worker.onmessage=({data})=>{
  if(data.state)return states.push(data.state)
  const c=calls.get(data.id)
  if(data.progress!==undefined)return c?.progress?.(data.progress)
  calls.delete(data.id)
  if(data.error)c.no(Object.assign(Error(data.error.message),data.error));else c.ok(data.value)
 }
 worker.onerror=e=>{for(const c of calls.values())c.no(Error(e.message))}
 // progress(进度,取消)：调第二个参数就是取消。
 const call=(op,args,progress)=>new Promise((ok,no)=>{const id=++next;calls.set(id,{ok,no,progress:progress&&(n=>progress(n,()=>worker.postMessage({cancel:id})))});worker.postMessage({id,op,args})})
 return {call,states,worker,command:(op,args)=>call('command',{op,...args}),step:ticks=>call('step',{ticks}),tick:async()=>Number((await call('state')).tick)}
}
const drop=(name=NAME)=>new Promise((ok,no)=>{const r=indexedDB.deleteDatabase(name);r.onsuccess=ok;r.onerror=()=>no(r.error)})
const wait=ms=>new Promise(go=>setTimeout(go,ms))
globalThis.openTest=async({packs,trace})=>{
 await drop()
 let g=start(),restarts=0
 await g.call('create',{world:'w',packs,setup:setup(trace)})
 for(const [i,s] of trace.steps.entries()){
  await act(g,s)
  const {seq}=await g.call('save')
  // 轨迹里的撤销要用到前面的历史，重开会清掉，所以只在下一步不是撤销时重开。
  if(i%9!==4||trace.steps[i+1]?.do==='undo')continue
  const digest=await g.call('digest')
  // 整个模拟 Worker 突然没了，连同它起的存储 Worker。
  g.worker.terminate()
  g=start()
  const r=await g.call('open',{world:'w',packs,...SCENE})
  same([r.writing,r.saved.seq,await g.call('digest')],[true,seq,digest],'重开')
  restarts++
 }
 const digest=await g.call('digest'),seq=async()=>parseInt((await g.call('state')).saved.seq,16),batches=await seq()+1
 // 自己走三秒多，按默认节奏自动提交；停下之后不再写。
 await g.call('speed',{speed:1})
 await wait(3500)
 await g.call('speed',{speed:0})
 await g.call('save')
 const then=await seq(),auto=then+1-batches
 await wait(1500)
 const still=await seq()-then
 same([auto>=3&&auto<=5,still],[true,0],'自动提交 '+auto+' 批')
 await g.call('close')
 g.worker.terminate()
 await drop()
 return {digest,batches,restarts,auto,still}
}
// 一座全部闲置的工厂照常速开着，放半分钟。名字和世界都和别的测试不同，能同时跑。
globalThis.openIdle=async({packs,trace})=>{
 const name='open-idle',seconds=30
 await drop(name)
 const g=start(name),now=()=>g.call('state')
 await g.call('create',{world:'idle',packs,setup:setup(trace)})
 for(const s of factory(trace))await act(g,s)
 await act(g,feed(40))
 await g.call('speed',{speed:8})
 await heard(()=>spy.writes.length&&spy.timers===1,'探子没有装上')
 let s
 for(let n=0;s=await now(),!s.still||s.pending;n++){ok(n<300,'一直没有静下来');await wait(100)}
 same([s.level,s.unsaved,s.saved.tick],['ok',false,s.tick],'静止就存')
 await g.call('speed',{speed:1})
 await wait(1000)
 const writes=spy.writes.length
 same(spy.timers,0,'静止以后的定时器')
 await wait(seconds*1000)
 same([spy.writes.slice(writes),spy.timers,await now()],[[],0,{...s,speed:1,pace:1,real:null}],'闲置的工厂')
 await act(g,feed(10))
 const start_=performance.now()
 await wait(1000)
 const ticks=await g.tick()-s.tick,most=(performance.now()-start_)/50+1
 ok(ticks>0&&ticks<=most,'叫醒以后走了 '+ticks+' Tick')
 await g.call('close')
 await heard(()=>spy.writes.length>writes&&spy.timers===0,'叫醒以后存过，关掉以后停了')
 g.worker.terminate()
 await drop(name)
 return {writes,seconds,ticks}
}
// 导出、导入、重开各一遍，走正式的两个 Worker。局域网网页不是安全上下文，也要走得通。
globalThis.openBackup=async({packs,trace})=>{
 await drop()
 const caps={secure:isSecureContext,packs:typeof CompressionStream==='function'&&typeof DecompressionStream==='function',storage:!!navigator.storage,locks:!!navigator.locks,picker:typeof showSaveFilePicker==='function'}
 const strip=async file=>{
  const parts=[]
  for await(const b of unpack(file,await peek(file)))parts.push(b)
  return decode(join(parts)).split('\n').slice(0,-1).map(l=>{const [k,,v]=JSON.parse(l);if(k==='world')delete v.id;return canonical([k,v])}).join('\n')
 }
 const g=start(),scenarios={yard:{slots:SCENE.slots}},refused=async p=>(await p.then(()=>null,e=>e))?.code
 await g.call('create',{world:'w',packs,setup:setup(trace)})
 for(const s of trace.steps.slice(0,12))await act(g,s)
 await act(g,yard(20000))
 await g.call('mark',{name:'一档'})
 const out=await g.call('export',{}),about=await g.call('peek',{file:out.file})
 same([out.memory,out.complete,about.world.id,about.gzip],[false,true,'w',caps.packs],'导出')
 // 导出途中取消、导入途中取消，都不留东西。
 same(await refused(g.call('import',{file:out.file,packs,scenarios},(n,cancel)=>cancel())),'cancelled','导入途中取消')
 same((await g.call('list')).map(w=>w.world),['w'],'取消以后')
 same((await g.call('about')).exports,[],'没有留下固定点')
 const made=await g.call('import',{file:out.file,packs,scenarios}),marked=await g.call('branch',{name:'一档'})
 same((await g.call('list')).length,3,'三个世界')
 // 安全上下文里可以直接写进文件。
 if(caps.storage){
  const handle=await (await navigator.storage.getDirectory()).getFileHandle('world',{create:true})
  same((await g.call('export',{handle})).file,null,'写进文件')
  ok(await strip(await handle.getFile())===await strip(out.file),'写进文件的内容')
 }
 const info=await g.call('backup')
 same([info.commits,info.safe],[0,caps.storage?info.safe:null],'提醒的依据')
 same(await onward(g),600,'走满了')
 const later=await strip((await g.call('export',{})).file)
 await g.call('close')
 g.worker.terminate()
 for(const {world} of [made,marked]){
  const h=start(),r=await h.call('open',{world,packs,...SCENE})
  same(r.writing,true,'重开')
  ok(await strip((await h.call('export',{})).file)===await strip(out.file),'重开以后的记录')
  await onward(h)
  ok(await strip((await h.call('export',{})).file)===later,'再走 600 Tick')
  await h.call('close')
  h.worker.terminate()
 }
 await drop()
 return {caps,bytes:out.bytes,raw:+out.raw}
}
