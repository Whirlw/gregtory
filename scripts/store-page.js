// 存储测试和探针在浏览器里跑的部分，由 store-host.js 打成一个脚本注入页面。页面里的入口是 globalThis.store，
// 同一份脚本也能放进 Worker，用 store.inWorker(方法名,...参数) 调。
import * as idb from '../src/runtime/store/idb.js'
import {hash} from '../src/runtime/store/hash.js'
import {suite} from './store-suite.js'
const pages='blobs',heads='heads'
const key=(...n)=>n.map(n=>String(n).padStart(8,'0')).join('/')
// 可重现又压不动的内容：xorshift32。
function noise(size,seed){
 const words=new Uint32Array(size/4)
 let x=seed*2654435761>>>0||1
 for(let i=0;i<words.length;i++){x^=x<<13;x^=x>>>17;x^=x<<5;words[i]=x}
 return new Uint8Array(words.buffer)
}
const failed=async(p)=>p.then(value=>({value}),e=>({reason:e.reason,cause:e.cause?.name}))
const api={
 suite:()=>suite(idb,'store-suite'),
 hashes:(text,sizes)=>[text.map(t=>hash(t)),sizes.map(n=>{
  const b=new Uint8Array(n)
  for(let i=0,x=n;i<n;i++){x=Math.imul(x,1103515245)+12345>>>0;b[i]=x>>>16}
  return hash(b)
 })],
 // 一直写到配额拦住，再看拦住的那一批有没有留下东西。
 async quota(size){
  const name='store-quota'
  await idb.drop(name)
  const db=await idb.open(name,[pages])
  let n=0,r
  do{r=await failed(db.tx(pages,'readwrite',t=>{for(let i=0;i<4;i++)t.put(pages,key(n,i),noise(size,n*4+i+1))}));n++}while(!r.reason&&n<200)
  const keys=await db.tx(pages,'readonly',t=>t.keys(pages,{}))
  db.close()
  await idb.drop(name)
  return {...r,batches:n,left:keys.length}
 },
 // 连接被浏览器断开：lost 开一条连接等着，外面清除网站数据，lostResult 报告看到了什么。
 async lost(){
  const name='store-lost',seen={closed:false}
  const db=await idb.open(name,[pages],{onclose:()=>{seen.closed=true}})
  globalThis.lostResult=async()=>({...seen,after:await failed(db.tx(pages,'readonly',t=>t.keys(pages,{})))})
 },
 async environment(){
  const within=(p,ms=3000)=>Promise.race([p,new Promise(go=>setTimeout(go,ms,'没有回应'))]).catch(e=>e.name)
  const s=navigator.storage
  return {
   agent:navigator.userAgent,origin:location.origin,secure:isSecureContext,
   locks:navigator.locks?await within(navigator.locks.request('store-probe',{ifAvailable:true},l=>!!l)):false,
   estimate:s?.estimate?await within(s.estimate().then(({usage,quota})=>({usage,quota}))):null,
   persisted:s?.persisted?await within(s.persisted()):null,
   persist:s?.persist?await within(s.persist()):null
  }
 },
 // 提交耗时：一批写 total 字节，切成 page 大小的页，加一条提交头。从发起事务量到 complete，内容事先备好。
 // 键在 16 批里循环覆盖，库的大小有上限。gap 是两批之间歇多久（毫秒），0 是一批接一批压满。
 async timing({page,total,durability,count,gap}){
  const name='store-timing'
  await idb.drop(name)
  const db=await idb.open(name,[pages,heads]),times=[],n=total/page
  const data=Array.from({length:n},(_,i)=>noise(page,i+1))
  let mode
  for(let b=0;b<count+5;b++){
   const start=performance.now()
   mode=await db.tx([pages,heads],'readwrite',t=>{
    for(let i=0;i<n;i++)t.put(pages,key(b%16,i),data[i])
    t.put(heads,'head',{seq:b})
    return t.durability
   },{durability})
   // 头几批含建库和预热，不计。
   if(b>=5)times.push(performance.now()-start)
   if(gap)await new Promise(go=>setTimeout(go,gap))
  }
  db.close()
  await idb.drop(name)
  return {mode:mode??'不报告',times}
 },
 // 强杀测试：从已有的提交头接着一批批写，每批确认后通知外面，直到进程被杀。
 async writer({name,page,count,durability}){
  const db=await idb.open(name,[pages,heads])
  let seq=(await db.tx(heads,'readonly',t=>t.get(heads,'head')))?.seq??0
  for(;;){
   seq++
   const data=Array.from({length:count},(_,i)=>noise(page,seq*64+i))
   const digests=data.map(d=>hash(d))
   await db.tx([pages,heads],'readwrite',t=>{
    data.forEach((d,i)=>t.add(pages,key(seq,i),d))
    t.put(heads,'head',{seq})
    t.put(heads,key(seq),digests)
   },{durability})
   globalThis.acked(seq)
  }
 },
 // 重开之后查：提交头之前的每批都完整，之后的一页也没有。
 async audit({name,count}){
  const db=await idb.open(name,[pages,heads])
  const r=await db.tx([pages,heads],'readonly',async t=>({head:await t.get(heads,'head'),lists:await t.scan(heads,'0'),keys:await t.keys(pages,{})}))
  const seq=r.head?.seq??0,problems=[]
  if(r.lists.length!==seq)problems.push(`提交头 ${seq}，批清单 ${r.lists.length}`)
  if(r.keys.length!==seq*count)problems.push(`提交头 ${seq}，应有 ${seq*count} 页，实有 ${r.keys.length}`)
  for(const [k,digests] of r.lists){
   const got=await db.tx(pages,'readonly',t=>t.scan(pages,k+'/'))
   if(got.map(([,d])=>hash(d)).join()!==digests.join())problems.push('批 '+k+' 的内容不对')
  }
  db.close()
  return {seq,problems}
 },
 drop:name=>idb.drop(name),
 async inWorker(method,...args){
  const worker=new Worker(URL.createObjectURL(new Blob([globalThis.storeSource],{type:'text/javascript'})))
  try{
   return await new Promise((ok,no)=>{
    worker.onmessage=({data})=>data.error?no(Error(data.error)):ok(data.value)
    worker.onerror=e=>no(Error(e.message||'Worker 启动失败'))
    worker.postMessage([method,args])
   })
  }finally{worker.terminate()}
 }
}
if(globalThis.document)globalThis.store=api
else onmessage=async({data:[method,args]})=>postMessage(await api[method](...args).then(value=>({value}),e=>({error:e.message})))
