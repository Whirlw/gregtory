// 导出和导入的流程，还有不用先打开世界的那些事（目录、诊断、分支）。文件格式在 file.js，数据库在 store/，
// 规则一侧只通过 core() 给的临时 WASM 世界试载，碰不到正在玩的那个。
import {hash,Hasher} from './store/hash.js'
import {CommitError,blank,canonical,relabel,upgradeSource} from './store/codec.js'
import {candidate} from './store/worlds.js'
import {LIMITS,pack,peek,unpack} from './file.js'
// 换了快照、存储 Worker 没了、被接管，都从头再写一份。
const TRIES=6,AGAIN=['moved','stopped','gone','worker','unknown','closed','blocked','abort','lost']
// 记录没坏，是规则、内容包、场景或生成器对不上。
export const VERSIONS=['version','content','scenario','generator','params']
const PART=4<<20

// 文件写到哪里。open() 从头开始写一份，返回 {write(字节),done(),drop()}：done 兑现成这份文件，drop 丢掉写了一半的。
// 拼成 Blob：攒够一段就交给浏览器，它自己决定放内存还是磁盘，这里不留整个文件。局域网网页只能用这个。
export const toBlob=()=>{
 let parts=[],open=[],size=0
 const cut=()=>{if(size)parts.push(new Blob(open));open=[];size=0}
 return {
  async write(b){open.push(b);size+=b.length;if(size>=PART)cut()},
  async done(){cut();return new Blob(parts,{type:'application/octet-stream'})},
  async drop(){parts=open=[]}
 }
}
// 直接写进玩家选好的文件。done 之前原来的内容不动。
export const toHandle=handle=>async()=>{
 const w=await handle.createWritable()
 return {write:b=>w.write(b),done:()=>w.close().then(()=>null),drop:()=>w.abort()}
}
const stopped=signal=>{if(signal?.aborted)throw new CommitError('cancelled','取消了')}
// 写文件出的错和读库出的错要分得开：重读没有用，要玩家换个地方。
const guarded=async f=>{try{return await f()}catch(e){throw new CommitError('file','写不了这个文件：'+e.message)}}
// source 从头写出一份，open 是上面两种之一。返回 {file,…描述}。
async function write(source,{open=toBlob,signal,progress=()=>{},label}){
 const out=await guarded(open)
 let raw=0
 try{
  const note=await pack(chunk=>source(async b=>{stopped(signal);raw+=b.length;await chunk(b);progress(raw)}),b=>guarded(()=>out.write(b)),{more:label?{label}:{}})
  stopped(signal)
  return {...note,file:await guarded(()=>out.done())}
 }catch(e){await Promise.resolve(out.drop()).catch(()=>{});throw e}
}
// 从库里导出一个边界，from 同 Store.records。自己有写权就先固定住，游戏可以接着玩；没有写权、或者盘满得固定不了，
// 就直接读，途中换了快照再来一次。世界坏了就退到还能恢复的最远边界，lost 是丢掉的序号。
// 名签读库里现在的，读不到才用 label：世界坏了也照样导得出来。返回 {file,label,seq,count,raw,bytes,world,lost}。
export async function save(store,world,{from={},label,...options}={}){
 const {signal}=options
 let job=null,done=false,way=from,lost=null
 stopped(signal)
 if(!from.root&&store.writing&&!store.lost&&store.head?.world===world)try{({job}=await store.pin(from));way={job}}catch(e){if(from.name!==undefined&&e.code==='gone')throw e}
 try{
  for(let n=1;;n++)try{
   label=await store.label(world).catch(()=>label)
   const note=await write(chunk=>store.records(world,way,chunk),{...options,label})
   done=true
   return {...note,lost}
  }catch(e){
   stopped(signal)
   if(n===TRIES)throw e
   if(e.code==='damaged'&&!lost&&way.root===undefined&&from.name===undefined&&from.seq===undefined){
    const d=await store.diagnose(world)
    if(!d.reach)throw e
    way={root:d.reach.root,seq:d.reach.seq}
    lost=d.lost
   }else if(!AGAIN.includes(e.code)||e.code==='gone'&&way.job===undefined)throw e
   // 固定点被接手的窗口解除了。
   else if(e.code==='gone')way=from
  }
 }finally{
  // 放不开的由 Store 记着，下次存成功以后再放。写权已经不在的，留给接手的窗口。
  if(job!==null)await store.unpin(job,{done:done&&!lost}).catch(()=>{})
 }
}
// 从内存里的世界导出，库完全不能用时也行。写完之前世界不能变。
export const dump=(core,{rest,...options})=>write(async chunk=>{
 const {tick,count}=core.call('dump')
 for(let b;(b=core.dump(256<<10)).length;){await chunk(b.slice());await rest?.()}
 return {seq:null,tick,count}
},options)

// 预览和确认都从同一边界试载。确认码也用来找发布后丢了回执的副本，不能覆盖玩家后来玩的进度。
// 作废的 ID 不复用。相同输入的并发创建争同一个 ID，只有赢家能发布。
async function upgraded(store,c,report,source,label,confirm,signal){
 const token=hash(canonical([source,c.call('digest'),report,label]))
 if(!confirm)return {upgrade:report,token}
 if(confirm!==token)throw new CommitError('moved')
 const prefix='u'+token+'-',origin=source.length===3?upgradeSource(source,label):null
 const chunks=function*(){
  c.call('dump')
  for(let b;(b=c.dump(256<<10)).length;){stopped(signal);yield b.slice()}
 }
 const {tick,count}=c.call('dump')
 for(let i=0;;i++){
  stopped(signal)
  const world=prefix+i
  try{return await store.plant(world,{tick,count,chunks,label,upgrade:true,origin})}
  catch(e){
   if(e.code!=='taken')throw e
   // 上次中断在发布之前，清掉还没做完又没人写的。还在写就让玩家稍后再来。
   await store.tidy()
   const old=(await store.list()).find(w=>w.world===world)
   if(!old)continue
   if(old.damaged)throw new CommitError('damaged')
   if(old.state!=='ready')throw new CommitError('busy')
   return {world,seq:old.seq,tick:old.tick,existing:true}
  }
 }
}
// 从文件建一个新世界。先从头读一遍，核对摘要、在临时的 WASM 世界里试载；都通过了再读第二遍，边核对边写进库，最后一步才出现在目录里。
// packs 同 open，scenarios 是认识的场景 {场景 ID:{slots,land}}。名签用文件里的，里面没有名字就叫 name。返回 {world,seq,tick,about}，原有的世界都不动，之后用 open 打开。
export async function take(store,core,file,{packs,scenarios,name,confirm,limits=LIMITS,signal,progress=()=>{}}){
 const about=await peek(file,limits),{scenario}=about.world,total=file.size*2,label=relabel(about.label??blank(),about.label?.name?{}:{name})
 const refuse=(why,message)=>{throw new CommitError('incompatible',message,{why,about})}
 if(!Object.hasOwn(scenarios,scenario))refuse('scenario','不认识的场景 '+scenario)
 const pass=async function*(before){for await(const b of unpack(file,about,{limits,seen:at=>progress((before+at)/total)})){stopped(signal);yield b}}
 {
  const c=core(),sum=new Hasher()
  for await(const b of pass(0)){c.feed(b);sum.update(b)}
  try{
   const report=c.call('upgrade',{packs,scenario,...scenarios[scenario]})
   if(confirm&&!report)throw new CommitError('moved')
   if(report)return {...await upgraded(store,c,report,['file',sum.finish()],label,confirm,signal),about}
  }
  catch(e){
   if(!e.code)throw new CommitError('crash','试载时规则一侧停下了：'+e.message)
   if(e.code==='record'&&e.key==='world'&&VERSIONS.includes(e.why))throw new CommitError('incompatible','版本不符',{why:e.why,items:e.items,about})
   // 只是地形还没载入，记录本身没有问题。
   if(!(e.code==='record'&&e.missing?.length))throw e
  }
 }
 for(let n=1;;n++)try{
  const made=await store.plant(candidate(Date.now()),{tick:about.world.tick,count:about.count,chunks:()=>pass(file.size),label})
  return {world:made.world,seq:made.seq,tick:made.tick,about}
 }catch(e){if(e.code!=='taken'||n===8)throw e}
}

// 不用先打开世界就能做的事。store 是单独的一个 Store，不和正在玩的那个共用。
export class Shelf{
 #store
 #core
 #busy=false
 constructor({store,core}){this.#store=store;this.#core=core}
 list(packs){return this.#store.list(packs&&this.#core().call('packs',{packs}))}
 async upgrade({world,from={},packs,scenario,slots,land,confirm}){
  if(this.#busy)throw new CommitError('busy')
  this.#busy=true
  try{
   const c=this.#core(),store=this.#store
   const {seq,digest}=await store.records(world,from,b=>c.feed(b))
   const report=c.call('upgrade',{packs,scenario,slots,land})
   if(confirm&&!report)throw new CommitError('moved')
   if(!report)return null
   const label=await store.label(world)
   return await upgraded(store,c,report,[world,seq,digest],label,confirm)
  }finally{this.#busy=false}
 }
 measure(world){return this.#store.measure(world)}
 about(world){return this.#store.about(world)}
 diagnose(world){return this.#store.diagnose(world)}
 remove(world,options){return this.#store.remove(world,options)}
 branch(world,from,to,label){return this.#store.branch(world,from,to,label)}
 label(world,change){return this.#store.label(world,change)}
 export(world,options){return save(this.#store,world,options)}
 // 一次导入一个。
 async import(file,options){
  if(this.#busy)throw new CommitError('busy','正在导入另一个文件')
  this.#busy=true
  try{return await take(this.#store,this.#core,file,options)}finally{this.#busy=false}
 }
 close(){this.#store.close()}
}
