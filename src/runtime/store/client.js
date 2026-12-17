// 存储 Worker 的客户端，在模拟 Worker 或主线程里用。一批的字节只向模拟一侧要，这里不留副本：存储 Worker 崩溃、
// 超时或写失败之后，让它从头再编码一遍，重发同一批；存储一侧按 (代次,请求号) 认出它，已经写好的页只核对不重写。
import {CommitError,same} from './codec.js'
import {Turns} from './turns.js'
const TRIES=3
const create=Worker=>new Worker(new URL('./worker.js',import.meta.url),{type:'module'})
// 桌面版的 WebView2 不经自定义协议给「Worker 里再开的 Worker」送脚本，fetch 却取得到，所以取来文本从 Blob 起。只有构建
// 以后的脚本自成一个文件，开发服务的不行。末尾加的一句说明脚本已经载入完，这时才放掉 Blob 的地址。
const SHELL='http://game.localhost'
// stop 中止就不要了，wait 毫秒还没起来也算起不来。
async function fetched(stop,wait){
 const {url}=create(class{constructor(url){this.url=url}}),quit=AbortSignal.any([stop,AbortSignal.timeout(wait)])
 let blob,worker
 try{
  const text=await fetch(url,{signal:quit}).then(r=>r.ok?r.text():Promise.reject(Error(r.status+' '+url)))
  quit.throwIfAborted()
  blob=URL.createObjectURL(new Blob([text,'\npostMessage(0)'],{type:'text/javascript'}));worker=new Worker(blob)
  await new Promise((ok,no)=>{worker.onmessage=ok;worker.onerror=e=>no(Error(e.message));quit.onabort=()=>no(quit.reason)})
  return worker
 }catch(cause){
  worker?.terminate()
  throw stop.aborted?new CommitError('closed','已经关闭'):new CommitError('worker','存储 Worker 的脚本载入不了',{cause})
 }finally{
  if(blob)URL.revokeObjectURL(blob)
  if(worker)worker.onmessage=worker.onerror=null
 }
}
// 起一个存储 Worker，返回它的端口，桌面版返回端口的 Promise。再调一次就结束旧的、换新的。端口可以转交给模拟 Worker。
export function host({name,wait=15000,make=stop=>self.location.origin===SHELL?fetched(stop,wait):create(Worker)}={}){
 let worker,starting
 const join=next=>{
  worker=next
  const {port1,port2}=new MessageChannel()
  worker.postMessage({port:port2,name},[port2])
  return port1
 }
 const stop=()=>{starting?.abort();worker?.terminate();worker=null}
 const spawn=()=>{
  stop()
  const mine=starting=new AbortController(),next=make(mine.signal)
  if(!(next instanceof Promise))return join(next)
  // 取脚本的途中又换了一个或者停了，这个就不要了。
  return next.then(w=>{if(!mine.signal.aborted)return join(w);w.terminate();throw new CommitError('closed','已经关闭')})
 }
 spawn.stop=stop
 return spawn
}
export class Store{
 #spawn
 #port=null
 #starting=null
 #closed=false
 #calls=new Map()
 #next=0
 #flight=null
 #timeout
 #window
 #lostEvent
 #damagedEvent
 #pins=0n
 #turns=new Turns()
 #owed=new Map()
 // 自己正在放开写权，听到「写权不在了」不算被接管。
 #leaving=false
 // 最近确认的提交 {world,epoch,seq,tick,batch,digest}，只读打开时 epoch 是对方的。
 head=null
 writing=false
 lost=false
 // spawn() 返回新的端口或它的 Promise，每次调用都要先结束旧的 Worker。timeout 是多久没有任何回音算它死了。
 // window 是同时发出去、还没回话的分片数。onlost 在写权被别的窗口接管时调一次，ondamaged(错误) 在后台维护发现库坏了时调一次。
 constructor(spawn,{timeout=15000,window=4,onlost=()=>{},ondamaged=()=>{}}={}){
  this.#spawn=spawn
  this.#timeout=timeout
  this.#window=window
  this.#lostEvent=onlost
  this.#damagedEvent=ondamaged
 }
 get pending(){return !!this.#flight}
 // 存储 Worker 死了：外面发现（worker.onerror）可以直接调，超时也走这里。在途的调用都以 worker 失败。
 fail(what='存储 Worker 没有回应'){
  this.#port?.close()
  this.#port=null
  for(const c of [...this.#calls.values()])c.no(new CommitError('worker',what))
 }
 #gone(){
  if(this.lost||this.#leaving)return
  this.lost=true
  this.#lostEvent()
 }
 #ask(op,args,{transfer,chunk}={}){
  return new Promise((ok,no)=>{
   const id=++this.#next,port=this.#port
   if(!port)return no(new CommitError('worker','存储 Worker 没有启动'))
   let timer
   const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>this.fail(),this.#timeout)}
   const end=f=>v=>{clearTimeout(timer);this.#calls.delete(id);f(v)}
   // 一片一片处理，处理完回一声再要下一片。处理得慢不算对方没回应。
   let work=Promise.resolve(),open=0
   const take=bytes=>{
    open++
    clearTimeout(timer)
    work=work.then(()=>this.#calls.has(id)&&chunk(bytes)).catch(end(no)).then(()=>{
     if(!--open&&this.#calls.has(id))arm()
     port.postMessage({op:'more',args:{id,stop:!this.#calls.has(id)}})
    })
   }
   this.#calls.set(id,{ok:v=>work.then(()=>end(ok)(v)),no:end(no),take,arm:()=>{if(!open)arm()}})
   arm()
   port.postMessage({id,op,args},transfer??[])
  })
 }
 // 几个调用同时发现要启动，只起一个。
 #ready(){return this.#port?this.#starting:this.#starting??=this.#start().finally(()=>{this.#starting=null})}
 async #start(){
  if(this.#closed)throw new CommitError('closed','已经关闭')
  const port=await this.#spawn()
  if(this.#closed){port.close();throw new CommitError('closed','已经关闭')}
  this.#port=port
  port.onmessage=({data})=>{
   if(port!==this.#port)return
   const error=({code,message,...detail})=>new CommitError(code,message,detail)
   if(data.event==='lost'){if(this.writing&&data.epoch===this.head?.epoch)this.#gone();return}
   // 排在前面的命令有了动静，后面的也不算超时。
   for(const c of this.#calls.values())c.arm()
   if(data.event==='damaged'&&this.writing&&data.epoch===this.head?.epoch&&data.world===this.head.world)this.#damagedEvent(error(data.error))
   const c=this.#calls.get(data.id)
   // 已经不要的记录流还在来：叫停，不然对方一直等着回话。
   if(!c){if(data.chunk)port.postMessage({op:'more',args:{id:data.id,stop:true}});return}
   if(data.chunk)c.take(new Uint8Array(data.chunk))
   else if(data.error){
    if(data.error.code==='lost')this.#gone()
    c.no(error(data.error))
   }else c.ok(data.value)
  }
  if(!this.head||this.lost&&!this.#flight?.identity)return
  // 换了新的 Worker，接着用原来的代次。期间被接管了就顺便查在途的一批发布了没有，结果附在 lost 错误上。
  try{
   if(this.writing)await this.#ask('resume',{world:this.head.world,epoch:this.head.epoch}).catch(e=>{
    if(e.code!=='lost'||!this.#flight?.identity)throw e
    return this.#ask('settle',this.#flight.identity)
   })
   else await this.#ask('open',{world:this.head.world})
  }catch(e){
   // 没接上原来的代次就不算启动了。留着这个端口，后面的命令都会落在一个没有写权的 Worker 上；下次要再起一个、再接一次。
   if(port===this.#port){port.close();this.#port=null}
   throw e
  }
 }
 async #call(op,args,options){await this.#ready();return this.#ask(op,args,options)}
 // 打开已有的世界。write 申请写权：空闲或原持有者没有回应就取得，有回应就只读（writing 为 false）。
 // force 是玩家确认要接管，expect 填他看到的代次。
 async open(world,{write=false,force,expect}={}){
  this.#forget()
  const {writing,...head}=await this.#call('open',{world,write,force,expect})
  this.head=head
  this.writing=writing
  return {...head,writing}
 }
 #forget(){
  if(this.writing&&!this.lost)throw new CommitError('state','先 release 现在的世界')
  this.#flight=this.head=null
  this.writing=this.lost=false
 }
 // 依次把条目流的分片交给 chunk。正常返回之后数据才能用，抛错就把收到的全丢掉。
 load(chunk){return this.#call('load',{},{chunk})}
 // 做第二遍也没关系的命令：存储 Worker 中途没了就换一个再来，结果未知也再来。
 async #sure(op,args){
  for(let n=1;;n++)try{return await this.#call(op,args)}catch(e){if(n===TRIES||!['worker','unknown'].includes(e.code))throw e}
 }
 // 给提交 seq 起名留档，不写就是最近的提交。同名的原子地换掉。返回 {name,seq,tick,time}，兑现就是已经固定住。
 // 同名的几条按调用的先后生效。「最近的提交」在调用时就定下来，重试不会留到后来的提交上。
 bookmark(name,seq=this.head?.seq){return this.#turns.run(name,()=>this.#sure('bookmark',{name,seq}))}
 unbookmark(name){return this.#turns.run(name,()=>this.#sure('unbookmark',{name}))}
 // 开始导出：固定住 {name} 书签、{seq} 提交或者最近的提交，返回 {job,seq}。用 records(world,{job},…) 读，写完或者取消都要 unpin，
 // done 为真表示文件完整交出去了，记进头里。固定点存在库里，进程没了也还在，list() 里看得到，之后取得写权的窗口可以接着读或者解除。
 pin(from={}){
  const run=()=>this.#sure('pin',args),args={...from,request:String(++this.#pins)}
  return from.name===undefined?run():this.#turns.run(from.name,run)
 }
 // 没解除成的记着，下次存成功以后再解除。
 async unpin(job,{done}={}){
  this.#owed.delete(job)
  try{await this.#sure('unpin',{job,done})}catch(e){if(this.writing&&!this.lost)this.#owed.set(job,{done});throw e}
 }
 // 读出一个边界的全部记录，依次交给 chunk，可以是异步的。from 是 {job}、{name}、{seq}、{root,seq}（诊断给出的边界）或 {}。
 // 正常返回 {world,seq,tick,batch,digest,count} 之后数据才能用。不用先打开这个世界。moved 是途中换了快照，从头再来。
 records(world,from,chunk){return this.#call('records',{world,from},{chunk})}
 // 把一个边界搬成新世界，原来的不动。from 同 records，to 不写就自己取 ID。名签跟着走，label 里写了名字就换掉。返回新世界 S0 的 {world,seq,tick,batch,digest}。
 branch(world,from={},to,label){return this.#call('branch',{world,from,to,label})}
 // 一个世界的名签 {name,places:[{name,at:[x,y,z]}]}。change 是 {name}、{add:地点} 或 {drop:地点}，返回改完的；不写就只是读。不要写权。
 label(world,change){return this.#sure('label',{world,change})}
 // 一个世界的模式、名签、恢复点、没结束的导出和最近一次导出，{world,mode,label,seq,tick,time,bookmarks:[{name,seq,tick,time}],exports:[{job,seq}],exported:{seq,time} 或 null}。
 about(world=this.head?.world){return this.#sure('about',{world})}
 // 查一个世界哪里坏了、能恢复到哪里，见 diagnose.js。
 diagnose(world){return this.#sure('diagnose',{world})}
 // 世界目录，见 worlds.js。remove 删掉一个世界，别的窗口开着或者世界坏了要 force。
 list(packs){return this.#sure('list',{packs})}
 // 一个世界占多少字节，要把它的数据翻一遍。
 measure(world){return this.#sure('measure',{world})}
 remove(world,{force}={}){return this.#sure('remove',{world,force})}
 tidy(){return this.#sure('tidy',{})}
 // 提交积压时让维护先停一停。没有回音也不要紧。
 pause(on){if(this.#port&&this.writing&&!this.lost)this.#ask('pause',{on}).catch(()=>{})}
 // 马上压实、回收，等后台的维护做完。平时不用调。
 compact(){return this.#call('compact',{})}
 collect(){return this.#call('collect',{})}
 idle(){return this.#call('idle',{})}
 async check(){
  const head=await this.#call('check',{})
  if(!this.#flight&&this.writing&&head.digest!==this.head.digest)throw new CommitError('history','磁盘上的头和这里记的不同')
  return head
 }
 // 新建世界。batch 同 commit，条目流是全部记录，再带一个 label 是名签。返回 S0 的确认。
 create(world,batch){
  this.#forget()
  return this.#launch({...batch,world,prev:null,prevHash:null})
 }
 // 从记录流建一个世界，用来导入：记录可以是从别的世界读出来的，world 记录的 ID 会换成这一个。batch 是 {tick,count,chunks,label}。
 // 规则一侧的试载要先做完再来。兑现后写权已经放开，用 open 打开。失败就不会留下这个世界，ID 不能再用。
 async plant(world,{tick,count,chunks,label,upgrade=false,origin}){
  try{
   const {epoch,...made}=await this.create(world,{request:'1',tick,count,chunks,label,adopt:true,origin})
   // 已经建成了，写权没放开只是下次打开要接管一次，不算失败。
   await this.release().catch(()=>this.#leave(true))
   return made
  }catch(e){
   if(this.writing&&!this.lost){
    await this.release({abandon:true}).catch(()=>this.#leave(true))
    // 升级副本有固定的 ID。回执丢了也不能删掉已经发布、可能在别处继续玩的副本。
    if(upgrade)await this.tidy().catch(()=>{})
    else await this.remove(world,{force:true}).catch(()=>{})
   }else this.#leave()
   throw e
  }
 }
 // 提交一批 {request,tick,count,chunks,sealed}，兑现就是已经发布，值是确认 {world,epoch,request,batch,seq,tick,digest}。
 // request 在本代次里递增。chunks() 从头给出条目流的分片，可以是异步迭代器，边编码边发；重试时会再调，每次的字节必须相同。
 // 分片交出来就不归模拟一侧了，不能是 WASM 内存的视图。sealed(身份) 在封口之后、请求发布之前调。
 // rebind() 在这一批换了作业号、还没有重新发送时调：以前交出去的身份作废了，它证实没有发布，也不会再发布。
 // 抛错时这一批还在（pending），模拟一侧要继续留着能重新编码的旧像，原因消除后调 retry，不要另起一批。
 commit(batch){
  if(!this.writing||this.lost)throw new CommitError(this.lost?'lost':'readonly','没有写权')
  if(this.#flight)throw new CommitError('busy','上一批还没有结果')
  return this.#launch({...batch,world:this.head.world,prev:this.head.seq,prevHash:this.head.digest})
 }
 #launch(batch){
  this.#flight={...batch,identity:null,bound:null,redo:false,busy:false}
  return this.retry()
 }
 async retry(){
  const f=this.#flight
  if(!f)throw new CommitError('state','没有在途的批次')
  if(f.busy)throw new CommitError('busy','正在重试')
  if(this.lost)throw new CommitError('lost','写权已经不在这个窗口')
  f.busy=true
  try{
   for(let n=1;;n++)try{
    const ack=await this.#drive(f)
    this.#confirm(f,ack)
    return ack
   }catch(e){
    if(n===TRIES)throw e
    // 库里这个作业的页坏了，它又没有发布：放弃它，换一个作业整批重写。
    if(e.code==='reused'){await this.#call('abandon');f.identity=null}
    // 封口之后少了页，从头再发一遍补上。
    else if(e.code==='broken')f.redo=true
    // 空间不足，但是刚回收出来一些。
    else if(e.code==='quota'&&e.freed)continue
    else if(e.code!=='worker')throw e
   }
  }finally{f.busy=false}
 }
 async #drive(f){
  if(!this.writing){
   // 只有新建世界时走到这里：创建成功之前没有写权。
   this.head=await this.#call('create',{world:f.world,request:f.request,tick:f.tick,count:f.count,adopt:f.adopt,label:f.label})
   this.writing=true
  }
  // 请求发布过的批次先查明结果，没有发布才重发。
  if(f.identity){
   const s=await this.#call('settle',f.identity)
   if(s.published||s.ready&&!f.redo)return this.#call('publish',f.identity)
  }
  const at=await this.#call('begin',{request:f.request,prev:f.prev,prevHash:f.prevHash,tick:f.tick,count:f.count,adopt:f.adopt,origin:f.origin})
  // 头还在这一批的前面，又分到了新的作业，说明旧作业放弃了。不管是谁放弃的、那次的回执丢没丢，都在这里对上。
  if(f.bound!==null&&f.bound!==at.batch){await f.rebind?.();f.bound=null}
  f.redo=false
  await this.#send(f)
  f.identity=await this.#ask('seal')
  const {batch,seq,tick,digest}=f.identity
  f.bound=batch
  await f.sealed?.({world:f.world,epoch:this.head.epoch,request:f.request,batch,seq,tick,digest})
  return this.#ask('publish',f.identity)
 }
 async #send(f){
  const open=new Set()
  let failed
  for await(const bytes of f.chunks()){
   const {buffer}=bytes.byteLength===bytes.buffer.byteLength?bytes:bytes.slice()
   const p=this.#ask('page',{bytes:buffer},{transfer:[buffer]}).catch(e=>{failed??=e}).finally(()=>open.delete(p))
   open.add(p)
   if(open.size>=this.#window)await Promise.race(open)
   if(failed)break
  }
  await Promise.all(open)
  if(failed)throw failed
 }
 // 每一项都对得上才算这一批的确认。
 #confirm(f,ack){
  const {batch,seq,digest}=f.identity
  if(!same(ack,{world:f.world,epoch:this.head.epoch,request:f.request,batch,seq,tick:f.tick,digest}))throw new CommitError('history','确认和在途的批次对不上')
  const {request,...head}=ack
  this.head=head
  this.#flight=null
  for(const [job,how] of [...this.#owed])this.unpin(job,how).catch(()=>{})
 }
 // 停下来以后查在途的一批存进去没有，返回 {published,seq,tick}：true、false，怎么也查不到是 null。
 // 只在不再重试的时候调，这时的 false 才是最终的。没有在途的，就是最近确认的那一批。
 async outcome(){
  const f=this.#flight
  if(!f)return {published:true,seq:this.head?.seq,tick:this.head?.tick}
  // 没有请求发布过，或者那个作业放弃了。
  if(!f.identity)return {published:false}
  const {seq,tick}=f.identity
  for(let n=1;;n++)try{return {published:(await this.#call('settle',f.identity)).published,seq,tick}}
  catch(e){if(e.published!==undefined||n===TRIES)return {published:e.published??null,seq,tick}}
 }
 // 正常退出。有一批没有结果时要先处理完，或者明说放弃。存储 Worker 没了也要换一个把写权放开，不然下次打开会以为还有人占着。
 async release({abandon=false}={}){
  if(this.#flight&&!abandon&&!this.lost)throw new CommitError('busy','还有一批没有发布')
  if(this.writing&&!this.lost){
   this.#leaving=true
   // 丢了回执再来，或者已经被接管：写权都不在这里了，正是要的结果。
   try{await this.#sure('release',{abandon})}catch(e){if(e.code!=='lost')throw e}finally{this.#leaving=false}
  }else if(this.#port)await this.#call('release',{}).catch(()=>{})
  this.#leave()
 }
 // 写权没放开的 Worker 不能再用，下一条命令另起一个。
 #leave(stuck){
  if(stuck)this.fail('写权没有放开')
  this.#owed.clear()
  this.#flight=this.head=null
  this.writing=this.lost=false
 }
 // 不再用了。不碰写权，要放开先 release。
 close(){this.#closed=true;this.fail('已经关闭')}
}
