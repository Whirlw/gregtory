// 普通模式的固定路线，和 open_story.rs 共用。构建和 OPEN_BUILT、OPEN_WASM 同 open-window.js。后面写名字只跑那几项。
import {Core,Game,TICK} from '../src/runtime/open.js'
import {Disk} from '../src/runtime/store/memory.js'
import {canonical,encode} from '../src/runtime/store/codec.js'
import {BLOCKS,JSONS,TILES,FLOOR,unpack,json as message} from '../src/render/wire.js'
import {act} from './open-kit.js'
import {collect,fails,ok,random,same} from './store-kit.js'
import {ALL,PAGES,isTx,num,opened,state,stop,writes} from './store-window.js'
import {bare,code,core,game,json,next} from './open-window.js'
const packs=['base','demo'].map(id=>json('public/mods/'+id+'.json'))
const {setup,steps}=json('crates/sim-core/tests/data/open/story.json'),{scenario,slots}=setup,options={packs,scenario,slots}
const marks=steps.filter(s=>s.note),cut=steps.indexOf(marks[3]),end=steps.indexOf(marks[4])
const plain=(use=packs)=>{
 const c=core()
 c.call('new',{packs:use,setup:{...setup,id:'w'}})
 return bare(c)
}
async function play(g,list,save=false){
 for(const s of list)if(s.note){
  same(g.digest(),s.digest,s.note+'的原生摘要')
  if(save)await g.save()
 }else await act(g,s)
}
const back=async disk=>{
 const g=game(disk)
 try{ok((await g.open('w',options)).writing,'重开取得写权');return g}
 catch(e){g.kill();throw e}
}
async function story(){
 const disk=new Disk(),g=game(disk)
 try{
  await g.create('w',packs,setup)
  await play(g,steps,true)
  same(g.query('player').stock['base:bronze_plate'],1,'做成青铜板')
 }finally{g.kill()}
 const h=await back(disk)
 try{same(h.digest(),marks.at(-1).digest,'青铜板重开')}finally{h.kill()}
 console.log(`自然地形空手到青铜板：真实 WASM 和原生 ${marks.length} 段摘要一致，保存后重开一致`)
}
async function order(){
 const shuffled=structuredClone(packs),r=random(71)
 for(const p of shuffled)for(const kind of ['machines','recipes','resources']){
  const list=p[kind]
  for(let i=list.length-1;i>0;i--){
   const j=r(i+1),v=list[i]
   list[i]=list[j];list[j]=v
  }
 }
 for(const use of [packs,[...packs].reverse(),shuffled,[...shuffled].reverse()])await play(plain(use),steps)
 console.log('base 和 demo：正序、倒序和包内打乱后共 4 条路线，逐段摘要一致')
}
// 不比较写者代次和记录修订。背包、工具、队列、机器槽位和地形都按原记录核对。
const ledger=text=>text.trimEnd().split('\n').map(l=>{const [k,,v]=JSON.parse(l);return [k,v]})
function books(c){
 c.call('dump')
 const parts=[]
 for(let p;(p=c.dump(8192)).length;)parts.push(p.slice())
 return ledger(Buffer.concat(parts).toString())
}
async function stored(disk){
 const s=opened(disk)
 try{return ledger((await collect(f=>s.records('w',{},f))).text)}finally{stop(s)}
}
// 手工订单做完就会静止。每次静止时两边都空手砍同一棵树，数实际走过的 Tick。
function onward(g){
 const to=g.tick()+600,wake=[]
 while(g.tick()<to){
  const before=g.tick()
  g.step(to-before)
  if(g.tick()===before){
   wake.push(before)
   g.command('gather',{at:[-10,-9,0]})
   g.step(to-before)
   ok(g.tick()>before,'砍树后应当继续走')
  }
 }
 same(g.tick(),to,'走满 600 Tick')
 return [wake,g.digest()]
}
async function breaks(){
 const base=new Disk(),start=game(base)
 try{
  await start.create('w',packs,setup)
  const at=steps.indexOf(marks[1])+1
  await play(start,steps.slice(0,at),true)
  await start.store.compact()
  await play(start,steps.slice(at,cut+1),true)
 }finally{start.kill()}
 const A=state(base).seq
 const tests=[
  ['写页',writes('blobs'),0],
  ['发布',isTx(ALL,'commit'),0],
  ['确认',isTx(ALL,'ack'),1],
  ['压实写页',isTx(PAGES,'ack'),1,'compact'],
  ['压实换根',isTx(PAGES,'commit'),1,'compact',3],
  ['回收日志',writes('journal'),1,'collect'],
  ['回收页',isTx(PAGES,'ack'),1,'collect']
 ]
 for(const [what,on,delta,work,n=1] of tests){
  const disk=base.copy(),g=await back(disk)
  try{
   await play(g,steps.slice(cut+1,end+1))
   if(work)await g.save()
   if(work==='collect')await g.store.compact()
   const f=g.store.window.client.fault({on,n,how:'kill'})
   await (work?g.store[work]():g.save()).then(()=>{throw Error(what+' 没有中断')},()=>{})
   ok(f.point,what+' 没有命中')
   if(what==='压实换根')ok(state(disk).stages.some(s=>s.includes('sealed')),'换根之前已经封口')
   if(work==='collect')ok(state(disk).stages.some(s=>s.includes('sweep')),'回收正在删除旧记录')
  }finally{g.kill()}
  same(state(disk).seq,A+delta,what+' 盘上的序号')
  const index=delta?end:cut,t=plain()
  await play(t,steps.slice(0,index+1))
  const want=books(t.core),p=new Map(want).get('player')
  ok(p.tools['base:flint_pickaxe'][0]===31&&p.picking?.left>0&&p.queue.length===2&&p.quests.includes('base:q04_ore')&&want.some(([k,v])=>k.startsWith('terrain/')&&v.features.length),what+' 缺少断点现场')
  same(await stored(disk),want,what+' 恢复的账本')
  const rest=disk.copy(),h=await back(rest)
  try{
   same([num(h.saved.seq),h.digest()],[A+delta,t.digest()],what+' 重开边界')
   same(onward(h),onward(t),what+' 唤醒时刻和 600 Tick 后的摘要')
   await h.save()
   same(await stored(rest),books(t.core),what+' 走满后存回的账本')
  }finally{h.kill()}
  // 从原断点另走完主线，避免额外的砍树影响材料和时钟。
  const finish=await back(disk)
  try{await play(finish,steps.slice(index+1),true)}finally{finish.kill()}
 }
 console.log('采矿和手工合成中断：写页、发布、确认、压实和回收共 7 处，账本、再走 600 Tick 和走到青铜板均一致')
}

const instance=()=>new WebAssembly.Instance(code,{}).exports
function connected(c){
 const disk=new Disk()
 let store,clock=0
 const g=new Game({core:c,connect:o=>store=opened(disk,undefined,o),now:()=>clock,rest:next})
 return {g,store,disk,beat(){clock+=TICK;g.pulse()}}
}
async function limit(){
 // 只替换冻结旧像的字节计数。冻结、编码、写盘和确认都走原来的流程。
 let bytes=0
 class Sized extends Core{
  call(op,args){
   const v=super.call(op,args)
   if(op==='ack')bytes=0
   this.now.bytes=bytes
   return v
  }
 }
 const {g,store,beat}=connected(new Sized(instance()))
 try{
  await g.create('w',packs,setup)
  g.command('gather',{at:[-10,-9,0]})
  const f=store.window.client.fault({on:isTx(ALL,'ack'),how:'hold'}),saving=g.save()
  await f.hit
  try{
   bytes=64<<20
   g.step(1)
   same(g.state.level,'ok','恰好 64 MiB')
   bytes++
   g.step(1)
   same([g.state.level,g.age],['halt',0],'超过 64 MiB 立即停下')
   const was=g.digest()
   await fails((async()=>g.command('gather',{at:[-10,-9,0]}))(),'unsaved','拒绝命令')
   await fails((async()=>g.step(1))(),'unsaved','拒绝单步')
   g.speed=1;beat()
   same(g.digest(),was,'定时器也停下')
  }finally{f.release();await saving}
  await g.save()
  same([g.state.level,g.state.unsaved],['ok',false],'存完解除暂停')
  const at=Number(g.state.tick)
  beat()
  same(Number(g.state.tick),at+1,'存完恢复推进')
  g.step(60);g.command('gather',{at:[-10,-9,0]})
  await g.save()
 }finally{stop(store)}
 console.log('冻结旧像：64 MiB 可走，多 1 字节立即停下并拒绝命令，存完恢复')
}

// 视口和 Game 共用同一份 WASM 内存。
function view(x){
 same(x.open_view_start(1),0,'接上视口')
 return (commands,now=0)=>{
  const b=encode(JSON.stringify(commands)),at=x.open_view_reserve(b.length)
  new Uint8Array(x.memory.buffer,at,b.length).set(b)
  same(x.open_view_call(),0,'视口请求')
  const parts=[]
  for(let n;(n=x.open_view_next(now))!==0;)if(n>0){
   const bytes=new Uint8Array(x.memory.buffer,x.open_view_output(),n)
   parts.push(...unpack(bytes.slice().buffer).parts)
  }
  return parts
 }
}
const word=(b,at)=>new DataView(b.buffer,b.byteOffset).getInt32(at,true)
async function walk(){
 const x=instance(),c=new Core(x),{g,store,disk,beat}=connected(c)
 let writes=0,early,blocks=0
 const make=disk.client.bind(disk)
 // 连接在第一次操作时建立。连没有 put 的读写事务也要数。
 disk.client=()=>{
  const client=make(),open=client.open
  client.open=async(...args)=>{
   const db=await open(...args),tx=db.tx.bind(db)
   db.tx=(names,mode,...args)=>{if(mode==='readwrite')writes++;return tx(names,mode,...args)}
   return db
  }
  return client
 }
 try{
  await g.create('w',packs,setup)
  ok(writes>0,'能观测到新建世界的事务')
  writes=0
  const ask=view(x),was=g.digest()
  g.speed=1
  for(let n=0;n<10000;n+=20){
   const row=Array.from({length:20},(_,i)=>[n+i-5000,Math.floor(n/100)%7,n+i+1])
   const parts=ask([{op:'watch',gen:1,lod:'near',rect:[n-5000,0,n-4980,6],z:[0,63]},{op:'fetch',gen:1,list:row}],n*2.5)
   const got=parts.filter(p=>p.kind===BLOCKS).map(({bytes})=>[word(bytes,0),word(bytes,4)].join()).sort()
   same(got,row.map(r=>r.slice(0,2).join()).sort(),'走过的区块')
   blocks+=got.length
   ask([{op:'drop',list:row.map(r=>r.slice(0,2))}],n*2.5)
   beat();await next()
   if(blocks===2000)early=x.memory.buffer.byteLength
   if(blocks>2000)same(x.memory.buffer.byteLength,early,'走过 '+blocks+' 块的内存')
  }
  await g.save()
  same([blocks,writes,g.state.unsaved,g.digest()],[10000,0,false,was],'只看地形不写盘')
  for(const rows of [books(c),await stored(disk)])same(rows.filter(([k])=>k.startsWith('terrain/')),[],'没有地形记录')
  console.log(`走过 ${blocks} 块：读写事务 0，地形记录 0，走过两千块后 WASM 内存保持 ${early/65536} 页`)
 }finally{stop(store)}
}
async function floors(){
 const c=plain().core,rows=books(c),x=instance(),loaded=new Core(x)
 // 起点 (0,0) 原本不是水。所有档位都采到这个点。
 rows.splice(1,0,['terrain/0/0',{features:[],floors:[{floor:'base:floor_water',lx:0,ly:0,z:0}]}])
 loaded.feed(encode(rows.map(([k,v])=>canonical([k,['1','0'],v])+'\n').join('')))
 loaded.call('load',options)
 const ask=view(x),list=Array.from({length:64},(_,i)=>[i%8,i>>3,i+1])
 const parts=ask([{op:'fetch',gen:1,list},{op:'tiles',gen:1,list:[0,1,2].map(l=>[l,0,0,l+1])}])
 const hello=parts.filter(p=>p.kind===JSONS).map(p=>message(p.bytes)).find(m=>m.type==='hello')
 const water=hello.floors.indexOf('base:floor_water'),blocks=new Map(),tiles=new Map()
 for(const {kind,bytes:b} of parts){
  if(kind===BLOCKS)blocks.set(word(b,0)+8*word(b,4),b.subarray(word(b,12)))
  if(kind===TILES)tiles.set(word(b,12),b.subarray(16))
 }
 same([blocks.size,tiles.size],[64,3],'取齐区块和三档摘要')
 const floor=(x,y)=>blocks.get((x>>5)+8*(y>>5))[3+x%32+FLOOR*(3+y%32)]
 same(floor(0,0),water,'区块显示覆盖的地板')
 for(const [l,b] of tiles){
  same(b[0],water,'第 '+l+' 档显示覆盖的地板')
  for(let i=0;i<4096;i++)same(b[4*i],floor((i%64)<<l,(i>>6)<<l),'第 '+l+' 档地板采样 '+i)
 }
 console.log('地板覆盖：区块和三档远景都显示水面，12288 个地板采样与逐块汇总一致')
}
const tests={story,breaks,order,limit,walk,floors},only=process.argv.slice(2)
for(const name of only.length?only:Object.keys(tests)){
 ok(Object.hasOwn(tests,name),'没有这项测试：'+name)
 await tests[name]()
}

