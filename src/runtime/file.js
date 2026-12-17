// 导出的文件：一个世界某个提交的全部记录，装成一个文件。格式见 docs/architecture/open-world-store.md。
// 写的时候边读边压边交出去，读的时候先看末尾的描述，再从头读一遍核对；内存里都只有几片。不碰数据库，也不碰规则。
import {CommitError,canonical,checkLabel,decode,encode,parse,readEntry} from './store/codec.js'
import {Hasher} from './store/hash.js'
import {concat} from './store/tree.js'
// 开头：标记、格式版本、压缩方式，补零到 16 字节。结尾：描述的长度、全部前文的摘要、标记，一共 28 字节。
const HEAD=encode('GREGTORY'),TAIL=encode('GREGTEND'),FRONT=16,BACK=28
export const FORM={front:FRONT,back:BACK}
export const VERSION=1,PLAIN=0,GZIP=1
// 读文件的限额。记录要整个装进 WASM 的内存里试载，再大的世界本来也打不开；超过它们的文件不是这里写出来的，或者是解压炸弹。
export const LIMITS={file:256<<20,raw:512<<20,count:4<<20,line:16<<20,about:1<<20}
// 一次从文件里读多少，一次给解压器多少：一片最多胀大一千倍，给小一点才来得及发现超限。
const READ=1<<20,SIP=16<<10
const broken=what=>new CommitError('broken','文件不完整或者损坏：'+what)
const limit=what=>new CommitError('limit',what)
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
const unhex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16))
const NL=10

// 看着条目流过去：数条数和字节，留住最后一条。
class Lines{
 count=0
 raw=0
 last=null
 #part=[]
 #size=0
 constructor(limits){this.limits=limits}
 push(b){
  this.raw+=b.length
  let from=0
  for(let at;(at=b.indexOf(NL,from))>=0;from=at+1){
   this.#take(b.subarray(from,at+1))
   this.last=this.#part
   this.#part=[]
   this.#size=0
   this.count++
  }
  this.#take(b.subarray(from))
  // 分片马上会交给别人，要留到下一片的自己抄一份。
  const own=p=>p.buffer===b.buffer?p.slice():p
  if(this.last)this.last=this.last.map(own)
  this.#part=this.#part.map(own)
  if(this.raw>this.limits.raw)throw limit('解压后超过 '+this.limits.raw+' 字节')
  if(this.count>this.limits.count)throw limit('超过 '+this.limits.count+' 条记录')
 }
 #take(b){
  if(!b.length)return
  this.#part.push(b)
  this.#size+=b.length
  if(this.#size>this.limits.line)throw limit('一条记录超过 '+this.limits.line+' 字节')
 }
 get open(){return this.#part.length>0}
}
// 记录流最后一条一定是 world（键里它排在最后），从里面取出玩家和载入要看的。
function about(line){
 const b=concat(line),e=readEntry(b,0)
 if(e.key!=='world')throw Error('最后一条是 '+e.key)
 const {id,scenario,mode,height,generator,packs,rules,format,tick}=parse(b.subarray(e.from,e.to))
 return {id,scenario,mode,height,generator,packs,rules,format,tick}
}
export const canPack=()=>typeof CompressionStream==='function'

// 写一个文件。source(chunk) 依次把条目流的分片交给 chunk 并等它，交出来就不能再改，返回 {seq,tick,count}；sink(字节) 可以是异步的，写得慢读得就慢。
// more 是附在描述里的别的字段，现在只有 label：世界的名签，见 codec.js。返回描述。抛错时 sink 已经收到的部分作废。
export async function pack(source,sink,{more={},gzip=canPack()}={}){
 const sum=new Hasher(),lines=new Lines({raw:Infinity,count:Infinity,line:Infinity})
 let bytes=0
 const out=async b=>{sum.update(b);bytes+=b.length;await sink(b)}
 const front=new Uint8Array(FRONT)
 front.set(HEAD)
 front[8]=VERSION
 front[9]=gzip?GZIP:PLAIN
 await out(front)
 let meta
 if(gzip){
  const {readable,writable}=new CompressionStream('gzip'),w=writable.getWriter()
  const drain=(async()=>{for(const r=readable.getReader();;){const {done,value}=await r.read();if(done)return;await out(value)}})()
  // 写出去失败了，压缩器不会再有人取，等在它上面的也要醒过来。
  const failed=new Promise((_,no)=>drain.catch(no))
  failed.catch(()=>{})
  try{
   meta=await source(async b=>{lines.push(b);await Promise.race([w.ready,failed]);w.write(b).catch(()=>{})})
   await Promise.race([w.close(),failed])
   await drain
  }catch(e){w.abort(e).catch(()=>{});drain.catch(()=>{});throw e}
 }else meta=await source(async b=>{lines.push(b);await out(b)})
 if(lines.open||!lines.count||String(lines.count)!==meta.count)throw new CommitError('history','记录流和它的条数对不上')
 const note={...more,world:about(lines.last),seq:meta.seq??null,count:String(lines.count),raw:String(lines.raw)},text=encode(canonical(note))
 if(note.world.tick!==meta.tick)throw new CommitError('history','记录流和它的 Tick 对不上')
 await out(text)
 const length=new Uint8Array(4)
 new DataView(length.buffer).setUint32(0,text.length,true)
 await out(length)
 await sink(concat([unhex(sum.finish()),TAIL]))
 return {...note,bytes:bytes+BACK-4}
}

const read=async(file,from,to)=>{
 try{
  const b=new Uint8Array(await file.slice(from,to).arrayBuffer())
  if(b.length===to-from)return b
 }catch(e){throw new CommitError('file','读不了这个文件：'+e.message)}
 throw broken('读的途中变短了')
}
const isText=x=>typeof x==='string',isN=x=>isText(x)&&/^(0|[1-9]\d{0,15})$/.test(x)
// 看文件的描述，只读头尾，还没有核对摘要，给玩家看个大概用。file 是 File 或 Blob。
// 返回 {world:{id,scenario,mode,height,generator,packs,rules,format,tick},label,seq,count,raw,gzip,bytes,end}，end 是记录流到哪里为止。
export async function peek(file,limits=LIMITS){
 if(file.size>limits.file)throw limit(`文件超过 ${limits.file} 字节`)
 if(file.size<FRONT+BACK)throw broken('太短')
 const front=await read(file,0,FRONT)
 if(HEAD.some((x,i)=>x!==front[i]))throw new CommitError('format','不是导出的世界')
 const end=await read(file,file.size-BACK,file.size)
 // 新版本写的先说清楚，不当成损坏。
 if(front[8]>VERSION)throw new CommitError('incompatible','文件格式比这个版本新',{why:'file'})
 if(front[8]!==VERSION||front[9]>GZIP||front.subarray(10).some(x=>x)||TAIL.some((x,i)=>x!==end[BACK-8+i]))throw broken('头尾不对')
 const size=new DataView(end.buffer).getUint32(0,true),at=file.size-BACK-size
 if(size>limits.about||at<FRONT)throw broken('描述的长度不对')
 const text=await read(file,at,file.size-BACK)
 let note
 try{note=parse(text)}catch{throw broken('描述读不懂')}
 const w=note?.world
 if(!w||![w.scenario,w.mode,w.id].every(isText)||![w.tick,note.count,note.raw].every(isN)||!w.generator||!Array.isArray(w.packs))throw broken('描述缺字段')
 if(note.label!==undefined&&!checkLabel(note.label))throw broken('名字或地点不合格式')
 if(+note.raw>limits.raw)throw limit(`解压后超过 ${limits.raw} 字节`)
 if(+note.count>limits.count)throw limit(`超过 ${limits.count} 条记录`)
 return {...note,gzip:front[9]===GZIP,bytes:file.size,end:at}
}
// 从头读一遍，依次产出条目流的分片。走完没有抛错，前面给出的才算数：摘要、条数和长度都在最后核对。
// note 是 peek 的结果。seen(读到第几个字节) 报进度。
export async function*unpack(file,note,{limits=LIMITS,seen=()=>{}}={}){
 const sum=new Hasher(),lines=new Lines({...limits,raw:Math.min(limits.raw,+note.raw),count:Math.min(limits.count,+note.count)}),{end}=note
 const raw=async function*(){
  for(let at=0;at<file.size-BACK+4;){
   const to=Math.min(at<end?end:file.size-BACK+4,at+READ),b=await read(file,at,to)
   sum.update(b)
   seen(to)
   const part=b.subarray(Math.max(0,FRONT-at),Math.max(0,end-at))
   if(part.length)yield part
   at=to
  }
 }
 const over=()=>broken('比描述里说的长')
 const check=b=>{try{lines.push(b)}catch(e){throw +note.raw<limits.raw&&lines.raw>+note.raw||+note.count<limits.count&&lines.count>+note.count?over():e}return b}
 if(note.gzip)for await(const b of gunzip(raw()))yield check(b)
 else for await(const b of raw())yield check(b.slice())
 const tail=await read(file,file.size-BACK+4,file.size)
 if(sum.finish()!==hex(tail.subarray(0,16)))throw broken('摘要不符')
 if(lines.open||lines.count!==+note.count||lines.raw!==+note.raw)throw broken('条数或者长度不符')
 let w
 try{w=about(lines.last)}catch(e){throw broken(e.message)}
 if(canonical(w)!==canonical(note.world))throw broken('描述和记录对不上')
}
async function*gunzip(source){
 if(typeof DecompressionStream!=='function')throw new CommitError('format','这个浏览器解不开压缩过的文件')
 const {readable,writable}=new DecompressionStream('gzip'),w=writable.getWriter(),r=readable.getReader()
 let stop=false,wrong=null
 const feed=(async()=>{
  for await(const b of source)for(let at=0;at<b.length;at+=SIP){
   await w.ready
   if(stop)return
   w.write(b.slice(at,at+SIP)).catch(()=>{})
  }
  await w.close()
 })().catch(e=>{wrong??=e;w.abort(e).catch(()=>{})})
 try{
  for(;;){
   const {done,value}=await r.read()
   if(done)break
   yield value
  }
  await feed
  if(wrong)throw wrong
 }catch{throw wrong instanceof CommitError?wrong:broken('解不开')}
 finally{stop=true;r.cancel().catch(()=>{});w.abort().catch(()=>{});await feed}
}
