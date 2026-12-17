// 维护：压实、把书签压成独立根、回收，以及书签和导出这些固定点。状态机见提交协议第 7、8 节。
// 维护作业一件一件做，每个写事务都核对代次和维护标记；提交照常走，最多等维护的一个事务。
import {CommitError,checkBatch,checkStage,isSeq,nextU,same,seqOf,toSeq} from './codec.js'
import {Pages,amend,bad} from './tree.js'
import {Reader,checkedRecords,reach,stream} from './restore.js'
import {Turns} from './turns.js'
import {SEGMENT,again,newStage,pending,putPages,putStage,segment,stages,whole,writeHeads} from './commit.js'
// 当前根之后攒够这么多批，或者它们的页有这么多字节，就压实。世界本身比 BYTES 大时等日志和世界一样大，
// 否则改动稀疏的大世界每次都要重写一大片叶；但载入要读的日志不能超过 RECOVER。
export const BATCHES=120,BYTES=8<<20,RECOVER=64<<20
// 一个事务删多少条，维护一次读多少。失败之后隔多少批再试。
const DELETE=512,FETCH=1<<20,REST=8,BEAT=1000
// 每次提交都要把整份头重写两遍，书签和导出都在头里：书签和导出一个平常约两百字节，名字最长的书签约八百。
// 装满时头平常六七 KB，名字都最长时也不到三十，再多就拖慢每一次提交。
export const MARKS=32,EXPORTS=8
const stopped=what=>new CommitError('stopped',what),changed=()=>new CommitError('moved','书签变了')
const full=what=>new CommitError('limit',what)
const pointOf=({root,base,seq,digest})=>({root,base,seq,digest})
// 大值只留引用，压实不用把它们装进内存。
const lean=({key,kind,entry})=>({key,entry:kind==='deleted'?null:entry})
const HB=['heads','blobs','staging'],HS=['heads','staging']

export class Keeper{
 #lane=Promise.resolve()
 #w
 #beat
 #broken
 #roots=new Map()
 // 当前根之后的日志有多少字节，不知道是 null。size 是压实时量到的整个快照的字节。
 #bytes=null
 #size=0
 // 可能有没人引用的页。null 是刚打开，还没看过有没有上次留下的作业。
 #loose=null
 #rest=0
 #busy=false
 #count=0n
 // 正在回收时是个 Promise，做完兑现。
 #gc=null
 #halted=false
 #paused=false
 #wake=()=>{}
 #cancel=false
 // 正在腾地方时是个 Promise，兑现成删掉的条数。
 #relief=null
 #reads=new Map()
 #turns=new Turns()
 // 做过多少：压实几次、写了多少字节的页，回收几次、删了多少页和日志。
 stats={compacts:0,written:0,squashes:0,sweeps:0,pages:0,journal:0}
 // beat() 在每一步调，说明还活着。broken(错误) 在发现库里有坏数据时调一次。
 constructor(writer,{beat=()=>{},broken=()=>{}}={}){
  this.#w=writer
  this.#beat=beat
  this.#broken=broken
 }
 // 一件一件做。排到的时候已经停了就不做。
 #run(fn){
  const run=this.#lane.then(()=>{this.#cancel=false;this.#check();return this.#guard(null,fn)})
  this.#lane=run.catch(()=>{})
  return run
 }
 #check(){
  this.#beat()
  if(this.#halted||this.#cancel)throw stopped('维护停下了')
 }
 #gate=async()=>{
  this.#check()
  // 停着的时候也隔一会儿报一次平安，免得等着它的命令被当成没有回应。提交正等着腾地方时不停，不然两边互相等。
  while(this.#paused&&!this.#relief){await Promise.race([new Promise(go=>{this.#wake=go}),new Promise(go=>setTimeout(go,BEAT))]);this.#check()}
 }
 // 提交积压时先让路，等它恢复再接着做。
 pause(on){this.#paused=on;if(!on)this.#wake()}
 // 世界关掉了，正在做的在下一步停下。返回的 Promise 在全停了之后兑现。
 async stop(){
  this.#halted=true
  this.pause(false)
  for(const r of this.#reads.values())r.stop=true
  await this.#lane
 }
 #reader(options){return new Reader(this.#w.link,this.#w.world,{gate:this.#gate,fetch:FETCH,...options})}
 // 根页不会变，读过的记着。
 async #root(ref){
  const key=ref.join()
  if(!this.#roots.has(key))this.#roots.set(key,await this.#w.reader.root(ref))
  return this.#roots.get(key)
 }
 // 读出坏数据时先看是不是自己已经被取代，被取代以后旧页可能是别人正常回收掉的。确实坏了，这个世界就不再写。
 async #guard(job,fn){
  try{return await fn()}
  catch(e){
   if(!e.place||e===this.#w.damage)throw e
   try{
    const head=await this.#w.check()
    if(this.#w.lost)throw this.#w.gone()
    if(job!==null&&head.maintenance?.job!==job)throw stopped('维护已经被取代')
   }catch(x){if(!x.place)throw x;e=x}
   this.#w.damage=e
   this.#broken(e)
   throw e
  }
 }

 // ---- 维护作业 ----
 // 取得维护权，分配作业。fill(头,描述列表,作业号) 给出描述里的其余字段，可以抛错表示不用做。
 // 头上已经有的标记是同一代次、上一个存储 Worker 留下的，或者是自己刚才丢了回执的：废弃它，它再写会发现标记不是自己的。
 async #start(kind,fill){
  const request=String(++this.#count),w=this.#w
  return again(()=>w.write(HS,async(t,head)=>{
   const all=await stages(t,w.world),m=head.maintenance,old=m&&all.find(s=>s.job===m.job)
   const high=nextU(head.high),stage=newStage({world:w.world,job:high,epoch:w.epoch,request,kind,...fill(head,all,high)})
   if(old)putStage(t,{...old,state:'abandoned'})
   return {stage:putStage(t,stage,true),head:writeHeads(t,{...head,high,maintenance:{kind:kind==='gc'?'gc':'compact',job:high,epoch:w.epoch}})}
  }))
 }
 // 维护作业的一个写事务。fn(t,头,描述) 要经得起结果未知之后再来一遍。
 async #step(job,stores,fn){
  await this.#gate()
  return again(()=>this.#w.write(stores,async(t,head)=>fn(t,head,await this.#mine(t,head,job))))
 }
 async #mine(t,head,job){
  const key=[this.#w.world,job]
  if(head.maintenance?.job!==job||head.maintenance.epoch!==this.#w.epoch)throw stopped('维护已经被取代')
  try{return checkStage(key,await t.get('staging',key))}catch(e){throw stopped(e.message)}
 }
 // 没做完的作业：标记还是它的就放开。页留给回收。失败了也没关系，下一个作业会顶掉它。
 #drop(job){
  this.#loose=true
  return this.#w.write(HS,async(t,head)=>{
   if(head.maintenance?.job!==job)return
   const s=(await stages(t,this.#w.world)).find(s=>s.job===job)
   if(s)putStage(t,{...s,state:'abandoned'})
   writeHeads(t,{...head,maintenance:null})
  }).catch(()=>{})
 }
 async #job(kind,fill,fn){
  const at=await this.#start(kind,fill),{job}=at.stage
  try{return await this.#guard(job,()=>fn(at))}
  catch(e){if(e.code!=='lost')await this.#drop(job);throw e}
 }
 // 从固定点的根和日志做出一个新根，写好、从头核对、封口。返回 {top,size}。
 async #build(stage){
  const {world,job,epoch,source}=stage,reader=this.#reader(),pages=new Pages(world,epoch,job)
  const t=await reach(reader,source,lean),ops=[...t.ops.values()].sort((a,b)=>a.key<b.key?-1:1)
  const flush=async all=>{
   while(pages.bytes>SEGMENT||all&&pages.out.length){
    const part=segment(pages)
    await this.#step(job,HB,(t,_,s)=>putPages(t,s,part))
    pages.bytes-=part.reduce((n,p)=>n+p.length,0)
   }
  }
  const {top:index,count}=await amend(reader,pages,t.root.index,ops,flush)
  // 留着截止点原来的批次 ID 和摘要，之后的日志从它接上。
  const {seq,tick,batch,digest}=t,top=pages.json('root',{world,seq,tick,batch,digest,count,index})
  await flush(true)
  // 换根之后更早的根就不受保护了，所以共享的旧页也要在这里全部核对，不能只看新写的。
  const fresh=this.#reader(),root=await reach(fresh,{root:top,seq,digest,base:seq})
  for await(const _ of checkedRecords(fresh,root));
  await this.#step(job,HB,async(t,_,s)=>{
   if(s.state==='sealed')return
   await whole(t,world,job,pages.refs.length,s.written,top)
   putStage(t,{...s,state:'sealed',count,top,digest})
  })
  this.stats.written+=pages.refs.reduce((n,{ref})=>n+ref[2],0)
  return {top,size:fresh.bytes}
 }
 // 换根。done(头) 认出已经换好了的，change(头) 给出要换的字段，抛错表示前提变了。
 async #swap(stage,top,done,change){
  await this.#gate()
  const {job,source}=stage
  const head=await again(()=>this.#w.write(HB,async(t,head)=>{
   if(done(head))return head
   const s=await this.#mine(t,head,job),page=await t.get('blobs',[this.#w.world,top[0],top[1]])
   if(s.state!=='sealed'||!same(s.top,top)||!same(s.source,source)||page?.hash!==top[3]||head.seq<source.seq)throw stopped('新根没有封好')
   const next=writeHeads(t,{...head,...change(head),maintenance:null})
   t.delete('staging',[this.#w.world,job])
   return next
  }))
  this.#w.head=head
  this.#loose=true
 }
 // 压实到现在的头，再把钉住更早历史的书签压成独立根。已经在根上就什么都不做。返回 {seq}。
 compact(){return this.#run(()=>this.#tighten())}
 async #tighten(){
  const r=await this.#compact(),head=await this.#w.check()
  for(const [name,m] of Object.entries(head.bookmarks))if(m.base!==m.seq&&![head.root,head.previous].some(r=>same(r,m.root))){
   // 压的途中玩家换掉、删掉了它，白压了，页留给回收。
   try{await this.#squash(name)}catch(e){if(e.code!=='moved')throw e}
  }
  return r
 }
 async #compact(){
  const {root:old,seq}=await this.#w.check()
  if(this.#w.lost)throw this.#w.gone()
  const {seq:base}=await this.#root(old)
  if(base===seq)return {seq}
  return this.#job('compact',head=>{
   if(!same(head.root,old))throw stopped('根变了')
   return {source:{root:old,base,seq:head.seq,digest:head.digest},expectedRoot:old,seq:head.seq,tick:head.tick}
  },async({stage})=>{
   const {top,size}=await this.#build(stage)
   await this.#swap(stage,top,head=>same(head.root,top),head=>{
    if(!same(head.root,stage.expectedRoot))throw stopped('根变了')
    return {root:top,previous:head.root}
   })
   // 压实期间又发布了一些，还不知道多少字节。
   this.#bytes=this.#w.head.seq===stage.seq?0:null
   this.#size=size
   this.stats.compacts++
   return {seq:stage.seq}
  })
 }
 // 把书签压成独立的根，不再钉住它之前的日志。同一个固定点的几个书签一起换。
 async #squash(name){
  const head=await this.#w.check()
  if(this.#w.lost)throw this.#w.gone()
  if(!Object.hasOwn(head.bookmarks,name))return
  const mark=head.bookmarks[name]
  if(mark.base===mark.seq)return
  const source=pointOf(mark)
  await this.#job('bookmark',head=>{
   if(!Object.hasOwn(head.bookmarks,name)||!same(pointOf(head.bookmarks[name]),source))throw changed()
   return {source,seq:source.seq,tick:mark.tick}
  },async({stage})=>{
   const {top}=await this.#build(stage)
   await this.#swap(stage,top,head=>Object.values(head.bookmarks).some(m=>same(m.root,top)),head=>{
    let hit=false
    const bookmarks=Object.fromEntries(Object.entries(head.bookmarks).map(([k,m])=>{
     if(!same(pointOf(m),source))return [k,m]
     hit=true
     return [k,{...m,root:top,base:m.seq}]
    }))
    if(!hit)throw changed()
    return {bookmarks}
   })
   this.stats.squashes++
  })
 }

 // ---- 回收 ----
 // 从双根、书签、导出和保留的日志出发标记，删掉其余的。标记和日志都从头核对，有一处读不出就什么都不删。返回删掉的条数。
 collect(){return this.#run(()=>this.#collect())}
 async #collect(){
  if((await this.#w.check()).state!=='ready')return 0
  let end
  this.#gc=new Promise(r=>{end=r})
  try{
   return await this.#job('gc',(head,all,job)=>({state:'mark',seq:head.seq,cut:job,protected:all.filter(s=>pending(s,this.#w.epoch)).map(s=>s.job)}),async({stage,head})=>{
    const {world,job,cut,protected:spared}=stage,top=BigInt(cut),seen={pages:new Set(),trees:new Set()},keep=new Set(),reader=this.#reader({seen})
    const refs=h=>[h.root,h.previous,h.bookmarks,h.exports]
    const now=ref=>({root:ref,seq:head.seq,digest:head.digest})
    for(const p of [now(head.root),...head.previous?[now(head.previous)]:[],...Object.values(head.bookmarks),...Object.values(head.exports)]){
     const t=await reach(reader,p,()=>null)
     for(let n=seqOf(t.root.seq)+1n;n<=seqOf(p.seq);n++)keep.add(toSeq(n))
     for await(const _ of reader.tree('index',t.root.index,t.root.count));
    }
    await this.#step(job,HS,(t,now,s)=>{
     if(!same(refs(now),refs(head)))throw stopped('固定点变了')
     if(s.state!=='sweep')putStage(t,{...s,state:'sweep'})
    })
    const none=new Set(spared),old=j=>BigInt(j)<=top&&!none.has(j)
    const wipe=async(store,gone,after=[world])=>{
     let n=0
     for(let from=after;;){
      const keys=await this.#w.link.read(store,t=>t.keys(store,{from,to:[world+'\0']},{limit:4096})),dead=keys.filter(gone)
      for(let at=0;at<dead.length;at+=DELETE)await this.#step(job,store==='staging'?HS:['heads',store,'staging'],(t,_,s)=>{
       if(s.state!=='sweep')throw stopped('还没有标记完')
       for(const k of dead.slice(at,at+DELETE))t.delete(store,k)
      }).then(()=>{
       const done=Math.min(DELETE,dead.length-at)
       n+=done
       if(store==='blobs')this.stats.pages+=done
       if(store==='journal')this.stats.journal+=done
      })
      if(keys.length<4096)return n
      const last=keys.at(-1)
      from=[...last,0]
     }
    }
    const journal=await wipe('journal',([,seq])=>seq<=head.seq&&!keep.has(seq))
    const pages=await wipe('blobs',([,j,no])=>old(j)&&!seen.pages.has(j+'/'+no))
    // 页删完了才删描述，中途断了下一轮还认得出它们是谁的。
    await wipe('staging',([,j])=>old(j)&&j!==job&&!Object.hasOwn(head.exports,j))
    await this.#gate()
    await again(()=>this.#w.write(HS,async(t,now)=>{
     // 回执丢了再来一遍时，标记已经没有了。
     if(now.maintenance?.job!==job)return
     t.delete('staging',[world,job])
     writeHeads(t,{...now,maintenance:null})
    }))
    this.#loose=false
    this.stats.sweeps++
    return pages+journal
   })
  }finally{this.#gc=null;end()}
 }
 // 空间不足：停下正在做的压实，它写了一半的页也是可以删的，然后马上回收。返回删掉的条数，没做完的也算。
 // 几处同时发现空间不足，一起等同一次；正在回收的不打断，等它删完，什么都没删出来才再做一遍。
 relieve(){
  if(!this.#relief){
   this.#relief=this.#relieve().finally(()=>{this.#relief=null})
   this.#wake()
  }
  return this.#relief
 }
 async #relieve(){
  const count=()=>this.stats.pages+this.stats.journal,before=count()
  await this.#gc
  if(count()===before){
   this.#cancel=true
   await this.collect().catch(e=>{if(e.code==='lost'||e.place)throw e})
  }
  return count()-before
 }
 // 空间不足就先回收。删出了地方再来一次；只是部分写过的（again 为假），让对方重发。
 async room(fn,again){
  try{return await fn()}
  catch(e){
   if(e.reason!=='quota')throw e
   const freed=await this.relieve()
   if(!freed)throw e
   if(again)return fn()
   e.freed=freed
   throw e
  }
 }
 // 发布之后调。
 tend(){
  const {wrote}=this.#w
  if(this.#bytes!==null)this.#bytes=wrote===null?null:this.#bytes+wrote
  if(this.#rest>0)this.#rest--
  else this.#background()
 }
 // 该压实就压实，把钉住旧历史的书签压成独立根，有可能没人引用的页就回收。失败了隔几批再来。
 #background(){
  if(this.#busy||this.#halted||this.#w.damage||this.#w.lost)return
  this.#busy=true
  this.#run(async()=>{
   if(await this.#due())try{await this.#tighten()}catch(e){
    if(e.reason!=='quota')throw e
    await this.#collect()
    await this.#tighten()
   }
   if(this.#loose??=await this.#leftover())await this.#collect()
  }).catch(()=>{this.#rest=REST}).finally(()=>{this.#busy=false})
 }
 // 上次有没有做到一半的作业。换根之后、回收之前断掉的看不出来，那些页等下次压实之后一起删。
 async #leftover(){
  const {exports}=this.#w.head
  return (await this.#w.link.read('staging',t=>t.scan('staging',[this.#w.world]))).some(([[,job],s])=>!pending(s??{},this.#w.epoch)&&!Object.hasOwn(exports,job))
 }
 async #due(){
  const {root:ref,seq}=this.#w.head,root=await this.#root(ref),n=seqOf(seq)-seqOf(root.seq)
  if(n>=BigInt(BATCHES))return true
  const limit=Math.min(RECOVER,Math.max(BYTES,this.#size))
  this.#bytes??=await this.#measure(root.seq,seq,limit)
  return this.#bytes>=limit
 }
 // 重新打开以后数一遍当前根之后的日志有多少字节，超过 limit 就不用再数。
 async #measure(from,to,limit){
  const {link,world}=this.#w
  let bytes=0
  for(let n=seqOf(from)+1n;n<=seqOf(to)&&bytes<limit;n++){
   await this.#gate()
   const rows=await link.read(['journal','blobs'],async t=>t.scan('blobs',[world,(await t.get('journal',[world,toSeq(n)]))?.batch??'']))
   for(const [,p] of rows)bytes+=p.length
  }
  return bytes
 }
 // 等手上和排着的都做完，测试和关闭前用。
 async idle(){while(this.#busy)await this.#lane;await this.#lane}

 // ---- 固定点 ----
 // 只改头里的引用，和压实可以同时进行。正在回收就等它做完：标记之后不能再多出引用。
 async #refs(stores,fn){
  for(;;){
   await this.#gc
   this.#beat()
   try{return this.#w.head=await again(()=>this.#w.write(stores,async(t,head)=>{
    // 上一个存储 Worker 留下的回收已经没人做了，顶掉它。
    if(head.maintenance?.kind==='gc'){
     if(this.#gc)throw stopped('gc')
     const old=(await stages(t,this.#w.world)).find(s=>s.job===head.maintenance.job)
     if(old)putStage(t,{...old,state:'abandoned'})
     head={...head,maintenance:null}
    }
    return writeHeads(t,await fn(t,head))
   }))}catch(e){if(e.code!=='stopped')throw e}
  }
 }
 // 某个已提交边界现在从哪个根走得到。只认双根保护着的范围。
 async #locate(seq){
  const {world,link}=this.#w
  for(;;){
   const head=await this.#w.check(),want=seq??head.seq
   if(this.#w.lost)throw this.#w.gone()
   try{
    for(const ref of [head.root,head.previous])if(ref){
     const root=await this.#root(ref)
     if(want<root.seq||want>head.seq)continue
     const at=want===root.seq?root:checkBatch([world,want],await link.read('journal',t=>t.get('journal',[world,want])))
     return {point:{root:ref,base:root.seq,seq:want,digest:at.digest},tick:at.tick}
    }
   }catch(e){
    // 读的中间换过根、回收过，再来一次。
    if(!e.place||same(head.root,(await this.#w.check()).root))throw e
    continue
   }
   throw new CommitError('gone',`提交 ${want} 已经不能单独恢复`)
  }
 }
 // 固定提交 seq。had(t,头) 认出已经固定好了的，返回新的头：丢了回执再来时，原来的路可能已经不在，不能先找路。
 // put(t,头,{point,tick}) 写上新的固定点。两个都可能在结果未知之后再跑一遍。
 async #fix(seq,had,put){
  if(seq!==undefined&&!isSeq(seq))throw bad('序号不合格式')
  for(let at=null;;at=await this.#guard(null,()=>this.#locate(seq)))try{
   return await this.#refs(HS,async(t,head)=>{
    const done=await had(t,head)
    if(done)return done
    // 还没找路，或者中间换过根，原来的路可能已经没有保护。
    if(!at||![head.root,head.previous].some(r=>same(r,at.point.root)))throw new CommitError('moved')
    return put(t,head,at)
   })
  }catch(e){if(e.code!=='moved')throw e}
 }
 // 新建或者替换书签，固定住提交 seq，不写就是最近的提交。
 async bookmark(name,seq){
  if(typeof name!=='string'||!name||name.length>200||!name.isWellFormed())throw bad('书签名不合格式')
  return this.#turns.run(name,()=>this.room(async()=>{
   const time=String(this.#w.now()),at=seq??(await this.#w.check()).seq,old=head=>Object.hasOwn(head.bookmarks,name)?head.bookmarks[name]:null
   const set=(head,m)=>({...head,bookmarks:{...head.bookmarks,[name]:{...m,time}}})
   const {bookmarks}=await this.#fix(at,(_,head)=>old(head)?.seq===at&&set(head,old(head)),(_,head,{point,tick})=>{
    if(!old(head)&&Object.keys(head.bookmarks).length>=MARKS)throw full(`最多留 ${MARKS} 个恢复点`)
    // 换下来的旧固定点可能钉着没人再要的历史。
    if(old(head))this.#loose=true
    return set(head,{...point,tick})
   })
   return {name,seq:at,tick:bookmarks[name].tick,time}
  },true))
 }
 unbookmark(name){
  return this.#turns.run(name,async()=>{
   await this.#refs(HS,(_,head)=>{
    const {[name]:_old,...bookmarks}=head.bookmarks
    return {...head,bookmarks}
   })
   this.#loose=true
   this.#background()
  })
 }
 // 开始导出：固定住一个书签或者一个提交，返回 {job,point}。固定点写进库里，进程没了也还在，要明确结束。
 // request 在本代次里唯一，重发不会多固定一份。先认自己固定过的：书签可能已经删了，提交可能已经不能单独恢复，都不影响它。
 pin(request,{name,seq}={}){
  const {world,epoch}=this.#w
  let out
  const had=async(t,head)=>{
   const mine=(await stages(t,world)).find(s=>s.kind==='export'&&s.epoch===epoch&&s.request===request)
   if(!mine||!Object.hasOwn(head.exports,mine.job))return
   out={job:mine.job,point:head.exports[mine.job]}
   return head
  }
  const put=(t,head,point)=>{
   if(Object.keys(head.exports).length>=EXPORTS)throw full(`最多同时有 ${EXPORTS} 个导出`)
   const job=nextU(head.high)
   putStage(t,newStage({world,job,epoch,request,kind:'export',source:point,seq:point.seq}),true)
   out={job,point}
   return {...head,high:job,exports:{...head.exports,[job]:point}}
  }
  const run=()=>this.room(async()=>{
   if(name===undefined)await this.#fix(seq,had,(t,head,at)=>put(t,head,at.point))
   else await this.#refs(HS,async(t,head)=>{
    const done=await had(t,head)
    if(done)return done
    if(!Object.hasOwn(head.bookmarks,name))throw new CommitError('gone','没有书签 '+name)
    return put(t,head,pointOf(head.bookmarks[name]))
   })
   return out
  },true)
  return name===undefined?run():this.#turns.run(name,run)
 }
 // 读出一个导出固定点的全部记录，可以从头再来。
 async records(job,sink){
  const head=await this.#w.reader.head()
  if(!Object.hasOwn(head.exports,job))throw new CommitError('gone','没有导出 '+job)
  if(this.#reads.has(job))throw new CommitError('busy','正在读这个导出')
  let done
  const r={stop:false,done:new Promise(go=>{done=go})}
  const check=()=>{if(r.stop)throw stopped('导出取消了')}
  this.#reads.set(job,r)
  try{return await this.#guard(null,()=>stream(new Reader(this.#w.link,this.#w.world,{gate:check}),head.exports[job],async b=>{await sink(b);check()}))}
  finally{this.#reads.delete(job);done()}
 }
 // 导出写完了或者取消了。先停下正在读的，再解除固定。done 是文件已经完整交出去了，同一个事务里记下导出到了哪个提交。
 async unpin(job,{done=false}={}){
  const r=this.#reads.get(job),time=String(this.#w.now())
  if(r){r.stop=true;await r.done}
  await this.#refs(HS,(t,head)=>{
   const {[job]:old,...exports}=head.exports
   if(!old)return head
   t.delete('staging',[this.#w.world,job])
   // 导出旧恢复点不算把后来的也导出了。
   const newer=done&&!(head.exported?.seq>old.seq)
   return {...head,exports,...newer&&{exported:{seq:old.seq,time}}}
  })
  this.#loose=true
  this.#background()
 }
 // 不让维护动手的时候做 fn：从本世界往外搬数据用，不用往库里写固定点。
 hold(fn){return this.#run(()=>fn(this.#gate))}
}
