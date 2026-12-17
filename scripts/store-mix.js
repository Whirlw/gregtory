// 维护撞上别的事，只在 node 里对内存后端跑：每个断点出四种故障、每一步被接管、存储 Worker 在每一步重启、固定点在每一步改、
// 空间不足、几个窗口随机交错，以及一次 600 批的长跑。由 store.js 调用。
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {STORES,seqOf,toSeq} from '../src/runtime/store/codec.js'
import {Fake,blobValue,collect,fails,machineValue,ok,random,same} from './store-kit.js'
import {DB,num,opened,recover,state,stop} from './store-window.js'
import {History,intact,keeper,made,reachable,tidy} from './store-keep.js'

// 双根 4、8，头 12，书签走 (4,6]，导出走 (4,9]，还有一堆没人要的历史。
async function seeded(){
 const h=new History(40),disk=await made(h,12,async(n,x)=>{
  if(n===4||n===8)await x.k.compact()
  if(n===7)await x.k.bookmark('旧',toSeq(6))
  if(n===9){await x.k.pin('1');await x.commit(h.next());h.redo=h.texts.length-1}
  if(n===8){await x.k.collect()}
 })
 return {h,disk}
}
// 一整套维护，每一步失败了就再来，最多三次。commit 用历史里的下一批。
const steps=(x,h,log)=>[
 ()=>x.k.compact(),
 ()=>x.k.bookmark('新'),
 ()=>x.k.collect(),
 ()=>x.k.unbookmark('旧'),
 ()=>x.k.pin('9',{name:'新'}).then(p=>{log.pin=p}),
 ()=>log.commit(),
 ()=>x.k.compact(),
 ()=>x.k.unpin(log.pin.job),
 ()=>x.k.bookmark('新'),
 ()=>x.k.collect()
]
const committer=(x,h)=>{
 const t=h.next(),seq=toSeq(h.texts.length-1)
 return async()=>{if((await x.w.check()).seq!==seq)await x.commit({...t,request:'77'})}
}
async function swept(){
 const {h,disk}=await seeded(),epoch=state(disk).epoch,start=state(disk).seq,counts={}
 const texts=h.copy()
 texts.next()
 const check=(allowed,d,what)=>{const {seq}=state(d);ok(allowed.includes(seq),what+' 的序号 '+seq);return intact(d,texts.text,what)}
 for(const how of ['kill','lost','abort','quota','full']){
  // 出一次事就停下重开。
  const points=await sweep(disk,async c=>{
   const x=await keeper(null,{client:c,epoch}),log={commit:committer(x,h.copy())}
   for(const f of steps(x,h,log))await f()
  },async(_,p,result,d)=>{
   const what=how+' '+JSON.stringify(p),points=await check([start,start+1],d,what)
   if(how==='lost')ok(!result.error,what+'：回执丢了应当自己查明，却是 '+result.error?.stack)
   ok(points['书签 旧']===6||points['书签 新']!==undefined,what+' 书签没了')
   const y=await keeper(d),job=Object.keys(y.w.head.exports)
   same(y.w.head.maintenance,null,what+' 接管清掉维护标记')
   for(const j of job)await y.k.unpin(j)
   await y.k.compact()
   await y.k.collect()
   same(state(d).stages,[],what)
   tidy(d,what)
   await check([start,start+1],d,what+' 之后')
   y.client.kill()
  },{how})
  counts[how]=points.length
  // 同一个窗口接着做：每一步重来，最后和没出过事的一样。
  if(how==='kill')continue
  for(let n=1;n<=points.length;n+=3){
   const d=disk.copy(),x=await keeper(d,{epoch}),log={commit:committer(x,h.copy())},f=x.client.fault({how,n})
   for(const s of steps(x,h,log))for(let i=1;;i++)try{await s();break}catch(e){d.full=null;if(i===3)throw Error(`${how} 第 ${n} 处重来不成：${e.message}`,{cause:e})}
   if(!f.point){ok(n>points.length-20,how+' 没有走到第 '+n+' 处');x.client.kill();continue}
   const out=await intact(d,texts.text,how+' 重来 '+n)
   same([out['根'],out['书签 新'],state(d).head.maintenance,x.found],[start+1,start+1,null,null],how+' 重来 '+n)
   for(const j of Object.keys(state(d).head.exports))await x.k.unpin(j)
   await x.k.idle()
   await x.k.collect()
   tidy(d,how+' 重来 '+n)
   x.client.kill()
  }
 }
 console.log('维护的每个断点：'+Object.entries(counts).map(([k,n])=>k+' '+n+' 处').join('，')+'，固定点都能恢复，重做以后一页不多一页不少')
}
// 把 job 的每一步都当成一个时机：先数一遍，再在第 n 步停住，做 act，然后放开。
async function each(disk,job,act,{epoch,seeds=[undefined]}={}){
 const dry=await keeper(disk.copy(),{epoch})
 let total=0
 dry.hook=n=>{total=n}
 await job(dry.k)
 dry.client.kill()
 for(const seed of seeds)for(let n=1;n<=total;n++){
  const d=disk.copy({seed}),x=await keeper(d,{epoch})
  let arrive
  const here=new Promise(go=>{arrive=go})
  x.hook=i=>{if(i===n){x.hook=null;x.k.pause(true);arrive()}}
  const running=job(x.k).then(value=>({value}),error=>({error}))
  await Promise.race([here,running])
  await act({d,x,n,what:`第 ${n} 步`,running,go:()=>x.k.pause(false)})
  x.client.kill()
 }
 return total
}
const jobs={压实:k=>k.compact(),回收:k=>k.collect(),压实加回收:k=>k.compact().then(()=>k.collect())}
async function contended(){
 const {h,disk}=await seeded(),epoch=state(disk).epoch
 {
  // 同一个导出请求重发，中间回收过，也还是那一份。
  const d=disk.copy(),x=await keeper(d,{epoch}),a=await x.k.pin('8')
  await x.k.collect()
  same(await x.k.pin('8'),a,'重发的导出请求')
  x.client.kill()
 }
 const counts=[]
 // 收尾：另一个窗口把剩下的做完，正好剩该留的。
 const finish=async(d,y,texts,what)=>{
  await intact(d,texts,what)
  await y.k.compact()
  await intact(d,texts,what+' 压实后')
  await y.k.collect()
  await intact(d,texts,what+' 回收后')
  tidy(d,what)
 }
 {
  // 查好了路、还没写进头的时候，换过根又回收过：要重新查，不能把已经清掉的路写进去。
  const d=disk.copy(),x=await keeper(d,{epoch})
  const hold=x.client.fault({on:p=>p.kind==='read'&&p.store==='journal'&&p.key?.[1]===toSeq(5),how:'hold'})
  const mark=x.k.bookmark('更早',toSeq(5)).then(()=>'固定了',e=>e.code),work=jobs.压实加回收(x.k)
  await hold.hit
  for(let n=0;!state(d).stages.some(s=>s.includes('mark'));n++){ok(n<100000,'没有开始回收');await new Promise(go=>setImmediate(go))}
  hold.release()
  await work
  same([await mark,(await intact(d,h.text,'查好路以后换过根'))['书签 更早']],['gone',undefined],'查好路以后换过根')
  x.client.kill()
 }
 // 只有上一根走得到的提交：换过根、又回收过，就不能再固定它。
 for(const s of [1,2,3,4])await each(disk,jobs.压实加回收,async({d,x,what,running,go})=>{
  const o=Promise.all([5,7].map(n=>x.k.bookmark('更早'+n,toSeq(n)).then(()=>null,e=>e.code)))
  go()
  const r=await running
  ok(!r.error,what+'：'+r.error?.stack)
  const got=await o,points=await intact(d,h.text,'压实加回收'+what+'固定更早的')
  same([points['书签 更早5']??'gone',points['书签 更早7']??'gone'],[got[0]??5,got[1]??7],what)
 },{epoch,seeds:[s]})
 for(const [name,job] of Object.entries(jobs)){
  let n=0
  // 接管：停在第 n 步，新窗口接管、提交、可能还压实和回收完了，旧的再醒过来。旧的什么都写不进去。
  for(const busy of [false,true])n+=await each(disk,job,async({d,x,what:at,running,go})=>{
   const what=`${name}${at}被接管`,g=h.copy(),y=await keeper(d)
   g.f.epoch=y.w.epoch
   await y.commit({...g.next(),request:'1'})
   if(busy){await y.k.unbookmark('旧');await y.k.compact();await y.k.collect()}
   const before=JSON.stringify(state(d).head),pages=d.dump(DB).blobs.length
   go()
   const r=await running
   ok(!r.error||r.error.code==='lost',what+'：'+r.error?.stack)
   same([JSON.stringify(state(d).head),d.dump(DB).blobs.length,x.found],[before,pages,null],what+' 旧窗口不能再写')
   await finish(d,y,g.text,what)
   y.client.kill()
  },{epoch})
  // 不停下来，真的同时跑。
  for(const seed of [1,2,3])n+=await each(disk,job,async({d,x,what:at,running,go})=>{
   const what=`${name}${at}同时接管，种子 ${seed}`,g=h.copy()
   go()
   const y=await keeper(d)
   g.f.epoch=y.w.epoch
   const c=y.commit({...g.next(),request:'1'}),k=y.k.compact()
   const r=await running
   await c
   await k
   ok(!r.error||r.error.code==='lost',what+'：'+r.error?.stack)
   same(x.found,null,what+' 误报损坏：'+x.found?.message)
   await finish(d,y,g.text,what)
   y.client.kill()
  },{epoch,seeds:[seed]})
  // 存储 Worker 换了一个，代次没变：旧的死了，或者只是卡住、之后又醒过来。新的照样能改固定点、压实、回收。
  for(const dead of [true,false])for(const first of ['bookmark','compact','collect','pin'])n+=await each(disk,job,async({d,x,what:at,running,go})=>{
   const what=`${name}${at}重启，先 ${first}`,g=h.copy()
   if(dead){x.client.kill();go();await running}
   const y=await keeper(d,{epoch})
   const r=await (first==='bookmark'?y.k.bookmark('早',toSeq(10)):first==='pin'?y.k.pin('5',{seq:toSeq(9)}):y.k[first]()).catch(e=>e)
   ok(!(r instanceof Error)||r.code==='gone',what+'：'+r.stack)
   if(!dead){
    // 旧的醒过来，和新的同时做。
    go()
    const c=y.commit({...g.next(),request:'1'})
    const r=await running
    await c
    ok(!r.error||r.error.code==='stopped',what+'：'+r.error?.stack)
    same(x.found,null,what+' 误报损坏：'+x.found?.message)
   }
   if(!(r instanceof Error)&&first==='bookmark')same((await intact(d,g.text,what))['书签 早'],10,what)
   await finish(d,y,g.text,what)
   y.client.kill()
  },{epoch})
  // 固定点：做到第 n 步时建书签、开始导出、删书签、解除导出，都和它同时进行。
  for(const [tag,op,check] of [
   ['建书签',x=>x.k.bookmark('早',toSeq(10)),p=>p['书签 早']===10],
   ['换书签',x=>x.k.bookmark('旧',toSeq(9)),p=>p['书签 旧']===9],
   ['删书签',x=>x.k.unbookmark('旧'),p=>p['书签 旧']===undefined],
   ['开始导出',x=>x.k.pin('5',{name:'旧'}),p=>Object.entries(p).some(([k,v])=>k.startsWith('导出')&&v===6)],
   ['结束导出',(x,d)=>x.k.unpin(Object.keys(state(d).head.exports)[0]),p=>!Object.keys(p).some(k=>k.startsWith('导出'))]
  ])for(const commit of [false,true])n+=await each(disk,job,async({d,x,what:at,running,go})=>{
   const what=`${name}${at}同时${tag}`,g=h.copy(),o=op(x,d).then(()=>null,e=>e),c=commit?x.commit({...g.next(),request:'1'}):null
   go()
   const e=await o,r=await running
   await c
   ok(!r.error,what+'：'+r.error?.stack)
   // 换根以后，书签要的提交 9、10 已经只有旧根走得到，照样能建；建不成只能是真的没有了。
   ok(!e,what+'：'+e?.stack)
   ok(check(await intact(d,g.text,what)),what+' 没有生效')
   await x.k.idle()
   await finish(d,x,g.text,what)
   ok(check(await intact(d,g.text,what)),what+' 后来没了')
  },{epoch})
  counts.push(name+' '+n+' 次')
 }
 console.log('维护撞上接管、重启和固定点：'+counts.join('，')+'，没有误删，没有误报损坏')
}
// 空间不足：先回收，再把原来那一次写做完。书签固定住的和两个根够不着的都删，不动还要的。
async function full(){
 const {h,disk}=await seeded()
 const s=opened(disk)
 await s.open('w',{write:true,force:true})
 const g=h.copy()
 g.f.epoch=s.head.epoch
 for(const job of Object.keys(state(disk).head.exports))await s.unpin(job)
 await s.unbookmark('旧')
 await s.idle()
 for(let i=0;i<3;i++){await s.commit(g.next(f=>f.put('terrain/9/9',blobValue(800000,i))));await s.compact()}
 const big=f=>f.put('terrain/8/8',blobValue(1500000,1))
 for(const [name,change,room] of [['合成一个事务',f=>f.put('terrain/8/8',blobValue(300000,1)),200000],['分段',big,900000]]){
  const d=disk.copy({quota:disk.usage+room}),w=opened(d),k=g.copy()
  await w.open('w',{write:true,force:true})
  k.f.epoch=w.head.epoch
  const before=d.dump(DB).blobs.length
  await w.commit({...k.next(change),request:'1'})
  ok(state(d).head.seq===toSeq(k.texts.length-1),name+' 提交成功')
  ok(d.dump(DB).blobs.length<before+10,name+' 回收过')
  await intact(d,k.text,name)
  stop(w)
 }
 {
  // 真的装不下：报空间不足，批次留着，空出地方以后原样再来。
  const d=disk.copy(),w=opened(d),k=g.copy()
  await w.open('w',{write:true,force:true})
  k.f.epoch=w.head.epoch
  await w.compact();await w.collect()
  d.quota=d.usage+100000
  const t={...k.next(big),request:'1'}
  await fails(w.commit(t),'quota','装不下')
  await intact(d,k.text,'装不下')
  d.quota=Infinity
  await w.retry()
  await intact(d,k.text,'装得下了')
  // 压实写到一半没有空间，正常提交还能继续。
  const t2={...k.next(),request:'2'}
  await w.commit(t2)
  d.quota=d.usage+3000
  ok((await w.compact().then(()=>null,e=>e))?.code==='quota','压实装不下')
  d.quota+=30000
  await w.commit({...k.next(),request:'3'})
  await intact(d,k.text,'压实装不下之后')
  stop(w)
 }
 stop(s)
 {
  // 维护停着的时候，等它的命令不会被当成存储 Worker 没有回应。
  const d=disk.copy(),w=opened(d,undefined,{timeout:1500})
  await w.open('w',{write:true,force:true})
  const k=g.copy()
  k.f.epoch=w.head.epoch
  await w.commit({...k.next(),request:'1'})
  w.pause(true)
  const work=w.compact()
  await new Promise(go=>setTimeout(go,2500))
  ok(state(d).head.maintenance,'停在半路')
  w.pause(false)
  same((await work).seq,state(d).head.seq,'停了一会儿接着做完')
  stop(w)
 }
 console.log('空间不足：先回收再重试，合成一个事务和分段各一遍；真的不够时批次留着')
}
// 几个窗口随机交错：提交、压实、回收、书签、导出、接管、重启、故障。每一步之后所有固定点都能完整恢复。
async function mixed(seeds){
 const total={}
 const add=k=>{total[k]=(total[k]??0)+1}
 for(let seed=1;seed<=seeds;seed++){
  const r=random(seed*7919),disk=new Disk({seed}),texts=[],air=undefined
  const h=new History(25),first=opened(disk,air)
  await first.create('w',h.next())
  texts[0]=h.texts[0]
  const open=[{s:first,f:h.f,n:0}]
  let acked=0
  const marks=new Map()
  const trail=[]
  const commit=async w=>{
   const {f,s}=w
   f.step().put('machine/'+r(30),machineValue(r(1e6),r))
   if(!r(6))f.put('terrain/0/'+r(3),blobValue(5000+r(400000),r(1e6)))
   if(!r(5))f.delete('machine/'+r(30))
   const t=f.take(),text=f.text,want=num(s.head.seq)+1,ack=await s.commit(t)
   ok(num(ack.seq)===want,'提交的序号')
   if(texts[want]!==undefined&&texts[want]!==text)throw Error('提交 '+want+' 有两份')
   texts[want]=text
   acked=Math.max(acked,want)
  }
  // 提交到一半窗口没了的那一批，可能写进去了。盘上出现了就认它的内容。
  const learn=async()=>{
   const {seq}=state(disk)
   if(texts[seq]===undefined){
    const x=opened(disk.copy())
    await x.open('w')
    texts[seq]=(await collect(f=>x.load(f))).text
    stop(x)
   }
  }
  for(let step=0;step<45;step++){
   const w=open[r(open.length)],what=()=>`种子 ${seed} 第 ${step} 步：${trail.slice(-6).join('，')}`
   if(!w||!r(12)){
    // 再开一个窗口接管，旧的留着，不知道自己丢了写权。
    const s=opened(disk,air)
    trail.push('接管')
    const head=await s.open('w',{write:true,force:true}).catch(e=>{if(e.code!=='stale')throw Error(what(),{cause:e});return null})
    if(!head?.writing){stop(s);continue}
    const {text,meta}=await collect(f=>s.load(f))
    await learn()
    ok(text===texts[num(meta.seq)]&&num(meta.seq)>=acked,what()+' 接管读到的')
    const n={s,f:Fake.from('w',text,head.epoch)}
    open.push(n)
    if(open.length>3){stop(open.shift().s)}
    add('接管')
    continue
   }
   const {s}=w,jobs=[],k=1+r(3)
   let commits=0
   const fault=!r(4)&&['lost','abort','quota','kill'][r(4)]
   if(fault)s.window.client.fault({how:fault,n:1+r(60)})
   for(let i=0;i<k;i++){
    const pick=r(10),name='m'+r(3)
    const [tag,run]=pick<3&&!commits++?['提交',()=>commit(w)]
     :pick<5?['压实',()=>s.compact()]
     :pick<7?['回收',()=>s.collect()]
     :pick<8?['书签 '+name,()=>s.bookmark(name,r(2)?toSeq(Math.max(0,num(s.head.seq)-r(4))):undefined).then(m=>marks.set(name,num(m.seq)))]
     :pick<9?['删书签 '+name,()=>s.unbookmark(name)]
     :r(2)?['导出',()=>s.pin(r(2)?{}:{seq:s.head.seq})]
     :['解除',async()=>{const e=Object.keys(state(disk).head.exports);if(e.length)await s.unpin(e[r(e.length)])}]
    trail.push(tag+(fault?' '+fault:''))
    jobs.push(run().then(()=>add(tag.split(' ')[0]),e=>{
     add('失败 '+(e.code??e.reason))
     if(!['lost','quota','abort','stopped','gone','closed','worker','unknown','stale','readonly','state'].includes(e.code??e.reason))throw Error(what()+' '+tag,{cause:e})
     if(tag==='提交'||e.code==='lost'||e.code==='closed')w.dead=true
    }))
   }
   if(!r(10)){trail.push('杀 Worker');s.window.kill();setTimeout(()=>s.fail(),5)}
   await Promise.all(jobs)
   // 出过事的窗口不再用：内存里的和盘上的可能对不上，正常会重新载入。
   if(w.dead||s.lost){open.splice(open.indexOf(w),1);stop(s)}
   await learn()
   const head=state(disk).head
   ok(num(head.seq)>=acked,what()+' 丢了确认过的提交')
   await intact(disk,n=>texts[n],what()).catch(e=>{throw Error(what(),{cause:e})})
  }
  stop(...open.map(w=>w.s))
  const y=await keeper(disk)
  for(const j of Object.keys(y.w.head.exports))await y.k.unpin(j)
  await y.k.compact()
  await y.k.collect()
  tidy(disk,`种子 ${seed} 收尾`)
  await intact(disk,n=>texts[n],`种子 ${seed} 收尾`)
  y.client.kill()
 }
 console.log(`随机交错：${seeds} 个种子，`+Object.entries(total).map(([k,n])=>k+' '+n).join('，'))
}
// 长跑：自己压实、自己回收。size 台机器，每批改 change 台。返回各阶段的数。
export async function long({batches=600,size=3000,change=60,bookmarks=3,blob=200000}={}){
 const r=random(5),disk=new Disk(),s=opened(disk,undefined,{auto:true}),f=new Fake('w').start()
 for(let i=0;i<size;i++)f.put('machine/'+i,machineValue(i))
 for(let i=0;i<40;i++)f.put('terrain/0/'+i,blobValue(blob/10,i))
 await s.create('w',f.take())
 const raw=[],pages=[],bytes=[],journal=[]
 let committed=0,slowest=0
 const texts=new Map(),count=()=>{const d=disk.dump(DB);return {pages:d.blobs.length,bytes:d.blobs.reduce((n,[,p])=>n+p.length,0),journal:d.journal.length}}
 const base=count()
 for(let n=1;n<=batches;n++){
  f.step(20)
  for(let i=0;i<change;i++)f.put('machine/'+r(size),machineValue(r(1e6),r))
  if(n%7===0)f.put('terrain/0/'+r(40),blobValue(blob/10,n))
  const t=f.take(),at=performance.now()
  committed+=t.parts.reduce((n,p)=>n+p.length,0)
  await s.commit(t)
  slowest=Math.max(slowest,performance.now()-at)
  if(n%(batches/bookmarks|0)===0){await s.bookmark('第 '+n+' 批');texts.set(n,f.text)}
  if(n%10===0){await new Promise(go=>setImmediate(go));const c=count();pages.push(c.pages);bytes.push(c.bytes);journal.push(c.journal)}
 }
 texts.set(batches,f.text)
 const stats=await s.idle(),end=count()
 stop(s)
 await intact(disk,n=>texts.get(n),'长跑')
 const at=performance.now(),again=opened(disk)
 await again.open('w',{write:true,force:true})
 const {text}=await collect(x=>again.load(x)),load=performance.now()-at
 ok(text===f.text,'长跑以后载入的内容')
 stop(again)
 return {base,end,pages,bytes,journal,committed,stats,load,slowest,text:text.length,batches}
}
const mb=n=>(n/1048576).toFixed(1)+' MB'
async function longRun(){
 const x=await long(),peak=a=>Math.max(...a)
 // 中途任何时候：日志不超过两轮压实多一点，占用不随批数涨。
 ok(peak(x.journal)<=330,'日志最多留了 '+peak(x.journal))
 ok(x.stats.compacts>=4&&x.stats.sweeps>=4,'自己压实和回收过：'+JSON.stringify(x.stats))
 ok(peak(x.bytes.slice(30))<=1.5*peak(x.bytes.slice(0,30)),`后一半占用 ${mb(peak(x.bytes.slice(30)))}，前一半 ${mb(peak(x.bytes.slice(0,30)))}`)
 ok(x.load<5000,'载入用了 '+x.load)
 console.log(`长跑 ${x.batches} 批：条目流 ${mb(x.committed)}，起初 ${x.base.pages} 页 ${mb(x.base.bytes)}，最多 ${peak(x.pages)} 页 ${mb(peak(x.bytes))}，最后 ${x.end.pages} 页 ${mb(x.end.bytes)}、日志最多 ${peak(x.journal)} 条，`
  +`压实 ${x.stats.compacts} 次写了 ${mb(x.stats.written)}（每提交 1 字节多写 ${(x.stats.written/x.committed).toFixed(2)}），书签压实 ${x.stats.squashes} 次，载入 ${x.load.toFixed(0)} ms`)
}
// 参数是随机交错的种子数，或者只跑哪一组：断点、碰撞、其余。不写就都跑。
if(process.argv[1]?.endsWith('store-mix.js')){
 const arg=process.argv[2],groups={断点:[swept],碰撞:[contended],其余:[full,()=>mixed(/^\d+$/.test(arg)?Number(arg):40),longRun]}
 ok(!arg||/^\d+$/.test(arg)||Object.hasOwn(groups,arg),'没有这一组：'+arg)
 for(const f of groups[arg]??Object.values(groups).flat())await f()
}
