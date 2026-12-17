// 开放世界端到端：真实的 WASM 世界接上存储。node 里用内存后端，逐个断点杀掉再重开；再用本机 Chrome 的真实
// IndexedDB 和两个真实的 Worker 跑一遍没有故障的。自己构建 WASM，不碰 public/core.wasm。
// node scripts/open.js [node|browser]，不写就都跑。node 的每一组也能单独跑，参数是它的函数名，如 journey。
import assert from 'node:assert/strict'
import {Shelf} from '../src/runtime/backup.js'
import {execFile} from 'node:child_process'
import {networkInterfaces} from 'node:os'
import {fileURLToPath} from 'node:url'
import {EVERY,Game,HALT,LATE,MERGE,TICK,survey} from '../src/runtime/open.js'
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {STORES,toSeq} from '../src/runtime/store/codec.js'
import {host} from '../src/runtime/store/client.js'
import {Air,chunks,collect,fails,ok,random,same} from './store-kit.js'
import {ALL,ALLOC,DB,PAGES,after,isTx,num,opened,state,stop,writes} from './store-window.js'
import {tidy} from './store-keep.js'
import {SCENE,act,factory,feed,onward,setup,yard} from './open-kit.js'
import {NATIVE,read,json,bare,core,create,game,next,packs,pass,plain,reopen,trace,until,wasm} from './open-window.js'
const only=process.argv[2]
// 停下和接管在 open-faults.js，留档、导入导出和玩法命令在 open-backup.js，和最久的几组各开一个进程同时跑。
const others=only&&only!=='node'?[]:[['open-faults.js'],['open-backup.js'],['open.js','swept'],['open.js','journey']].map(([f,...args])=>new Promise(done=>execFile(process.execPath,[fileURLToPath(new URL(f,import.meta.url)),...args],{maxBuffer:1<<24,env:{...process.env,OPEN_BUILT:'1'}},(error,out,err)=>done({f:[f,...args].join(' '),error,text:(out+err).trimEnd()}))))
async function upgrade(){
 const sample=name=>Buffer.from(read('crates/sim-core/tests/data/open/'+name+'-1.jsonl').toString().replaceAll('\r\n','\n'))
 const text=sample('release'),world='first',label={name:'旧港',places:[{at:[-2,4,1],name:'北岸'}]}
 const packs=json('crates/sim-core/src/open/releases.json')[0].packs
 packs[0].recipes[0].duration_ticks++
 const opts={world,packs,scenario:'start',slots:60},disk=new Disk(),s=opened(disk),shelf=new Shelf({core,store:s})
 await s.plant(world,{tick:'45',count:'4',chunks:()=>[new Uint8Array(text)],label})
 await s.open(world,{write:true});await s.bookmark('开工');await s.release()
 const before=disk.dump(DB),copy=d=>Object.fromEntries(Object.entries(d.dump(DB)).map(([k,v])=>[k,v.filter(([a])=>a[0]===world)]))
 const g=game(disk)
 await fails(g.open(world,opts),'record','未升级前不动写权');g.kill()
 const c=core()
 c.feed(text);const report=c.call('upgrade',opts)
 c.call('dump')
 assert.deepEqual(Buffer.from(c.dump(1<<20)),sample('upgrade'),'原生与 WASM 升级结果逐字节相同')
 const future=core()
 future.feed(Buffer.from(text.toString().replace('"rules":1','"rules":2')))
 const refused=await fails(Promise.resolve().then(()=>future.call('upgrade',opts)),'record','不认识的新规则')
 same(refused.why,'version','未知版本只读拒绝')
 same([report.batches,report.lost],[1,{}],'停下旧批次')
 const log=s.window.client.points,at=log.length,page=p=>p.kind==='read'&&p.store==='blobs'&&p.key
 same((await shelf.list(packs))[0].upgrade,true,'旧世界标记')
 ok(!log.slice(at).some(page),'有目录提示的世界不额外读快照页')
 const old=disk.copy()
 old.damage(DB,'heads',[world,3])
 const previous=opened(old)
 same((await new Shelf({core,store:previous}).list(packs))[0].upgrade,true,'没有目录提示也认得旧世界')
 ok(previous.window.client.points.some(page),'旧世界从快照查内容包')
 stop(previous)
 const info=await survey({core,store:s,...opts,paths:(await s.diagnose(world)).paths})
 same(info.upgrade,report,'诊断给出变化')
 const resized=structuredClone(packs)
 resized[0].machines[0].size=[3,3,4]
 const error=await fails(shelf.upgrade({...opts,packs:resized}),'record','占地改变必须有声明')
 same(error.items,{'machines/base:miner':1},'没有声明时列出机型和使用处数')
 const plan=await shelf.upgrade({...opts,from:{name:'开工'}}),args={...opts,confirm:plan.token}
 same(plan.upgrade,report,'旧恢复点同样升级')
 await fails(shelf.upgrade({...args,confirm:'过期'}),'moved','过期确认不能发布')
 assert.deepEqual(disk.dump(DB),before)
 const {file}=await shelf.export(world),config={packs,scenarios:{start:{slots:60}}},take=await shelf.import(file,config)
 same(take.upgrade,report,'导入预览')
 const imported=await shelf.import(file,{...config,confirm:take.token})
 same(await s.label(imported.world),label,'导入带名字和地点')
 const frozen=disk.copy()
 stop(s)
 // 占好 ID 后、发布事务前后进程消失。重试两次，也只有一个可玩的副本。
 for(const [kind,n] of [['ack',1],['commit',2],['ack',2]]){
  const d=frozen.copy(),a=opened(d),trial=new Shelf({core,store:a})
  await a.label(world)
  const f=a.window.client.fault({on:isTx(ALL,kind),n,how:'kill'})
  await trial.upgrade(args).catch(()=>{})
  ok(f.point,'升级要断在 '+kind+n);stop(a)
  const b=opened(d),again=new Shelf({core,store:b})
  const made=await again.upgrade(args)
  same((await again.upgrade(args)).world,made.world,'重试没有第二份')
  const listed=await again.list(packs)
  same(listed.length,3,'只有原世界、导入和升级副本')
  same(listed.find(w=>w.world===world).copy,made.world,'标出已有副本，不把文件导入当成副本')
  ok(!listed.find(w=>w.world===made.world).upgrade,'副本已经是当前内容包')
  same(await b.label(made.world),label,'升级带名字和地点')
  assert.deepEqual(copy(d),before)
  const game2=game(d)
  ok((await game2.open(made.world,opts)).writing,'副本可以继续玩')
  game2.step(60);await game2.save();await game2.close()
  same((await again.list(packs)).find(w=>w.world===world).copy,made.world,'副本有了新进度也认得')
  stop(b)
 }
 console.log('升级副本：原生与 WASM 一致，原世界不变，恢复点、文件和中断重试通过')
}
async function same_trace(){
 const g=await plain(trace.steps)
 same(g.digest(),NATIVE,'WASM 和原生的摘要')
 console.log('共用轨迹：WASM 和原生的摘要一致')
}

// 走轨迹，每一步之后手动保存。at[序号] 是那个边界之前走完的步数。
async function walk(g,steps,at=[]){
 at[0]??=0
 for(const [i,s] of steps.entries()){
  await act(g,s)
  const {seq}=await g.save()
  at[num(seq)]??=i+1
 }
 return at
}
// 要一个变化的时候就在谁也碰不到的地方放一样东西，不管世界是不是静止。
const far={do:'edit',set:[{at:[7,-90000,1],id:'mini:crate',rot:0}]}
// 每条轨迹、每个边界的副本只算一次。
const twins=new Map(),walked=[]
// 重开的世界必须正好在 marks[seq]，再走 600 Tick 和从不重开的那份一致，并且还能接着存。
async function reopened(what,disk,seq,marks,steps,at){
 const g=await reopen(disk).catch(e=>{throw Error(what+'：'+e.message,{cause:e})})
 same([num(g.saved.seq),g.digest()],[seq,marks[seq]],what+' 重开')
 const key=at[seq],seen=twins.get(steps)??twins.set(steps,new Map()).get(steps)
 if(!seen.has(key))seen.set(key,plain(steps.slice(0,at[seq])).then(async t=>{const then=t.digest(),ticks=await onward(t);return [then,ticks,t.digest()]}))
 const [then,ticks,later]=await seen.get(key)
 same(then,marks[seq],what+' 边界')
 same([await onward(g),g.digest()],[ticks,later],what+' 之后 600 Tick')
 walked.push(ticks)
 await act(g,far)
 same(num((await g.save()).seq),seq+1,what+' 之后的提交')
 same(state(disk).journal.length,seq+1,what+' 的日志')
 g.kill()
}
const onwards=()=>`再走 600 Tick 和从不重开的一致（${walked.length} 次，其中 ${walked.filter(n=>n<600).length} 次途中静下来，叫醒了接着比）`
async function breaks(){
 // 第 cut 步这一批要提交时断。大批是在同一处多建一片仓库。
 const cut=trace.steps.findIndex(s=>s.ticks===201)
 for(const big of [false,true]){
  const steps=[...trace.steps]
  if(big)steps.splice(cut,0,yard(4000))
  const base=new Disk(),g=await create(base),at=await walk(g,steps.slice(0,cut)),A=num(g.saved.seq)
  const marks=[...g.marks],all=steps.slice(0,cut+2)
  g.kill()
  // 无故障地再走两步，得到 N 和 N+1 的摘要。
  const full=await reopen(base.copy())
  for(const i of [cut,cut+1]){await act(full,steps[i]);at[num((await full.save()).seq)]=i+1}
  marks.push(...full.marks.slice(A+1))
  same(marks.length,A+3,'两步各一批')
  full.kill()
  const run=async(what,seq,arrange,{tap,then,saved}={})=>{
   const disk=base.copy(),g=await reopen(disk,{tap})
   await act(g,steps[cut])
   const f=arrange?.(g.store.window.client),r=arrange===null?null:await g.save().then(s=>({s}),e=>({e}))
   if(f)ok(f.point,what+' 没有断下来')
   if(arrange!==null)ok(!!r.s===!!saved,`${what}：${r.e?.stack??'不该存成'}`)
   await then?.(g)
   g.kill()
   same(state(disk).seq,seq,what+' 盘上')
   await reopened((big?'大批 ':'小批 ')+what,disk,seq,marks,all,at)
  }
  const N=A+1,kill=(on,n)=>c=>c.fault({on,n,how:'kill'})
  await run('C1',A,null)
  await run('C2',A,kill('read'))
  await run('C3',A,kill(isTx(ALLOC,'commit')))
  await run('C4',A,kill(isTx(ALLOC,'ack')))
  if(big){
   await run('C5',A,kill(isTx(PAGES,'commit')))
   await run('C6',A,kill(isTx(PAGES,'ack')))
   await run('C7',A,kill(isTx(PAGES,'commit'),2))
   // 写页两段，第三个事务是封口。
   await run('C8',A,kill(isTx(PAGES,'commit'),3))
   await run('C9',A,kill(isTx(PAGES,'ack'),3))
  }
  await run('C10',A,kill(writes('journal')))
  await run('C11',A,kill(after(writes('journal'),writes('heads'))))
  await run('C12',A,kill(isTx(ALL,'commit')))
  await run('C13 没写进去',N,c=>c.fault({on:isTx(ALL,'commit'),how:'lost'}),{saved:true})
  await run('C13 写进去了',N,c=>c.fault({on:isTx(ALL,'ack'),how:'lost'}),{saved:true})
  await run('C14',N,kill(isTx(ALL,'ack')))
  const isAck=d=>d.value?.request&&d.value.epoch
  for(const dead of [true,false]){
   let hit=false
   await run('C15 '+(dead?'进程死了':'只有存储 Worker 死了'),N,()=>{},{saved:!dead,tap(d,send,s){
    if(hit||!isAck(d))return send(d)
    hit=true
    s.window.kill()
    setTimeout(()=>dead?s.close():s.fail())
   }})
   ok(hit,'C15 没有断下来')
  }
  {
   // 分片都发完了，存储 Worker 在封口时没了：从头再编一遍，换了 Worker 也存得成。
   let hit=false
   await run('C9 只有存储 Worker 死了',N,()=>{},{saved:true,tap(d,send,s){
    if(hit||!d.value?.top)return send(d)
    hit=true
    s.window.kill()
    setTimeout(()=>s.fail())
   }})
   ok(hit,'C9 没有断下来')
  }
  await run('C16',N,()=>{},{saved:true,tap(d,send,s){send(d);if(isAck(d))send(d)}})
  await run('C17',N,()=>{},{saved:true,then:g=>act(g,steps[cut+1])})
 }
 console.log('C1 到 C17：小批和大批各一遍，重开后的摘要等于所在边界，'+onwards())
}
// 整条轨迹的每个提交点都断一次。
async function swept(){
 const counts=[],blank=new Disk()
 ;(await blank.client().open(DB,STORES)).close()
 let at,marks
 {const g=await create(new Disk());at=await walk(g,trace.steps);marks=g.marks;same(g.digest(),NATIVE,'每步都存，摘要不变');g.kill()}
 for(const how of ['kill','lost','abort','quota','full']){
  let g
  const on=how==='kill'||how==='lost'?['commit','ack']:['commit']
  const points=await sweep(blank,async(client,d)=>{
   // 试跑的那一遍没有检查，留到这里收。
   g?.kill()
   g=game({client:()=>client})
   const save=g.save.bind(g)
   // 明确失败就再存一次，和游戏里自动重试一样。
   g.save=async()=>{for(let n=0;;n++)try{return await save()}catch(e){if(client.dead||n>2)throw e;if(d)d.full=null}}
   await g.create('w',packs,setup(trace))
   await walk(g,trace.steps)
   return g.digest()
  },async(client,point,{value,error},disk)=>{
   const what=how+' '+JSON.stringify(point),now=state(disk)
   g.kill()
   if(how!=='kill'&&now.state==='ready')same([error?.stack,value],[undefined,NATIVE],what)
   // S0 还没有：没有能玩的世界。
   if(now.state!=='ready')return void await fails(reopen(disk),now.state??'missing',what)
   const seq=now.seq,acked=g.saved?num(g.saved.seq):-1
   ok(seq===acked||seq===acked+1,`${what}：确认到 ${acked}，头在 ${seq}`)
   await reopened(what,disk,seq,marks,trace.steps,at)
  },{how,on})
  counts.push(how+' '+points.length+' 处')
 }
 console.log(`整条轨迹逐个提交点中断：${marks.length} 批，${counts.join('，')}，${onwards()}`)
}
// 按默认节奏自动提交，边走边存，随机杀。提交在途时世界照常走，冻结的仍是边界上的样子。
async function running(){
 let batches=0,over=0,died=0
 for(let seed=1;seed<=20;seed++){
  const r=random(seed),disk=new Disk({seed}),marks=[]
  let g=await create(disk),i=0,wait=0
  const steps=trace.steps.filter(s=>s.do!=='step'&&s.do!=='expect'&&s.do!=='undo'&&!s.fails)
  g.speed=1+r(4)
  for(let round=0;round<3;round++){
   const n=30+r(200),f=r(2)?g.store.window.client.fault({on:['commit','ack'],n:1+r(12),how:'kill'}):null
   for(let k=0;k<n&&!f?.point;k++){
    const was=g.state
    g.beat()
    if(i<steps.length&&!wait--){
     wait=r(20)
     const s=steps[i++]
     // 世界走得和轨迹不同，命令可能被拒绝。拒绝了什么都不变。
     try{await act(g,s)}catch(e){if(e.code&&!['stock','running','occupied','empty','port','anchor','carry','links'].includes(e.code))throw e}
    }
    if(was.pending&&g.state.pending&&g.state.tick!==was.tick)over++
    for(let m=r(12);m--;)await next()
   }
   g.kill()
   if(f?.point)died++
   await next()
   g.marks.forEach((d,s)=>marks[s]=d)
   const acked=num(g.saved.seq),speed=g.speed
   g=await reopen(disk,{clock:g.clock})
   const seq=num(g.saved.seq)
   ok(seq===acked||seq===acked+1,`种子 ${seed}：确认到 ${acked}，头在 ${seq}`)
   same(g.digest(),marks[seq],`种子 ${seed} 第 ${seq} 批`)
   marks.length=seq+1
   g.speed=speed
  }
  batches+=marks.length
  g.kill()
 }
 ok(died>5&&over>100,'断得不够')
 console.log(`边走边存随机中断：20 个种子，${batches} 批，断在提交途中 ${died} 次，重开都正好在某个冻结边界`)
}

// 条目流拆成一样一样能核对的东西。
function ledger(text){
 // 缺了字段就不是在比它。
 const take=(o,...names)=>names.map(n=>{if(o[n]===undefined)throw Error('记录里没有 '+n);return o[n]})
 const r=new Map(text.split('\n').slice(0,-1).map(l=>{const [k,,v]=JSON.parse(l);return [k,v]})),of=kind=>[...r].filter(([k])=>k.startsWith(kind+'/')).map(([k,v])=>[k.slice(kind.length+1),v])
 const world=r.get('world'),player=r.get('player'),machines=of('machine'),pipes=of('pipes'),domains=of('network')
 const total={}
 const add=(id,n)=>{if(n)total[id]=(total[id]??0)+Number(n)}
 for(const [id,n] of Object.entries(player.stock))add(id,n)
 for(const [,m] of machines)for(const s of m.slots)add(s.resource,s.stock)
 return {
  边界:[world.tick,world.nextId],
  物料:[total,player.stock,machines.map(([id,m])=>[id,m.slots])],
  批次:machines.map(([id,m])=>[id,...take(m,'recipe','done','batches','energy','stopped')]),
  额度:[machines.map(([id,m])=>[id,m.ports.map(p=>[p.at,p.face,p.credit,p.served])]),pipes.map(([at,p])=>[at,p.cells.map(c=>[c.i,c.credit])])],
  游标:domains.map(([id,d])=>[id,...take(d,'due','first','left','members','next','since','sleeping')]),
  占地:[machines.map(([id,m])=>[id,m.machine,m.anchor,m.rot,m.hatches]),pipes.map(([at,p])=>[at,p.cells.map(c=>[c.i,c.pipe,c.links])]),of('terrain')],
  工具:[player.tools,player.picking,player.queue,player.quests]
 }
}
// 从不重开的世界此刻的全部记录：当成初始提交编一遍。编完它就不能再用了。
function dump(c){
 const parts=[]
 c.call('initial',{epoch:'1',request:'1'})
 for(let p;(p=c.encode(8192)).length;)parts.push(p.slice())
 return Buffer.concat(parts).toString()
}
const saved=async disk=>{const s=opened(disk);try{return ledger((await collect(f=>s.records('w',{},f))).text)}finally{stop(s)}}
const compare=(got,want,what)=>{for(const k in want)same(got[k],want[k],what+' 的'+k)}
// 计划里的第一条端到端测试：(31,-1) 的跨块机器经管道送货，开工后在十万格外建第二座，保存期间拆一段管。
// 走到每一步都断一次：写页、发布、确认、压实换根、回收。重开后逐项核对，再走 600 Tick，和从不重开的那份比。
async function journey(){
 const hits={},far=trace.steps.findIndex(s=>s.set?.[0].at[0]>1000),wide=[...trace.steps]
 // 大到要分段写页的一批，也在十万格外。它拖慢后面的每一步，所以只在这一步和下一步断。
 wide.splice(far+1,0,yard(4000))
 const finished=await travel(trace.steps,()=>true,hits)+await travel(wide,i=>i===far+1||i===far+2,hits)
 ok(hits['写页']>=2&&Object.keys(hits).length===7&&Object.entries(hits).every(([k,n])=>k==='写页'||n>=8),'断得不够：'+JSON.stringify(hits))
 console.log('端到端轨迹：'+Object.entries(hits).map(([k,n])=>k+' '+n+' 处').join('，')+`，重开后逐项一致，${onwards()}；${finished} 次接着走完，摘要一致`)
}
async function travel(steps,pick,hits){
 const end=(await plain(steps)).digest(),cache=new Map()
 // 走完 n 步的样子，和再走 600 Tick 的样子。
 const twin=n=>cache.get(n)??cache.set(n,(async()=>{
  const now=await plain(steps.slice(0,n)),later=await plain(steps.slice(0,n))
  const ticks=await onward(later),digests=[now.digest(),later.digest()]
  return {ticks,digests,now:ledger(dump(now.core)),later:ledger(dump(later.core))}
 })()).get(n)
 // 先完整走一遍，每一步留一份盘。隔几步压实一次，隔得更开才回收，好让每一处都有旧历史可清。
 const disk=new Disk(),snaps=[],at=[0]
 {
  const g=await create(disk)
  for(const [i,s] of steps.entries()){
   snaps.push({disk:disk.copy(),seq:num(g.saved.seq)})
   // 这一步改动还没存完，下一步的压实已经开始。
   await act(g,s)
   const saving=g.save()
   if(i%4===2)await Promise.all([g.store.compact(),saving])
   if(i%12===6)await g.store.collect()
   at[num((await saving).seq)]??=i+1
  }
  same(g.digest(),end,'一路压实和回收不影响世界')
  g.kill()
 }
 const sealed=d=>state(d).stages.some(s=>s.includes('sealed')),sweeping=d=>state(d).stages.some(s=>s.includes('sweep'))
 // 每种断点：落在哪，维护做什么，断了以后头在原处还是往前一批（null 是都可能），什么时候有这种断点。
 const big=i=>steps[i].set?.length>1000,small=i=>!big(i)
 const kinds=[
  ['写页',(d,c)=>isTx(PAGES,c),null,0,big],
  ['发布',()=>isTx(ALL,'commit'),null,0],
  ['确认',()=>isTx(ALL,'ack'),null,1],
  ['压实写页',(d,c)=>isTx(PAGES,c),'compact',null,small],
  ['压实换根',(d,c)=>p=>isTx(PAGES,c)(p)&&(c==='ack'?!sealed(d)&&!state(d).head.maintenance:sealed(d)),'compact',null,small],
  ['回收日志',(d,c)=>isTx('heads,journal,staging',c),'collect',null],
  ['回收页',(d,c)=>p=>isTx(PAGES,c)(p)&&sweeping(d),'collect',null,small]
 ]
 let finished=0
 for(const [i,s] of steps.entries())for(const [name,on,work,moved,when=()=>true] of kinds)for(const cut of name==='发布'||name==='确认'?['']:['commit','ack']){
  const A=snaps[i].seq
  // 撤销要用到前面的历史，重开就没有了。不改变世界的步没有提交。
  if(!pick(i)||s.do==='undo'||s.do==='expect'||s.fails||!when(i))continue
  const d=snaps[i].disk.copy(),what=`第 ${i+1} 步，${name}${cut&&' '+cut}`,g=await reopen(d)
  await act(g,s)
  const f=g.store.window.client.fault({on:on(d,cut),how:'kill'})
  // 保存和维护一起做，同时世界照常往下走一步：拆管、转移、推进，都不能混进正在存的这一批。
  const going=[g.save(),work&&g.store[work]()]
  if(steps[i+1]&&!steps[i+1].fails&&steps[i+1].do!=='undo')await act(g,steps[i+1])
  await Promise.allSettled(going)
  g.kill()
  if(!f.point)continue
  hits[name]=(hits[name]??0)+1
  // 下一步走到静止时，这一批存好后紧接着又存一批，边界就在下一步之后。
  const {seq}=state(d),n=i+seq-A
  ok(moved===null?seq>=A&&seq<=A+1+g.still:seq===A+moved,what+'：头在 '+seq)
  const want=await twin(n),rest=d.copy()
  compare(await saved(d),want.now,what)
  const back=await reopen(d)
  same([num(back.saved.seq),back.digest()],[seq,want.digests[0]],what+' 重开')
  same([await onward(back),back.digest()],[want.ticks,want.digests[1]],what+' 之后 600 Tick')
  walked.push(want.ticks)
  await back.save()
  await back.store.compact()
  await back.store.collect()
  compare(await saved(d),want.later,what+' 之后 600 Tick')
  tidy(d,what)
  back.kill()
  // 挑一些接着走完整条轨迹。
  const undo=steps.findIndex((s,i)=>i>=n&&s.do==='undo')
  if((i+name.length)%3||undo>=0&&!steps.slice(n,undo).some(s=>s.do==='edit'&&!s.fails))continue
  const on2=await reopen(rest)
  for(const s of steps.slice(n)){await act(on2,s);await on2.save()}
  await on2.store.compact()
  await on2.store.collect()
  same(on2.digest(),end,what+' 接着走完')
  on2.kill()
  const look=opened(rest)
  same((await look.diagnose('w')).status,'ok',what+' 走完以后的库')
  stop(look)
  finished++
 }
 return finished
}
// 留档、分支、坏了以后的判断。
async function kept(){
 const disk=new Disk(),g=await create(disk),now=[]
 for(const [i,s] of trace.steps.slice(0,12).entries()){
  await act(g,s)
  if(i===3||i===8)now[i]=[await g.mark('第 '+i+' 步'),g.digest()]
 }
 await g.save()
 await g.store.compact()
 await g.store.compact()
 await g.store.collect()
 const texts=state(disk).head.bookmarks
 for(const i of [3,8]){
  const [mark,digest]=now[i],made=await g.store.branch('w',{name:mark.name}),b=game(disk)
  await b.open(made.world,{packs,...SCENE})
  // 世界 ID 也进摘要，所以拿走同样步数、用同一个 ID 的来比。
  const c=core()
  c.call('new',{packs,setup:{...setup(trace),id:made.world}})
  for(const s of trace.steps.slice(0,i+1))await act(bare(c),s)
  same([b.digest(),b.saved.tick,texts[mark.name].tick],[c.call('digest'),mark.tick,mark.tick],'从书签分出来的')
  b.step(50);c.call('step',{ticks:50})
  same([b.digest(),b.tick()],[c.call('digest'),+mark.tick+50],'分出来的接着走')
  await b.close()
  ok(digest!==b.digest(),'ID 不同')
 }
 await g.unmark('第 3 步')
 same(Object.keys(state(disk).head.bookmarks),['第 8 步'],'删掉一个')
 // 存得慢的时候压实让路，存好了接着做。
 const c=g.store.window.client,hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
 g.step(1)
 await pass(g,LATE+EVERY+TICK)
 same(g.state.level,'late','存得慢')
 let done=false
 hold.release()
 const work=g.store.compact().then(()=>{done=true})
 await until(()=>g.state.level==='ok','恢复')
 await until(()=>done,'恢复以后接着压实')
 await work
 await g.close()

 // 某一批写进去的记录不合规矩：字节完好，规则一侧指出是哪条，折半找到它之前的边界，副本能接着玩。
 const bad=new Disk(),w=await create(bad)
 for(const s of trace.steps.slice(0,9)){await act(w,s);await w.save()}
 await w.close()
 const n=state(bad).seq,s=opened(bad)
 await s.open('w',{write:true})
 const {text}=await collect(f=>s.load(f)),rows=new Map(text.split('\n').slice(0,-1).map(l=>[JSON.parse(l)[0],JSON.parse(l)]))
 const edit=async(request,tick,changes)=>{
  const world=structuredClone(rows.get('world')[2])
  world.tick=tick
  const entries=[...changes,['world',world]].sort(([a],[b])=>a<b?-1:1).map(([k,v],i)=>[k,[s.head.epoch,String(BigInt(request)*10n+BigInt(i))],v])
  await s.commit({request,tick,count:String(entries.length),chunks:()=>chunks(entries)})
 }
 const {tick}=rows.get('world')[2],crate=[...rows.values()].find(([k,,v])=>k.startsWith('machine/')&&v.machine==='mini:crate')
 const broken=structuredClone(crate[2])
 broken.rot=9
 await edit('1',tick,[])
 await edit('2',tick,[[crate[0],broken]])
 await edit('3',tick,[])
 await s.release()
 await fails(reopen(bad),'record','不合规矩的记录')
 const found=await s.diagnose('w'),look={core,store:s,world:'w',packs,...SCENE}
 same([found.status,num(found.reach.seq)],['ok',n+3],'字节完好')
 const r=await survey({...look,paths:found.paths})
 same([r.status,num(r.reach.seq),r.faults.map(f=>[num(f.seq),f.key])],['partial',n+1,[[n+2,crate[0]]]],'折半找到的')
 const made=await s.branch('w',r.reach),again=game(bad)
 ok((await again.open(made.world,{packs,...SCENE})).writing,'恢复副本能打开')
 again.kill()
 const other=structuredClone(packs[0])
 other.recipes[0].duration_ticks++
 same(await survey({...look,paths:found.paths,packs:[other]}).then(r=>[r.status,r.faults[0].why]),['incompatible','content'],'内容包不符不算坏')
 stop(s)

 // 后台发现坏了：停下来，说明位置，原来的不再写。
 const hurt=new Disk(),h=await create(hurt)
 for(const s of trace.steps.slice(0,5)){await act(h,s);await h.save()}
 await h.store.compact()
 const ref=state(hurt).head.previous
 hurt.damage(DB,'blobs',['w',ref[0],ref[1]])
 await h.store.collect().catch(()=>{})
 await until(()=>h.state.fault==='damaged','停下')
 const was=JSON.stringify(state(hurt).head)
 await fails((async()=>h.step(1))(),'damaged','停下之后')
 await fails(h.save(),'damaged','停下之后')
 same(JSON.stringify(state(hurt).head),was,'原来的不再写')
 h.kill()
 console.log('留档和恢复：书签分支和当时一致，存得慢时压实让路，不合规矩的记录能找到前一个可用边界，后台发现损坏就停下')
}
async function cadence(){
 const disk=new Disk(),g=await create(disk),count=()=>state(disk).seq,[crate,pipes]=trace.steps
 // 暂停又没有改动：一分钟一次都不写。
 let n=disk.commits
 await pass(g,60000)
 same([disk.commits-n,g.state.level,g.timing()],[0,'ok',false],'暂停的世界')
 same(await g.save(),g.saved,'没有改动的手动保存')
 same(disk.commits,n,'没有改动的手动保存不写盘')
 // 操作之后 250 毫秒内的几次合成一批。
 await act(g,crate)
 await pass(g,MERGE-2*TICK)
 await act(g,pipes)
 same([count(),g.state.pending],[0,true],'还在合并')
 await pass(g,2*TICK)
 await until(()=>!g.state.pending,'合并的一批')
 same(count(),1,'两次操作一批')
 await act(g,trace.steps[2])
 await act(g,trace.steps[3])
 await g.save()
 same(count(),2,'手动保存不等')
 // 自己走的世界每秒一批。
 g.speed=1
 await pass(g,10*EVERY)
 ok(count()>=11&&count()<=13,'十秒存了 '+(count()-2)+' 批')
 same(g.state.tick,String(10*EVERY/TICK),'走过的 Tick')
 g.speed=0
 await g.save()
 // 在途时手动保存：等这一批，再存一批新的，兑现时两边都在。
 const c=g.store.window.client
 let hold=c.fault({on:isTx(ALL,'commit'),how:'hold'}),from=count()
 g.step(1)
 const first=g.save()
 await hold.hit
 g.step(1)
 let done=false
 const second=g.save().then(s=>{done=true;return s})
 for(let i=0;i<200;i++)await next()
 same([done,count()],[false,from],'在途只有一批')
 hold.release()
 same([num((await first).seq),num((await second).seq),(await second).tick],[from+1,from+2,g.state.tick],'在途时手动保存')
 // 存不动：暂停着编辑，Tick 不走，也要按真实时间告警，到十秒停下。恢复之后自己好。
 hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
 g.step(1)
 await pass(g,LATE)
 same(g.state.level,'ok','五秒整')
 await pass(g,TICK)
 same(g.state.level,'late','五秒以后')
 g.step(1)
 await pass(g,HALT-LATE-TICK)
 same(g.state.level,'halt','十秒')
 await fails((async()=>g.step(1))(),'unsaved','停下之后走')
 await fails((async()=>g.command('undo'))(),'unsaved','停下之后编辑')
 const {tick}=g.state
 g.speed=4
 await pass(g,1000)
 same(g.state.tick,tick,'停在安全边界')
 hold.release()
 await until(()=>g.state.level==='ok','恢复')
 await pass(g,100)
 ok(g.state.tick!==tick,'接着走')
 g.speed=0
 await g.save()
 same([g.states.some(s=>s.level==='late'),g.states.some(s=>s.level==='halt'),g.states.at(-1).level],[true,true,'ok'],'告警都报出来了')
 // 空间不足：手动保存马上知道，之后自动重试，有空间就自己存上。
 disk.quota=disk.usage
 g.step(1)
 from=count()
 await fails(g.save(),'quota','空间不足')
 same([g.state.error,g.state.pending,count()],['quota',true,from],'空间不足')
 await pass(g,3000)
 same([g.state.error,count()],['quota',from],'还是不足')
 disk.quota=Infinity
 await pass(g,8000)
 same([g.state.error,g.state.pending,count()],[null,false,from+1],'自动重试')
 // 存储 Worker 没了，世界还在：换一个接着存，代次不变。
 g.step(1)
 g.store.window.kill()
 g.store.fail()
 same([num((await g.save()).seq),state(disk).epoch],[from+2,'1'],'换了存储 Worker')
 await g.close()
 same([state(disk).held,g.states.at(-1).writing],[false,false],'正常退出')
 await fails((async()=>g.step(1))(),'readonly','退出之后')
 const again=await reopen(disk)
 same([again.digest(),state(disk).epoch],[g.marks.at(-1),'2'],'正常退出之后')
 again.kill()
 console.log('节奏：暂停不写，操作合并 250 毫秒，每秒一批，手动保存立即，一批在途，五秒和十秒告警，失败自动重试')
}
// 世界静止：定时器停掉，Tick 不走，存一次以后再也不写；没存好的照样告警、重试。
async function resting(){
 const disk=new Disk(),g=await create(disk,{auto:true}),commits=()=>disk.commits
 const quiet=what=>until(()=>!g.state.pending,what)
 // 走到静止为止，返回那一刻的 Tick。
 const settle=async()=>{for(let n=0;!g.state.still;n++){ok(n<3000,'一直没有静下来');g.beat();for(let i=0;i<10;i++)await next()}return g.state.tick}
 for(const s of factory(trace)){await act(g,s);await g.save()}
 // 攒到快要压实，让走到静止的途中压实和回收都自己做起来。
 for(let n=0;num(g.saved.seq)<115;n++){await act(g,n%2?{do:'undo'}:far);await g.save()}
 await act(g,feed(40))
 g.speed=1
 let rest=await settle()
 // 时钟停在静止的那一刻不动，也存好了：没有等每秒的节奏。
 await quiet('静止时存的一批')
 same([g.saved.tick,g.state.tick,g.state.still,g.states.at(-1).still],[rest,rest,true,true],'静止就存')
 const did=await g.store.idle()
 ok(did.compacts&&did.sweeps,'应当自己压实和回收过')
 same([state(disk).head.maintenance,state(disk).stages],[null,[]],'维护都做完了')
 // 工厂的机器都还在，只是没有事做。照样每 50 毫秒调一次 pulse，一小时不走也不写。
 ok([[31,-1,0],[100000,100000,0]].every(at=>g.query('inspect',{at})),'两座工厂都还在')
 let was=commits()
 const steps=g.steps()
 for(let n=0;n<3600e3/TICK;n++){g.clock.t+=TICK;g.pulse();if(n%20===0)await next()}
 same([commits()-was,g.state.tick,g.state.level,g.steps()-steps],[0,rest,'ok',0],'一小时')
 // 实际上定时器停着，又一小时一次都不响。
 for(let n=0;n<3600e3/TICK;n++){ok(!g.timing(),'静止时定时器应当停着');g.beat();if(n%20===0)await next()}
 same([commits()-was,g.state.tick],[0,rest],'又一小时')
 same([await g.save(),commits()-was],[g.saved,0],'静止时手动保存')
 // 来了命令，从原来的 Tick 接着走，停着的两小时不补。等 250 毫秒才存，和平时一样。
 await act(g,feed(10))
 same([g.state.still,g.timing(),g.state.tick],[false,true,rest],'叫醒')
 await pass(g,MERGE-TICK)
 same([commits()-was,g.state.tick],[0,String(+rest+MERGE/TICK-1)],'还在合并')
 await pass(g,1000-MERGE+TICK)
 same([g.state.tick,commits()>was],[String(+rest+1000/TICK),true],'叫醒以后一秒')
 // 静下来的时候前一批还在路上：它一好就接着存，也不用等。
 const c=g.store.window.client
 await g.save()
 let hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
 g.step(1)
 const first=g.save()
 await hold.hit
 g.speed=4
 rest=await settle()
 ok(g.timing()&&g.saved.tick!==rest,'前一批还在路上')
 hold.release()
 await first
 await quiet('接着存的一批')
 same([g.saved.tick,g.timing()],[rest,false],'接着存的一批')
 // 静止的世界里改了东西，存不动：照真实时间告警，停下，好了自己存上。孤立的管道不会让世界走起来。
 const pipe=n=>({do:'edit',set:[{at:[7+2*n,-80000,0],id:'mini:item_pipe',links:0}]})
 await g.store.idle()
 hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
 await act(g,pipe(0))
 same([g.state.still,g.state.unsaved,g.timing()],[true,true,true],'静止但没有存')
 await pass(g,LATE)
 same(g.state.level,'ok','静止时五秒整')
 await pass(g,TICK)
 same(g.state.level,'late','静止时五秒以后')
 await pass(g,HALT-LATE-TICK)
 same([g.state.level,g.state.still,g.state.tick],['halt',true,rest],'静止时十秒')
 hold.release()
 await quiet('静止时恢复')
 same([g.state.level,g.timing()],['ok',false],'静止时恢复')
 await g.store.idle()
 disk.quota=disk.usage
 await act(g,pipe(1))
 await pass(g,3000)
 same([g.state.error,g.state.still,g.timing()],['quota',true,true],'静止时空间不足')
 disk.quota=Infinity
 await pass(g,8000)
 same([g.state.error,g.state.unsaved,g.timing(),g.state.tick],[null,false,false,rest],'静止时自动重试')
 await g.store.idle()
 was=commits()
 for(let n=0;n<600;n++){g.beat();await next()}
 same(commits()-was,0,'恢复以后')
 await g.close()
 const again=await reopen(disk)
 same([again.digest(),again.state.still,again.timing()],[g.marks.at(-1),true,false],'重开静止的世界')
 again.speed=1
 same(again.timing(),false,'静止的世界有速度也不用定时器')
 again.kill()
 console.log('静止：马上存一次，压实和回收做完以后两小时没有一个写事务，定时器停着；叫醒从原来的 Tick 接着走；没存好的照样告警和重试')
}
// 世界太大，一个 Tick 就要很久：一次 pulse 走一会儿就停，走不完的不欠着；命令照收，到点照存，存不动照样告警、停下，算出来的和一口气走完的一样。
async function laden(){
 const disk=new Disk(),g=await create(disk),c=g.store.window.client
 for(const s of factory(trace))await act(g,s)
 await act(g,feed(90));await g.save()
 // 每走一个 Tick，时钟自己前进 cost 毫秒。
 let cost=15
 g.after(n=>{g.clock.t+=n*cost})
 const from=+g.state.tick,went=async(gap,f=()=>{})=>{const was=+g.state.tick;g.clock.t+=gap;g.pulse();f();for(let i=0;i<40;i++)await next();return +g.state.tick-was}
 g.drive({speed:20})
 same(await went(1000),3,'欠 400 个，走满 40 毫秒就停')
 cost=0
 same(await went(0),18,'只算刚才过去的 45 毫秒，剩下的 397 个不补')
 cost=60
 same(await went(50),1,'一个 Tick 就超过了，也走一个')
 // 一直这么慢，每秒也照样存，命令也收。
 const commits=disk.commits
 for(let n=0;n<100;n++)await went(10,()=>{if(n%10===0)g.command('place',{edits:[{at:{x:7+n,y:-90000,z:0},id:'mini:crate',rot:0}]})})
 ok(disk.commits-commits>=5&&g.state.level==='ok',`七秒里存了 ${disk.commits-commits} 批`)
 same(g.state.real,.7,'实际倍速')
 const ticks=+g.state.tick-from,digest=g.digest()
 await g.save()
 // 存不动：照真实的时间告警、停下。一次走好几个 Tick，走到一半该停了也不算出错。
 const hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
 g.command('undo');const since=g.clock.t,seen={}
 for(;g.state.level!=='halt';seen[g.state.level]??=g.clock.t-since){cost=g.clock.t-since>HALT-200?9:60;await went(10)}
 ok(seen.late>LATE&&seen.late<=LATE+200&&g.clock.t-since<=HALT+200,'告警和停下的时刻 '+JSON.stringify(seen)+' '+(g.clock.t-since))
 same(await went(1000),0,'停下了')
 hold.release()
 await until(()=>g.state.level==='ok','存上了')
 // 快得过来就不掉：实际倍速就是标的倍速。
 cost=0
 for(let n=0;n<30;n++)await went(TICK)
 same([g.state.real,await went(TICK)],[20,20],'走得动')
 // 换倍速、暂停、藏起来都从头数，不拿以前的当现在的；藏着的时间也不算进去。
 await act(g,feed(10));g.drive({speed:2});same(g.state.real,null,'刚换')
 for(let n=0;n<22;n++)await went(TICK)
 same(g.state.real,2,'换过以后')
 const asleep=g.sleep();same(g.state.real,null,'藏起来');await asleep
 g.clock.t+=60e3;await g.wake();await went(TICK);same(g.state.real,null,'刚回来')
 for(let n=0;n<22;n++)await went(TICK)
 same(g.state.real,2,'回来以后')
 g.drive({speed:0});same(g.state.real,null,'停着没有实际倍速')
 g.kill()
 // 同样的命令在同样的 Tick 上，其余的一口气走完。
 const twin=await create(new Disk());for(const s of factory(trace))await act(twin,s)
 await act(twin,feed(90))
 same(+twin.state.tick,from,'同一个起点')
 twin.step(22)
 for(let n=0;n<100;n++){twin.step(1);if(n%10===0)twin.command('place',{edits:[{at:{x:7+n,y:-90000,z:0},id:'mini:crate',rot:0}]})}
 same([+twin.state.tick-from,twin.digest()],[ticks,digest],'摘要')
 twin.kill()
 await idled();await brink()
 console.log('走不动的世界：一次最多走 40 毫秒，不欠账，命令和存档照常，摘要和一口气走完的一样')
}
// 一口气要走很多 Tick，走到一半就没事做了：剩下的不欠，以后叫醒了不会一下子补上。
async function idled(){
 const g=await create(new Disk())
 for(const s of factory(trace))await act(g,s)
 await act(g,feed(2));await g.save()
 const from=+g.state.tick
 g.drive({speed:20});g.clock.t+=1000;g.pulse()
 ok(g.state.still&&+g.state.tick-from<400,'途中静止')
 // 存好了定时器就关，这之间没有下一次 pulse。
 await until(()=>!g.timing(),'定时器停')
 const at=+g.state.tick
 g.clock.t+=50e3;await act(g,feed(90));g.clock.t+=TICK;g.pulse()
 same(+g.state.tick-at,20,'叫醒以后的第一次')
 g.kill()
 // 差一点才满一 Tick 的也不欠。停下来就没有实际倍速了，不等这一批存完。
 const two=await create(new Disk());for(const s of factory(trace))await act(two,s)
 await act(two,feed(2));await two.save();two.drive({speed:1})
 while(!two.state.still){ok(two.timing(),'还在走');two.clock.t+=TICK-1;two.pulse();if(two.state.still)same([two.state.pending,two.state.real],[true,null],'刚静止');for(let i=0;i<40;i++)await next()}
 await until(()=>!two.timing(),'定时器停')
 const then=+two.state.tick;two.clock.t+=60e3;await act(two,feed(90));two.clock.t+=TICK-1;two.pulse()
 same(+two.state.tick,then,'不满一 Tick 不走');two.clock.t++;two.pulse();same(+two.state.tick,then+1,'满了才走')
 two.kill()
}
// 每问一次时间都过去一点：到时限的那一刻落在哪两步之间，都只是停下，不算出错。
async function brink(){
 const clock={at:0,creep:0,get t(){return this.at+=this.creep},set t(v){this.at=v}},g=await create(new Disk(),{clock}),c=g.store.window.client
 for(const s of factory(trace))await act(g,s)
 await act(g,feed(90));await g.save()
 g.drive({speed:20})
 for(let k=0;k<24;k++){
  const hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
  await act(g,{do:'edit',set:[{at:[7+k,-70000,0],id:'mini:crate',rot:0}]})
  const since=clock.at;g.save().catch(()=>{});await hold.hit
  clock.at=since+HALT-30-k;clock.creep=1
  for(let n=0;n<3;n++){clock.at+=10;g.pulse()}
  clock.creep=0
  same([g.state.level,g.state.fault,g.state.real],['halt',null,null],'到时限 '+k)
  hold.release();await until(()=>!g.state.pending,'存上了 '+k);g.pulse();await g.save();ok(!g.state.still,'还有事做')
 }
 g.kill()
}
// 页面藏起来、关掉世界：不收操作、停住，做过的都存好；回来先核对写权，再照原来的速度接着走。
async function hidden(){
 const disk=new Disk(),air=new Air(),g=await create(disk,{air}),c=g.store.window.client
 for(const s of factory(trace))await act(g,s)
 await act(g,feed(90));await g.save()
 g.drive({speed:4})
 await pass(g,500)
 const was=+g.state.tick
 await g.sleep()
 const tick=g.state.tick
 ok(+tick>=was&&+tick<=was+4,'藏起来以后多走了')
 same([g.saved.tick,g.state.unsaved,g.state.asleep,g.state.speed],[tick,false,true,4],'藏起来就存好')
 await fails((async()=>g.command('undo'))(),'asleep','藏着的时候编辑')
 await pass(g,5000)
 same([g.state.tick,g.timing()],[tick,false],'藏着的时候不走')
 await g.wake()
 same([g.state.asleep,g.state.speed],[false,4],'回来')
 await pass(g,1000)
 const went=+g.state.tick-+tick
 ok(went>=76&&went<=80,'回来以后一秒走了 '+went+' Tick，藏着的时间不该补')
 // 核对慢的时候又藏起来：先来的那次核对不能把它叫醒。
 await g.sleep()
 const slow=g.wake()
 await g.sleep();await slow
 same(g.state.asleep,true,'又藏起来了')
 await g.wake()
 // 藏着的时候存不进去：停着，照样告警、重试。
 await g.save()
 const hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
 g.step(1)
 const saving=g.sleep()
 await pass(g,LATE+TICK)
 same([g.state.level,g.state.unsaved],['late',true],'藏着也没存上')
 hold.release()
 await saving
 same(g.state.unsaved,false,'后来存上了')
 // 藏着的时候被接管：回来马上停下，一 Tick 也不再走。
 const at=g.state.tick,deaf=new Air(),b=game(disk,{air:deaf})
 await b.open('w',{packs,...SCENE,force:true})
 await g.wake()
 same([g.state.fault,g.state.tick,g.state.unsaved],['lost',at,false],'藏着的时候被接管')
 g.kill();b.kill()
 console.log('藏起来：停住、存好、不收操作，回来核对写权再照原速接着走，藏着的时间不补')
}
// 离开世界：正在存最后一次的时候不收操作也不推进；没存成就照旧接着走。
async function closing(){
 const disk=new Disk(),g=await create(disk),c=g.store.window.client
 for(const s of factory(trace))await act(g,s)
 await act(g,feed(90));await g.save()
 g.drive({speed:4})
 const hold=c.fault({on:isTx(ALL,'commit'),how:'hold'})
 await act(g,{do:'edit',set:[{at:[7,-80000,0],id:'mini:item_pipe',links:0}]})
 const going=g.close()
 await hold.hit
 const digest=g.digest(),{tick}=g.state
 await fails((async()=>g.command('undo'))(),'closing','关的时候编辑')
 await pass(g,1000)
 same([g.state.tick,g.digest()],[tick,digest],'关的时候不走')
 hold.release()
 await going
 let again=await reopen(disk)
 same(again.digest(),digest,'关之前做的都在')
 // 盘满，关不成：接着走，腾出地方再关。
 again.drive({speed:1})
 disk.quota=disk.usage
 again.step(1)
 await fails(again.close(),'quota','盘满时关')
 const from=+again.state.tick
 same([again.state.writing,again.state.closing],[true,false],'没关成')
 await pass(again,500)
 ok(+again.state.tick>from,'没关成就接着走')
 disk.quota=Infinity
 await again.close()
 const last=again.digest()
 again=await reopen(disk)
 same(again.digest(),last,'腾出地方以后')
 // 被接管，又有没存上的：不关，留着导出；玩家说不要了才放手。
 await act(again,{do:'edit',set:[{at:[8,-80000,0],id:'mini:item_pipe',links:0}]})
 const b=game(disk)
 await b.open('w',{packs,...SCENE,force:true})
 await fails(again.check(),'lost','被接管')
 await fails(again.close(),'lost','有没存上的不关')
 same([again.state.closing,again.state.unsaved,(await again.store.list()).length],[false,true,1],'存储还连着')
 await again.close({abandon:true})
 again.kill();b.kill()
 await trapped();await unheard()
 console.log('离开：先停住再存，存的途中做不了事；没存成照旧接着走')
}
// 关之前的最后一步出了错：照样不关，玩家说不要了才放手。同时关两次是一回事，关好以后再关也没有害处。
async function trapped(){
 const disk=new Disk(),g=await create(disk)
 for(const s of factory(trace))await act(g,s)
 await act(g,feed(90));await g.save()
 g.drive({speed:1});await act(g,{do:'edit',set:[{at:[7,-80000,0],id:'mini:item_pipe',links:0}]})
 g.after(()=>{throw Error('trap')});g.clock.t+=TICK
 await fails(g.close(),'crash','最后一步出错')
 same([g.state.fault,g.state.unsaved,g.state.writing,g.state.closing,(await g.store.list()).length],['crash',true,true,false,1],'存储还连着')
 await g.close({abandon:true});g.kill()
 const again=await reopen(disk)
 again.drive({speed:1});again.step(1)
 const two=[again.close(),again.close()]
 await Promise.all(two);await again.close()
 same([again.state.writing,again.state.closing,again.state.unsaved],[false,true,false],'关两次')
 // 第一次没关成，等着的那次说过放弃，就接着放弃。
 const last=await reopen(disk)
 disk.quota=disk.usage;last.step(1)
 const [a,b]=await Promise.allSettled([last.close(),last.close({abandon:true})])
 same([a.reason?.code,b.status,last.state.writing],['quota','fulfilled',false],'先关不成，再放弃')
 again.kill();last.kill()
 // 不要了：到了该存的时候也不再存。正等着保存的说得出没有存，不会一直等。
 disk.quota=Infinity
 const x=await reopen(disk),seq=state(disk).seq
 x.step(1);x.clock.t+=EVERY
 const left=x.close({abandon:true})
 await fails(x.save(),'closing','不要了以后再存');await left
 same([state(disk).seq,x.state.unsaved,x.state.writing],[seq,true,false],'没有又存一次')
 const y=await reopen(disk),hold=y.store.window.client.fault({on:isTx(ALL,'commit'),how:'hold'})
 y.step(1);const one=y.save();await hold.hit
 y.step(1);const other=y.save(),off=fails(other,'closed','没轮到的'),done=y.close({abandon:true})
 hold.release();await one;await done;await off
 same([num(state(disk).seq),y.state.unsaved],[num(seq)+1,true],'在路上的照样算数')
 // 连着两次不要，第一次放不开写权：是同一次，只放一次。没放开就还能接着玩。
 const z=await reopen(disk),release=z.store.release;let times=0
 z.store.release=o=>{times++;return release.call(z.store,o)}
 z.store.window.client.fault({on:isTx('heads,staging','commit'),how:'abort'})
 const ends=await Promise.allSettled([z.close({abandon:true}),z.close({abandon:true})])
 same([ends.map(e=>e.status),times,z.state.writing,z.state.closing],[['rejected','rejected'],1,true,false],'两次不要')
 z.step(1);await z.save();await z.close()
}
// 还在存的时候被接管，玩家又说不要了：等问清楚存进去没有再放手，没发布的不能说成存好了。
async function unheard(){
 const disk=new Disk(),air=new Air()
 let gate=null
 const a=await create(disk,{air,tap(d,send){if(gate===false&&d.value?.batch)gate=()=>send(d);else send(d)}})
 await act(a,trace.steps[0]);const was=a.saved
 gate=false;const saving=a.save().catch(e=>e);await until(()=>gate,'分到作业')
 const b=game(disk,{air});await b.open('w',{packs,...SCENE,force:true})
 await until(()=>a.state.fault==='lost','旧窗口知道了')
 let gone=false
 const going=a.close({abandon:true}).then(()=>{gone=true})
 for(let n=0;n<50;n++)await next()
 same(gone,false,'还没有结果就放手了')
 gate();await going;await saving
 same([a.state.published,a.state.unsaved,a.saved],[false,true,was],'没发布的一批')
 a.kill();b.kill()
}
// 桌面版的存储 Worker 先取脚本再起：取不到、起来没声音都会超时，途中不要了就马上停，起了一半的也结束掉。
async function shelled(){
 // node 里等超时的定时器不拦着进程退出，另开一个。
 const real={self:globalThis.self,fetch:globalThis.fetch,Worker:globalThis.Worker},made=[],alive=setInterval(()=>{},1000)
 let answer,voice=true
 class Fake{constructor(){made.push(this);this.sent=[];if(voice)setTimeout(()=>this.onmessage?.({data:0}))}postMessage(d){this.sent.push(d)}terminate(){this.dead=true}}
 Object.assign(globalThis,{self:{location:{origin:'http://game.localhost'}},Worker:Fake,fetch:(url,{signal})=>answer??new Promise((_,no)=>{signal.onabort=()=>no(signal.reason)})})
 try{
  const spawn=host({name:'x',wait:30})
  await fails(spawn(),'worker','脚本一直不来')
  same(made.length,0,'没有起')
  const waiting=spawn();spawn.stop();await fails(waiting,'closed','取的途中停了')
  answer={then:(...a)=>Promise.resolve({ok:true,text:async()=>''}).then(...a)}
  voice=false
  await fails(spawn(),'worker','起来了没有声音')
  const mute=spawn();await until(()=>made.length===2,'起了');spawn.stop();await fails(mute,'closed','起的途中停了')
  same(made.map(w=>w.dead),[true,true],'都结束了')
  voice=true
  const port=await spawn()
  same([made[2].sent.length,made[2].dead],[1,undefined],'正常起来');port.close()
  answer={then:(...a)=>Promise.resolve({ok:false,status:404}).then(...a)}
  await fails(spawn(),'worker','没有脚本')
 }finally{clearInterval(alive);Object.assign(globalThis,real)}
 console.log('桌面版起存储 Worker：取不到、没声音都超时，途中停了不留下起了一半的')
}
async function refused(){
 // 被别的窗口接管：在途的一批有没有存进去说得清，旧窗口再也走不动。
 for(const when of ['idle','sealed','acked']){
  const disk=new Disk(),air=new Air()
  let gate=null
  const a=await create(disk,{air,tap(d,send){
   // 停在封口之后、请求发布之前；或者已经发布，确认没有送到。
   if(gate===false&&(when==='sealed'?d.value?.top:d.value?.request&&d.value.epoch))gate=()=>send(d)
   else send(d)
  }})
  await act(a,trace.steps[0])
  let saving=null
  if(when!=='idle'){gate=false;saving=a.save().catch(e=>e);await until(()=>gate,when)}
  const b=game(disk,{air}),look=await b.open('w',{packs,...SCENE})
  same([look.writing,b.digest()],[false,a.marks[when==='acked'?1:0]],'对方开着，只读')
  await fails((async()=>b.step(1))(),'readonly','只读')
  await b.store.release()
  same((await b.open('w',{packs,...SCENE,force:true,expect:look.epoch})).writing,true,'接管')
  await until(()=>a.state.fault==='lost','旧窗口知道了')
  if(when==='sealed')gate()
  // 确认丢了，连存储 Worker 也换了一个，照样查得到。
  if(when==='acked'){a.store.window.kill();a.store.fail()}
  if(saving){same((await saving).code,'lost','在途的保存');await until(()=>a.state.published!==undefined,'在途的结果')}
  same(a.state.published,{idle:true,sealed:false,acked:true}[when],'在途的一批')
  same(b.digest(),a.marks[when==='acked'?1:0],'新窗口的世界')
  await fails((async()=>a.step(1))(),'lost','旧窗口再走')
  await fails(a.save(),'lost','旧窗口再存')
  ok(a.digest(),'内存还能看')
  b.step(5)
  await act(b,far)
  same([num((await b.save()).seq),state(disk).epoch],[when==='acked'?2:1,'2'],'新窗口')
  a.kill();b.kill()
 }
 {
  // 存着的数据坏了，报出是哪一条，不给出世界。
  const disk=new Disk(),g=await create(disk)
  await walk(g,trace.steps.slice(0,5))
  g.kill()
  disk.damage(DB,'journal',['w',toSeq(2)])
  const e=await fails(reopen(disk),'damaged','缺一条日志')
  same(e.place.store,'journal','位置')
 }
 {
  // 记录都完好，内容包却换了：由规则一侧拒绝。
  const disk=new Disk(),g=await create(disk),pack=structuredClone(packs[0])
  await g.close()
  pack.recipes[0].duration_ticks++
  const e=await fails(reopen(disk,{use:[pack]}),'record','换了内容包')
  same(e.key,'world','位置')
 }
 console.log('接管、只读和损坏：旧窗口停下，在途的结果说得清，坏数据不进世界')
}

async function browser(){
 const {build}=await import('esbuild'),{chromium}=await import('playwright'),{createServer}=await import('node:http')
 const bundle=async file=>(await build({entryPoints:[file],bundle:true,write:false,format:'esm',target:'es2022'})).outputFiles[0].text
 // 两个 Worker 都按正式的地址起：模拟 Worker 从自己的地址找到存储 Worker。
 const files={'/':['text/html; charset=utf-8','<!doctype html><title>开放世界测试</title><script type=module src=page.js></script>'],'/core.wasm':['application/wasm',wasm]}
 for(const [as,file] of [['/page.js','scripts/open-page.js'],['/open-worker.js','src/runtime/open-worker.js'],['/worker.js','src/runtime/store/worker.js']])files[as]=['text/javascript; charset=utf-8',await bundle(file)]
 const serve=createServer.bind(null,(req,res)=>{const f=files[req.url];if(!f)return res.writeHead(404).end();res.setHeader('content-type',f[0]).end(f[1])})
 // 两个 Worker 里都插一段，数写事务和开着的定时器，告诉页面。
 const spy=`{const c=new BroadcastChannel('spy'),{transaction}=IDBDatabase.prototype,{setInterval:set,clearInterval:clear}=self,on=new Set
IDBDatabase.prototype.transaction=function(s,m,o){if(m==='readwrite')c.postMessage({write:''+s});return transaction.call(this,s,m,o)}
self.setInterval=(...a)=>{const t=set(...a);on.add(t);c.postMessage({timers:on.size});return t}
self.clearInterval=t=>{clear(t);if(on.delete(t))c.postMessage({timers:on.size})}}\n`
 for(const f of ['/open-worker.js','/worker.js'])files[f][1]=spy+files[f][1]
 const servers=[],listen=host=>new Promise((go,no)=>{const s=serve();servers.push(s);s.once('error',no).listen(5198,host,go)})
 // 同一个局域网里别的设备看到的地址，不是安全上下文。
 const lan=Object.values(networkInterfaces()).flat().find(a=>a.family==='IPv4'&&!a.internal)?.address
 await listen('127.0.0.1')
 let chrome
 try{
  chrome=await chromium.launch({channel:'chrome'})
  const p=await chrome.newPage(),errors=[],q=await chrome.newPage()
  for(const x of [p,q])x.on('pageerror',e=>errors.push(e.message))
  await p.goto('http://localhost:5198/')
  await p.waitForFunction(()=>globalThis.openTest)
  // 要放半分钟，另开一页和别的同时做。
  await q.goto('http://localhost:5198/')
  await q.waitForFunction(()=>globalThis.openIdle)
  const idle=q.evaluate(a=>openIdle(a),{packs,trace})
  idle.catch(()=>{})
  const r=await p.evaluate(a=>openTest(a),{packs,trace})
  same(errors,[],'页面错误')
  same(r.digest,NATIVE,'真实 IndexedDB 上的摘要')
  console.log(`Chrome ${chrome.version()}，真实的两个 Worker 和 IndexedDB：${r.batches} 批，中途重开 ${r.restarts} 次，摘要和原生一致；自动提交 ${r.auto} 批，静止 ${r.still} 批`)
  for(const [name,host] of [['本机','localhost'],['局域网地址',lan]]){
   if(!host){console.log('没有局域网地址，没测局域网');continue}
   if(host===lan)await listen(lan)
   await p.goto(`http://${host}:5198/`)
   await p.waitForFunction(()=>globalThis.openBackup)
   const {caps,bytes,raw}=await p.evaluate(a=>openBackup(a),{packs,trace})
   same([errors,caps.secure],[[],host!==lan],'页面')
   const has=(b,what)=>(b?'有':'没有')+what
   console.log(`Chrome，${name}：导出、导入、取消、重开都通过，${(raw/1024).toFixed(0)} KB 写成 ${(bytes/1024).toFixed(0)} KB；${has(caps.packs,' CompressionStream')}，${has(caps.storage,' navigator.storage')}，${has(caps.locks,' navigator.locks')}，${has(caps.picker,'选文件写入的窗口')}`)
  }
  const {writes,seconds,ticks}=await idle
  same(errors,[],'页面错误')
  console.log(`Chrome，闲置的工厂放着 ${seconds} 秒：写事务 0 个，定时器停着（走到静止写了 ${writes} 个）；添料以后从原来的 Tick 接着走了 ${ticks} Tick`)
 }finally{await chrome?.close();for(const s of servers){s.closeAllConnections();s.close()}}
}
const alone={upgrade,same_trace,breaks,swept,running,journey,kept,cadence,laden,resting,hidden,closing,shelled,refused}
if(only&&only!=='node'&&only!=='browser'){ok(Object.hasOwn(alone,only),'没有这一组：'+only);await alone[only]()}
else if(only!=='browser')for(const f of [upgrade,same_trace,breaks,running,kept,cadence,laden,resting,hidden,closing,shelled,refused])await f()
for(const p of others){const {f,error,text}=await p;console.log(text);ok(!error,f+' 没有通过')}
if(!only||only==='browser')await browser()
