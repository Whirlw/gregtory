// 提交协议在真实浏览器里跑的部分：共用测试和耗时测量。由 store-commit-host.js 打包注入页面，
// 存储 Worker 用的是正式的 worker.js，打成一个脚本放在 globalThis.workerSource 里。入口是 globalThis.commits。
import * as idb from '../src/runtime/store/idb.js'
import {Store,host} from '../src/runtime/store/client.js'
import {STORES} from '../src/runtime/store/codec.js'
import {commitSuite} from './store-commit-suite.js'
import {Fake,collect,working} from './store-kit.js'
const make=()=>new Worker(URL.createObjectURL(new Blob([globalThis.workerSource],{type:'text/javascript'})))
function opened(name,options){
 const spawn=host({name,make}),s=new Store(spawn,options)
 s.window={kill:spawn.stop}
 return s
}
// 约 300 字节的一条记录，数字随轮次变。
const small=(i,n,tick)=>({anchor:{x:i,y:n,z:0},...working(i+n,n%4?tick+n%4:null),hatches:[],machine:'base:press',ports:[{at:[0,0,0],credit:String(n%25),face:2,mode:1,rate:5,resource:'base:copper',served:null}],recipe:'base:pressPlate',rot:0,slots:[{produced:String(n),resource:'base:plate',stock:n%64}],stopped:false})
async function world(name,records){
 await idb.drop(name)
 const s=opened(name),f=new Fake('w').start(),change=n=>{f.step(20);for(let i=0;i<records;i++)f.put('machine/'+i,small(i,n,f.tick));return f.take(256*1024)}
 await s.create('w',f.take())
 return {s,f,change,async end(){await s.release();s.close();s.window.kill();await idb.drop(name)}}
}
globalThis.commits={
 suite:()=>commitSuite({async prepare(n){
  const name='store-commits-'+n,all=[]
  await idb.drop(name)
  return {
   store(options){const s=opened(name,options);all.push(s);return s},
   async count(world){const db=await idb.open(name,STORES),keys=await db.tx('blobs','readonly',t=>t.keys('blobs',[world]));db.close();return {blobs:keys.length}},
   async finish(){for(const s of all){s.close();s.window.kill()};await idb.drop(name)}
  }
 }}),
 // 一批 records 条，每隔 gap 毫秒来一批（0 是一批接一批），共 runs 批。从交出字节量到确认。
 async timing({records,runs,gap}){
  const {s,f,change,end}=await world('store-commits-timing',records),times=[]
  let bytes=0
  for(let n=0;n<runs;n++){
   // 造数据的时间不算，也不占间隔。
   const t=change(n),due=performance.now()+gap
   bytes=t.parts.reduce((n,c)=>n+c.length,0)
   const start=performance.now()
   await s.commit(t)
   times.push(performance.now()-start)
   if(gap)await new Promise(go=>setTimeout(go,Math.max(0,due-performance.now())))
  }
  const start=performance.now(),{text}=await collect(x=>s.load(x)),load=performance.now()-start,{durability}=await s.check()
  await end()
  return {bytes,times,durability,load,right:text===f.text}
 },
 // 长跑：size 台机器，每批随机改 change 台，每隔 gap 毫秒一批，自己压实和回收。
 async keeping({size,change,batches,gap}){
  const {s,f,change:fill,end}=await world('store-commits-keeping',size),times=[],count=async()=>{
   const db=await idb.open('store-commits-keeping',STORES),rows=await db.tx(['blobs','journal'],'readonly',async t=>[await t.scan('blobs',['w']),(await t.keys('journal',['w'])).length])
   db.close()
   return {pages:rows[0].length,bytes:rows[0].reduce((n,[,p])=>n+p.length,0),journal:rows[1]}
  }
  let sent=0,peak={pages:0,bytes:0,journal:0},seed=7
  const random=n=>{seed=Math.imul(seed,1103515245)+12345>>>0;return (seed>>>8)%n}
  await s.commit(fill(0))
  const base=await count()
  for(let n=1;n<=batches;n++){
   f.step(100)
   for(let i=0;i<change;i++){const k=random(size);f.put('machine/'+k,small(k,n,f.tick))}
   const t=f.take(256*1024),due=performance.now()+gap,start=performance.now()
   sent+=t.parts.reduce((n,c)=>n+c.length,0)
   await s.commit(t)
   times.push(performance.now()-start)
   if(gap)await new Promise(go=>setTimeout(go,Math.max(0,due-performance.now())))
   if(n%20===0){const c=await count();for(const k in peak)peak[k]=Math.max(peak[k],c[k])}
  }
  const stats=await s.idle()
  let at=performance.now()
  const {text}=await collect(x=>s.load(x)),load=performance.now()-at
  at=performance.now()
  await s.compact()
  const compact=performance.now()-at
  at=performance.now()
  await s.collect()
  const sweep=performance.now()-at,last=await count()
  await end()
  return {sent,times,stats,base,peak,last,load,compact,sweep,right:text===f.text}
 }
}
