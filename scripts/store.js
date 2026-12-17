// 存储层测试：哈希向量、内存后端的一致性和故障注入（node），再用本机 Chrome 对真实 IndexedDB 跑同一套一致性测试。
// 提交协议的测试在 store-commit*.js 和 store-writers.js，压实和回收在 store-keep.js、store-mix.js，损坏和世界目录在 store-worlds.js，
// 存储 Worker 重启、丢回执以后重做和盘满在 store-faults.js。
// node scripts/store.js [node|browser|bench]，不写就跑前两样，bench 量提交耗时。
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {hash,digest,Digest,Hasher} from '../src/runtime/store/hash.js'
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {suite} from './store-suite.js'
import vectors from '../crates/sim-core/tests/data/open/hash.json' with {type:'json'}
const only=process.argv[2]
const reason=p=>p.then(()=>'成功',e=>e.reason)

function hashes(){
 const data=n=>{
  const b=new Uint8Array(n)
  for(let i=0,x=n;i<n;i++){x=Math.imul(x,1103515245)+12345>>>0;b[i]=x>>>16}
  return b
 }
 for(const [text,want] of vectors.text)assert.equal(hash(text),want,JSON.stringify(text))
 for(const [n,want] of vectors.bytes)assert.equal(hash(data(n)),want,n+' 字节')
 for(const [records,want] of vectors.digest)assert.equal(digest(records),want,JSON.stringify(records))
 const whole=data(255)
 for(let size=1;size<40;size++){
  const h=new Hasher()
  for(let i=0;i<255;i+=size)h.update(whole.subarray(i,i+size))
  assert.equal(h.finish(),hash(whole),'每次喂 '+size)
 }
 assert.throws(()=>new Digest().add('b','').add('a',''),/order/)
 assert.throws(()=>digest([['a','1'],['a','2']]),/order/)
 console.log('哈希和摘要：与共用向量一致')
}

// 两个仓库各一条的库，n 是写到第几版。
const blank=async()=>{
 const disk=new Disk(),db=await disk.client().open('w',['heads','blobs'])
 await db.tx(['heads','blobs'],'readwrite',t=>{t.put('heads','head',0);t.put('blobs','page','0')})
 return disk
}
const versions=disk=>{const d=disk.dump('w');return [d.heads[0]?.[1],+d.blobs[0]?.[1]]}
const write=(db,n)=>db.tx(['heads','blobs'],'readwrite',async t=>{
 assert.equal(await t.get('heads','head'),n-1)
 await t.put('blobs','page',''+n)
 await t.put('heads','head',n)
},{durability:'strict'})
const twice=async c=>{const db=await c.open('w',['heads','blobs']);await write(db,1);await write(db,2);return 'done'}

async function injected(){
 // 每种故障：调用方看到什么，盘上留下什么。
 for(const [on,how,seen,left] of [
  ['read','abort','abort',0],['write','abort','abort',0],['commit','abort','abort',0],
  ['write','quota','quota',0],['commit','quota','quota',0],['write','full','quota',0],['commit','full','quota',0],
  ['commit','lost','unknown',0],['ack','lost','unknown',1],
  ['read','kill','closed',0],['write','kill','closed',0],['commit','kill','closed',0],['ack','kill','closed',1]
 ]){
  const disk=await blank(),c=disk.client(),db=await c.open('w',['heads','blobs']),f=c.fault({on,how})
  assert.equal(await reason(write(db,1)),seen,`${how}@${on} 的原因`)
  assert.equal(f.point.kind,on)
  assert.deepEqual(versions(disk),[left,left],`${how}@${on} 之后的盘`)
  if(how==='full'){assert.equal(await reason(write(db,1)),'quota','还是满的');disk.full=null}
  // 故障只发生一次；被杀的进程再也写不进去，别的进程接着用。
  assert.equal(await reason(write(db,left+1)),how==='kill'?'closed':'成功')
  if(how==='kill')assert.equal(await reason(c.open('w',['heads','blobs'])),'closed')
  const other=await disk.client().open('w',['heads','blobs'])
  await write(other,versions(disk)[0]+1)
 }
 {
  // 第 n 次、判断函数，和不合理的组合。
  const disk=await blank(),c=disk.client(),db=await c.open('w',['heads','blobs'])
  c.fault({on:'commit',n:2,how:'abort'})
  await write(db,1)
  assert.equal(await reason(write(db,2)),'abort')
  const f=c.fault({on:p=>p.store==='heads'&&p.kind==='write',how:'abort'})
  assert.equal(await reason(write(db,2)),'abort')
  assert.deepEqual(f.point,{kind:'write',store:'heads',key:'head'})
  assert.throws(()=>c.fault({on:'write',how:'lost'}))
  assert.throws(()=>c.fault({on:'ack',how:'abort'}))
 }
 {
  // 配额：只拦变大的提交，删掉一些又能写。
  const disk=new Disk(),db=await disk.client().open('w',['a'])
  const put=(k,n)=>db.tx('a','readwrite',t=>t.put('a',k,new Uint8Array(n)))
  await put('x',1000)
  disk.quota=1500
  assert.equal(await reason(put('y',1000)),'quota')
  assert.deepEqual(disk.dump('w').a.map(([k])=>k),['x'])
  await put('x',900)
  await db.tx('a','readwrite',t=>t.delete('a','x'))
  await put('y',1000)
  assert.equal(disk.usage,1002)
 }
 for(const full of ['write','commit']){
  // 盘满：纯删除、原样覆写也不行，读照常；提交时才满的，请求都成功。
  const disk=await blank(),db=await disk.client().open('w',['heads','blobs']),seen=[]
  disk.full=full
  for(const f of [t=>t.delete('heads','head'),t=>t.put('heads','head',0),t=>t.add('heads','新',1)])
   assert.equal(await reason(db.tx('heads','readwrite',async t=>{await f(t);seen.push(full)})),'quota')
  assert.equal(seen.length,full==='commit'?3:0)
  assert.equal(await db.tx('heads','readwrite',t=>t.get('heads','head')),0)
  assert.deepEqual(versions(disk),[0,0])
 }
 {
  // 装不下的那个请求自己就报，前面的照样成功，整个事务回滚；先删再写的按净增算。
  const disk=new Disk({early:true}),db=await disk.client().open('w',['a']),seen=[]
  await db.tx('a','readwrite',t=>t.put('a','x',new Uint8Array(1000)))
  disk.quota=1500
  assert.equal(await reason(db.tx('a','readwrite',async t=>{for(const k of ['p','q','r']){await t.put('a',k,new Uint8Array(200));seen.push(k)}})),'quota')
  assert.deepEqual([seen,disk.dump('w').a.map(([k])=>k)],[['p','q'],['x']])
  await db.tx('a','readwrite',async t=>{await t.delete('a','x');await t.put('a','y',new Uint8Array(1200))})
 }
 {
  // 停在提交前：范围重叠的等着，不重叠的照走；放开后都完成。
  const disk=await blank(),c=disk.client(),db=await c.open('w',['heads','blobs']),log=[]
  const f=c.fault({on:'commit',how:'hold'})
  const all=[write(db,1).then(()=>log.push('一')),write(db,2).then(()=>log.push('二'))]
  await f.hit
  assert.equal(await (await disk.client().open('w',['heads','blobs'])).tx([],'readonly',()=>1).catch(e=>e.reason),'abort')
  assert.deepEqual(versions(disk),[0,0])
  f.release()
  await Promise.all(all)
  assert.deepEqual(log,['一','二'])
  // 停在回执前：已经落盘，别的窗口先写完，旧回执后到。
  const g=c.fault({on:'ack',how:'hold'}),late=write(db,3).then(()=>log.push('旧回执'))
  await g.hit
  assert.deepEqual(versions(disk),[3,3])
  await write(await disk.client().open('w',['heads','blobs']),4).then(()=>log.push('别的窗口'))
  g.release()
  await late
  assert.deepEqual(log.slice(2),['别的窗口','旧回执'])
  // 停着的时候被杀，锁要放开。
  const h=c.fault({on:'commit',how:'hold'}),dead=reason(write(db,5))
  await h.hit
  c.kill()
  assert.equal(await dead,'closed')
  h.release()
  await write(await disk.client().open('w',['heads','blobs']),5)
 }
 {
  // 损坏和丢失一条，浏览器断开连接。
  const disk=await blank(),c=disk.client()
  disk.damage('w','blobs','page',v=>v+'?')
  disk.damage('w','heads','head')
  assert.deepEqual(disk.dump('w'),{heads:[],blobs:[['page','0?']]})
  assert.throws(()=>disk.damage('w','heads','head'))
  let closed=0
  const db=await c.open('w',['heads','blobs'],{onclose:()=>closed++}),f=c.fault({on:'ack',how:'hold'})
  const a=reason(db.tx('heads','readwrite',t=>t.put('heads','head',9)))
  await f.hit
  const b=reason(db.tx('blobs','readwrite',t=>t.put('blobs','page','9')))
  db.lose()
  assert.deepEqual([await a,await b,closed],['unknown','abort',1])
  assert.deepEqual(disk.dump('w'),{heads:[['head',9]],blobs:[['page','0?']]})
 }
 {
  // 挡着升级的窗口被杀，升级就能继续；升级本身中断，版本不变。
  const disk=await blank(),old=disk.client(),c=disk.client()
  await old.open('w',['heads','blobs'],{onversionchange(){}})
  const e=await c.open('w',['heads','blobs','staging'],{version:2}).catch(e=>e)
  assert.equal(e.reason,'blocked')
  old.kill()
  await e.free
  assert.deepEqual(Object.keys(disk.dump('w')),['heads','blobs','staging'])
  c.fault({on:'commit',how:'abort'})
  assert.equal(await reason(c.open('w',['more'],{version:3})),'abort')
  await c.open('w',['staging'],{version:2})
 }
 // 从外面在任意时刻杀：那一刻之后盘上再也没有变化。
 const ends=new Set()
 for(let k=0;k<12;k++){
  const disk=await blank(),c=disk.client(),db=await c.open('w',['heads','blobs']),seen=reason(write(db,1))
  for(let i=0;i<k;i++)await new Promise(go=>setImmediate(go))
  c.kill()
  const then=versions(disk)
  ends.add(await seen+then[0])
  for(let i=0;i<10;i++)await new Promise(go=>setImmediate(go))
  assert.deepEqual(versions(disk),then)
  assert.equal(then[0],then[1])
 }
 // 没写进去、写进去没收到确认、收到了确认，都碰到过；没有「确认了却不在」。
 assert.deepEqual([...ends],['closed0','closed1','成功1'])
 console.log('故障注入：中止、配额、丢回执、被杀、停住、损坏、断开、升级阻塞')
}

async function swept(){
 const disk=await blank()
 // 整批在一个事务里：在哪里断都是完整的前缀，收到确认的一定在。
 for(const how of ['kill','abort','lost','quota','full'])for(const seed of [undefined,7]){
  const points=await sweep(disk,twice,async(c,point,result,d)=>{
   const [head,page]=versions(d)
   assert.equal(head,page,JSON.stringify(point))
   if(result.value)assert.equal(head,2)
   // 重新打开的进程能接着写。
   const db=await c.open('w',['heads','blobs'])
   for(let n=head+1;n<=2;n++)await write(db,n)
  },{how,seed})
  // 两批各一读两写、一次提交、一次回执。
  assert.equal(points.length,{kill:10,abort:8,lost:4,quota:8,full:6}[how],how)
 }
 // 拆成两个事务就有中间状态，逐点中断必须能发现。
 let torn=0
 await sweep(disk,async c=>{
  const db=await c.open('w',['heads','blobs'])
  await db.tx('heads','readwrite',t=>t.put('heads','head',1))
  await db.tx('blobs','readwrite',t=>t.put('blobs','page','1'))
 },(c,point,result,d)=>{const [head,page]=versions(d);if(head!==page)torn++})
 assert.ok(torn>0)
 // 没走到的断点要报错，而不是当作通过。
 let runs=0
 await assert.rejects(sweep(disk,async c=>{const db=await c.open('w',['heads','blobs']);if(!runs++)await write(db,1)},()=>{}),/没有走到/)
 // 建库途中被杀：要么没有这个库，要么仓库齐全。
 const fresh=await sweep(new Disk(),c=>c.open('w',['a','b']),async(c,point,result,d)=>{
  assert.deepEqual(d.dump('w'),point.kind==='ack'?{a:[],b:[]}:undefined)
  await c.open('w',['a','b'])
 })
 assert.equal(fresh.length,2)
 console.log('逐个断点中断：完整前缀、可重开，撕裂的写法能被发现')
}

async function interleaved(){
 // 四个窗口各写自己的仓库，记录确认的先后。
 const order=async seed=>{
  const disk=new Disk({seed}),stores=['a','b','c','d'],log=[]
  await Promise.all(stores.map(async s=>{
   const db=await disk.client().open('w',stores)
   for(let i=0;i<3;i++){await db.tx(s,'readwrite',async t=>{await t.get(s,'k');await t.put(s,'k',i)});log.push(s+i)}
  }))
  return log.join()
 }
 const seen=new Set()
 for(let seed=0;seed<20;seed++){
  const a=await order(seed)
  assert.equal(await order(seed),a,'同一种子')
  seen.add(a)
  // 同一条连接上，提交的先后打乱了，结果也按提交的先后送达。
  const c=new Disk({seed}).client(),db=await c.open('w',['a','b','c']),acked=[]
  await Promise.all(['a','b','c'].flatMap(s=>[0,1].map(i=>db.tx(s,'readwrite',t=>t.put(s,'k',i)).then(()=>acked.push(s)))))
  assert.deepEqual(acked,c.points.filter(p=>p.kind==='commit'&&p.stores.length===1).map(p=>p.stores[0]))
 }
 assert.ok(seen.size>10,'只有 '+seen.size+' 种先后')
 console.log('交错：同一种子可复现，20 个种子出 '+seen.size+' 种先后')
}

async function browser(){
 const {chromium}=await import('playwright')
 const {serve,inject}=await import('./store-host.js')
 const server=await serve(5196)
 let chrome
 try{
  chrome=await chromium.launch({channel:'chrome'})
  const p=await chrome.newPage()
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(server.url)
  await inject(p)
  const cdp=await p.context().newCDPSession(p),origin=new URL(server.url).origin
  // 浏览器会缓存剩余空间，用过 IndexedDB 之后再改配额不会马上生效，所以这一项最先跑。
  await cdp.send('Storage.overrideQuotaForOrigin',{origin,quotaSize:4e6})
  const full=await p.evaluate(()=>store.quota(65536))
  await cdp.send('Storage.overrideQuotaForOrigin',{origin})
  assert.equal(full.reason,'quota',JSON.stringify(full))
  assert.equal(full.left,(full.batches-1)*4,'失败的一批没有留下页')
  const [text,bytes]=await p.evaluate(([t,b])=>store.hashes(t,b),[vectors.text.map(([t])=>t),vectors.bytes.map(([n])=>n)])
  assert.deepEqual(text,vectors.text.map(([,h])=>h))
  assert.deepEqual(bytes,vectors.bytes.map(([,h])=>h))
  console.log(`Chrome ${chrome.version()}，页面：一致性 ${await p.evaluate(()=>store.suite())} 条`)
  console.log(`Chrome ${chrome.version()}，Worker：一致性 ${await p.evaluate(()=>store.inWorker('suite'))} 条`)
  await p.evaluate(()=>store.lost())
  await cdp.send('Storage.clearDataForOrigin',{origin,storageTypes:'indexeddb'})
  await p.waitForTimeout(300)
  const lost=await p.evaluate(()=>lostResult())
  assert.deepEqual(lost,{closed:true,after:{reason:'closed',cause:'InvalidStateError'}})
  assert.deepEqual(errors,[])
  console.log('真实的配额不足和连接被断开：原因分得清')
 }finally{await chrome?.close();server.close()}
}

if(only==='bench')await (await import('./store-commit-host.js')).commitBench()
else if(only!=='browser'){
 hashes()
 let n
 for(const seed of [undefined,1,2,3,4,5,6,7])n=await suite(new Disk({seed}).client(),'suite')
 console.log(`内存后端：一致性 ${n} 条，先来后到和 7 个种子`)
 await injected()
 await swept()
 await interleaved()
 // 每个文件也能单独跑。互不相干，各开一个进程一起跑。
 // mix 最久，分成三组。
 const files=['commit','writers','keep','mix 断点','mix 碰撞','mix 其余','worlds','faults','file']
 const all=await Promise.all(files.map(f=>f.split(' ')).map(([f,...args])=>new Promise(done=>execFile(process.execPath,[fileURLToPath(new URL(`store-${f}.js`,import.meta.url)),...args],{maxBuffer:1<<24},(error,out,err)=>{console.log((out+err).trimEnd());done((error||!out)&&f)}))))
 assert.deepEqual(all.filter(Boolean),[],'没有通过的')
}
if(only!=='node'&&only!=='bench'){
 await browser()
 await (await import('./store-commit-host.js')).commitBrowser()
}
