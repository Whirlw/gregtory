// 写者：创建世界、取得和释放写权、把一批变化写页、封口、发布，结果未知时先查头。状态机见提交协议第 5、6 节。
// 每个写事务都在事务里重读两份头并核对代次，事务外记住的头只用来报告，不作依据。
import {CommitError,STORES,ZERO,canonical,checkStage,encode,initDigest,isSeq,isU,judgeHeads,nextSeq,nextU,parse,readEntry,refOf,same,samePage,stampBatch,stampHead,stampHint,stampLabel,stampStage} from './codec.js'
import {Lines,Pages,Tree,bad,concat} from './tree.js'
import {Reader,readWorld,remains} from './restore.js'
// 一个写事务最多带多少载荷。整批不超过它时，写页、封口、发布合成一个事务。
export const SEGMENT=1<<20
const TRIES=3
const rows=(t,world)=>Promise.all([0,1].map(i=>t.get('heads',[world,i])))
export async function readHeads(t,world){
 const {head,missing,faults}=judgeHeads(world,await rows(t,world))
 if(missing)throw new CommitError('missing','没有世界 '+world)
 if(faults.length)throw faults[0]
 return head
}
export function writeHeads(t,head){
 const h=stampHead(head)
 for(const i of [0,1])t.put('heads',[h.world,i],h)
 // 删掉的世界不留名字和地点。
 if(h.state==='retired')for(const i of [2,3])t.delete('heads',[h.world,i])
 return h
}
export const writeLabel=(t,world,label)=>t.put('heads',[world,2],stampLabel(world,label))
export const putStage=(t,s,add)=>{const x=stampStage(s);t[add?'add':'put']('staging',[x.world,x.job],x);return x}
export const newStage=x=>({state:'writing',prev:null,prevHash:null,seq:null,tick:null,count:null,written:0,top:null,digest:null,source:null,expectedRoot:null,cut:null,protected:[],...x})
const active=s=>s.state==='writing'||s.state==='sealed'
const isInit=s=>s.kind==='init'||s.kind==='import'
const isPrepare=s=>isInit(s)||s.kind==='batch'
// 正在准备、还可能发布的作业。
export const pending=(s,epoch)=>s.epoch===epoch&&active(s)&&isPrepare(s)
// 结果未知时重跑 fn。只用于自己能认出「上次其实已经成功」的事务。
export async function again(fn){
 for(let n=1;;n++)try{return await fn()}catch(e){if(e.reason!=='unknown'||n===TRIES)throw e}
}
// 作业描述，校验过的。坏掉的没有发布过，当它不存在，页由回收清理。键里的作业号总是可信的。
export async function stages(t,world){
 const out=[]
 for(const [key,s] of await t.scan('staging',[world]))try{out.push(checkStage(key,s))}catch{t.delete('staging',key)}
 return out
}
// 导出的描述跟着固定点走，不随写者作废。
const abandonStages=async(t,world,pick)=>{
 for(const s of await stages(t,world))if(s.state!=='abandoned'&&s.kind!=='export'&&pick(s))putStage(t,{...s,state:'abandoned'})
}
// 写一段连续的页，同一个事务里推进 written。重发的页已经在库里的必须一模一样，缺的补上。返回新的描述。
export async function putPages(t,s,part){
 const first=part[0].no,end=first+part.length,key=p=>[p.world,p.job,p.no]
 if(first>s.written)throw new CommitError('reused',`只写到 ${s.written} 页，缺前面的页`)
 const old=await Promise.all(part.map(p=>p.no<s.written?t.get('blobs',key(p)):undefined))
 part.forEach((p,i)=>{
  if(old[i]===undefined)t.add('blobs',key(p),p)
  else if(!samePage(old[i],p))throw new CommitError('reused',`第 ${p.no} 页已经写过，内容不同`)
 })
 if(end<=s.written)return s
 if(s.state!=='writing')throw new CommitError('reused','封口之后又多出页')
 return putStage(t,{...s,written:end})
}
// 从待写的页里取一个事务的量。
export function segment(pages){
 const part=[]
 for(let n=0;pages.out.length&&n+pages.out[0].length<=SEGMENT;){const p=pages.out.shift();part.push(p);n+=p.length}
 return part
}
// 页号从 0 起连续、恰好 written 页，顶页在。
export async function whole(t,world,job,expected,written,top){
 const [keys,page]=await Promise.all([t.keys('blobs',[world,job]),t.get('blobs',[world,top[0],top[1]])])
 if(written!==expected||keys.length!==expected||keys.some((k,i)=>k[2]!==i)||!page||!same(refOf(page),top))throw new CommitError('broken','作业的页不齐')
}
// 别的世界的记录搬进新世界：world 记录换成新 ID，修订从头算，旧世界的代次在这里没有意义。
function adopt(line,world){
 let e
 try{e=readEntry(line,0)}catch(x){throw bad(x.message)}
 let value=line.subarray(e.from,e.to)
 if(e.key==='world')try{value=encode(canonical({...parse(value),id:world}))}catch(x){throw bad('world 记录：'+x.message)}
 return concat([encode(`["${e.key}",["1","0"],`),value,line.subarray(e.to)])
}
// 一批在途：条目流进来，页出去。stage 是分配时的描述。
class Job{
 #lines=new Lines()
 #about=null
 #player=false
 // 已经有页单独写进库了，不能再合成一个事务。
 split
 // 封口后的身份 {request,batch,prev,prevHash,seq,tick,count,digest,top}。
 sealed=null
 entry=null
 constructor(stage,origin){
  this.origin=origin
  this.stage=stage
  this.init=isInit(stage)
  this.split=stage.written>0||stage.state==='sealed'
  this.pages=new Pages(stage.world,stage.epoch,stage.job)
  this.tree=new Tree(this.pages,this.init?'index':'manifest')
 }
 push(chunk){
  for(const line of this.#lines.push(chunk)){
   const {key,value}=this.tree.line(this.stage.kind==='import'?adopt(line,this.stage.world):line)
   if(key==='world'){
    const {fault,packs,...about}=value?readWorld(value,this.stage.world,this.stage.tick):{fault:'不能删除 world 记录'}
    if(fault)throw bad(fault)
    this.#about=about
    if(this.init&&Array.isArray(packs))this.hint=stampHint(this.stage.world,packs,this.origin)
   }
   if(key==='player')this.#player=!!value
  }
 }
 finish(){
  const {world,epoch,job:batch,request,prev,prevHash,seq,tick,count}=this.stage
  this.#lines.finish()
  if(!this.#about||this.init&&!this.#player)throw bad('缺少 world 或 player 记录')
  if(String(this.tree.count)!==count)throw bad(`条目有 ${this.tree.count} 个，应为 ${count}`)
  let top=this.tree.finish(),digest
  if(this.init){
   digest=initDigest(world,batch,seq,tick,top)
   top=this.pages.json('root',{world,seq,tick,batch,digest,count,index:top})
  }else{
   this.entry=stampBatch({world,epoch,batch,seq,prev,prevHash,tick,count,manifest:top})
   digest=this.entry.digest
  }
  this.sealed={request,batch,prev,prevHash,seq,tick,count,digest,top}
 }
 get about(){return this.#about}
}
const isThat=(x,id)=>x.batch===id.batch&&x.digest===id.digest&&x.tick===id.tick
const stale=what=>new CommitError('stale',what)

export class Writer{
 #queue=Promise.resolve()
 #job=null
 lost=false
 // 库里有坏数据：这个世界从此不再写，错误照原样报。
 damage=null
 // 最近一次发布的批次有多少字节的页，不知道是 null。
 wrote=null
 constructor(link,world,epoch,head,now=link.now){
  Object.assign(this,{link,world,epoch,head,now})
  this.reader=new Reader(link,world)
 }
 // 占住一个新世界 ID，分配初始作业。之后照常 begin、page、seal、publish，发布的是 S0。
 // ID 已用过就是 taken，换一个再来。结果未知而库里已经有它时分不清是谁占的，也算 taken。
 // adopt：记录是从别的世界来的，见 adopt()。label 是它的名签，占位时一起写下，所以世界一出现就有名字。
 static async create(link,world,{request,tick,count,adopt=false,label}){
  if(typeof world!=='string'||!world.isWellFormed()||!world||![request,tick,count].every(isU))throw bad('创建参数不合格式')
  const taken=new CommitError('taken','世界 ID 已经用过：'+world)
  const head=await again(()=>link.write(STORES,async t=>{
   if((await t.keys('heads',[world])).length||await remains(t,world))throw taken
   putStage(t,newStage({world,job:'1',epoch:'1',request,kind:adopt?'import':'init',seq:ZERO,tick,count}),true)
   if(label)writeLabel(t,world,label)
   return writeHeads(t,{world,format:2,state:'creating',epoch:'1',held:true,high:'1',seq:null,tick:null,batch:null,digest:null,root:null,previous:null,bookmarks:{},exports:{},maintenance:null,scenario:null,mode:null,time:null,exported:null})
  }))
  return new Writer(link,world,'1',head)
 }
 // 存储 Worker 重启，模拟 Worker 还在：沿用原来的代次。已经被接管时 lost 为真，只能用 settle 查历史结果。
 static async resume(link,world,epoch){
  const w=new Writer(link,world,epoch,null)
  await w.check()
  return w
 }
 gone(detail){
  this.lost=true
  return new CommitError('lost','写权已经不在这个窗口',detail)
 }
 #mine(head){
  if(head.epoch!==this.epoch||!head.held)throw this.gone()
  return head
 }
 // 一个世界的写事务排成一队。fn(t,刚读到的头)，代次不符就不会调到它。维护也走这里，所以提交最多等它一个事务。
 write(stores,fn){return this.#enqueue(stores,async t=>fn(t,this.#mine(await readHeads(t,this.world))))}
 #enqueue(stores,fn,always){
  const run=this.#queue.then(()=>{
   if(this.damage&&!always)throw this.damage
   return this.link.write(stores,fn)
  })
  this.#queue=run.catch(()=>{})
  return run
 }
 // 页面重新可见、收到别的窗口通知时核对。只读。
 async check(){
  const head=await this.reader.head()
  if(head.epoch!==this.epoch||!head.held)this.lost=true
  return this.head=head
 }
 // 申请批次。同一个 request 再来一次得到同一个作业，从头重发条目流即可续传；那个作业放弃之后才会得到新的。
 async begin({request,prev=null,prevHash=null,tick,count,adopt=false,origin}){
  if(![request,tick,count].every(isU)||prev!==null&&!isSeq(prev))throw bad('批次参数不合格式')
  this.#job=null
  const stage=await again(()=>this.write(['heads','staging'],async(t,head)=>{
   const mine=(await stages(t,this.world)).filter(s=>pending(s,this.epoch)),s=mine.find(s=>s.request===request)
   if(mine.some(s=>s.request!==request))throw new CommitError('busy','上一批还没有结果')
   if(head.seq!==prev||head.digest!==prevHash)throw stale(`头在 ${head.seq}，这一批接在 ${prev} 后面`)
   if(s){
    if(s.prev!==prev||s.prevHash!==prevHash||s.tick!==tick||s.count!==count)throw bad('同一个请求号换了边界')
    return s
   }
   const init=head.state==='creating'
   if(!init&&BigInt(tick)<BigInt(head.tick))throw bad('Tick 倒退')
   const high=nextU(head.high)
   writeHeads(t,{...head,high})
   return putStage(t,newStage({world:this.world,job:high,epoch:this.epoch,request,kind:init?adopt?'import':'init':'batch',prev,prevHash,seq:init?ZERO:nextSeq(prev),tick,count}),true)
  }))
  this.#job=new Job(stage,origin)
  return {batch:stage.job,seq:stage.seq,written:stage.written}
 }
 get #current(){
  if(!this.#job)throw new CommitError('state','没有在准备的批次')
  return this.#job
 }
 // 出错就丢掉内存里的半批，重新 begin 再从头发；已经写好的页留在库里，重发时逐字节核对。
 async #step(fn){
  const j=this.#current
  try{return await fn(j)}catch(e){this.#job=null;throw e}
 }
 // 收一片条目流，攒够一段就写。返回已经写进库的页数。
 page(chunk){
  return this.#step(async j=>{
   if(j.sealed)throw new CommitError('state','已经封口')
   j.push(chunk)
   while(j.pages.bytes>SEGMENT)await this.#flush(j)
   return j.stage.written
  })
 }
 async #flush(j){
  const part=segment(j.pages)
  j.split=true
  j.stage=await again(()=>this.write(['heads','blobs','staging'],async t=>putPages(t,await this.#stage(t,j),part)))
  j.pages.bytes-=part.reduce((n,p)=>n+p.length,0)
 }
 async #stage(t,j){
  const key=[this.world,j.stage.job]
  let s
  // 描述坏了，它指的作业还没有发布：整个作业作废重来。
  try{s=checkStage(key,await t.get('staging',key))}catch(e){throw new CommitError('reused',e.message)}
  if(s.epoch!==this.epoch||s.request!==j.stage.request||!active(s))throw new CommitError('reused','作业已经废弃')
  return s
 }
 // 写完剩下的页，读回来逐页核对，封口。返回封口身份，调用方记下它再 publish。
 // 整批装得进一个事务时什么都不写，留给 publish 一次写完。
 seal(){
  return this.#step(async j=>{
   if(j.sealed)return j.sealed
   j.finish()
   if(!j.split&&j.pages.bytes<=SEGMENT)return j.sealed
   while(j.pages.out.length)await this.#flush(j)
   const {refs}=j.pages,{top,digest}=j.sealed
   // 树的层级、键序和条数由打包时保证，每一页和打包时的引用一致，整棵树就一致。
   try{for await(const _ of this.reader.pages(i=>refs[i].kind,refs.map(r=>r.ref)));}
   catch(e){throw e.place?new CommitError('broken',e.message,{place:e.place}):e}
   await again(()=>this.write(['heads','blobs','staging'],async t=>{
    const s=await this.#stage(t,j)
    if(s.state==='sealed'){
     if(s.digest!==digest||!same(s.top,top)||s.written!==refs.length)throw new CommitError('reused','封口过另一份内容')
     return
    }
    await whole(t,this.world,s.job,refs.length,s.written,top)
    putStage(t,{...s,state:'sealed',top,digest})
   }))
   return j.sealed
  })
 }
 // 发布封好口的批次。id 是 seal 返回的身份。已经发布过就原样返回确认，不再写。
 async publish(id){
  const j=this.#job
  if(j&&!(j.sealed&&same(j.sealed,id)))throw new CommitError('state','要发布的不是封口的那一批')
  for(let n=1;;n++){
   if(j)try{return this.#done(id,await this.#commit(j))}
   catch(e){
    // 没写进去的其他失败，作业留着，原样再发一次就行。
    if(e.reason!=='unknown'&&e.code!=='stale'&&e.code!=='lost')throw e
    const s=await this.settle(id)
    if(s.published)return this.#done(id,s.head)
    if(e.reason!=='unknown'||n===TRIES)throw e
    continue
   }
   const s=await this.settle(id)
   if(s.published)return this.#done(id,s.head)
   throw new CommitError('state','这一批没有准备好，要重新发送')
  }
 }
 #done({request,batch,seq,tick,digest},head){
  this.wrote=this.#job?.pages.refs.reduce((n,{ref})=>n+ref[2],0)??null
  this.head=head
  this.#job=null
  return {world:this.world,epoch:this.epoch,request,batch,seq,tick,digest}
 }
 #commit(j){
  const id=j.sealed
  return this.#enqueue(['heads','journal','blobs','staging'],async t=>{
   const head=await readHeads(t,this.world)
   // 先认出自己已经发布过，再看写权。
   if(head.seq===id.seq&&isThat(head,id)&&head.epoch===this.epoch)return head
   this.#mine(head)
   if(head.seq!==id.prev||head.digest!==id.prevHash||head.state!==(j.init?'creating':'ready'))throw stale(`头在 ${head.seq}`)
   const s=await this.#stage(t,j)
   if(s.prev!==id.prev||s.prevHash!==id.prevHash||s.seq!==id.seq||s.tick!==id.tick||s.count!==id.count)throw new CommitError('reused','作业描述和批次不符')
   if(!j.split){
    if(s.state!=='writing'||s.written)throw new CommitError('reused','作业已经有别的页')
    for(const p of j.pages.out)t.add('blobs',[p.world,p.job,p.no],p)
   }else{
    if(s.state!=='sealed'||s.digest!==id.digest||!same(s.top,id.top))throw new CommitError('broken','作业没有封口')
    await whole(t,this.world,s.job,j.pages.refs.length,s.written,id.top)
   }
   if(j.hint)t.put('heads',[this.world,3],j.hint)
   if(j.entry)t.add('journal',[this.world,id.seq],j.entry)
   const next=writeHeads(t,{...head,seq:id.seq,tick:id.tick,batch:id.batch,digest:id.digest,...j.about,time:String(this.now()),...j.init&&{state:'ready',root:id.top,previous:null}})
   t.delete('staging',[this.world,s.job])
   return next
  })
 }
 // 查明一批到底发布了没有，不写任何东西。published 是 true 或 false；证明不了、身份冲突、历史不符都抛错。
 // 写权已丢时抛 lost，published 附在错误上（证明不了是 null）。ready 表示作业还在内存里，可以直接重发 publish。
 async settle(id){
  const key=[this.world,id.seq]
  const [head,entry]=await again(()=>this.link.read(['heads','journal'],async t=>[await readHeads(t,this.world),await t.get('journal',key)]))
  const conflict=()=>new CommitError('conflict',`序号 ${id.seq} 已经是另一批`)
  const decide=async()=>{
   if(head.seq===id.seq){if(isThat(head,id))return true;throw conflict()}
   if(head.seq===id.prev){if(head.digest===id.prevHash)return false;throw new CommitError('history','前一批的摘要变了')}
   if(head.seq===null||head.seq<id.seq)throw new CommitError('history',`头退回到了 ${head.seq}`)
   // 头已经越过这一批：看日志，日志清掉了就看两个根。
   if(entry){if(entry.seq===id.seq&&isThat(entry,id))return true;throw conflict()}
   for(const ref of [head.root,head.previous])if(ref){
    const r=await this.reader.root(ref)
    if(r.seq===id.seq){if(isThat(r,id))return true;throw conflict()}
   }
   return null
  }
  const mine=head.epoch===this.epoch&&head.held
  let published
  try{published=await decide()}catch(e){if(mine||!(e instanceof CommitError))throw e;throw this.gone({published:e.code==='conflict'?false:null})}
  if(!mine)throw this.gone({published})
  if(published===null||published&&head.seq!==id.seq)throw new CommitError('history',`头已经到 ${head.seq}，要重新载入`,{published})
  return {published,head,ready:!published&&!!this.#job?.sealed&&same(this.#job.sealed,id)}
 }
 // 放弃没有发布的作业，它从此不能发布，页留给回收。已经发布的批次不受影响。
 async abandon(){
  this.#job=null
  await again(()=>this.write(['heads','staging'],t=>abandonStages(t,this.world,s=>pending(s,this.epoch))))
 }
 // 正常退出。有没发布的批次时要先处理完，或者明说放弃。没建成的世界放弃了就不会再有，ID 留着占位。
 async release({abandon=false}={}){
  await again(()=>this.#enqueue(['heads','staging'],async t=>{
   const head=await readHeads(t,this.world)
   if(head.epoch!==this.epoch||!head.held)return
   const open=(await stages(t,this.world)).some(s=>pending(s,this.epoch))
   if(open&&!abandon)throw new CommitError('busy','还有一批没有发布')
   await abandonStages(t,this.world,s=>s.epoch===this.epoch)
   writeHeads(t,{...head,held:false,maintenance:null,...head.state==='creating'&&{state:'retired'}})
  },true))
  this.#job=null
  this.lost=true
 }
}

// 取得已有世界的写权。expect 是玩家确认接管时看到的代次，force 是玩家明确要接管。
// 返回 {writer,head}。writer 是 null 表示别的窗口开着它，只能只读。
export async function acquire(link,presence,world,{force=false,expect}={}){
 const reader=new Reader(link,world)
 let doubt=null
 for(let n=1;;n++){
  const head=await reader.head()
  // 上一次接管结果未知，现在代次变了：可能是自己，也可能是别的窗口，玩家的确认不再算数，要重新问。
  if(doubt!==null&&head.epoch!==doubt){force=false;expect=undefined}
  if(head.state!=='ready')throw new CommitError(head.state,'世界还不能用：'+head.state)
  if(expect!==undefined&&head.epoch!==expect)return {writer:null,head}
  if(head.held&&!force&&await presence.ask(world,head.epoch))return {writer:null,head}
  try{
   const next=await link.write(['heads','staging'],async t=>{
    const now=await readHeads(t,world)
    // 序号可以比刚才新，代次不能变。
    if(now.epoch!==head.epoch)throw stale('别的窗口先接管了')
    if(now.state!=='ready')throw new CommitError(now.state)
    if(now.maintenance)await abandonStages(t,world,s=>s.job===now.maintenance.job)
    return writeHeads(t,{...now,epoch:nextU(now.epoch),held:true,maintenance:null})
   })
   presence.hold(world,next.epoch)
   return {writer:new Writer(link,world,next.epoch,next),head:next}
  }catch(e){
   if(e.code==='stale')return {writer:null,head:await reader.head()}
   if(e.reason!=='unknown'||n===TRIES)throw e
   doubt=head.epoch
  }
 }
}
