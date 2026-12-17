// IndexedDB 后端，接口见 backend.js。页面和 Worker 里都能用。
import {StoreError,blame,bounds,checkKey,compare,inactive} from './backend.js'
const full=e=>e?.name==='QuotaExceededError'
// [from,to) 换成 IDBKeyRange：undefined 是全部，null 是空区间（bound 遇到空区间会抛错）。
function span(range){
 const [from,to]=bounds(range)
 if(from===null)return to===null?undefined:IDBKeyRange.upperBound(to,true)
 if(to===null)return IDBKeyRange.lowerBound(from)
 return compare(from,to)<0?IDBKeyRange.bound(from,to,false,true):null
}
// open 和 drop 的共同部分。被阻塞时先失败，请求仍排着队，真正做完才兑现 free。
function request(make,upgrade,done){
 return new Promise((ok,no)=>{
  let r,free
  try{r=make()}catch(e){return no(new StoreError('unknown',e))}
  if(upgrade)r.onupgradeneeded=()=>upgrade(r.result)
  r.onblocked=()=>{
   const e=new StoreError('blocked')
   e.free=new Promise(go=>{free=go})
   no(e)
  }
  r.onsuccess=()=>{
   if(!free)return done(r.result,ok,no)
   r.result?.close()
   free()
  }
  r.onerror=()=>{
   free?.()
   // VersionError：库的版本比要求的高，是旧代码开了新库。
   const name=r.error?.name
   no(new StoreError(full(r.error)?'quota':name==='AbortError'||name==='VersionError'?'abort':'unknown',r.error))
  }
 })
}
export function open(name,stores,{version=1,onversionchange,onclose}={}){
 const upgrade=db=>{for(const s of stores)if(!db.objectStoreNames.contains(s))db.createObjectStore(s)}
 return request(()=>indexedDB.open(name,version),upgrade,(db,ok,no)=>{
  // 改了仓库名单却没有加版本号。
  const missing=stores.filter(s=>!db.objectStoreNames.contains(s))
  if(missing.length){db.close();return no(new StoreError('abort',Error('缺仓库 '+missing)))}
  db.onversionchange=()=>onversionchange?onversionchange():db.close()
  db.onclose=()=>onclose?.()
  ok({tx:(...a)=>run(db,...a),close:()=>db.close()})
 })
}
export const drop=name=>request(()=>indexedDB.deleteDatabase(name),null,(_,ok)=>ok())
function run(db,stores,mode,fn,options){
 return new Promise((ok,no)=>{
  let tx
  try{tx=db.transaction(stores,mode,options)}
  catch(e){return no(new StoreError(e.name==='InvalidStateError'?'closed':'abort',e))}
  // 含义见 backend.js 的 blame。
  let failed,cause,settled=false
  tx.oncomplete=()=>{
   if(settled&&!cause)return ok(value)
   no(new StoreError('unknown',cause??inactive()))
   settled=true
  }
  tx.onabort=()=>{
   const e=blame(failed,cause)
   if(full(tx.error)||full(failed))no(new StoreError('quota',tx.error??failed))
   // 请求失败或回调抛错，都发生在提交之前。已经要求提交之后的其他错误（磁盘错误、连接被断开）：
   // 规范说没写进去，但浏览器可能落盘之后才出错，按不知道处理。
   else no(new StoreError(e?'abort':'unknown',e??tx.error))
   settled=true
  }
  let value
  const stop=e=>{
   if(settled)return
   settled=true
   cause=e??Error('abort')
   // 已经在提交或回滚时 abort 抛错，由上面两个事件定结果。
   try{tx.abort()}catch{}
  }
  const finish=v=>{
   if(settled)return
   if(failed)return stop(failed)
   value=v
   // 不等浏览器发现没有后续请求。事务不在活动状态时 commit 抛错，说明回调等了别的东西。
   try{tx.commit()}catch{return stop(inactive())}
   settled=true
  }
  // AbortError 是事务回滚的结果，不是原因。
  const t=new Transaction(tx,e=>{if(e.name!=='AbortError')failed??=e})
  new Promise(go=>go(fn(t))).then(finish,stop)
 })
}
// 游标还没走完。
const more=Symbol()
// 失败已经由事务的结果报出，回调没等这一条时不再冒出未处理的拒绝。
const quiet=p=>{p.catch(()=>{});return p}
class Transaction{
 #tx
 #fail
 constructor(tx,fail){this.#tx=tx;this.#fail=fail}
 get durability(){return this.#tx.durability}
 // 请求没能发出去（键不对、值不能克隆）和请求失败一样，都要让事务回滚，回调没等它也不能漏掉。
 #ask(store,make,next=r=>r.result){
  return new Promise((ok,no)=>{
   const fail=e=>{this.#fail(e);no(e)}
   try{
    const r=make(this.#tx.objectStore(store))
    if(!r)return ok()
    r.onsuccess=()=>{const v=next(r);if(v!==more)ok(v)}
    r.onerror=()=>fail(r.error)
   // 事务已经结束时，取仓库报的是 InvalidStateError。
   }catch(e){fail(e.name==='InvalidStateError'?inactive():e)}
  })
 }
 get(store,key){return quiet(this.#ask(store,s=>s.get(checkKey(key))))}
 put(store,key,value){return quiet(this.#ask(store,s=>s.put(value,checkKey(key))).then(()=>{}))}
 add(store,key,value){return quiet(this.#ask(store,s=>s.add(value,checkKey(key))).then(()=>{}))}
 delete(store,key){return quiet(this.#ask(store,s=>s.delete(checkKey(key))))}
 clear(store,range){
  return quiet(this.#ask(store,s=>{
   const r=span(range)
   return r===null?null:r?s.delete(r):s.clear()
  }))
 }
 keys(store,range,options){return quiet(this.#list(store,range,false,options))}
 scan(store,range,options){return quiet(this.#list(store,range,true,options))}
 async #list(store,range,values,{limit,reverse=false}={}){
  const list=(make,next)=>this.#ask(store,s=>{
   const r=span(range)
   // getAll 把 0 当成不限。
   return r===null||limit===0?null:make(s,r)
  },next)
  if(reverse){
   const out=[]
   return await list((s,r)=>values?s.openCursor(r,'prev'):s.openKeyCursor(r,'prev'),({result:at})=>{
    if(at)out.push(values?[at.key,at.value]:at.key)
    if(!at||out.length===limit)return out
    at.continue()
    return more
   })??[]
  }
  const keys=list((s,r)=>s.getAllKeys(r,limit))
  if(!values)return await keys??[]
  const [k=[],v]=await Promise.all([keys,list((s,r)=>s.getAll(r,limit))])
  return k.map((k,i)=>[k,v[i]])
 }
}
