// 开放世界在模拟 Worker 里的主体：驱动 WASM 里的世界，决定什么时候冻结一批、交给存储、收到确认后解除。
// 外壳是 open-worker.js。时钟、存储和让出执行的办法都从外面给，node 里能直接测。见 docs/architecture/open-world-store.md。
import {CommitError,blank,relabel,seqOf,toSeq} from './store/codec.js'
import {MARKS} from './store/keep.js'
import {Turns} from './store/turns.js'
import {VERSIONS,dump,save} from './backup.js'
const encoder=new TextEncoder(),decoder=new TextDecoder()
// 一 Tick 50 毫秒。多久尝试提交一次，玩家操作之后等多久一起提交，未保存多久要提示、多久要停下。
export const TICK=50,EVERY=1000,MERGE=250,LATE=5000,HALT=10000
// 一次最多连着推进这么久，比定时器的间隔短，剩下的时间留给命令和存档。
const BUSY=40
// 冻结的旧像最多占多少内存。
const FROZEN=64<<20
// 一片最多这么大、连续编这么久，然后让出一次。一次向 WASM 要 STEP，大记录首尾的行格式会多出几十字节。
const PIECE=256<<10,STEP=8<<10,SLACK=1<<10,SLICE=2
// 等一会儿可能就好的失败，自动重试，间隔从 RETRY 起加倍到 SLOW。其余的要重新载入或者换存档位置。
const PASSING=['abort','quota','closed','blocked','unknown','worker','broken'],RETRY=1000,SLOW=8000

// 规则拒绝了一条命令，世界没有变。code 是原因，missing 是要先载入的地形块，key 和 why 指出载入时不对的记录。
export class Refused extends Error{
 constructor({error,...detail}){super([error,detail.key,detail.why].filter(Boolean).join('：'));Object.assign(this,detail,{code:error})}
}
// WASM 的缓冲方式：写进 reserve 给的地址，调用，从 output 读。指针到下一次调用就失效。
export class Core{
 #x
 now=null
 constructor(exports){this.#x=exports}
 #put(bytes){
  const at=this.#x.reserve(bytes.length)
  new Uint8Array(this.#x.memory.buffer,at,bytes.length).set(bytes)
 }
 #out(n){return new Uint8Array(this.#x.memory.buffer,this.#x.output(),n)}
 call(op,args){
  this.#put(encoder.encode(JSON.stringify({...args,op})))
  const {now,value,...error}=JSON.parse(decoder.decode(this.#out(this.#x.open_call())))
  this.now=now??null
  if(error.error)throw new Refused(error)
  return value
 }
 // 视口走另一套缓冲，冻结、编码、等确认的途中随时能用，见 docs/architecture/open-world-view.md。
 // 接上视口，session 每次加一。换了世界要重新接。
 watch(session){return this.#x.open_view_start(session)===0}
 ask(commands){
  const bytes=encoder.encode(JSON.stringify(commands)),at=this.#x.open_view_reserve(bytes.length)
  new Uint8Array(this.#x.memory.buffer,at,bytes.length).set(bytes)
  return this.#x.open_view_call()===0
 }
 // 做一份活：一包（已经复制出来），true 是还没有结果、接着调，null 是没有要做的。
 look(now){
  const n=this.#x.open_view_next(now)
  return n>0?new Uint8Array(this.#x.memory.buffer,this.#x.open_view_output(),n).slice().buffer:n?true:null
 }
 feed(bytes){this.#put(bytes);this.#x.open_feed()}
 drop(){this.#x.open_drop()}
 // 冻结的一批，或者 dump 命令之后的整个世界。返回的是 WASM 内存的视图，马上复制走。
 encode(budget){return this.#lines(this.#x.open_encode(budget))}
 dump(budget){return this.#lines(this.#x.open_dump(budget))}
 #lines(n){
  if(n<0)throw new Refused({error:decoder.decode(this.#out(-n))})
  return this.#out(n)
 }
}
// 让出一次，排在后面的消息和定时器先走。嵌套的 setTimeout 至少等 4 毫秒，所以用消息。
const breathe=()=>new Promise(go=>{
 const {port1,port2}=new MessageChannel()
 port1.onmessage=()=>{port1.close();go()}
 port2.postMessage(0)
})
// 诊断（diagnose.js）只保证字节完好，这里由规则一侧试载，找出能玩的最远边界。paths 是诊断给的 paths 或 choices，
// core() 每次给一个新的 WASM 世界，不碰正在玩的。返回 {status,reach,faults}，reach 是 {root,base,seq,tick}：
//  ok 最远的那条路直接能载入。partial 退到了更早的提交，faults 是 [{seq,key,why}]，指出不合规矩的记录。
//  incompatible 记录没坏，是规则、内容包、场景或生成器的版本不符，why 说是哪样。none 没有能用的边界，只能看书签。
export async function survey({core,store,world,paths,packs,scenario,slots,land}){
 const faults=[],ticks=new Map(),reports=new Map()
 // 能载入就返回 null。
 const wrong=async(root,seq)=>{
  const c=core()
  ticks.set(seq,(await store.records(world,{root,seq},b=>c.feed(b))).tick)
  try{reports.set(seq,c.call('upgrade',{packs,scenario,slots,land}));return null}
  catch(e){
   if(e.code!=='record')throw e
   // 只是地形还没载入，记录本身没有问题。
   return e.missing?.length?null:{seq,key:e.key,why:e.why,items:e.items}
  }
 }
 let best=null
 for(const p of paths){
  if(best&&best.seq>=p.seq)continue
  const last=await wrong(p.root,p.seq)
  if(!last){best={root:p.root,base:p.base,seq:p.seq};continue}
  if(last.key==='world'&&VERSIONS.includes(last.why))return {status:'incompatible',reach:null,faults:[last]}
  // 根能用，末尾不能用，中间一定有一批把它弄坏了：折半找到它，停在它前面。
  let lo=BigInt('0x'+p.base),hi=BigInt('0x'+p.seq),bad=last
  if(hi===lo||await wrong(p.root,p.base)){faults.push(bad);continue}
  while(hi-lo>1n){
   const mid=lo+hi>>1n,e=await wrong(p.root,toSeq(mid))
   if(e){hi=mid;bad=e}else lo=mid
  }
  faults.push(bad)
  if(!best||best.seq<toSeq(lo))best={root:p.root,base:p.base,seq:toSeq(lo)}
 }
 return {status:!best?'none':paths.some(p=>p.seq>best.seq)?'partial':'ok',reach:best&&{...best,tick:ticks.get(best.seq)},faults,upgrade:best&&reports.get(best.seq)}
}
const COMMANDS=['place','undo','port','hatch','stop','take','put','craft','cancel','gather','deliver','give','vanish'],QUERIES=['player','inspect']

export class Game{
 #core
 #store
 #now
 #report
 #rest
 #told=''
 #world=null
 #epoch=null
 #request=0n
 #turns=new Turns()
 // 正在从内存里导出，世界先停住。
 #held=false
 // 停下以后正在查最后一批的下落。
 #ending=null
 #disk
 #wall
 // 在途的一批 {at,since,change,sealed,busy,retry}：冻结边界、其中最早的变化是什么时候的、何时重试。
 #flight=null
 // 还没冻结的变化里最早的一个的时间，和下一次冻结的时间。
 #since=null
 #due=Infinity
 #froze=-Infinity
 #delay=RETRY
 #waits=[]
 #last=0
 #debt=0
 // 实际走出来的倍速：从 from 起按 speed 倍走了 ticks 个 Tick，满一秒算一次 real。
 #gone={from:0,speed:0,ticks:0}
 #real=null
 #paused=false
 #speed=0
 // 暂停以后接着走用的倍率。
 #pace=1
 // 页面藏起来了：不收操作也不推进。turn 每藏一次、醒一次加一，慢的那次核对回来时看得出自己已经过时。
 #asleep=false
 #turn=0
 // 正在存最后一次、放开写权：不收操作也不推进，不然这时候做的事会跟着页面一起没掉。
 #closing=false
 // 正在关或者已经关好的那一次 {abandon,going}，和玩家明说不要没保存的部分了：不再冻结、不再重试。
 #exit=null
 #dropping=false
 // 在途的一批这一次有没有结果，等它就是等到有，不会失败。
 #driving=null
 #run
 #running=false
 // writing 为假就是只读。saved 是最近确认的 {seq,tick}，error 是最近一次没存成的原因，fault 是这个世界不能再走了的原因。
 writing=false
 saved=null
 error=null
 fault=null
 // 名签，见 codec.js。在内存里留一份，库完全不能用的时候导出也带得上。
 label=blank()
 // connect(选项) 返回存储的客户端 Store。report(state) 在对外的状态变了时调。disk 是 navigator.storage，局域网网页里没有。
 // run(on) 开关定时器：on 为真时每 TICK 毫秒调一次 pulse，为假时没有事要做，不用再调。
 constructor({core,connect,now=()=>performance.now(),report=()=>{},run=()=>{},rest=breathe,disk=globalThis.navigator?.storage,wall=Date.now}){
  this.#core=core
  this.#store=connect({onlost:()=>this.#lost(),ondamaged:e=>this.#stop('damaged',e.message,{place:e.place})})
  this.#now=now
  this.#report=report
  this.#run=run
  this.#rest=rest
  this.#disk=disk
  this.#wall=wall
 }
 // 存储的代次被接管、WASM 出错或者历史对不上之后，这份内存只能看和导出，要继续就重新打开。
 #stop(code,message,detail){
  if(this.fault)return
  this.fault=new CommitError(code,message,detail)
  this.#recount()
  for(const w of this.#waits.splice(0))w.no(this.fault)
  // 最后冻结的一批到底存进去没有，玩家要知道。正等着重试的现在就去查，正在存的等它自己有结果。
  if(!this.#flight)this.fault.published=true
  else if(!this.#flight.busy)this.#ending=this.#find()
  this.#tell()
 }
 async #find(){
  const {published,seq,tick}=await this.#store.outcome()
  this.#flight=null
  if(published)this.saved={seq,tick}
  this.fault.published=published
  this.#tell()
 }
 #lost(){
  if(this.fault)return
  try{this.#core.call('reset',{epoch:String(BigInt(this.#epoch)+1n)})}catch{}
  this.#stop('lost','写权已经不在这个窗口')
 }
 // WASM 一旦中途停下，里面的世界可能只改了一半，再也不能用。
 #ask(op,args){
  try{return this.#core.call(op,args)}
  catch(e){if(!(e instanceof Refused))this.#stop('crash',e.message);throw e}
 }
 // 最早的未保存变化已经多久了。按真实时间算：暂停时 Tick 不走，编辑照样没保存。
 get age(){
  const since=this.#flight?.since??this.#since
  return since===null?0:this.#now()-since
 }
 // 世界静止：没有命令就再也不会发生什么，step 也不走 Tick。
 get still(){return this.#core.now?.pending===null}
 get state(){
  const age=this.age,{tick=null,dirty=0,bytes=0,undo=false}=this.#core.now??{}
  return {
   tick,undo,still:this.still,writing:this.writing,speed:this.#speed,real:this.#real,pace:this.#pace,asleep:this.#asleep,closing:this.#closing,saved:this.saved,pending:!!this.#flight||dirty>0&&!this.fault,
   unsaved:dirty>0||!!this.#flight||!!this.fault&&this.fault.published!==true,
   level:!this.writing||this.fault?'off':age>=HALT||bytes>FROZEN?'halt':age>LATE?'late':'ok',
   error:this.error?.code??this.error?.reason??null,fault:this.fault?.code??null,published:this.fault?.published
  }
 }
 // Tick 每次都变，不算状态变了。
 #tell(){
  this.#beat()
  const {tick,...rest}=this.state,text=JSON.stringify(rest)
  if(text===this.#told)return
  this.#told=text
  // 存得慢了就让压实和回收先停一停，把写盘的机会都留给提交。
  const slow=rest.level==='late'||rest.level==='halt'
  if(slow!==this.#paused)this.#store.pause(this.#paused=slow)
  this.#report(this.state)
 }
 // 世界在走，或者有没存好的（要提交、重试、告警）才需要定时器。重新开始时从现在算起，停着的那段时间不补。
 #beat(){
  const on=this.writing&&!this.fault&&(!!this.#flight||this.#core.now.dirty>0||this.#going&&!this.still)
  if(on===this.#running)return
  this.#running=on
  if(on){this.#last=this.#froze=this.#now();this.#debt=0}
  this.#recount()
  this.#run(on)
 }
 get #going(){return this.#speed>0&&!this.#asleep&&!this.#closing}
 // 从现在起重新数实际的倍速，以前的不作数。
 #recount(){Object.assign(this.#gone,{from:this.#now(),speed:0,ticks:0});this.#real=null}
 get speed(){return this.#speed}
 // 0 是暂停。之前的时间按原来的速度算。
 set speed(speed){
  this.pulse()
  if(speed!==this.#speed)this.#recount()
  this.#speed=speed
  if(speed)this.#pace=speed
  this.#tell()
 }
 // 玩家按的暂停和倍速：只看的、已经停下的世界不收。只写 pace 是换倍率，暂停着也能换，下次接着走时用它。
 drive({speed,pace=speed||this.#pace}){
  if(this.fault)throw this.fault
  if(!this.writing)throw new CommitError('readonly','没有写权')
  this.speed=speed??(this.#speed&&pace)
  this.#pace=pace
  this.#tell()
 }
 // 页面藏起来：先不收操作，把做过的都存好，停在这里。倍率不变，藏着的时间不补。
 async sleep(){
  this.#turn++
  if(!this.#asleep){
   // 藏起来之前的这一小段照算。
   this.pulse()
   this.#asleep=true
   this.#recount()
   this.#tell()
  }
  if(this.writing&&!this.fault)await this.save()
  return this.state
 }
 // 页面回来了：先核对写权，还在才接着走。一时核对不了也接着走，每次提交本来就会在事务里再查一遍，丢了写权存不进去。
 async wake(){
  const turn=++this.#turn
  if(this.#asleep)await this.check().catch(()=>{})
  if(turn!==this.#turn||!this.#asleep)return this.state
  this.#asleep=false
  this.#last=this.#now()
  this.#recount()
  this.#tell()
  return this.state
 }
 // 新建世界。packs 是内容包，setup 是 {scenario,mode,height,slots,stock,generator}，land 是模板地形 {name,scenario,corner}，
 // 有它就不用写 generator。name 是世界的名字。兑现时 S0 已经存好，之前没有世界可玩。失败了这个 Game 就不能再用，换一个重来。
 async create(world,packs,setup,land,name){
  this.label=relabel(this.label,{name})
  this.#ask('new',{packs,setup:{...setup,id:world},land})
  this.#world=world
  this.#epoch='1'
  const at=this.#ask('initial',{epoch:'1',request:'1'})
  this.#request=1n
  try{this.#confirm(await this.#store.create(world,{...this.#batch(this.#take(at)),label:this.label}))}
  catch(e){
   const {published}=await this.#store.outcome()
   this.#flight=null
   this.#stop(e.code??'crash',e.message,{place:e.place})
   this.fault.published=published
   await this.#store.release({abandon:true}).catch(()=>{})
   throw e
  }
  this.writing=true
  this.#begin()
  return this.state
 }
 // 打开已有的世界。packs、scenario、slots 和 land 由场景决定，不在存档里。force 和 expect 见 Store.open。
 // 返回状态，再加上 epoch、模式 mode 和名签 label：这两样跟着存档走，界面不用自己记。
 async open(world,{packs,scenario,slots,land,write=true,force,expect}){
  this.#world=world
  // 先只读验档。旧包和未知版本连原来的代次、写权也不能动。
  let head=await this.#store.open(world)
  let meta
  for(let n=1;!meta;n++)try{meta=await this.#store.load(bytes=>this.#core.feed(bytes))}
  catch(e){this.#core.drop();if(e.code!=='moved'||n===3)throw e}
  this.#ask('load',{packs,scenario,slots,land})
  if(write){
   head=await this.#store.open(world,{write,force,expect})
   if(head.seq!==meta.seq||head.digest!==meta.digest){
    meta=await this.#store.load(bytes=>this.#core.feed(bytes))
    this.#ask('load',{packs,scenario,slots,land})
   }
  }
  if(head.writing){
   if(meta.seq!==head.seq||meta.digest!==head.digest)throw new CommitError('history','载入的不是头所指的提交')
   this.#epoch=head.epoch
   this.#ask('resume',{epoch:head.epoch,seq:head.seq,digest:head.digest})
  }
  this.saved={seq:meta.seq,tick:meta.tick}
  const {mode,label}=await this.#store.about(world)
  this.label=label
  this.writing=head.writing
  this.#begin()
  return {...this.state,epoch:head.epoch,mode,label}
 }
 #begin(){
  this.#last=this.#froze=this.#now()
  this.#tell()
 }
 #ready(){
  if(this.fault)throw this.fault
  if(!this.writing)throw new CommitError('readonly','没有写权')
  if(this.#closing)throw new CommitError('closing','正在存好、准备离开')
  if(this.#asleep)throw new CommitError('asleep','页面藏起来了，先停在这里')
  if(this.#held)throw new CommitError('busy','正在导出，先停一下')
  if(this.state.level==='halt')throw new CommitError('unsaved','太久没有保存成功，先停在这里')
 }
 // 一条玩家命令，整条生效或被拒绝。
 command(op,args){
  if(!COMMANDS.includes(op))throw new CommitError('input','不认识的命令 '+op)
  this.#ready()
  const value=this.#ask(op,args)
  this.#changed(this.#now()+MERGE)
  return value
 }
 // 只看不改，只读和停下以后也能问。规则一侧中途停下过就不能信了。
 query(op,args){
  if(!QUERIES.includes(op))throw new CommitError('input','不认识的查询 '+op)
  if(this.fault?.code==='crash')throw this.fault
  return this.#ask(op,args)
 }
 step(ticks){
  this.#ready()
  this.#walk(ticks)
 }
 #walk(ticks){
  const was=this.still
  this.#ask('step',{ticks})
  // 走到静止就马上存：之后没有下一批了，不用再等。
  this.#changed(this.still&&!was?this.#now():this.#froze+EVERY)
 }
 digest(){return this.#ask('digest')}
 // due 是最迟什么时候冻结。
 #changed(due){
  if(this.#core.now.dirty){
   this.#since??=this.#now()
   this.#due=Math.min(this.#due,due)
  }
  this.#tell()
 }
 // 定时调用，间隔不超过一 Tick 就行：按速度推进世界，到点就提交或重试，更新告警。不需要的时候调了也没有害处。
 pulse(){
  const now=this.#now(),able=this.writing&&!this.fault&&this.#going&&!this.#held&&!this.still&&this.state.level!=='halt'
  this.#debt=able?this.#debt+Math.min(1000,now-this.#last)*this.#speed:0
  this.#last=now
  const gone=this.#gone
  if(!able||gone.speed!==this.#speed){this.#recount();gone.speed=able?this.#speed:0}
  try{
   // 走不完的就不欠了：世界比标的倍速慢，但不会越欠越多，命令和暂停随时有回应。
   // 途中未保存的太久或太多了也停下，这不算出错。能不能走上面问过了，这里不再问：问的那一刻可能刚好到时限。
   for(;this.#debt>=TICK&&!this.still&&this.state.level!=='halt';gone.ticks++){
    this.#walk(1)
    this.#debt=this.#now()-now<BUSY||this.#debt<2*TICK?this.#debt-TICK:0
   }
   // 中途停下的，剩下的也不欠：定时器可能就此关掉，留着会在下次接着走时一口气补上。
   if(this.still||this.state.level==='halt'){this.#debt=0;this.#recount()}
   this.#save()
  }catch(e){if(!this.fault)throw e}
  if(gone.speed&&now-gone.from>=1000){
   const real=gone.ticks*TICK/(now-gone.from)
   this.#real=real>gone.speed*.95?gone.speed:+real.toFixed(1)
   Object.assign(gone,{from:now,ticks:0})
  }
  this.#tell()
 }
 // 手动保存：兑现时，调用之前做完的一切都已经存好。失败就抛原因，这一批仍在自动重试。
 save(){
  return new Promise((ok,no)=>{
   if(this.fault)throw this.fault
   if(!this.writing)throw new CommitError('readonly','没有写权')
   if(this.#dropping)throw new CommitError('closing','没保存的不要了，正在离开')
   const {dirty,change}=this.#core.now,f=this.#flight
   if(!dirty&&!f)return ok(this.saved)
   this.#waits.push({change:dirty?BigInt(change):f.change,ok,no})
   if(f&&!f.busy)f.retry=-Infinity
   this.#save()
  })
 }
 // 给现在这一刻留档：先存好，再把存好的那个提交固定住。同名的换掉。返回 {name,seq,tick,time}。
 // 「现在」是调用的这一刻；同名的几条按调用的先后生效，哪怕前一条还在等着存。
 mark(name){
  const saved=this.save()
  saved.catch(()=>{})
  return this.#turns.run(name,async()=>this.#store.bookmark(name,(await saved).seq))
 }
 unmark(name){return this.#turns.run(name,async()=>this.#store.unbookmark(name))}
 // 恢复点（新的在前）、没结束的导出、最近一次导出，limit 是最多几个恢复点。见 Store.about。
 async about(){return {...await this.#store.about(this.#world),limit:MARKS}}
 // 改名字、记下或忘掉一个地点，见 Store.label。只读的、停下了的也能改。返回改完的名签。
 async relabel(change){return this.label=await this.#store.label(this.#world,change)}
 // 从恢复点开一个新世界，不写名字就是现在这一刻。现在的世界不动，接着开着。名签跟着走，label 里是其中要换掉的。返回新世界的 {world,seq,tick}。
 async branch(name,to,label){
  const from=name!==undefined?{name}:this.writing&&!this.fault?{seq:(await this.save()).seq}:{}
  return this.#turns.run(name,()=>this.#store.branch(this.#world,from,to,label))
 }
 // 导出一个恢复点，不写名字就是现在这一刻：先存好，再从库里读，读的时候可以接着玩。存不进去、或者停下时有没存进去的，
 // 就从内存里的世界导出，这时世界停一会儿。open 见 backup.js，signal 用来取消。
 // 返回 {file,seq,…}：memory 说明是从内存导出的，complete 为假说明有没存进去的变化没能带上，lost 是世界坏了丢掉的提交。
 async export({name,...options}={}){
  const {signal}=options,from=name!==undefined?{name}:{}
  if(name!==undefined)await this.#turns.run(name,()=>{})
  else if(this.writing&&!this.fault)await this.save().catch(()=>{})
  const able=name===undefined&&this.#core.now,unsaved=()=>name===undefined&&this.state.unsaved
  if(!unsaved()||!able||this.fault?.code==='crash')try{
   const complete=!unsaved()
   return {...await save(this.#store,this.#world,{...options,label:this.label,from}),memory:false,complete}
  }catch(e){
   if(!able||this.fault?.code==='crash'||signal?.aborted||e.code==='file')throw e
  }
  if(this.#held)throw new CommitError('busy','正在导出')
  this.#held=true
  try{return {...await dump(this.#core,{...options,label:this.label,rest:this.#rest}),memory:true,complete:true,lost:null}}
  finally{this.#held=false;this.#last=this.#now()}
 }
 // 解除一个没结束的导出：以前的窗口没写完就关了，它固定着的历史一直占着地方。
 unexport(job){return this.#store.unpin(job)}
 // 该不该提醒玩家导出，界面自己定，这里给依据：commits 是上次完整导出之后又存了多少次（没导出过就是全部），
 // since 是过了多少毫秒，没导出过是 null；safe 是浏览器答应不清理，null 是问不到；used 和 quota 是这个网站的占用和浏览器报的上限。
 async backup(){
  const {seq,exported}=await this.#store.about(this.#world),ask=async f=>{try{return await f()}catch{return undefined}}
  const safe=await ask(()=>this.#disk.persisted()),room=await ask(()=>this.#disk.estimate())
  return {commits:Number(seqOf(seq)-(exported?seqOf(exported.seq):-1n)),since:exported?Math.max(0,this.#wall()-Number(exported.time)):null,
   unsaved:this.state.unsaved,safe:safe??null,used:room?.usage??null,quota:room?.quota??null}
 }
 #save(){
  if(this.fault||!this.writing||this.#dropping)return
  const f=this.#flight,now=this.#now()
  if(f){
   if(!f.busy&&now>=f.retry)this.#driving=this.#drive(()=>this.#store.retry())
   return
  }
  if(!this.#core.now.dirty||now<this.#due&&!this.#waits.length)return
  const at=this.#ask('freeze',{epoch:this.#epoch,request:String(++this.#request)})
  this.#driving=this.#drive(()=>this.#store.commit(this.#batch(this.#take(at))))
 }
 #take(at){
  this.#flight={at,since:this.#since??this.#now(),change:BigInt(at.change),sealed:false,busy:false,retry:0}
  this.#since=null
  this.#due=Infinity
  this.#froze=this.#now()
  return this.#flight
 }
 #batch(f){
  const {request,tick,count}=f.at
  return {request,tick,count,chunks:()=>this.#pieces(),sealed:id=>{this.#ask('seal',{id});f.sealed=true},
   // 换了作业号：记着的身份作废，换成没封过口的样子。查明之前记的「结局未知」也一起解除。
   rebind:()=>{this.#ask('fail');this.#ask('rebind');f.sealed=false}}
 }
 async #drive(run){
  try{
   // 先记成忙再开始，run 里头一步就可能同步失败。
   const going=run()
   this.#flight.busy=true
   this.#tell()
   this.#confirm(await going)
  }catch(e){return this.#failed(e)}
  this.#delay=RETRY
  this.error=null
  // 等着的保存还没全满足，就接着冻结下一批。
  try{this.#save()}catch(e){this.#stop('crash',e.message)}
  this.#tell()
 }
 #confirm(ack){
  const {change}=this.#flight
  // 已经落盘了，规则一侧接下来怎么样都改变不了。
  this.#flight=null
  this.saved={seq:ack.seq,tick:ack.tick}
  // 已经停下了，回执只用来回答存进去没有。
  if(this.fault){this.fault.published=true;return}
  const what=this.#ask('ack',{id:ack})
  if(what!=='applied')throw new CommitError('history','确认和冻结的批次对不上：'+what)
  this.#waits=this.#waits.filter(w=>w.change>change||void w.ok(this.saved))
 }
 #failed(e){
  const f=this.#flight,code=e.code??e.reason
  if(f)f.busy=false
  if(this.fault)return void(f&&(this.#ending=this.#find()))
  if(code==='lost')return this.#lost()
  if(!PASSING.includes(code))return this.#stop(code??'crash',e.message,{place:e.place})
  // 请求发布过的，结局没查明之前不能再编码。重试时客户端先查明，没有发布才会再来要分片。
  if(f.sealed)try{this.#ask('unknown')}catch{return}
  f.retry=this.#now()+this.#delay
  this.#delay=Math.min(SLOW,this.#delay*2)
  this.error=e
  for(const w of this.#waits.splice(0))w.no(e)
  this.#tell()
 }
 // 冻结批次的条目流，每次从头编。片与片之间世界照常走，旧值由 WASM 留着。
 async *#pieces(){
  this.#ask('fail')
  for(;;){
   const piece=new Uint8Array(PIECE),start=performance.now()
   let size=0,part
   do{
    part=this.#core.encode(STEP)
    piece.set(part,size)
    size+=part.length
   }while(part.length&&size+STEP+SLACK<=PIECE&&performance.now()-start<SLICE)
   if(size)yield piece.slice(0,size)
   if(!part.length)return
   await this.#rest()
  }
 }
 // 页面重新可见时核对写权，接管了会立刻停下。
 async check(){
  if(this.fault||!this.writing)return
  try{await this.#store.check()}
  catch(e){if(!this.fault&&!PASSING.includes(e.code))this.#stop(e.code,e.message,{place:e.place});throw e}
 }
 // 先不收操作、停住世界，存好再放开写权。abandon 是玩家明说不要没保存的部分。没关成就照旧接着走。
 // 正在关的时候再来，等的是同一次；那次没关成而这次说了放弃，就接着放弃。关好以后再来什么也不做。
 close({abandon=false}={}){
  const was=this.#exit
  if(was&&(was.abandon||!abandon))return was.going
  const exit=this.#exit={abandon,going:was?was.going.catch(()=>this.#close(true)):this.#close(abandon)}
  exit.going.catch(()=>{if(this.#exit===exit)this.#exit=null})
  return exit.going
 }
 async #close(abandon){
  // 不要了的就别再走这一下，它可能正好又去存。
  if(!abandon)this.pulse()
  // 已经停下、还有没存上的：先不关，留着这份内存和存储的连接，由玩家决定导出还是不要了。
  if(!abandon&&this.fault&&this.state.unsaved)throw this.fault
  let last=null
  this.#closing=true
  this.#dropping=abandon
  this.#recount()
  this.#tell()
  try{
   if(!abandon&&!this.fault&&this.writing)await this.save()
   // 还在存的等它有结果，停下以后的等查清楚最后一批：存储一放手就再也问不到了。
   while(this.#flight?.busy)await this.#driving
   await this.#ending
   // 等着重试的一批也可能其实存进去了，只是没听到回话。没放成手还要接着存，所以先记着，放了手再算。
   if(this.#flight)last=await this.#store.outcome()
   await this.#store.release({abandon:abandon||!!this.fault})
  }catch(e){
   this.#closing=this.#dropping=false
   this.#last=this.#now()
   this.#tell()
   throw e
  }
  if(last?.published){this.#flight=null;this.saved={seq:last.seq,tick:last.tick}}
  for(const w of this.#waits.splice(0))w.no(new CommitError('closed','没有存，已经关闭'))
  this.writing=false
  this.#store.close()
  this.#tell()
 }
}
