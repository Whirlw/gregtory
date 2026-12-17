// 压实、双根、书签、导出和回收的测试，只在 node 里对内存后端跑：提交协议第 9.3 节 K1 到 K11、第 9.4 节 G1 到 G12，
// 逐个断点中断，接管、重启、丢回执和固定点撞上维护，几个窗口随机交错。由 store.js 调用。损坏和世界目录在 store-worlds.js。
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {Link} from '../src/runtime/store/link.js'
import {Writer,acquire} from '../src/runtime/store/commit.js'
import {Keeper} from '../src/runtime/store/keep.js'
import {Reader,stream} from '../src/runtime/store/restore.js'
import {Pages,Tree,amend} from '../src/runtime/store/tree.js'
import {canonical,decode,encode,makePage,parse,refOf,seqOf,stampHead,toSeq} from '../src/runtime/store/codec.js'
import {Air,Fake,blobValue,collect,fails,machineValue,ok,random,same} from './store-kit.js'
import {ALL,ALLOC,DB,PAGES,isTx,num,opened,recover,state,stop} from './store-window.js'

const JOURNAL='heads,journal,staging'
const tick=()=>new Promise(go=>setImmediate(go))
const until=async(f,what)=>{for(let n=0;!f();n++){if(n>50000)throw Error('等不到：'+what);await tick()}}
// 一个窗口里的写者和维护，不经过消息。hook(第几步) 在维护的每一步之前调。
export async function keeper(disk,{epoch,hook,client=disk.client(),world='w'}={}){
 const link=new Link(client.open,DB),quiet={ask:async()=>false,hold(){}}
 const w=epoch?await Writer.resume(link,world,epoch):(await acquire(link,quiet,world,{force:true})).writer
 let n=0
 const x={disk,client,link,w,found:null,hook}
 x.k=new Keeper(w,{beat:()=>x.hook?.(++n),broken:e=>{x.found=e}})
 x.commit=async(t,middle)=>{
  await w.begin({request:t.request,prev:w.head.seq,prevHash:w.head.digest,tick:t.tick,count:t.count})
  const parts=t.chunks()
  for(const [i,c] of parts.entries()){await w.page(c);await middle?.(i,parts.length)}
  return w.publish(await w.seal())
 }
 return x
}
// 盘上每一条受保护的路都能完整恢复出那个提交：双根到头、每个书签、每个导出。日志和头对得上。返回各固定点的序号。
export async function intact(disk,texts,what,{world='w'}={}){
 const {head}=state(disk,world),link=new Link(disk.client().open,DB),reader=new Reader(link,world),out={}
 for(const [name,p] of [['根',{root:head.root,seq:head.seq,digest:head.digest}],['上一根',head.previous&&{root:head.previous,seq:head.seq,digest:head.digest}],
  ...Object.entries(head.bookmarks).map(([k,p])=>['书签 '+k,p]),...Object.entries(head.exports).map(([k,p])=>['导出 '+k,p])])if(p){
  const {text,meta}=await collect(f=>stream(reader,p,f)).catch(e=>{throw Error(`${what}：${name} 读不出：${e.message}`,{cause:e})})
  if(text!==texts(num(p.seq)))throw Error(`${what}：${name} 的内容不是提交 ${num(p.seq)}`)
  same(meta.seq,p.seq,what+'：'+name)
  out[name]=num(p.seq)
 }
 await link.close()
 return out
}
// 独立写的一份可达性：直接翻 JSON 找引用，不用正式代码的遍历。返回 {live:页键的集合,journal:应留的序号}。
export function reachable(disk,world='w'){
 const d=disk.dump(DB),pages=new Map(d.blobs.filter(([k])=>k[0]===world).map(([k,v])=>[k[1]+'/'+k[2],v])),journal=new Map(d.journal.filter(([k])=>k[0]===world).map(([,v])=>[v.seq,v]))
 const {head}=state(disk,world),live=new Set(),keep=new Set()
 const isRef=x=>Array.isArray(x)&&x.length===4&&typeof x[0]==='string'&&/^\d+$/.test(x[0])&&typeof x[1]==='number'&&typeof x[2]==='number'&&/^[0-9a-f]{32}$/.test(x[3])
 const visit=ref=>{
  const id=ref[0]+'/'+ref[1]
  if(live.has(id))return
  live.add(id)
  const p=pages.get(id)
  if(!p)throw Error('缺页 '+id)
  if(p.kind==='data')return
  const walk=x=>{if(isRef(x))visit(x);else if(x&&typeof x==='object')for(const y of Object.values(x))walk(y)}
  walk(JSON.parse(decode(new Uint8Array(p.payload))))
 }
 for(const p of [{root:head.root,seq:head.seq},...head.previous?[{root:head.previous,seq:head.seq}]:[],...Object.values(head.bookmarks),...Object.values(head.exports)]){
  visit(p.root)
  for(let n=seqOf(JSON.parse(decode(new Uint8Array(pages.get(p.root[0]+'/'+p.root[1]).payload))).seq)+1n;n<=seqOf(p.seq);n++){keep.add(toSeq(n));visit(journal.get(toSeq(n)).manifest)}
 }
 return {live,journal:keep}
}
// 回收之后正好只剩该留的：一页不多，一页不少。except 是还没发布的作业。
export function tidy(disk,what,{except=[],world='w'}={}){
 const {live,journal}=reachable(disk,world),d=disk.dump(DB)
 same(d.blobs.filter(([k])=>k[0]===world&&!except.includes(k[1])).map(([k])=>k[1]+'/'+k[2]).sort(),[...live].sort(),what+' 剩下的页')
 same(d.journal.filter(([k])=>k[0]===world).map(([k])=>k[1]),[...journal].sort(),what+' 剩下的日志')
}

// 一个世界的历史：states[序号] 是每个提交的内容。提交的内容由序号定，重来也一样。
export class History{
 texts=[]
 constructor(size=60){this.f=new Fake('w').start();for(let i=0;i<size;i++)this.f.put('machine/'+i,machineValue(i));this.size=size}
 get text(){return n=>this.texts[n]}
 next(change){
  const {f}=this,n=this.texts.length
  if(n){
   f.step()
   f.put('machine/'+n*7%this.size,machineValue(n))
   if(n%5===0)f.put('machine/'+(this.size+n),machineValue(n))
   if(n%10===0&&n>10)f.delete('machine/'+(this.size+n-10))
   if(n%9===0)f.put('terrain/0/'+n%2,blobValue(6000+n,n))
  }
  change?.(f)
  const t=f.take()
  this.texts.push(f.text)
  return t
 }
 copy(){const h=new History(0);h.size=this.size;h.texts=[...this.texts];h.f=Fake.from('w',this.texts.at(-1),this.f.epoch);return h}
}
export async function made(history,until,at){
 const disk=new Disk(),s=opened(disk)
 await s.create('w',history.next())
 stop(s)
 const x=await keeper(disk,{epoch:'1'})
 history.f.epoch='1'
 for(let n=1;n<=until;n++){
  await x.commit(history.next())
  await at?.(n,x,disk)
 }
 x.client.kill()
 return disk
}

async function amended(){
 // 随机增删改几十轮：内容和整个重建的一样，页不会越来越碎，没碰到的页原样引用。
 const reader=store=>{const r=new Reader({read:(_,fn)=>fn({get:async(_,k)=>store.get(k[1]+'/'+k[2])})},'w');return r}
 let shared=0,total=0
 // 最后一组的键很长，内页装不下几个子页，树有四五层，大段删空时层数一下降好几层。
 for(const [seed,size,ways,rounds,wide=0] of [[1,3000,4,40],[2,200,2,60],[3,20000,3,6],[4,50,1,30],[5,900,2,60,1500]]){
  const pad='x'.repeat(wide),name=(kind,i)=>kind+pad+String(i).padStart(wide?4:0,'0')
  const r=random(seed),store=new Map(),rows=new Map(),entry=(k,n,v)=>encode(canonical([k,['1',String(n)],v]))
  const put=pages=>{for(const p of pages.out.splice(0))store.set(p.job+'/'+p.no,p)}
  for(let i=0;i<size;i++)rows.set(name('machine/',i),entry(name('machine/',i),0,machineValue(i)))
  let job=1,pages=new Pages('w','1',String(job)),tree=new Tree(pages,'index')
  for(const k of [...rows.keys()].sort())tree.add(k,rows.get(k))
  let top=tree.finish()
  put(pages)
  for(let round=1;round<=rounds;round++){
   const ops=new Map(),grow=round%ways!==0,n=1+r(round%3?20:size)
   for(let i=0;i<n;i++){
    const at=round%5===0?r(size)>>4:r(size),k=name(r(9)?'machine/':'network/',at)
    if(round===rounds&&ways===1)for(const k of rows.keys())ops.set(k,null)
    else ops.set(k,r(grow?5:2)?entry(k,round,machineValue(r(1e6),r)):null)
   }
   // 只留下挨着的几条，别处全删掉。
   if(wide&&round%6===0){const all=[...rows.keys()].sort(),at=r(all.length),to=at+r(12);ops.clear();for(const [i,k] of all.entries())if(i<at||i>to)ops.set(k,null)}
   if(wide&&round%6===1)for(let i=0;i<size;i++)ops.set(name('machine/',i),entry(name('machine/',i),round,machineValue(i)))
   const list=[...ops].sort(([a],[b])=>a<b?-1:1).map(([key,entry])=>({key,entry}))
   pages=new Pages('w','1',String(++job))
   const before=new Set([...store.keys()]),out=await amend(reader(store),pages,top,list,async()=>put(pages))
   put(pages)
   for(const {key,entry} of list)if(entry)rows.set(key,entry);else rows.delete(key)
   same(out.count,String(rows.size),'记录数')
   const got=[],read=reader(store),used=new Set()
   const keep=read.pages.bind(read)
   read.pages=(kind,refs)=>{for(const x of refs)used.add(x[0]+'/'+x[1]);return keep(kind,refs)}
   for await(const e of read.tree('index',out.top,out.count))got.push(decode(e.entry))
   ok(got.join('\n')===[...rows.keys()].sort().map(k=>decode(rows.get(k))).join('\n'),`种子 ${seed} 第 ${round} 轮的内容`)
   // 新写的页都用上了；叶平均至少四分之一满，最多多出几页零头。
   for(const id of store.keys())if(!before.has(id))ok(used.has(id),'写了没用的页')
   const bytes=[...rows.values()].reduce((n,b)=>n+b.length+1,0),leaves=[...used].filter(id=>decode(new Uint8Array(store.get(id).payload)).startsWith('{"entries"')).length
   ok(leaves<=3+bytes/16384,`种子 ${seed} 第 ${round} 轮：${bytes} 字节用了 ${leaves} 个叶`)
   ok([...used].every(id=>store.get(id).length<=32768+16000),'页太大')
   shared+=[...used].filter(id=>before.has(id)).length
   total+=used.size
   top=out.top
  }
 }
 ok(shared>total/4,'没有共享旧页')
 console.log('改索引：五组随机增删改共 196 轮，内容和重建的一样，页不变碎，沿用了 '+Math.round(shared/total*100)+'% 的旧页')
}

// 协议 9.3：P=40、R=80、H=T=120，K4 和 K5 之间发布 121。
async function compacts(){
 const h=new History(),disk=await made(h,120,async(n,x)=>{if(n===40||n===80)await x.k.compact()})
 const roots=d=>{const {head}=state(d),at=ref=>ref&&num(parse(new Uint8Array(d.dump(DB).blobs.find(([k])=>k[1]===ref[0]&&k[2]===ref[1])[1].payload)).seq);return [at(head.root),at(head.previous),num(head.seq)]}
 same(roots(disk),[80,40,120],'起点')
 const later=h.copy(),t121=later.next()
 // 重开：恢复的序号正好是 want，两条路都在，接着还能压实、回收、提交。
 const reopened=async(d,want,what,texts=later.text)=>{
  const was=roots(d)
  await intact(d,texts,what)
  const r=await recover(d,{[want]:texts(want)})
  same([r.seq,state(d).head.maintenance],[want,null],what+' 恢复的序号')
  stop(r.s)
  same(roots(d).slice(0,2),was.slice(0,2),what+' 重开不动根')
  const x=await keeper(d),g=Fake.from('w',texts(want),x.w.epoch)
  await x.k.compact()
  same(roots(d),want===was[0]?was:[want,was[0],want],what+' 重新压实')
  await x.k.collect()
  tidy(d,what)
  g.step().put('machine/3',machineValue(777))
  await x.commit(g.take())
  await intact(d,n=>n===want+1?g.text:texts(n),what+' 之后')
  same(state(d).stages,[],what+' 没有留下作业')
  x.client.kill()
 }
 // 从 120 开始压实。at(客户端) 布置断点，extra 时等新页写了一些之后发布 121。
 const run=async(name,want,at,{extra=false,how='kill',roots:after,mid}={})=>{
  const d=disk.copy(),x=await keeper(d)
  let sent=null
  // 写完第一段页、写根之前停下，把 121 发布出去。
  if(extra)x.hook=()=>{
   const s=state(d).stages.at(-1)
   if(sent||!s||!s.endsWith('writing,0'))return
   x.k.pause(true)
   sent=x.commit({...t121,request:'1'}).then(()=>x.k.pause(false),e=>{x.k.pause(false);throw e})
   sent.catch(()=>{})
  }
  const f=at?.(x.client,d),result=await x.k.compact().then(v=>({v}),e=>({e}))
  await sent?.catch(()=>{})
  if(f)ok(f.point,name+' 没有断下来')
  if(extra)ok(sent,name+' 没有插进 121')
  x.client.kill()
  if(how==='kill'&&f)ok(result.e,name+' 应当断了')
  same(roots(d),[...after??[80,40],want],name+' 盘上')
  mid?.(state(d),d)
  await reopened(d,want,name)
 }
 const kill=(stores,kind,n=1)=>c=>c.fault({on:isTx(stores,kind),how:'kill',n})
 await run('K1',120,kill(ALLOC,'commit'))
 await run('K2',120,kill(ALLOC,'ack'),{mid:s=>same([s.head.maintenance.kind,s.stages.length,s.stages[0].includes('writing')],['compact',1,true],'K2 盘上')})
 for(const n of [1,2,9,40])await run('K3 第 '+n+' 次读',120,(c,d)=>c.fault({on:p=>p.kind==='read'&&(p.store==='blobs'||p.store==='journal')&&!!state(d).head.maintenance,how:'kill',n}))
 for(const kind of ['commit','ack'])await run('K4 '+kind,120,kill(PAGES,kind))
 for(const extra of [false,true]){
  const n=extra?121:120,tag=extra?'':'（不插 121）'
  // 121 用一个 ALL 事务发布，压实自己的第 1 个 PAGES 写页和根，第 2 个封口，第 3 个换根。
  if(extra)await run('K5',n,kill(ALL,'ack'),{extra})
  await run('K6'+tag,n,kill(PAGES,'ack',1),{extra,mid:(s,d)=>ok(d.dump(DB).blobs.some(([k,p])=>p.kind==='root'&&k[1]===s.stages.find(x=>x.includes('writing')).split(',')[0]),'K6 根已经写了')})
  await run('K7'+tag,n,kill(PAGES,'ack',2),{extra,mid:s=>ok(s.stages.some(x=>x.includes('sealed')),'K7 封口了')})
  for(const p of [p=>p.kind==='write'&&p.store==='heads',p=>p.kind==='write'&&p.store==='staging'&&p.key,isTx(PAGES,'commit')]){
   // 换根事务里随便哪一步之后回滚或者被杀。
   const last=(c,d,how)=>c.fault({on:q=>p(q)&&state(d).stages.some(x=>x.includes('sealed')),how})
   await run('K8'+tag,n,(c,d)=>last(c,d,'kill'),{extra})
  }
  // K9：结局未知，自己查明。写没写进去都只换一次。
  for(const kind of ['commit','ack'])await run('K9 '+kind+tag,n,c=>c.fault({on:isTx(PAGES,kind),n:3,how:'lost'}),{extra,how:'lost',roots:[120,80],mid:s=>same(s.stages,[],'K9 作业删了')})
  await run('K9 被杀'+tag,n,kill(PAGES,'commit',3),{extra})
  await run('K10'+tag,n,kill(PAGES,'ack',3),{extra,roots:[120,80]})
  await run('K11'+tag,n,null,{extra,how:null,roots:[120,80],mid:(s,d)=>ok(d.dump(DB).journal.length===n,'K11 旧日志还没有清')})
 }
 {
  // 换根之后日志 81 到 121 都留着，回收只清到 80。
  const d=disk.copy(),x=await keeper(d)
  await x.k.compact()
  await x.commit({...t121,request:'1'})
  await x.k.collect()
  same([d.dump(DB).journal.length,num(d.dump(DB).journal[0][0][1])],[41,81],'只留上一根之后的日志')
  x.client.kill()
 }
 console.log('压实：K1 到 K11，插和不插 121 各一遍，重开后序号、双根和两条路都对')
}

// 协议 9.4：P=80、R=120、H0=127，书签 (20,35]，导出 (60,83]。128 开始前准备了一半，G5 后发布；129 在 G6 后分配并发布。
async function collects(){
 const h=new History()
 let sixty
 const disk=await made(h,127,async(n,x,d)=>{
  if([20,60,80,120].includes(n)){const before=state(d).head.root;await compactOnly(x);if(n===80)sixty=before}
  if(n===35)await x.k.bookmark('留档')
  // 导出固定在上一根 60 上，正常接口会选更近的根，所以直接写。
  if(n===83){const {head}=state(d);for(const i of [0,1])d.damage(DB,'heads',['w',i],v=>stampHead({...v,high:String(+v.high+1),exports:{[String(+v.high+1)]:{root:sixty,base:toSeq(60),seq:head.seq,digest:head.digest}}}))}
 })
 // 压实会顺手把书签压成独立根，这里要留着 (20,35] 这一段，所以在它面前把书签藏起来。
 async function compactOnly(x){
  const hide=state(x.disk).head.bookmarks
  if(!Object.keys(hide).length)return x.k.compact()
  const set=b=>{for(const i of [0,1])x.disk.damage(DB,'heads',['w',i],v=>stampHead({...v,bookmarks:b}))}
  set({})
  await x.k.compact()
  set(hide)
 }
 const want=new Set([...Array(15).keys()].map(i=>i+21).concat([...Array(67).keys()].map(i=>i+61)))
 const left=d=>d.dump(DB).journal.map(([k])=>num(k[1]))
 const base=await intact(disk,h.text,'起点')
 same(Object.values(base),[127,127,35,83],'起点的固定点')
 same([...reachable(disk).journal].map(num).sort((a,b)=>a-b),[...want],'要留的日志')
 same(left(disk).length,127,'起点的日志')
 const later=h.copy(),t128=later.next(f=>{for(let i=0;i<8;i++)f.put('terrain/5/'+i,blobValue(400000,i))}),t129=later.next()
 const run=async(name,seq,at,{first=128,until:wait}={})=>{
  const d=disk.copy(),gone=await keeper(d)
  // 上一个代次留下准备到一半的作业，回收要连描述一起清掉。
  await gone.w.begin({request:'1',prev:gone.w.head.seq,prevHash:gone.w.head.digest,tick:t128.tick,count:t128.count})
  gone.client.kill()
  const x=await keeper(d)
  let half,go,prepared
  const gate=new Promise(r=>{go=r}),reached=new Promise(r=>{half=r})
  const flight=x.commit({...t128,request:'1'},async i=>{if(i===30){half();await gate}}).then(()=>null,e=>e)
  await reached
  prepared=state(d).stages.filter(s=>s.split(',')[2]==='writing').at(-1).split(',')
  ok(+prepared[3]>0,'128 写了一部分')
  let step=0
  x.hook=()=>{
   const s=state(d),gc=s.stages.find(v=>/,(mark|sweep),/.test(v))
   // G5 之后、删任何东西之前发布 128；清完日志、清页之前发布 129。
   if(step===0&&gc?.includes('sweep')&&s.journal.length===127){
    step=1
    x.k.pause(true)
    go()
    flight.then(()=>x.k.pause(false))
   }else if(step===1&&s.seq===128&&s.journal.length===want.size+1&&first===129){
    step=2
    x.k.pause(true)
    x.commit({...t129,request:'2'}).then(()=>x.k.pause(false),()=>x.k.pause(false))
   }
  }
  const f=at?.(x.client,d)
  const result=await x.k.collect().then(v=>({v}),e=>({e}))
  if(f)ok(f.point&&result.e,name+' 没有断下来')
  else if(result.e)throw result.e
  x.client.kill()
  go()
  await flight
  same(state(d).seq,seq,name+' 盘上的序号')
  const points=await intact(d,later.text,name)
  same(Object.values(points),[seq,seq,35,83],name+' 的固定点')
  ok([...want].every(n=>left(d).includes(n)),name+' 该留的日志都在')
  // 重开的写者重新标记，最后正好剩下该留的。
  const r=await recover(d,{[seq]:later.text(seq)})
  stop(r.s)
  same([r.seq,state(d).head.maintenance],[seq,null],name+' 恢复')
  const y=await keeper(d)
  await y.k.collect()
  tidy(d,name)
  same(Object.values(await intact(d,later.text,name+' 重新回收')),[seq,seq,35,83],name)
  same(left(d),[...want].concat(seq>127?[128]:[],seq>128?[129]:[]),name+' 重新回收后的日志')
  same(state(d).stages,[],name+' 没有留下作业')
  y.client.kill()
 }
 const gcAt=(d,re)=>state(d).stages.some(s=>re.test(s))
 await run('G1',127,c=>c.fault({on:isTx(ALLOC,'commit'),how:'kill'}))
 await run('G2',127,c=>c.fault({on:isTx(ALLOC,'ack'),how:'kill'}))
 for(const n of [1,5,30])await run('G3 第 '+n+' 页',127,(c,d)=>c.fault({on:p=>p.kind==='read'&&p.store==='blobs'&&gcAt(d,/mark/),how:'kill',n}))
 for(const n of [1,3,5])await run('G4 第 '+n+' 段日志',127,(c,d)=>c.fault({on:p=>p.kind==='read'&&p.store==='journal'&&gcAt(d,/mark/),how:'kill',n}))
 await run('G5 前',127,(c,d)=>c.fault({on:p=>isTx(ALLOC,'commit')(p)&&gcAt(d,/mark/),how:'kill'}))
 await run('G5 后',127,(c,d)=>c.fault({on:p=>isTx(ALLOC,'ack')(p)&&gcAt(d,/sweep/),how:'kill'}))
 for(const kind of ['commit','ack'])await run('G6 '+kind,128,c=>c.fault({on:isTx(JOURNAL,kind),how:'kill'}))
 // 129 发布以后、还在清。
 const cleaning=d=>state(d).seq===129&&gcAt(d,/sweep/)
 await run('G7',129,(c,d)=>c.fault({on:p=>p.kind==='read'&&p.store==='heads'&&cleaning(d),how:'kill'}),{first:129})
 for(const kind of ['commit','ack'])await run('G8、G9 '+kind,129,(c,d)=>c.fault({on:p=>isTx(PAGES,kind)(p)&&cleaning(d),how:'kill'}),{first:129})
 // 清描述一个事务，解除标记一个事务。
 for(const kind of ['commit','ack'])await run('G10 '+kind,129,(c,d)=>c.fault({on:p=>isTx(ALLOC,kind)(p)&&cleaning(d),how:'kill'}),{first:129})
 await run('G11',129,(c,d)=>c.fault({on:p=>isTx(ALLOC,'commit')(p)&&cleaning(d),how:'kill',n:2}),{first:129})
 await run('G12',129,(c,d)=>c.fault({on:p=>isTx(ALLOC,'ack')(p)&&state(d).seq===129&&!state(d).head.maintenance,how:'kill'}),{first:129})
 await run('走完',129,null,{first:129})
 console.log('回收：G1 到 G12，书签 35 和导出 83 一直能恢复，日志正好留下 21 到 35 和 61 之后')
}
export async function keepTests(){
 await amended()
 await compacts()
 await collects()
}
if(process.argv[1]?.endsWith('store-keep.js'))await keepTests()
