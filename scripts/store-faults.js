// 存储 Worker 重启、丢回执以后重做、盘满，只在 node 里对内存后端跑。由 store.js 调用。
// 共同的要求：做第二遍的操作不盖掉中间已经确认的，不留下没人要的固定点，也不会把客户端留在接不上的状态里。
import {Disk} from '../src/runtime/store/memory.js'
import {toSeq} from '../src/runtime/store/codec.js'
import {EXPORTS,MARKS} from '../src/runtime/store/keep.js'
import {blobValue,collect,fails,machineValue,ok,same} from './store-kit.js'
import {ALLOC,DB,isTx,num,opened,state,stop} from './store-window.js'
import {History,intact,keeper,made,tidy} from './store-keep.js'
const nap=n=>new Promise(go=>setTimeout(go,n))
const marks=d=>Object.fromEntries(Object.entries(state(d).head.bookmarks).map(([k,m])=>[k,num(m.seq)]))
const fixed=d=>Object.values(state(d).head.exports).map(p=>num(p.seq))

// 换上来的存储 Worker 自己又出一次事：不管出在哪一处，原来的写权都接得回来。
async function restarts(){
 const h=new History(5),disk=await made(h,3),counts={}
 const jobs={
  提交:{go:(s,t)=>s.pending?s.retry():s.commit(t),done:d=>same(state(d).seq,4,'提交')},
  留档:{go:s=>s.bookmark('m'),done:d=>same(marks(d),{m:3},'留档')},
  放开:{go:s=>s.release(),done:d=>same(state(d).held,false,'放开')},
  重新载入:{go:(s)=>collect(x=>s.load(x)),done:()=>{}}
 }
 for(const [name,{go,done}] of Object.entries(jobs))for(const write of name==='重新载入'?[true,false]:[true])for(const how of ['abort','lost','full','kill'])for(let n=1;;n++){
  const d=disk.copy()
  let lost=0
  const s=opened(d,undefined,{solo:true,onlost:()=>lost++}),t=h.copy().next()
  await s.open('w',{write})
  s.window.kill()
  s.fail()
  // 下一个存储 Worker 的第 n 个断点出事。
  let f,spawns=0
  const client=d.client.bind(d)
  d.client=()=>{
   const c=client()
   if(!spawns++)f=c.fault({how,n})
   return c
  }
  for(let i=1;;i++)try{await go(s,t);break}catch(e){d.full=null;if(i===4)throw Error(`${name}，${how} 第 ${n} 处，接不上：${e.code} ${e.message}`,{cause:e})}
  done(d)
  same(lost,0,`${name}，${how} 第 ${n} 处，没有人接管`)
  stop(s)
  if(!f.point){ok(n>1||name==='重新载入','一处都没碰到');break}
  counts[how]=(counts[how]??0)+1
 }
 console.log('重启又出事：'+Object.entries(counts).map(([k,n])=>k+' '+n+' 处').join('，')+'，写权都接得回来')
}

// 同一个名字的几条操作一口气发出去，中间随便哪一处出一次事：结果和一条一条做完一样，导出只固定一份。
async function named(){
 const h=new History(5),disk=await made(h,4)
 // [操作, 做完以后 m 指着哪个提交, 这时导出固定着哪个]
 const steps=[[x=>x.bookmark('m',toSeq(1)),1],[x=>x.unbookmark('m'),null],[x=>x.bookmark('m',toSeq(3)),3],[x=>x.pin('m'),3,3],[x=>x.unbookmark('m'),null,3],[x=>x.bookmark('m',toSeq(2)),2,3]]
 const sides={
  维护:async(d,epoch)=>{
   const x=await keeper(d,{epoch})
   return {client:x.client,end:async()=>{await x.k.idle();x.client.kill()},bookmark:(...a)=>x.k.bookmark(...a),unbookmark:n=>x.k.unbookmark(n),pin:name=>x.k.pin('9',{name})}
  },
  客户端:async d=>{
   const s=opened(d,undefined,{solo:true})
   await s.open('w',{write:true})
   return {client:s.window.client,end:async()=>{await s.idle().catch(()=>s.idle());stop(s)},bookmark:(...a)=>s.bookmark(...a),unbookmark:n=>s.unbookmark(n),pin:name=>s.pin({name})}
  }
 }
 let runs=0
 for(const [side,open] of Object.entries(sides))for(let len=1;len<=steps.length;len++)for(const how of side==='维护'?['lost']:['lost','kill'])for(let n=1;;n++){
  const d=disk.copy(),x=await open(d,state(disk).epoch),what=`${side} 前 ${len} 条，${how} 第 ${n} 处`
  const f=x.client.fault({how,n})
  const all=await Promise.all(steps.slice(0,len).map(([go])=>go(x))).catch(e=>{throw Error(what+'：'+e.message,{cause:e})})
  const [,mark,pin]=steps[len-1]
  same([marks(d),fixed(d)],[mark===null?{}:{m:mark},pin?[pin]:[]],what)
  if(pin)same(Object.keys(state(d).head.exports),[all[3].job],what+' 导出的作业号')
  await x.end()
  await intact(d,h.text,what)
  runs++
  if(!f.point)break
 }
 {
  // 没写名字的导出：回执丢了，重做之前根换了两次、旧提交已经不能单独恢复，还是认得出自己固定过的。
  const d=disk.copy(),x=await keeper(d,{epoch:state(disk).epoch}),g=h.copy()
  await x.k.compact()
  const lose=x.client.fault({on:isTx(ALLOC,'ack'),how:'lost'}),{job}=await x.k.pin('9',{seq:toSeq(4)})
  ok(lose.point,'没有丢回执')
  for(let i=0;i<2;i++){await x.commit(g.next());await x.k.compact()}
  await fails(x.k.pin('10',{seq:toSeq(4)}),'gone','已经不能单独恢复')
  same([(await x.k.pin('9',{seq:toSeq(4)})).job,fixed(d)],[job,[4]],'同一个请求')
  await x.k.unpin(job)
  same(fixed(d),[],'解除')
  x.client.kill()
 }
 {
  // 留档在调用的那一刻就定下是哪个提交，排队和重试都不会留到后来的提交上。
  const d=disk.copy()
  let go
  // 前一条同名的回话扣着，这时又存了一批。
  const s=opened(d,undefined,{tap(m,send){if(m.id&&!go&&!m.error&&m.value===undefined)go=()=>send(m);else send(m)}})
  await s.open('w',{write:true})
  const first=s.unbookmark('m'),mark=s.bookmark('m')
  await s.commit(h.copy().next())
  ok(go,'没有扣住')
  go()
  await first
  same([num((await mark).seq),marks(d)],[4,{m:4}],'排着队的留档')
  stop(s)
 }
 console.log('同名的书签和导出：'+runs+' 种断法，结果都等于按先后做一遍，没有多出来的固定点')
}

// 书签和导出有上限，替换不受限制，丢了回执再来也不会误报。
async function limits(){
 const h=new History(5),disk=await made(h,2),x=await keeper(disk,{epoch:state(disk).epoch})
 for(let i=0;i<MARKS;i++)await x.k.bookmark('第 '+i)
 const full=JSON.stringify(state(disk).head).length
 ok(full<MARKS*400+1000,'装满书签的头有 '+full+' 字节')
 await fails(x.k.bookmark('多一个'),'limit','书签满了')
 x.client.fault({on:isTx(ALLOC,'ack'),n:2,how:'lost'})
 await x.k.bookmark('第 0',toSeq(1))
 await x.k.unbookmark('第 1')
 const f=x.client.fault({on:p=>isTx(ALLOC,'ack')(p)&&marks(disk)['补上']!==undefined,how:'lost'})
 await x.k.bookmark('补上')
 ok(f.point,'没有丢回执')
 same([Object.keys(marks(disk)).length,marks(disk)['第 0']],[MARKS,1],'替换和补上')
 const jobs=[]
 for(let i=1;i<=EXPORTS;i++)jobs.push((await x.k.pin(String(i))).job)
 await fails(x.k.pin('99'),'limit','导出满了')
 same((await x.k.pin(String(EXPORTS))).job,jobs.at(-1),'重发的不算多一个')
 // 写完的导出记进头里，取消的不记，丢了回执也只记一次，旧恢复点的不盖掉新的。
 const at=()=>state(disk).head.exported&&num(state(disk).head.exported.seq)
 await x.k.unpin(jobs[0])
 same(at(),null,'取消不算导出过')
 const g=x.client.fault({on:isTx(ALLOC,'ack'),how:'lost'})
 await x.k.unpin(jobs[1],{done:true})
 ok(g.point,'没有丢回执')
 same(at(),2,'导出到了 2')
 const old=await x.k.pin('100',{name:'第 0'})
 await x.k.unpin(old.job,{done:true})
 same(at(),2,'导出旧恢复点')
 for(const j of jobs)await x.k.unpin(j)
 same([fixed(disk),state(disk).stages.filter(s=>!s.includes('abandoned')&&!s.includes('mark')&&!s.includes('sweep'))],[[],[]],'都解除了')
 await x.k.idle()
 x.client.kill()
 console.log('书签最多 '+MARKS+' 个，装满时头有 '+(full/1024).toFixed(1)+' KB；导出最多 '+EXPORTS+' 个，导出到哪里记得住')
}

// 放开写权和导入：存储 Worker 中途没了也放得开，建成了的不报失败，没建成的不留东西。
async function leaving(){
 const h=new History(5),disk=await made(h,2)
 {
  const d=disk.copy(),s=opened(d)
  await s.open('w',{write:true})
  s.window.kill()
  s.fail()
  await s.release()
  same([state(d).held,s.writing,s.head],[false,false,null],'Worker 没了也要放开')
  await s.open('w',{write:true})
  await s.release()
  stop(s)
 }
 const text=h.texts[2],count=String(text.split('\n').length-1),tick=String(JSON.parse(text.split('\n').at(-2))[2].tick)
 const file={tick,count,chunks:()=>[new TextEncoder().encode(text)]}
 let made_=0,none=0
 for(const how of ['lost','abort','kill','full'])for(let n=1;;n++){
  const d=disk.copy(),s=opened(d,undefined,{solo:true}),was=JSON.stringify(state(d).head)
  await s.list()
  await s.tidy()
  const f=s.window.client.fault({how,n})
  const r=await s.plant('新',file).then(v=>({v}),e=>({e})),what=`导入，${how} 第 ${n} 处`
  d.full=null
  // 没轮到的不要了，后面的收拾不算在内。
  f.n=Infinity
  const now=state(d,'新')
  same(JSON.stringify(state(d).head),was,what+' 原来的世界')
  if(r.v){made_++;same(now.state,'ready',what)}
  else{
   none++
   ok(now.state!=='ready',what+'：报了失败，世界却在：'+r.e.code)
   await s.tidy()
   same(d.dump(DB).blobs.filter(([k])=>k[0]==='新').length,0,what+' 没有留下东西')
  }
  // 客户端没有卡住，接着能用。
  const y=await s.open('w',{write:true,force:true})
  ok(y.writing,what+' 之后还能开别的世界')
  await s.release()
  stop(s)
  if(!f.point)break
 }
 ok(made_>10&&none>5,'两种都碰到过')
 console.log('放开写权和导入：建成 '+made_+' 次，没建成 '+none+' 次，没有一次说错')
}

// 空间不足时腾地方：几处同时要、回收正做着、提交积压让维护停着，都不互相打断，也不互相等死。
async function relief(){
 const h=new History(40),disk=await made(h,30,async(n,x)=>{if(n===10||n===20)await x.k.compact()})
 const open=async()=>{const d=disk.copy(),x=await keeper(d,{epoch:state(disk).epoch});await x.k.compact();return {d,x}}
 {
  const {d,x}=await open(),all=await Promise.all([x.k.relieve(),x.k.relieve(),x.k.relieve()])
  ok(all[0]>0&&all.every(n=>n===all[0]),'同时要的等同一次：'+all)
  same(x.k.stats.sweeps,1,'只回收了一次')
  tidy(d,'同时要')
  x.client.kill()
 }
 for(const paused of [false,true]){
  // 在回收的每一步上要，并且提交积压，刚让维护停下。第一步它还没有开始，让出来重做一遍就行。
  for(let n=1;;n++){
   const {d,x}=await open()
   let asked=null,step=0
   x.hook=()=>{if(++step===n){x.k.pause(paused);asked=x.k.relieve();asked.catch(()=>{});x.k.pause(paused)}}
   const gc=await Promise.race([x.k.collect().catch(e=>{if(e.code!=='stopped'||n>1)throw e;return 1}),nap(5000).then(()=>-1)])
   if(!asked){ok(n>5,'步数太少');x.client.kill();break}
   const freed=await Promise.race([asked,nap(5000).then(()=>'卡住了')])
   same([typeof freed,x.k.stats.sweeps<=2,gc>0],['number',true,true],`第 ${n} 步，腾出 ${freed}`)
   ok(x.k.stats.sweeps===1||freed===0,'正在做的回收被打断了')
   x.k.pause(false)
   tidy(d,'第 '+n+' 步')
   x.client.kill()
  }
 }
 console.log('腾地方：一起等同一次，正在做的回收不打断，让路的时候也不会互相等死')
}

// 盘满得连删除都不行：明确报空间不足，什么都不坏，腾出地方以后原样接着存。
async function packed(){
 const h=new History(40),disk=await made(h,12,async(n,x)=>{if(n===5)await x.k.compact()})
 for(const early of [false,true])for(const full of ['write','commit',null]){
  const d=disk.copy({early}),s=opened(d),g=h.copy(),t=g.next(f=>f.put('terrain/9/9',blobValue(1500000,9)))
  await s.open('w',{write:true})
  if(full)d.full=full
  else d.quota=d.usage+200000
  await fails(s.commit(t),'quota','装不下')
  for(let i=0;i<2;i++)await fails(s.retry(),'quota','还是装不下')
  await fails(s.bookmark('m').then(()=>{if(!full)throw Object.assign(Error(),{code:'quota'})}),'quota','留不了档')
  same([state(d).seq,s.pending],[12,true],'没有存进去')
  await intact(d,h.text,'盘满')
  d.full=null
  d.quota=Infinity
  await s.retry()
  same(state(d).seq,13,'腾出地方以后')
  await intact(d,g.text,'腾出地方以后')
  stop(s)
 }
 console.log('盘满：写请求和提交时才报的都认得，腾出地方以后接着存')
}
export async function faultTests(){
 await restarts()
 await named()
 await limits()
 await leaving()
 await relief()
 await packed()
}
if(process.argv[1]?.endsWith('store-faults.js'))await faultTests()
