// 开放世界停下、接管和换作业的测试，真实的 WASM 世界接上内存盘。由 open.js 调用，也能单独跑。
import {Disk} from '../src/runtime/store/memory.js'
import {Air,fails,ok,same} from './store-kit.js'
import {ALL,ALLOC,DB,PAGES,isTx,num,opened,state,stop} from './store-window.js'
import {SCENE,act,setup,yard} from './open-kit.js'
import {create,game,packs,pass,reopen,trace,until} from './open-window.js'
const steps=trace.steps
const told=s=>[s.fault,s.published,s.pending,s.unsaved,num(s.saved.seq)]

// 封口以后作业坏了，换一个作业号重写：规则一侧也要跟着换，不然从此一批都存不进去。
async function rebound(){
 let n=0
 for(const big of [false,true])for(const then of ['接着','放弃的回执丢了','放弃以后 Worker 没了','又坏一次']){
  const disk=new Disk(),g=await create(disk,{solo:true}),what=(big?'大批，':'小批，')+then
  for(const s of steps.slice(0,3))await act(g,s)
  await g.save()
  const from=num(g.saved.seq)
  if(big)await act(g,yard(6000))
  else await act(g,steps[4])
  const hurt=()=>{const {job}=disk.dump(DB).staging.at(-1)[1];disk.damage(DB,'staging',['w',job],v=>({...v,written:99}));return job}
  const c=g.store.window.client
  c.fault({on:isTx(ALL,'commit'),how:'abort'})
  await fails(g.save(),'abort',what+' 第一次发布')
  const old=hurt()
  // 放弃那一步的提交在换作业之后的第一个 ALLOC 事务里。
  if(then==='放弃的回执丢了')for(let i=1;i<=3;i++)c.fault({on:isTx(ALLOC,'ack'),n:i,how:'lost'})
  if(then==='放弃以后 Worker 没了')c.fault({on:isTx(ALLOC,'ack'),how:'kill'})
  if(then==='又坏一次')c.fault({on:isTx(ALL,'commit'),how:'abort'})
  await g.save().catch(()=>{})
  if(then==='又坏一次')ok(hurt()!==old,'应当换过作业')
  await pass(g,20000)
  same([g.state.fault,g.state.error,g.state.pending,num(g.saved.seq)],[null,null,false,from+1],what)
  ok(state(disk).head.batch!==old,what+' 换了作业')
  // 换过之后一切照常，存下的就是冻结时的世界。
  g.step(3)
  await g.save()
  const digest=g.digest()
  g.kill()
  const again=await reopen(disk)
  same([again.digest(),num(again.saved.seq)],[digest,from+2],what+' 重开')
  again.kill()
  n++
 }
 console.log('封口以后换作业：'+n+' 种都接着存得进去，重开和当时一致')
}

// 不管在哪一刻停下，最后都说得清在途的一批存进去没有，pending 落定，存进去了就更新 saved。
async function endings(){
 // 准备一个正等着重试的窗口。how 是它卡在哪里。
 const waiting=async how=>{
  const disk=new Disk(),a=await create(disk,{solo:true})
  await act(a,steps[0])
  await a.save()
  await act(a,steps[1])
  const c=a.store.window.client,from=num(a.saved.seq)
  if(how==='没写进去')c.fault({on:isTx(ALL,'commit'),how:'abort'})
  if(how==='没封口')c.fault({on:isTx(ALLOC,'commit'),how:'abort'})
  if(how==='写进去了'){
   // 落盘了，回执没送到，接着换上来的两个存储 Worker 也都马上没了。
   c.fault({on:isTx(ALL,'ack'),how:'kill'})
   const make=disk.client.bind(disk)
   let left=2
   disk.client=()=>{const x=make();if(left-->0)x.fault({on:'read',how:'kill'});return x}
  }
  await a.save().then(()=>{throw Error('应当没有结果：'+how)},()=>{})
  same([a.state.fault,a.state.pending,num(a.saved.seq)],[null,true,from],how+' 正等着重试')
  return {disk,a,from}
 }
 const take=async(disk,air)=>{const b=game(disk,{air}),{epoch}=state(disk);same((await b.open('w',{packs,...SCENE,force:true,expect:epoch})).writing,true,'接管');return b}
 for(const [how,published] of [['没写进去',false],['没封口',false],['写进去了',true]]){
  const {disk,a,from}=await waiting(how),b=await take(disk)
  await a.check().catch(()=>{})
  await until(()=>a.state.fault==='lost'&&a.state.published!==undefined,how)
  same(told(a.state),['lost',published,false,!published,from+ +published],'等着重试时被接管，'+how)
  same(num(b.saved.seq),from+ +published,'接手的窗口看到的')
  await a.close({abandon:true})
  b.kill()
 }
 for(const [how,published] of [['没写进去',false],['没封口',false],['写进去了',true]]){
  // 没人接管，玩家不等了：放手之前也问清楚，问清楚不等于再存一次。
  const {disk,a,from}=await waiting(how)
  a.clock.t+=1000;await a.close({abandon:true})
  same([a.state.unsaved,num(a.saved.seq),num(state(disk).seq)],[!published,from+ +published,from+ +published],'等着重试时不要了，'+how)
 }
 {
  // 接手的窗口已经把那段历史压实、清掉了：查不到，如实说不知道。
  const {disk,a}=await waiting('写进去了'),b=await take(disk)
  for(let i=0;i<2;i++){b.step(1);await b.save();await b.store.compact()}
  await b.store.collect()
  await a.check().catch(()=>{})
  await until(()=>a.state.published!==undefined,'查不到')
  same(told(a.state).slice(0,4),['lost',null,false,true],'查不到')
  a.kill();b.kill()
 }
 {
  // 已经落盘，回执还在路上，另一条命令先带回「被接管」。
  const disk=new Disk()
  let gate=null
  const a=await create(disk,{tap(d,send){if(gate===false&&d.value?.request&&d.value.epoch)gate=()=>send(d);else send(d)}})
  await act(a,steps[0])
  gate=false
  const saving=a.save().catch(e=>e.code)
  await until(()=>gate,'回执扣下')
  const b=await take(disk)
  await fails(a.check(),'lost','核对写权')
  same([await saving,...told(a.state)],['lost','lost',undefined,true,true,0],'回执还没到')
  gate()
  await until(()=>a.state.published!==undefined,'回执到了')
  same(told(a.state),['lost',true,false,false,1],'回执到了')
  a.kill();b.kill()
 }
 {
  // 等着重试的时候后台发现库坏了：同样要落定，关得掉。
  const {disk,a,from}=await waiting('没写进去'),{head}=state(disk)
  disk.damage(DB,'blobs',['w',head.root[0],head.root[1]])
  await a.store.collect().catch(()=>{})
  await until(()=>a.state.fault==='damaged'&&a.state.published!==undefined,'停下')
  same(told(a.state),['damaged',false,false,true,from],'库坏了')
  await a.close({abandon:true})
  same([a.state.writing,state(disk).held],[false,false],'还能正常关掉')
 }
 {
  // 没有在途的，停下时就有答案；没冻结的变化如实说没存。
  const disk=new Disk(),a=await create(disk)
  await act(a,steps[0])
  const b=await take(disk)
  await fails(a.check(),'lost','核对写权')
  same(told(a.state),['lost',true,false,true,0],'没有在途的')
  a.kill();b.kill()
 }
 {
  // 新建失败：说得清，不留占着的世界，换一个 Game 重来。
  const disk=new Disk({quota:1500}),a=game(disk)
  await fails(a.create('w',packs,setup(trace)),'quota','装不下')
  same([a.state.fault,a.state.pending,a.state.published],['quota',false,false],'新建失败')
  disk.quota=Infinity
  const s=opened(disk)
  await s.tidy()
  same([await s.list(),disk.dump(DB).blobs.length],[[],0],'没有留下东西')
  stop(s);a.kill()
 }
 console.log('停下以后：等着重试、回执在路上、库坏了、查不到，都说得清最后一批的下落，pending 会落定')
}

// 同名的留档和删除按调用的先后，哪怕留档还要等着存。
async function ordered(){
 const disk=new Disk(),g=await create(disk)
 await act(g,steps[0])
 const a=g.mark('m'),b=g.unmark('m')
 await Promise.all([a,b])
 same(Object.keys(state(disk).head.bookmarks),[],'先留再删')
 await act(g,steps[1])
 const c=g.mark('m')
 await act(g,steps[2])
 const d=g.mark('m'),made=g.branch('m')
 same([num((await c).seq),num((await d).seq),num(state(disk).head.bookmarks.m.seq)],[2,3,3],'两次留档')
 const w=game(disk)
 await w.open((await made).world,{packs,...SCENE})
 same(w.state.tick,(await d).tick,'从刚留的那一档分出来')
 await w.close()
 g.kill()
 console.log('同名的留档、删除和分支：按调用的先后生效')
}
await rebound()
await endings()
await ordered()
