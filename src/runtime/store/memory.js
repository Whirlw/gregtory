// 内存后端，接口见 backend.js，只给 node 里的测试用。Disk 是一块盘，client() 是盘上的一个进程（一个窗口），
// 进程可以单独被杀，盘上已提交的内容留着。事务的时序照 IndexedDB 来：请求排队执行，结果各在一个宏任务里送达，
// 送达后的微任务跑完还没有新请求就自己提交。
import {StoreError,blame,bounds,checkKey,compare,inactive} from './backend.js'
// 断点的种类，和每种故障能落在哪些断点上。含义见 Client.fault。
const faults={abort:['read','write','commit'],quota:['read','write','commit'],full:['write','commit'],lost:['commit','ack'],kill:['read','write','commit','ack'],hold:['read','write','commit','ack']}
// 微任务全部跑完之后、下一个宏任务之前。浏览器在这个时刻让事务失活。
const drained=f=>queueMicrotask(()=>process.nextTick(f))
const macrotask=()=>new Promise(go=>setImmediate(go))
const error=(name,text)=>new DOMException(text??name,name)
const quiet=p=>{p.catch(()=>{});return p}
const gone=Symbol()
const size=v=>typeof v==='string'?v.length*2:v?.byteLength??(v&&typeof v==='object'?Object.entries(v).reduce((n,[k,v])=>n+size(k)+size(v),0):8)
// 键可以是数组，所以用 JSON 文本当 Map 的键。存进来的键和值不再改动。
const id=JSON.stringify
class Table{
 rows=new Map()
 bytes=0
 #keys=null
 has(key){return this.rows.has(id(key))}
 get(key){return this.rows.get(id(key))?.[1]}
 set(key,value){
  if(this.has(key))this.bytes-=size(key)+size(this.get(key))
  else this.#keys=null
  this.rows.set(id(key),[key,value])
  this.bytes+=size(key)+size(value)
 }
 delete(key){
  if(!this.has(key))return
  this.bytes-=size(key)+size(this.get(key))
  this.rows.delete(id(key))
  this.#keys=null
 }
 get keys(){return this.#keys??=[...this.rows.values()].map(([k])=>k).sort(compare)}
 copy(){
  const t=new Table()
  t.rows=new Map(this.rows)
  t.bytes=this.bytes
  return t
 }
}
// seed：并发事务之间的先后按种子打乱，同一种子同一串操作得到同一种交错；不写就按先来后到。
// quota：字节数，可以随时改 disk.quota。只拦让占用变大的事务，缺省在提交时才报；early 为真就在装不下的那个写请求上报。
// full：盘满得什么都写不进去，删除和原样覆写也不行，真实的浏览器里这样报过。'write' 是每个写请求都失败，'commit' 是
// 请求都成功、提交时才失败，null 是没有满。
export class Disk{
 #databases=new Map()
 #transactions=new Set()
 #state
 #busy=false
 commits=0
 full=null
 constructor({seed,quota=Infinity,early=false}={}){this.#state=seed;this.quota=quota;this.early=early}
 client(){return new Client(this)}
 get usage(){
  let n=0
  for(const {stores} of this.#databases.values())for(const t of stores.values())n+=t.bytes
  return n
 }
 // 已提交的内容：{仓库:[[键,值]…]}，键有序。没有这个库是 undefined。
 dump(name){
  const db=this.#databases.get(name)
  return db?.version?Object.fromEntries([...db.stores].map(([s,t])=>[s,structuredClone(t.keys.map(k=>[k,t.get(k)]))])):undefined
 }
 // 已提交的内容另存一块盘，没有连接，没有正在进行的事务。
 copy(options){
  const d=new Disk({quota:this.quota,early:this.early,...options})
  for(const [name,{version,stores}] of this.#databases){
   const db=d.database(name)
   db.version=version
   for(const [s,t] of stores)db.stores.set(s,t.copy())
  }
  return d
 }
 // 弄坏一条：change 收到旧值，返回新值；不写 change 就是丢了。
 damage(name,store,key,change){
  const t=this.#databases.get(name)?.stores.get(store)
  if(!t?.has(key))throw Error('没有 '+id([name,store,key]))
  if(change)t.set(key,structuredClone(change(structuredClone(t.get(key)))))
  else t.delete(key)
 }
 // 以下给 Client 和 Transaction 用。
 database(name){
  let db=this.#databases.get(name)
  // 版本 0 是还没有这个库。queue 让同一个库的打开和删除一个一个来。
  if(!db)this.#databases.set(name,db={version:0,stores:new Map(),links:new Set(),queue:Promise.resolve(),wake:null})
  return db
 }
 add(t){this.#transactions.add(t)}
 remove(t){
  this.#transactions.delete(t)
  this.release(t.link)
  this.pump()
 }
 lose(link){for(const t of [...this.#transactions])if(t.link===link)t.lose()}
 // 连接要等自己的事务都做完才算真正关掉。
 release(link){
  if(!link.closing||[...this.#transactions].some(t=>t.link===link))return
  link.db.links.delete(link)
  if(!link.db.links.size)link.db.wake?.()
 }
 // 每个宏任务只走一步，等它引出的微任务跑完再挑下一步。
 pump(){
  if(this.#busy)return
  const all=[...this.#transactions]
  const next=all.filter((t,i)=>!t.live&&!t.held&&!all.some((o,j)=>t.after(o,j<i)))
  if(!next.length)return
  let i=0
  if(this.#state!==undefined){
   this.#state=Math.imul(this.#state,1103515245)+12345>>>0
   i=(this.#state>>>16)%next.length
  }
  this.#busy=true
  setImmediate(()=>{
   next[i].step()
   drained(()=>{next[i].live=false;this.#busy=false;this.pump()})
  })
 }
}
// 盘上的一个进程，open 和 drop 就是后端接口。
class Client{
 // 走过的断点 {kind,stores,key}，按发生顺序。读写请求执行前是 read、write，提交前是 commit，提交后送达结果前是 ack。
 // 只读事务没有 commit 和 ack。升级和删库也各有一个 commit 和 ack。
 points=[]
 dead=false
 #disk
 #faults=[]
 #victims=new Set()
 constructor(disk){this.#disk=disk}
 // 从现在起第 n 个（从 1 数）符合 on 的断点出事。on 是种类、种类数组或判断函数，不写就是这种故障能用的全部种类。
 //  abort  没有写进去，调用方得到 abort
 //  quota  空间不足，没有写进去
 //  full   同上，而且从此盘一直是满的，见 Disk.full，把它改回 null 才能再写
 //  lost   调用方得到 unknown：落在 commit 上是没有写进去，落在 ack 上是已经写进去
 //  kill   进程被杀：没提交的全部丢掉，之后一切操作以 closed 失败，不再影响盘
 //  hold   停在这里，f.release() 之后才继续，别的事务照常走
 // 返回 f，触发后 f.point 是那个断点，f.hit 兑现。
 fault({on,n=1,how}){
  const allowed=faults[how],match=matcher(on??allowed)
  if(!allowed||typeof on!=='function'&&[on??allowed].flat().some(k=>!allowed.includes(k)))throw Error('故障 '+how+' 不能落在 '+on)
  const f={how,allowed,match,n,point:null}
  f.hit=new Promise(go=>{f.fire=go})
  f.released=new Promise(go=>{f.release=go})
  this.#faults.push(f)
  return f
 }
 // 经过一个断点，返回落在上面的故障。
 pass(point){
  this.points.push(point)
  const hits=this.#faults.filter(f=>f.match(point)&&--f.n===0)
  this.#faults=this.#faults.filter(f=>f.n>0)
  for(const f of hits){
   if(!f.allowed.includes(point.kind))throw Error('故障 '+f.how+' 不能落在 '+point.kind)
   f.point=point
   f.fire()
   if(f.how==='full')this.#disk.full=point.kind
  }
  return hits[0]
 }
 kill(){
  if(this.dead)return
  this.dead=true
  for(const v of [...this.#victims])v()
 }
 // 进程被杀时要收尾的东西，返回取消登记的函数。
 watch(f){this.#victims.add(f);return ()=>this.#victims.delete(f)}
 // 和 idb.js 导出的函数一样，可以拆出来单独传。
 open=(name,stores,options={})=>this.#request(name,stores,options)
 drop=name=>this.#request(name,[],{version:0})
 #request(name,stores,{version=1,onversionchange,onclose}){
  const db=this.#disk.database(name)
  return new Promise((ok,no)=>{
   const closed=()=>no(new StoreError('closed'))
   if(this.dead)return closed()
   const killed=new Promise(go=>this.watch(()=>{closed();go()}))
   const job=async()=>{
    await macrotask()
    let free
    if(version&&db.version>version)return no(new StoreError('abort',error('VersionError','现有版本 '+db.version)))
    if(db.version!==version){
     for(const l of [...db.links])if(!l.closing)l.change()
     await macrotask()
     if(db.links.size){
      const e=new StoreError('blocked')
      e.free=new Promise(go=>{free=go})
      no(e)
      await Promise.race([killed,new Promise(go=>{db.wake=go})])
      db.wake=null
     }
     for(const kind of ['commit','ack']){
      if(this.dead)return
      let f=this.pass({kind,stores})
      if(kind==='commit'&&this.#disk.full)f={how:'quota'}
      if(f?.how==='hold')await Promise.race([killed,f.released])
      if(f?.how==='kill')this.kill()
      if(this.dead)return
      if(f&&f.how!=='hold'){free?.();return no(new StoreError(f.how==='lost'?'unknown':f.how,error('UnknownError')))}
      if(kind==='commit'){
       if(!version)db.stores.clear()
       for(const s of stores)if(!db.stores.has(s))db.stores.set(s,new Table())
       db.version=version
      }
     }
    }
    if(this.dead)return
    if(free)return free()
    if(!version)return ok()
    const missing=stores.filter(s=>!db.stores.has(s))
    if(missing.length)return no(new StoreError('abort',Error('缺仓库 '+missing)))
    const link=new Link(this.#disk,this,db,onversionchange)
    db.links.add(link)
    // 浏览器强行断开：测试里直接调 link.lose()。
    link.onclose=onclose
    ok(link)
   }
   db.queue=db.queue.then(job)
  })
 }
}
const matcher=on=>typeof on==='function'?on:p=>[on].flat().includes(p.kind)
class Link{
 closing=false
 constructor(disk,client,db,change){
  Object.assign(this,{disk,client,db,change:change??(()=>this.close())})
  client.watch(()=>this.close())
 }
 close(){
  this.closing=true
  this.disk.release(this)
 }
 // 连接被浏览器强行断开：没提交的事务回滚，已提交没送达的不知道结果。
 lose(){
  if(this.closing)return
  this.close()
  this.disk.lose(this)
  this.onclose?.()
 }
 tx(stores,mode,fn,options){
  return new Promise((ok,no)=>{
   stores=[stores].flat()
   if(this.client.dead||this.closing)return no(new StoreError('closed',error('InvalidStateError')))
   if(!stores.length)return no(new StoreError('abort',error('InvalidAccessError')))
   if(stores.some(s=>!this.db.stores.has(s)))return no(new StoreError('abort',error('NotFoundError')))
   new Transaction(this,stores,mode==='readwrite',fn,options,ok,no)
  })
 }
}
// t 的方法见 backend.js，其余给 Disk 用。
class Transaction{
 live=true
 held=false
 committed=0
 #stores
 #write
 #ok
 #no
 #queue=[]
 // 仓库 → 键的 JSON → [键,新值]，gone 是删除。提交时才进盘。
 #changes=new Map()
 #over=false
 #passed=false
 #settled=false
 #value
 // 到现在为止，提交之后占用会变大多少。
 #more=0
 // 含义见 backend.js 的 blame。
 #failed
 #cause
 #unwatch
 constructor(link,stores,write,fn,options,ok,no){
  this.link=link
  this.#stores=stores
  this.#write=write
  this.#ok=ok
  this.#no=no
  this.durability=options?.durability??'default'
  this.#unwatch=link.client.watch(()=>{this.#close();no(new StoreError('closed'))})
  link.disk.add(this)
  new Promise(go=>go(fn(this))).then(v=>this.#finish(v),e=>this.#stop(e??Error('abort')))
  drained(()=>{this.live=false;link.disk.pump()})
 }
 // 要不要等 o 先走。范围重叠、有一个要写的，等先来的提交；同一条连接上，结果按提交的先后送达。
 after(o,earlier){
  if(this.committed)return o.link===this.link&&o.committed>0&&o.committed<this.committed
  return earlier&&!o.committed&&o.link.db===this.link.db&&(o.#write||this.#write)&&o.#stores.some(s=>this.#stores.includes(s))
 }
 step(){
  // 挑中之后、轮到之前可能已经被杀。
  if(this.#over)return
  const {client,disk,db}=this.link,r=this.#queue[0]
  if(!this.#passed&&(r||this.#write)){
   const point=r?{kind:r.kind,store:r.store,key:r.key}:{kind:this.committed?'ack':'commit',stores:this.#stores}
   let f=client.pass(point)
   if(!['kill','hold','lost'].includes(f?.how)&&disk.full&&(point.kind==='commit'?this.#changes.size:disk.full===point.kind))f={how:'quota'}
   if(f?.how==='kill')return client.kill()
   if(f?.how==='hold'){
    this.held=true
    f.released.then(()=>{this.held=false;this.#passed=true;disk.pump()})
    return
   }
   if(f?.how==='lost'){this.#close();return this.#no(new StoreError('unknown',error('UnknownError')))}
   if(f)return this.#fail(error(f.how==='quota'?'QuotaExceededError':'UnknownError'))
  }
  this.#passed=false
  if(r){
   let v
   try{v=r.run()}catch(e){return this.#fail(e)}
   if(disk.early&&r.kind==='write'&&this.#full(disk))return this.#fail(error('QuotaExceededError'))
   this.#queue.shift()
   this.live=true
   return r.ok(v)
  }
  if(this.#write&&!this.committed){
   if(this.#full(disk))return this.#fail(error('QuotaExceededError'))
   for(const [s,changes] of this.#changes){
    const t=db.stores.get(s)
    for(const [k,v] of changes.values())v===gone?t.delete(k):t.set(k,v)
   }
   this.committed=++disk.commits
   return
  }
  this.#close()
  // 回调还没做完，说明它在等事务以外的东西。
  if(!this.#settled||this.#cause)this.#no(new StoreError('unknown',this.#cause??inactive()))
  else this.#ok(this.#value)
 }
 #full(disk){return this.#more>0&&disk.usage+this.#more>disk.quota}
 lose(){
  this.#close()
  this.#no(new StoreError(this.committed?'unknown':'abort',error('AbortError')))
 }
 #close(){
  this.#over=true
  this.#unwatch()
  for(const r of this.#queue.splice(0))r.no(error('AbortError'))
  this.link.disk.remove(this)
 }
 // 回滚。让回调先看到失败的请求，它可能换一个更说明问题的错抛出来。
 #fail(e){
  const r=this.#queue.shift()
  if(r){this.#failed??=e;r.no(e)}
  this.#close()
  drained(()=>{
   const full=e.name==='QuotaExceededError'
   this.#no(new StoreError(full?'quota':'abort',full?e:blame(e,this.#cause)))
  })
 }
 #finish(v){
  if(this.#settled)return
  if(this.#failed)return this.#stop(this.#failed)
  if(!this.live)return this.#stop(inactive())
  this.#settled=true
  this.#value=v
 }
 #stop(e){
  if(this.#settled)return
  this.#settled=true
  this.#cause=e
  if(this.#over||this.committed)return
  this.#close()
  this.#no(new StoreError('abort',e))
 }
 // make 检查参数、克隆值，返回轮到它时执行的函数。没发出去的请求也算失败，回调没等它也不能漏掉。
 #ask(kind,store,key,make){
  return quiet(new Promise((ok,no)=>{
   try{
    if(this.#over||this.committed||!this.live)throw inactive()
    if(!this.#stores.includes(store))throw error('NotFoundError')
    if(kind==='write'&&!this.#write)throw error('ReadOnlyError')
    this.#queue.push({kind,store,key,run:make(),ok,no})
   }catch(e){
    this.#failed??=e
    no(e)
   }
  }))
 }
 #has(store,key){
  const change=this.#changes.get(store)?.get(id(key))
  return change?change[1]!==gone:this.link.db.stores.get(store).has(key)
 }
 #read(store,key){
  const change=this.#changes.get(store)?.get(id(key)),v=change?change[1]:this.link.db.stores.get(store).get(key)
  return v===gone?undefined:structuredClone(v)
 }
 #set(store,key,value){
  if(!this.#changes.has(store))this.#changes.set(store,new Map())
  const changes=this.#changes.get(store),t=this.link.db.stores.get(store),old=changes.has(id(key))?changes.get(id(key))[1]:t.has(key)?t.get(key):gone
  this.#more+=(value===gone?0:size(key)+size(value))-(old===gone?0:size(key)+size(old))
  changes.set(id(key),[key,value])
 }
 #span(store,[from,to]){
  const {keys}=this.link.db.stores.get(store),c=this.#changes.get(store)
  const find=k=>{
   let lo=0,hi=keys.length
   while(lo<hi){const mid=lo+hi>>1;compare(keys[mid],k)<0?lo=mid+1:hi=mid}
   return lo
  }
  const base=keys.slice(from===null?0:find(from),to===null?keys.length:find(to))
  if(!c?.size)return base
  const added=[...c.values()].filter(([k,v])=>v!==gone&&(from===null||compare(k,from)>=0)&&(to===null||compare(k,to)<0)).map(([k])=>k)
  return base.filter(k=>!c.has(id(k))).concat(added).sort(compare)
 }
 get(store,key){return this.#ask('read',store,key,()=>{key=structuredClone(checkKey(key));return ()=>this.#read(store,key)})}
 put(store,key,value){
  return this.#ask('write',store,key,()=>{
   key=structuredClone(checkKey(key))
   value=structuredClone(value)
   return ()=>this.#set(store,key,value)
  })
 }
 add(store,key,value){
  return this.#ask('write',store,key,()=>{
   key=structuredClone(checkKey(key))
   value=structuredClone(value)
   return ()=>{
    if(this.#has(store,key))throw error('ConstraintError')
    this.#set(store,key,value)
   }
  })
 }
 delete(store,key){return this.#ask('write',store,key,()=>{key=structuredClone(checkKey(key));return ()=>this.#set(store,key,gone)})}
 clear(store,range){
  return this.#ask('write',store,undefined,()=>{
   const b=bounds(range)
   return ()=>{for(const k of this.#span(store,b))this.#set(store,k,gone)}
  })
 }
 keys(store,range,{limit,reverse=false}={}){
  return this.#ask('read',store,undefined,()=>{
   const b=bounds(range)
   return ()=>{
    const keys=this.#span(store,b)
    if(reverse)keys.reverse()
    return keys.slice(0,limit)
   }
  })
 }
 scan(store,range,options){
  // 和 keys 是同一个请求，多带上值。
  return quiet(this.keys(store,range,options).then(keys=>keys.map(k=>[k,this.#read(store,k)])))
 }
}
// 先不出事跑一遍 run(client) 数断点，再从同一份内容出发，每个断点各在一块新盘上重跑一次，让它在那里出事（缺省是被杀）。
// 每次跑完再杀掉旧进程，把重新打开用的新进程交给 check(client,point,{value 或 error},disk)。返回断点列表。
// 盘满的故障在 run 结束之后解除，run(client,disk) 也可以自己解除。run 必须每次做同样的事。seed 打乱并发事务的先后。
export async function sweep(disk,run,check,{on,how='kill',seed}={}){
 const dry=disk.copy({seed}).client()
 await run(dry)
 const points=dry.points.filter(matcher(on??faults[how]))
 for(let n=1;n<=points.length;n++){
  const d=disk.copy({seed}),c=d.client(),f=c.fault({on,n,how})
  const result=await run(c,d).then(value=>({value}),error=>({error}))
  d.full=null
  if(!f.point)throw Error('第 '+n+' 个断点没有走到')
  c.kill()
  await check(d.client(),points[n-1],result,d)
 }
 return points
}
