// 存储 Worker 的主体：从一个端口收命令，回结果。一个端口同一时间只开一个世界。提交和打开一条一条做，
// 维护、书签、导出和世界目录自己管自己的先后，不挡提交。消息格式见 docs/architecture/open-world-store.md。
// 后端、频道、锁和计时器都从外面给，node 里能直接测。
import {CommitError,isRef,isSeq} from './codec.js'
import {Link} from './link.js'
import {Presence} from './presence.js'
import {Reader,load,stream} from './restore.js'
import {Writer,acquire} from './commit.js'
import {Keeper} from './keep.js'
import {diagnose} from './diagnose.js'
import {copy,label,labelOf,list,marksOf,measure,remove,tidy} from './worlds.js'
// 记录流最多有几片发出去了、对方还没处理完。
const WINDOW=4
// Error 不能带着自己的字段过端口，拆成普通对象。
const plain=e=>({code:e.code??e.reason??'bug',message:e.message,place:e.place,published:e.published,freed:e.freed})
const point=h=>({world:h.world,epoch:h.epoch,state:h.state,held:h.held,seq:h.seq,tick:h.tick,batch:h.batch,digest:h.digest})
export class Service{
 #queue=Promise.resolve()
 #writer=null
 #reader=null
 #keeper=null
 #port
 #closed=false
 #auto
 #side=new Set()
 #more=new Map()
 // auto 为假就不在发布之后自己维护，只有测试这么用：断点要数得准。
 constructor({open,name='factory.open',channel,locks,wait,now,auto=true},port){
  this.#auto=auto
  this.link=new Link(open,name,now)
  this.presence=new Presence({channel,locks,wait,lost:()=>this.#notice()})
  this.#port=port
  port.onmessage=({data})=>{
   const {id,op,args}=data
   if(op==='more')return this.#more.get(args.id)?.(args.stop)
   const now=Object.hasOwn(Service.#aside,op)
   const run=async()=>{
    try{
     if(this.#closed||!now&&!Object.hasOwn(Service.#ops,op))throw new CommitError('state','不认识的命令 '+op)
     const value=await (now?Service.#aside:Service.#ops)[op].call(this,args??{},id)
     port.postMessage({id,value})
    }catch(e){
     if(e.code==='lost'&&this.#writer?.lost)this.#quit()
     port.postMessage({id,error:plain(e)})
    }
   }
   if(now){const p=run().finally(()=>this.#side.delete(p));this.#side.add(p)}
   else this.#queue=this.#queue.then(run)
  }
 }
 #quit(){
  if(this.#writer)this.presence.drop(this.#writer.world)
  return this.#keeper?.stop()
 }
 // 别的窗口说接管了，查头确认之后主动告诉模拟一侧，不用等下一次写才发现。
 #notice(){
  this.#queue=this.#queue.then(async()=>{
   const w=this.#writer
   if(!w||w.lost)return
   await w.check().catch(()=>{})
   if(w.lost){this.#quit();this.#port.postMessage({event:'lost',world:w.world,epoch:w.epoch})}
  })
 }
 #need(){
  if(!this.#writer)throw new CommitError('readonly','没有写权')
  return this.#writer
 }
 #keep(){this.#need();return this.#keeper}
 #use(world,writer){
  this.#keeper?.stop()
  this.#writer=writer
  this.#reader=writer?.reader??new Reader(this.link,world)
  this.#keeper=writer&&new Keeper(writer,{beat:()=>this.#beat(),broken:e=>this.#port.postMessage({event:'damaged',world,epoch:writer.epoch,error:plain(e)})})
 }
 // 维护可能做很久，让对方知道这边还活着。
 #beat(){if(!this.#closed)this.#port.postMessage({event:'alive'})}
 #free(){if(this.#writer&&!this.#writer.lost)throw new CommitError('state','还开着世界 '+this.#writer.world)}
 // 记录流的出口：每片发出去，对方处理完回一声，最多 WINDOW 片在路上。对方说不要了就停下。
 async #pipe(id,run){
  let open=0,wake=()=>{},stop=false
  this.#more.set(id,enough=>{open--;stop||=enough;wake()})
  try{
   return await run(async bytes=>{
    this.#port.postMessage({id,chunk:bytes.buffer},[bytes.buffer])
    for(open++;open>=WINDOW&&!this.#closed&&!stop;)await new Promise(go=>{wake=go})
    if(stop||this.#closed)throw new CommitError('stopped','对方不要了')
   })
  }finally{this.#more.delete(id)}
 }
 // 从哪里读：{job} 是导出，{name} 是书签，{seq} 是一个提交，{root,seq} 是诊断给出的边界，都不写是现在的头。
 async #point(world,{job,name,seq,root}){
  if(root!==undefined){
   if(!isRef(root)||!isSeq(seq))throw new CommitError('input','边界不合格式')
   return {root,seq}
  }
  const reader=new Reader(this.link,world),head=await reader.head(),from=job!==undefined?[head.exports,job]:name!==undefined?[head.bookmarks,name]:null
  if(head.state!=='ready')throw new CommitError(head.state,'世界还不能用：'+head.state)
  if(!from){
   if(seq===undefined)return {root:head.root,seq:head.seq,digest:head.digest}
   for(const ref of [head.root,head.previous])if(ref&&seq<=head.seq&&(await reader.root(ref)).seq<=seq)return {root:ref,seq}
   throw new CommitError('gone',`提交 ${seq} 已经不能单独恢复`)
  }
  if(!Object.hasOwn(...from))throw new CommitError('gone','没有固定点 '+from[1])
  const {root:ref,base,seq:at,digest}=from[0][from[1]]
  return {root:ref,base,seq:at,digest}
 }
 // 没有写权时读一个没有自己固定住的边界。途中别的窗口可能压实、回收，指向它的引用变了就不算损坏。
 async #loose(world,from,fn,tries=3){
  const head=()=>new Reader(this.link,world).heads().then(({head:h})=>JSON.stringify(h&&[h.state,h.root,h.previous,h.bookmarks,h.exports]))
  for(let n=1;;n++){
   const was=await head()
   try{return await fn(await this.#point(world,from))}
   catch(e){
    if(!e.place||await head()===was)throw e
    if(n===tries)throw new CommitError('moved','读的途中换了快照')
   }
  }
 }
 static #ops={
  async create({world,request,tick,count,adopt,label}){
   this.#free()
   const w=await Writer.create(this.link,world,{request,tick,count,adopt,label})
   this.#use(world,w)
   this.presence.hold(world,w.epoch)
   return point(w.head)
  },
  async open({world,write=false,force,expect}){
   this.#free()
   this.#use(world,null)
   if(!write)return {...point(await this.#reader.head()),writing:false}
   const {writer,head}=await acquire(this.link,this.presence,world,{force,expect})
   if(writer)this.#use(world,writer)
   return {...point(head),writing:!!writer}
  },
  async resume({world,epoch}){
   this.#free()
   const w=await Writer.resume(this.link,world,epoch)
   this.#use(world,w)
   if(w.lost)throw w.gone()
   this.presence.hold(world,epoch)
   return point(w.head)
  },
  async check(){
   if(!this.#reader)throw new CommitError('state','没有打开世界')
   const w=this.#writer,head=w?await w.check():await this.#reader.head()
   if(w?.lost)throw new CommitError('lost','写权已经不在这个窗口')
   return {...point(head),durability:this.link.durability}
  },
  async load(_,id){
   if(!this.#reader)throw new CommitError('state','没有打开世界')
   const reader=this.#reader,head=await reader.head()
   const now=async()=>{
    const h=await reader.head()
    if(this.#writer&&(h.epoch!==this.#writer.epoch||!h.held)){this.#writer.lost=true;throw new CommitError('lost','载入途中被接管')}
    return h
   }
   try{
    const r=await this.#pipe(id,sink=>load(reader,head,sink))
    await now()
    return r
   }catch(e){
    if(!e.place)throw e
    // 读的途中换过根，旧的页可能正常回收了，不是损坏。重新来一次。
    const h=await now()
    if(h.state!=='ready')throw new CommitError(h.state,'世界已经删除')
    if(h.root.join()!==head.root.join())throw new CommitError('moved','载入途中换了快照，重新载入')
    if(this.#writer)this.#writer.damage??=e
    throw e
   }
  },
  begin(args){return this.#keep().room(()=>this.#writer.begin(args),true)},
  async page({bytes}){return {written:await this.#keep().room(()=>this.#writer.page(new Uint8Array(bytes)))}},
  seal(){return this.#keep().room(()=>this.#writer.seal())},
  async publish(args){
   const ack=await this.#keep().room(()=>this.#writer.publish(args),true)
   if(this.#auto)this.#keeper.tend()
   return ack
  },
  async settle(args){const {published,ready}=await this.#need().settle(args);return {published,ready}},
  abandon(){return this.#need().abandon()},
  // 放弃写权并关掉这个世界，之后可以 open 别的。只读的也用它关。
  async release({abandon}){
   await this.#writer?.release({abandon})
   await this.#quit()
   this.#writer=this.#reader=this.#keeper=null
  }
 }
 static #aside={
  bookmark({name,seq}){return this.#keep().bookmark(name,seq)},
  unbookmark({name}){return this.#keep().unbookmark(name)},
  async pin({request,...from}){const {job,point}=await this.#keep().pin(request,from);return {job,seq:point.seq}},
  unpin({job,done}){return this.#keep().unpin(job,{done})},
  // 导出的固定点由保管它的一侧读，别的直接读。
  records({world,from},id){
   const k=this.#writer?.world===world&&from.job!==undefined?this.#keeper:null
   return this.#pipe(id,sink=>k?k.records(from.job,sink):this.#loose(world,from,p=>stream(new Reader(this.link,world),p,sink),1))
  },
  // 搬成新世界。自己开着的世界，搬的时候不让压实和回收动手。
  async branch({world,from,to,label}){
   const run=gate=>this.#loose(world,from,p=>copy(this.link,this.presence,world,p,{to,gate,label}))
   const w=this.#writer
   return w?.world===world&&!w.lost&&!w.damage?this.#keeper.room(()=>this.#keeper.hold(run),true):run()
  },
  pause({on}){this.#keeper?.pause(on)},
  // 平时自己会做，这两个给测试和「整理存档」用。
  compact(){return this.#keep().compact()},
  collect(){return this.#keep().collect()},
  async idle(){await this.#keep().idle();return this.#keeper.stats},
  // 头上记着的固定点和最近一次导出，不翻记录。世界坏了照样以 damaged 失败。
  async about({world}){
   const {state,mode,seq,tick,time,bookmarks,exports,exported}=await new Reader(this.link,world).head()
   if(state!=='ready')throw new CommitError(state,'世界还不能用：'+state)
   return {world,mode,label:await labelOf(this.link,world),seq,tick,time,bookmarks:marksOf(bookmarks),exports:Object.entries(exports).map(([job,{seq}])=>({job,seq})),exported}
  },
  // 名签：{name,places:[{name,at:[x,y,z]}]}。change 不写就只是读。
  label({world,change}){return change?label(this.link,world,change):labelOf(this.link,world)},
  diagnose({world}){return diagnose(this.link,world)},
  async list({packs}){
   const all=await list(this.link,packs)
   // 顺手清掉删到一半和没建完的，不让人等。
   if(!this.#tidying)this.#tidying=tidy(this.link,this.presence).catch(()=>{}).finally(()=>{this.#tidying=null})
   return all
  },
  measure({world}){return measure(this.link,world)},
  async remove({world,force}){
   if(this.#writer?.world===world&&!this.#writer.lost)throw new CommitError('state','先关掉这个世界')
   return remove(this.link,this.presence,world,{force})
  },
  async tidy(){await this.#tidying;return tidy(this.link,this.presence)}
 }
 #tidying=null
 async close(){
  this.#closed=true
  for(const go of this.#more.values())go()
  await this.#quit()
  await this.#queue
  await Promise.all([...this.#side,this.#tidying])
  this.presence.close()
  await this.link.close()
  this.#port.close()
 }
}
