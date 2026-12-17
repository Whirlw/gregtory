// 导出文件和导入导出的流程，只在 node 里对内存后端跑，规则一侧用假的。由 store.js 调用。真实的 WASM 世界在 open-backup.js。
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {canonical,decode,encode} from '../src/runtime/store/codec.js'
import {FORM,LIMITS,pack,peek,unpack} from '../src/runtime/file.js'
import {save,take,toBlob} from '../src/runtime/backup.js'
import {Air,Fake,blobValue,collect,fails,join,machineValue,ok,random,same,slice} from './store-kit.js'
import {DB,num,opened,state,stop} from './store-window.js'
import {History,intact,made} from './store-keep.js'
const next=()=>new Promise(go=>setImmediate(go))
const bytesOf=async file=>new Uint8Array(await file.arrayBuffer())
const source=(text,cut)=>async chunk=>{
 for(const b of slice(encode(text),cut))await chunk(b)
 const rows=text.split('\n').slice(0,-1)
 return {seq:'0'.repeat(16),tick:JSON.parse(rows.at(-1))[2].tick,count:String(rows.length)}
}
const wrap=async(text,{cut=1000,...options}={})=>{const out=toBlob();await pack(source(text,cut),b=>out.write(b),options);return out.done()}
const open=async(file,limits)=>{const note=await peek(file,limits),parts=[];for await(const b of unpack(file,note,{limits}))parts.push(b);return {note,text:decode(join(parts))}}
// 不看修订和世界 ID，别的逐字节一样。
const strip=text=>text.split('\n').slice(0,-1).map(l=>{const [k,,v]=JSON.parse(l);if(k==='world')delete v.id;return canonical([k,v])}).join('\n')
// 规则一侧总说能载入。
const core=()=>({feed(){},call(){}}),scenarios={start:{slots:60}}
const world=(n,big=0)=>{
 const f=new Fake('w').start()
 for(let i=0;i<n;i++)f.put('machine/'+i,machineValue(i))
 if(big)f.put('terrain/0/0',blobValue(big,1))
 f.take()
 return f.text
}

async function format(){
 const small=world(3),large=world(4000,3000000)
 for(const gzip of [true,false])for(const [text,cuts] of [[small,[1,7,100,1e6]],[large,[4096,262144]]])for(const cut of cuts){
  const file=await wrap(text,{cut,gzip}),{note,text:got}=await open(file)
  ok(got===text,'读回来的和写进去的一样')
  same([note.gzip,note.count,note.raw,note.world.scenario,note.world.packs.length,note.bytes],[gzip,String(text.split('\n').length-1),String(encode(text).length),'start',1,file.size],'描述')
 }
 // 同一份数据不管怎么切，不压缩时文件逐字节相同。
 same(hex(await bytesOf(await wrap(small,{cut:1,gzip:false}))),hex(await bytesOf(await wrap(small,{cut:999,gzip:false}))),'和怎么切无关')
 let checked=0
 for(const gzip of [true,false]){
  const file=await bytesOf(await wrap(small,{gzip})),r=random(gzip?1:2)
  const bad=async(b,what)=>{
   const e=await open(new Blob([b])).then(()=>null,e=>e)
   if(!['broken','format','incompatible','limit'].includes(e?.code))throw Error(what+(e?'：报的是 '+e.stack:'：没有发现'))
   checked++
  }
  for(let n=0;n<file.length;n++)await bad(file.slice(0,n),'截断到 '+n)
  for(let n=0;n<file.length;n++){const b=file.slice();b[n]^=1<<r(8);await bad(b,'翻了第 '+n+' 字节')}
  for(let n=0;n<200;n++){const at=r(file.length),len=1+r(50);await bad(new Uint8Array([...file.slice(0,at),...file.slice(at+len)]),'中间少了一段')}
  await bad(new Uint8Array([...file,0]),'末尾多一字节')
 }
 console.log('导出文件：压缩和不压缩都原样读回，逐字节截断、每字节翻一位、中间缺一段共 '+checked+' 种都发现了')
}
const hex=b=>Buffer.from(b).toString('hex')

async function limits(){
 {
  // 没有解压器的浏览器说得清是它解不开，不说成文件坏了。
  const file=await wrap(world(3,50)),had=globalThis.DecompressionStream
  delete globalThis.DecompressionStream
  try{await fails(open(file),'format','解不开')}finally{globalThis.DecompressionStream=had}
 }
 const text=world(50,100000),file=await wrap(text),raw=encode(text).length
 for(const [more,what] of [[{file:file.size-1},'文件'],[{raw:raw-1},'解压后'],[{count:51},'条数'],[{line:99999},'单条'],[{about:100},'描述']]){
  const limits={...LIMITS,...more}
  await fails(open(file,limits),what==='描述'?'broken':'limit',what+'超限')
 }
 await open(file,{file:file.size,raw,count:53,line:110000,about:LIMITS.about})
 // 解压炸弹：描述说只有一点点，实际能胀出一大片。收到的不超过说好的加上一小段，就停下了。
 const zeros=new Uint8Array(64<<20).fill(32),squeezed=new Uint8Array(await new Response(new Blob([zeros]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
 const good=await bytesOf(file),note=await peek(file),bomb=new Blob([good.slice(0,FORM.front),squeezed,good.slice(note.end)])
 let got=0
 const e=await (async()=>{for await(const b of unpack(bomb,await peek(bomb)))got+=b.length})().then(()=>null,e=>e)
 same([e?.code,got<=raw],['broken',true],'解压炸弹，收到 '+got)
 // 描述自己就说很大的，一个字节都不解。
 await fails(peek(file,{...LIMITS,raw:1000}),'limit','说得很大的')
 console.log('限额：文件、解压后、条数、单条都拦得住，'+(zeros.length>>20)+' MB 的解压炸弹收到 '+got+' 字节就停')
}

async function pressure(){
 // 写得慢，读得就慢：读出来还没写走的最多几片。
 const text=world(10,6000000),total=encode(text).length
 {
  let read=0,wrote=0,most=0
  const out=await pack(async chunk=>source(text,65536)(async b=>{read+=b.length;await chunk(b)}),async b=>{await next();await next();wrote+=b.length;most=Math.max(most,read-wrote)},{gzip:false})
  ok(most<=65536*2&&+out.raw===total,'攒了 '+most)
 }
 // 从库里读：写的一头停住，存储一侧也停住。
 const disk=new Disk(),s=opened(disk),f=new Fake('w').start()
 for(let i=0;i<40;i++)f.put('terrain/0/'+i,blobValue(250000,i))
 await s.create('w',f.take())
 let go,bytes=0
 const gate=new Promise(r=>{go=r}),sink=()=>({async write(b){bytes+=b.length;await gate},async done(){return null},async drop(){}})
 const c=s.window.client,from=c.points.length,run=save(s,'w',{open:sink})
 for(let i=0;i<3000;i++)await next()
 const held=c.points.slice(from).filter(p=>p.kind==='read'&&p.store==='blobs').length
 go()
 await run
 const all=c.points.slice(from).filter(p=>p.kind==='read'&&p.store==='blobs').length
 ok(held<all*.7,`写的一头停住时读了 ${held} 页，一共 ${all} 页`)
 stop(s)
 // 不要了：存储一侧也停下，不会一直等着回话。
 {
  const asked=new Set(),q=opened(disk,undefined,{tap:(d,send)=>{if(d.chunk)asked.add(d.id);else asked.delete(d.id);send(d)}})
  let n=0
  await fails(q.records('w',{},()=>{if(++n===2)throw Object.assign(Error('够了'),{code:'enough'})}),'enough','不要了')
  for(let i=0;i<500&&asked.size;i++)await next()
  same([...asked],[],'没停下的记录流')
  stop(q)
 }
 console.log('背压：写得慢读得就慢，停住时只读了 '+held+'/'+all+' 页')
}

// 导出和提交、压实、回收、留档、接管随机交错：文件总是某一个提交的完整内容，固定点一个不留。
async function interleaved(){
 const tally={}
 const hit=k=>{tally[k]=(tally[k]??0)+1}
 for(let seed=1;seed<=40;seed++){
  const r=random(seed),disk=new Disk({seed}),air=new Air(),h=new History(30),s=opened(disk,air,{auto:!!r(2),solo:true})
  await s.create('w',h.next())
  let owner=s,over=false
  const texts=()=>h.texts
  const job=async()=>{
   for(let n=0;n<25&&!over;n++){
    const k=r(10)
    if(k<6)await s.commit(h.next())
    else if(k===6)await s.compact()
    else if(k===7)await s.collect()
    else if(k===8)await s.bookmark('m')
    else await s.unbookmark('m')
    hit(k<6?'提交':k===6?'压实':k===7?'回收':'书签')
   }
  }
  const cancel=r(4)===0?new AbortController():null,kill=!cancel&&r(4)===0,takeover=!cancel&&!kill&&r(4)===0
  const working=job().catch(e=>{if(!['lost','worker','stopped','moved','quota'].includes(e.code))throw e})
  for(let i=r(400);i--;)await next()
  let n=0
  const slow=()=>{const b=toBlob();return {...b,async write(x){
   await b.write(x)
   if(++n===3){
    if(cancel){cancel.abort();hit('取消')}
    if(kill){s.window.kill();s.fail();hit('存储 Worker 没了')}
    if(takeover){const y=opened(disk,air);await y.open('w',{write:true,force:true});owner=y;hit('接管')}
   }
   for(let i=r(30);i--;)await next()
  }}}
  const out=await save(s,'w',{open:slow,signal:cancel?.signal}).then(v=>({v}),e=>({e}))
  over=true
  await working
  if(out.v){
   hit('导出')
   const {text,note}=await open(out.v.file)
   ok(text===texts()[num(note.seq)],'种子 '+seed+' 的文件不是提交 '+note.seq)
  }else if(out.e.code!=='cancelled')throw Error('种子 '+seed+'：'+out.e.message,{cause:out.e})
  // 写权被接管以后解除不了，留给接手的窗口，它看得到、放得开。
  if(takeover&&owner!==s)for(const {job} of (await owner.about('w')).exports)await owner.unpin(job)
  same(Object.keys(state(disk).head.exports),[],'种子 '+seed+' 留下的固定点')
  await intact(disk,n=>texts()[n],'种子 '+seed)
  stop(...new Set([s,owner]))
 }
 for(const k of ['导出','取消','接管','存储 Worker 没了','提交','压实','回收'])ok(tally[k]>0,'没有碰到过 '+k)
 console.log('导出和别的事随机交错：40 个种子，'+Object.entries(tally).map(([k,n])=>k+' '+n).join('，')+'，文件都是某个提交的完整内容，固定点一个不留')
}

// 导出途中每一处都出一次事。
async function broke(){
 const h=new History(60),disk=await made(h,6),epoch=state(disk).epoch,counts={}
 for(const how of ['lost','abort','kill','full'])for(let n=1;;n++){
  const d=disk.copy(),s=opened(d,undefined,{solo:true}),g=h.copy()
  await s.open('w',{write:true})
  const f=s.window.client.fault({how,n}),r=await save(s,'w',{}).then(v=>({v}),e=>({e})),what='导出，'+how+' 第 '+n+' 处'
  f.n=Infinity
  if(!r.v)throw Error(what+'：'+r.e.message,{cause:r.e})
  ok((await open(r.v.file)).text===h.texts[6],what)
  // 盘满时固定点可能放不开，腾出地方、下次存成功以后自己放开。
  d.full=null
  await s.commit(g.next())
  for(let i=0;i<200&&Object.keys(state(d).head.exports).length;i++)await next()
  same(state(d).head.exports,{},what+' 留下的固定点')
  stop(s)
  if(!f.point)break
  counts[how]=n
 }
 {
  // 坏了一部分：导出还能恢复的最远边界，说清丢了哪几个。别人开着、没有写权时也能导出。
  const d=disk.copy(),reader=opened(d)
  d.damage(DB,'journal',['w','0000000000000005'])
  const out=await save(reader,'w',{})
  ok((await open(out.file)).text===h.texts[4],'坏了以后导出的内容')
  same([num(out.seq),num(out.lost.from),num(out.lost.to)],[4,5,6],'丢了哪些')
  const w=opened(d)
  await w.open('w',{write:true})
  same([num((await save(w,'w',{})).seq),state(d).head.exported],[4,null],'不完整的不算导出过')
  stop(w,reader)
 }
 {
  // 开着的时候才坏：固定点有了，读到一半才发现，也一样。坏了的世界不再写头，固定点留着不碍事。
  const d=disk.copy(),w=opened(d)
  await w.open('w',{write:true})
  d.damage(DB,'journal',['w','0000000000000005'])
  same([num((await save(w,'w')).seq),state(d).head.exported],[4,null],'途中坏了')
  stop(w)
 }
 {
  const d=disk.copy(),w=opened(d)
  await w.open('w',{write:true})
  await w.bookmark('早',undefined)
  await w.commit(h.copy().next())
  same(num((await save(w,'w',{from:{name:'早'}})).seq),6,'导出书签')
  same(num((await w.about()).exported.seq),6,'记下导出到了哪里')
  await save(w,'w')
  const {exported,bookmarks,exports}=await w.about()
  same([num(exported.seq),bookmarks.length,exports.length],[7,1,0],'目录上的信息')
  await fails(save(w,'w',{from:{name:'没有'}}),'gone','没有的书签')
  // 接手的窗口把这边的固定点解除了：改成直接读，还是写得完。
  const air=new Air(),x=opened(d,air),y=opened(d,air)
  await x.open('w',{write:true,force:true})
  let n=0
  const out=await save(x,'w',{open:()=>{const b=toBlob();return {...b,async write(v){
   await b.write(v)
   if(n++)return
   await y.open('w',{write:true,force:true})
   for(const {job} of (await y.about('w')).exports)await y.unpin(job)
  }}}})
  same([num(out.seq),x.lost,state(d).head.exports],[7,true,{}],'固定点被接手的窗口解除')
  stop(x,y)
  // 写不了文件的和读不了库的分得开，也不重试。
  let opens=0
  await fails(save(w,'w',{open:()=>{opens++;return {write:async()=>{throw Error('磁盘拔了')},done(){},drop(){}}}}),'file','写不了')
  same([opens,state(d).head.exports],[1,{}],'写不了就停')
  stop(w)
 }
 same(epoch,'1','起点')
 console.log('导出途中出事：'+Object.entries(counts).map(([k,n])=>k+' '+n+' 处').join('，')+'，都写得完，坏了一部分的导出剩下的')
}

async function imported(){
 const h=new History(60),disk=await made(h,6),file=(await (async()=>{const s=opened(disk);try{return await save(s,'w')}finally{stop(s)}})()).file
 const big=await wrap(world(200,2500000))
 const base=canonical(state(disk).head),counts={}
 let built=0,none=0
 for(const [name,from] of [['小',file],['大',big]])for(const how of ['kill','abort','lost','full']){
  const want=strip((await open(from)).text)
  const points=await sweep(disk,async c=>{const s=opened({client:()=>c});try{return await take(s,core,from,{packs:[],scenarios})}finally{stop(s)}},async(_,p,{value},d)=>{
   const s=opened(d),what=`导入${name}文件，${how} ${JSON.stringify(p)}`
   same(canonical(state(d).head),base,what+' 原来的世界')
   await intact(d,h.text,what)
   await s.tidy()
   const others=(await s.list()).filter(w=>w.world!=='w')
   if(others.length){
    built++
    same([others.length,others[0].state,(await s.diagnose(others[0].world)).status],[1,'ready','ok'],what)
    ok(strip((await collect(f=>s.records(others[0].world,{},f))).text)===want,what+' 的内容')
   }else{none++;ok(!d.dump(DB).blobs.some(([k])=>k[0]!=='w'),what+' 留下了页')}
   if(value)same(others[0]?.world,value.world,what+' 说成功了')
   stop(s)
  },{how})
  counts[name+' '+how]=points.length
 }
 ok(built>20&&none>50,'两种都碰到过')
 const d=disk.copy(),s=opened(d)
 const left=async what=>{same((await s.list()).map(w=>w.world),['w'],what);for(const t of ['journal','blobs','staging'])ok(!d.dump(DB)[t].some(([k])=>k[0]!=='w'),what+' 留下了 '+t)}
 // 坏文件、不认识的场景、规则一侧不认、途中取消、第二遍读之前文件变了。
 const b=await bytesOf(file);b[b.length>>1]^=4
 await fails(take(s,core,new Blob([b]),{packs:[],scenarios}),'broken','坏文件');await left('坏文件')
 const e=await fails(take(s,core,file,{packs:[],scenarios:{}}),'incompatible','不认识的场景')
 same([e.why,e.about.world.scenario],['scenario','start'],'说清是哪一项')
 const refuse=(key,why)=>()=>({feed(){},call(){throw Object.assign(Error('x'),{code:'record',key,why})}})
 for(const why of ['version','content','generator'])same((await fails(take(s,refuse('world',why),file,{packs:[],scenarios}),'incompatible',why)).why,why,'说清是哪一项')
 same((await fails(take(s,refuse('machine/1','form'),file,{packs:[],scenarios}),'record','不合规矩')).key,'machine/1','哪条记录')
 await left('被拒绝')
 for(const at of [0.1,0.4,0.6,0.9]){
  const c=new AbortController()
  await fails(take(s,core,big,{packs:[],scenarios,signal:c.signal,progress:n=>n>=at&&c.abort()}),'cancelled','取消在 '+at)
  await left('取消在 '+at)
 }
 const changed=Object.assign(new Blob([b]),{}),good=await bytesOf(file)
 let reads=0
 const shifty={size:good.length,slice:(x,y)=>new Blob([(++reads>6?b:good).slice(x,y)])}
 await fails(take(s,core,shifty,{packs:[],scenarios}),'broken','读第二遍时变了');await left('读第二遍时变了')
 ok(changed&&reads>6,'')
 // 导入两次是两个世界，都不碰原来的。
 const two=[await take(s,core,file,{packs:[],scenarios}),await take(s,core,file,{packs:[],scenarios})]
 ok(two[0].world!==two[1].world&&(await s.list()).length===3,'导入两次')
 same(canonical(state(d).head),base,'原来的世界')
 stop(s)
 console.log('导入：'+Object.entries(counts).map(([k,n])=>k+' '+n).join('，')+' 个断点中断后没有半个世界，坏的、不认识的、取消的都不留东西')
}
export async function fileTests(){
 await format()
 await limits()
 await pressure()
 await interleaved()
 await broke()
 await imported()
}
if(process.argv[1]?.endsWith('store-file.js'))await fileTests()
