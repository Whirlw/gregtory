// 真实浏览器中的两个页面，复用 open-page.js 的 Worker 消息封装。
import {start} from './open-page.js'
import {SCENE,act,factory,feed,onward,setup,yard} from './open-kit.js'
import {collect,fails,join,ok,same} from './store-kit.js'
import {open,drop} from '../src/runtime/store/idb.js'
import {Reader,load} from '../src/runtime/store/restore.js'
import {canonical,decode,nextSeq,STORES} from '../src/runtime/store/codec.js'
import {digest} from '../src/runtime/store/hash.js'
import {peek,unpack} from '../src/runtime/file.js'
const events=[]
new BroadcastChannel('real').onmessage=e=>events.push(e.data)
const wait=async(f,what,ms=6000)=>{
 const end=performance.now()+ms
 for(;;){
  const v=await f()
  if(v)return v
  ok(performance.now()<end,'等不到'+what+'，最近事件 '+events.slice(-15))
  await new Promise(go=>setTimeout(go,25))
 }
}
let packs,trace,g,held,blocked,file,want,legacy
const options=()=>({world:'w',packs,...SCENE})
async function create(name){
 const h=start(name)
 await h.call('create',{world:'w',packs,setup:setup(trace)})
 return h
}
async function opened(name,more){
 const h=start(name),s=await h.call('open',{...options(),...more})
 return [h,s]
}
async function close(h,args){
 try{await h.call('close',args)}finally{h.worker.terminate()}
}
async function probe(h,op){
 const {port1,port2}=new MessageChannel()
 let first,hit
 const ready=new Promise(go=>first=go),reached=new Promise(go=>hit=go)
 port1.onmessage=({data})=>{
  if(data==='hit')hit(true)
  else first(data)
  if(data==='hit'||!['before','after'].includes(op))port1.close()
 }
 h.worker.postMessage({probe:op},[port2])
 same(await ready,'ok','探子 '+op)
 return {reached}
}
// 已确认 A，下一批 B 在途。两边都用这段从头造出基线。
async function factoryAt(name){
 const h=await create(name)
 for(const s of factory(trace))await act(h,s)
 await act(h,feed(20))
 await h.step(7)
 await h.call('save')
 return h
}
async function boundary(h){return [(await h.call('state')).saved.seq,await h.call('digest')]}
async function pause(h,point){
 const {reached}=await probe(h,point)
 await h.step(5)
 // 等 Game 到点自动保存，不能手动催它。
 await reached
 const s=await h.call('state')
 ok(s.pending,point+' 保存尚未结束 '+JSON.stringify(s))
}
async function crash(point){
 // 同源的写权频道按世界 ID 问话。先算完关掉同名基线，防止它替被杀掉的窗口答话。
 const name='break-'+point,ref=await factoryAt('ref-'+point),published=point!=='before'&&point!=='pages'
 const initial=await ref.call('digest')
 if(published)await ref.step(5)
 const digest=await ref.call('digest')
 same(await onward(ref),600,point+' 基线走满')
 const later=await ref.call('digest')
 await close(ref)
 // 建厂时两边自动保存的次数可能不同。只用本窗口的 A 推算序号。
 const h=await factoryAt(name),[seq,d]=await boundary(h)
 same(d,initial,'中断前的独立基线')
 const at=[published?nextSeq(seq):seq,digest]
 if(point==='pages'){
  events.length=0
  await act(h,yard(4000))
  await wait(()=>events.includes(point),'分段写页')
  ok((await h.call('state')).pending,'写页仍在进行')
 }else if(point==='before'||point==='after')await pause(h,point)
 else{
  if(point==='collect')await probe(h,'compact')
  await h.step(5);await h.call('save')
  if(point==='collect')await probe(h,'compact')
  events.length=0
  const job=probe(h,point)
  await Promise.race([wait(()=>events.includes(point),point),job.then(()=>{throw Error(point+' 不应提前完成')})])
 }
 await probe(h,'kill')
 h.worker.terminate()
 const [back,s]=await opened(name)
 ok(s.writing,point+' 重开取得写权')
 same(await boundary(back),at,point+' 已提交边界')
 same(await onward(back),600,point+' 走满')
 same(await back.call('digest'),later,point+' 之后的摘要')
 await close(back)
}
async function hold(name,point){
 g=await factoryAt(name)
 const [seq,d]=await boundary(g)
 await pause(g,point)
 held=await g.call('digest')
 ok(d!==held,'在途的批次改变了世界')
 return point==='before'?[seq,d]:[nextSeq(seq),held]
}
async function take(name,at){
 const [reader,read]=await opened(name)
 same(read.writing,false,'第二个标签页先只读')
 await fails(reader.step(1),'readonly','只读不能走')
 await close(reader)
 const [owner,s]=await opened(name,{force:true,expect:read.epoch})
 g=owner
 ok(s.writing,'第二个标签页取得写权')
 same(await boundary(g),at,'新页接手的边界')
}
async function lost(point,seq){
 await wait(()=>g.states.some(s=>s.fault==='lost'),'旧页面发现接管')
 await probe(g,'release')
 const s=await wait(async()=>{
  const s=await g.call('state')
  return s.published!==undefined&&s
 },'最后一批的下落')
 same([s.level,s.fault,s.pending,s.published,s.unsaved],['off','lost',false,point==='after',point==='before'],'旧页最后一批')
 same(s.saved.seq,seq,'旧页报告的最后保存序号与接管页一致')
 await fails(g.step(1),'lost','旧页停止推进')
 await fails(g.call('save'),'lost','旧页停止写入')
 await fails(act(g,feed(1)),'lost','旧页拒绝变更')
 ok(await g.call('query',{op:'player'}),'旧页还能看')
 same(await g.call('digest'),held,'旧页内存不变')
 if(s.unsaved)await fails(g.call('close'),'lost','有没存上的不直接关')
 await close(g,{abandon:true})
}
async function owner(at){
 same(await boundary(g),at,'旧页放开回执不能改变新页')
 same((await g.call('about')).seq,at[0],'旧页停止写盘')
 await g.step(1);await g.call('save')
 ok((await g.call('about')).seq>at[0],'新页接着存')
 await close(g)
}
// v2 只增加一个仓库。用原来的校验和恢复代码读所有页。
async function old(name,block){
 g=await factoryAt(name)
 if(block)blocked=await open(name,STORES,{onversionchange(){}})
 return boundary(g)
}
const upgrade=name=>open(name,[...STORES,'extra'],{version:2})
async function verify(name,at){
 await blocked
 const db=await upgrade(name)
 try{
  const reader=new Reader({read:(names,f)=>db.tx(names,'readonly',f)},'w'),head=await reader.head()
  const {text}=await collect(f=>load(reader,head,f))
  same([head.seq,hash(text)],at,'升级后完整读回')
 }finally{db.close()}
}
function hash(text,id){
 return digest(text.trimEnd().split('\n').map(l=>{
  const [k,,v]=JSON.parse(l)
  if(k==='world'&&id)v.id=id
  return [k,canonical(v)]
 }))
}
async function inside(file,id){
 const parts=[]
 for await(const b of unpack(file,await peek(file)))parts.push(b.slice())
 return hash(decode(join(parts)),id)
}
const keys=()=>Object.keys(localStorage).sort().map(k=>[k,localStorage.getItem(k)])
const intact=what=>same(keys(),legacy,what+' 旧存档键值')
async function full(){
 for(const [k,v] of [['factory.local.v1',' {"旧档":"甲𠮷"}\r\n'],['factory.local.v1.tmp','\0零'],['factory.local.v2',''],['factory.local.backup','\t乙 ']])localStorage.setItem(k,v)
 legacy=keys()
 g=await create('quota')
 intact('新建')
 await act(g,trace.steps[0]);await g.call('save')
 intact('正常保存')
 // Chrome 会缓存剩余配额，重复的仓库又能被压缩。先用独立的库写到真的装不下。
 const filler=await open('fill',['data'])
 try{
  for(let i=0;;i++){
   ok(i<256,'配额没有生效')
   try{await filler.tx('data','readwrite',t=>t.put('data',i,crypto.getRandomValues(new Uint8Array(65536))))}
   catch(e){if(e.reason!=='quota')throw e;break}
  }
 }finally{filler.close()}
 events.length=0
 await act(g,yard(6000))
 want=await g.call('digest')
 await fails(g.call('save'),'quota','真实配额不足')
 intact('写库失败')
 await wait(()=>g.states.some(s=>s.level==='halt'&&s.error==='quota'),'配额不足停下',16000)
 const state=await g.call('state')
 same([state.level,state.error,state.unsaved],['halt','quota',true],'仍然写不下')
 let last=-1
 for(const event of ['quota','clean','cleaned','try','quota']){
  last=events.indexOf(event,last+1)
  ok(last>=0,'配额不足后的清理和重试 '+event+'，'+events.slice(-30))
 }
 await fails(g.step(1),'unsaved','盘满停止推进')
 await fails(act(g,feed(1)),'unsaved','盘满拒绝变更')
 same(await g.call('digest'),want,'停下后内存不变')
 const out=await g.call('export',{})
 same([out.memory,out.complete],[true,true],'从内存完整导出')
 file=out.file
 same(await inside(file),want,'内存导出的摘要')
 intact('导出')
 g.worker.terminate()
}
async function imported(){
 await drop('fill')
 const h=start('imported'),made=await h.call('import',{file,packs,scenarios:{yard:{slots:SCENE.slots}}})
 h.worker.terminate()
 const [back,s]=await opened('imported',{world:made.world})
 ok(s.writing,'导入的世界能接着玩')
 // 导入生成新 ID。先以新 ID 核对 WASM，再把实际存回去的记录换回旧 ID 核对。
 same(await back.call('digest'),await inside(file,made.world),'导入重开的摘要')
 same(await inside((await back.call('export',{})).file,'w'),want,'换回原 ID 后摘要一致')
 await close(back)
 intact('导入')
}
async function cancel(){
 const h=await create('cancel')
 await act(h,yard(12000));await h.call('save')
 let at=0
 await fails(h.call('export',{},(n,cancel)=>{if(!at&&n>0){at=n;cancel()}}),'cancelled','导出中途取消')
 ok(at>0,'读到记录才取消')
 same((await h.call('about')).exports,[],'取消后没有未结束的导出')
 const out=await h.call('export',{})
 ok(out.complete&&at<Number(out.raw),'中途取消后可以重新导出')
 await close(h)
}
globalThis.real={init(data){({packs,trace}=data)},crash,hold,take,lost,owner,old,verify,full,imported,cancel,
 async upgrade(name,block){
  if(!block)return (await upgrade(name)).close()
  const e=await fails(upgrade(name),'blocked','旧连接挡住升级')
  ok(e.free instanceof Promise,'有可等待的重试信号')
  blocked=e.free
 },
 leave(){blocked?.close();g.worker.terminate()}
}

