// 提交协议的编码：规范 JSON、各种编号、页和头的校验值，以及从字节里直接切出记录条目。格式见
// docs/architecture/open-world-commit.md 第 2 节。记录值由 Rust 写成规范字节，这里原样搬运，不解析也不重写。
import {Hasher,hash} from './hash.js'
export const PAGE=256*1024,INLINE=4096,MAX=2n**64n-1n
export const STORES=['heads','journal','blobs','staging']
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
export const encode=s=>encoder.encode(s)
export const decode=b=>decoder.decode(b)
// code 给程序分支用，含义见 docs/architecture/open-world-store.md 的「错误」。detail 的字段并入错误对象。
export class CommitError extends Error{
 constructor(code,message,detail){
  super(message??code)
  this.name='CommitError'
  this.code=code
  Object.assign(this,detail)
 }
}
// 存档坏了：place 指到哪个仓库的哪个键，record 是受影响的记录键或键范围。type 是坏的是什么，诊断按它分类：
// head、conflict（两份头不同）、headless（头都没了）、final（头和末批对不上）、journal、chain（断链）、staging、record（记录不合规矩），
// 或者页种类 root、index、manifest、span、data。
const TYPES={heads:'head',journal:'journal',staging:'staging'}
export const damaged=(store,key,what,detail)=>new CommitError('damaged',`${store} ${JSON.stringify(key)}：${what}`,{place:{store,key,what,type:TYPES[store],...detail}})

// UTF-16 码元的先后和 UTF-8 字节的先后只在代理项与 U+E000 以上的字符之间不同，换过位置再比。
const unit=c=>c>=0xe000?c-0x800:c>=0xd800?c+0x2000:c
export function utf8(a,b){
 const n=Math.min(a.length,b.length)
 for(let i=0;i<n;i++){
  const x=a.charCodeAt(i),y=b.charCodeAt(i)
  if(x!==y)return unit(x)-unit(y)
 }
 return a.length-b.length
}
const text=s=>{
 if(/\p{Surrogate}/u.test(s))throw new TypeError('未配对的代理项')
 return JSON.stringify(s)
}
// 协议里的 C(x)，返回字符串。
export function canonical(x){
 if(x===null||typeof x==='boolean')return String(x)
 if(typeof x==='string')return text(x)
 if(typeof x==='number'&&Number.isSafeInteger(x)&&!Object.is(x,-0))return String(x)
 if(Array.isArray(x))return '['+Array.from(x,canonical).join()+']'
 if(x&&Object.getPrototypeOf(x)===Object.prototype)return '{'+Object.keys(x).sort(utf8).map(k=>text(k)+':'+canonical(x[k])).join()+'}'
 throw new TypeError('规范 JSON 写不出 '+(typeof x==='object'?x?.constructor?.name:typeof x+' '+String(x)))
}
// 只认规范写法：重新写出来必须和输入逐字节相同，重复字段、空白、小数和负零都过不去。
export function parse(bytes){
 const s=decode(bytes),x=JSON.parse(s)
 if(canonical(x)!==s)throw new SyntaxError('不是规范 JSON')
 return x
}

export const isU=s=>typeof s==='string'&&/^(0|[1-9]\d{0,19})$/.test(s)&&(s.length<20||s<='18446744073709551615')
export const isSeq=s=>typeof s==='string'&&/^[0-9a-f]{16}$/.test(s)
const isHash=s=>typeof s==='string'&&/^[0-9a-f]{32}$/.test(s)
const is32=n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff&&!Object.is(n,-0)
const tuple=(...is)=>x=>Array.isArray(x)&&x.length===is.length&&is.every((f,i)=>f(x[i]))
const isText=s=>typeof s==='string'&&s!==''
const oneOf=(...all)=>x=>all.includes(x)
const maybe=f=>x=>x===null||f(x)
const isBool=x=>typeof x==='boolean'
const dict=(key,value)=>x=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.entries(x).every(([k,v])=>key(k)&&value(v))
const shape=fields=>{
 const names=Object.keys(fields)
 return x=>!!x&&typeof x==='object'&&Object.keys(x).length===names.length&&names.every(k=>Object.hasOwn(x,k)&&fields[k](x[k]))
}
const isRev=tuple(isU,isU)
export const isRef=tuple(isU,is32,n=>is32(n)&&n<=PAGE,isHash)
export const isValueRef=tuple(isU,is32,isRef)
const point={root:isRef,base:isSeq,seq:isSeq,digest:isHash}
const isPoint=shape(point)
const isKey=s=>typeof s==='string'&&/^[!#-[\]-~]+$/.test(s)
export const same=(a,b)=>canonical(a)===canonical(b)
// 加一之前查溢出，不允许绕回 0。
const up=n=>{if(n>=MAX)throw new CommitError('overflow','计数器到了上限');return n+1n}
export const nextU=u=>String(up(BigInt(u)))
export const toSeq=n=>BigInt(n).toString(16).padStart(16,'0')
export const seqOf=s=>BigInt('0x'+s)
export const nextSeq=s=>toSeq(up(seqOf(s)))
export const ZERO=toSeq(0)

const batchFields={world:isText,epoch:isU,batch:isU,seq:isSeq,prev:isSeq,prevHash:isHash,tick:isU,count:isU,manifest:isRef,digest:isHash}
const headFields={
 world:isText,format:x=>x===2,state:oneOf('creating','ready','retired'),epoch:isU,held:isBool,high:isU,
 seq:maybe(isSeq),tick:maybe(isU),batch:maybe(isU),digest:maybe(isHash),root:maybe(isRef),previous:maybe(isRef),
 bookmarks:dict(()=>true,shape({...point,tick:isU,time:isU})),exports:dict(isU,isPoint),
 // 末批 world 记录里的场景和模式，和它发布的时间（1970 年以来的毫秒），列世界时不用去翻记录。
 scenario:maybe(isText),mode:maybe(isText),time:maybe(isU),
 // 最近一次完整导出到了哪个提交、什么时候。
 exported:maybe(shape({seq:isSeq,time:isU})),
 maintenance:maybe(shape({kind:oneOf('compact','gc'),job:isU,epoch:isU})),check:isHash
}
const stageFields={
 world:isText,job:isU,epoch:isU,request:isU,kind:oneOf('init','batch','compact','bookmark','import','export','gc'),
 state:oneOf('writing','sealed','abandoned','mark','sweep'),prev:maybe(isSeq),prevHash:maybe(isHash),seq:maybe(isSeq),tick:maybe(isU),
 count:maybe(isU),written:is32,top:maybe(isRef),digest:maybe(isHash),source:maybe(isPoint),expectedRoot:maybe(isRef),cut:maybe(isU),
 protected:x=>Array.isArray(x)&&x.every(isU),check:isHash
}
const isBatch=shape(batchFields),isHead=shape(headFields),isStage=shape(stageFields)
const isRoot=shape({world:isText,seq:isSeq,tick:isU,batch:isU,digest:isHash,count:isU,index:isRef})
const without=(x,field)=>{const y={...x};delete y[field];return y}
const digestOf=(x,field)=>hash(canonical(without(x,field)))
const stamp=(x,field)=>({...x,[field]:digestOf(x,field)})
export const stampHead=h=>stamp(h,'check')
export const stampStage=s=>stamp(s,'check')
export const stampBatch=b=>stamp(b,'digest')
export const initDigest=(world,batch,seq,tick,index)=>hash(canonical(['init',world,batch,seq,tick,index]))
// 头、临时描述和日志在库里是对象。坏了就报出是哪一条。
const checked=(store,ok,field)=>(key,x)=>{
 if(x===undefined)throw damaged(store,key,'缺失')
 if(!ok(x))throw damaged(store,key,'字段不合格式')
 if(digestOf(x,field)!==x[field])throw damaged(store,key,'校验值不符')
 if(x.world!==key[0])throw damaged(store,key,'属于别的世界')
 return x
}
const checkStageRow=checked('staging',isStage,'check'),checkBatchRow=checked('journal',isBatch,'digest'),checkHeadRow=checked('heads',isHead,'check')
export function checkStage(key,x){
 checkStageRow(key,x)
 if(x.job!==key[1])throw damaged('staging',key,'作业号不符')
 return x
}
export function checkBatch(key,x){
 checkBatchRow(key,x)
 if(x.seq!==key[1]||x.seq===ZERO||seqOf(x.prev)+1n!==seqOf(x.seq))throw damaged('journal',key,'序号不符')
 return x
}
// 两份头一起判断。head 是唯一可信的那份，没有就是 null；faults 是哪份坏了或两份冲突。
export function judgeHeads(world,rows){
 const faults=[],good=[]
 if(rows.every(r=>r===undefined))return {head:null,missing:true,faults}
 rows.forEach((x,i)=>{
  const key=[world,i]
  try{
   checkHeadRow(key,x)
   const committed=[x.seq,x.tick,x.batch,x.digest,x.root,x.scenario,x.mode,x.time]
   if(x.state==='creating'?committed.some(v=>v!==null):x.state==='ready'&&committed.some(v=>v===null))throw damaged('heads',key,'状态和提交字段对不上')
   good.push(x)
  }catch(e){faults.push(e)}
 })
 if(good.length===2&&good[0].check!==good[1].check)return {head:null,faults:[damaged('heads',[world],'两份头都有效但内容不同',{type:'conflict'})]}
 return {head:good[0]??null,faults}
}

// 目录提示跟 S0 一起写。它不参与提交校验，坏了按没有处理。
export const packKey=packs=>hash(canonical(packs))
export const upgradeSource=(source,label)=>hash(canonical([source,label]))
const isHint=shape({world:isText,packs:isHash,origin:maybe(isHash),check:isHash})
export const stampHint=(world,packs,origin=null)=>stamp({world,packs:packKey(packs),origin},'check')
export function readHint(world,h){
 try{return isHint(h)&&h.world===world&&digestOf(h,'check')===h.check?h:null}catch{return null}
}

// 名签：玩家给世界起的名字和记下的地点，在 heads 仓库里另占一行 [世界,2]，不在两份头里，也不进世界的摘要。
// 不进头，是因为头每次提交都重写，而且改它要有写权；名签随时能改，别的窗口开着这个世界也一样。它坏了就当没有，世界照样打得开。
export const NAME=200,PLACES=200
const within=(low,high)=>n=>Number.isInteger(n)&&n>=low&&n<high&&!Object.is(n,-0),isXY=within(-(2**31),2**31)
const isAt=tuple(isXY,isXY,within(0,2**32))
const isName=s=>isText(s)&&s.length<=NAME&&s.isWellFormed()
const isPlace=shape({name:isName,at:isAt})
const isLabel=shape({name:maybe(isName),places:x=>Array.isArray(x)&&x.length<=PLACES&&x.every(isPlace)})
const isLabelRow=shape({world:isText,name:()=>true,places:()=>true,check:isHash})
export const blank=()=>({name:null,places:[]})
// 外面来的名签（导出文件里的）：不合格式就是 null。
export const checkLabel=x=>isLabel(x)?{name:x.name,places:x.places}:null
// 库里的一行，没有或者坏了都是 null。
export function readLabel(world,x){
 try{return isLabelRow(x)&&x.world===world&&digestOf(x,'check')===x.check?checkLabel({name:x.name,places:x.places}):null}catch{return null}
}
// change 是 {name} 改名、{add} 记一个地点、{drop} 忘掉一个，都可以不写。同样的地点只记一次，所以做两遍和做一遍一样。
export function relabel(label,{name,add,drop}){
 const bad=()=>{throw new CommitError('input','名字或地点不合格式')},is=p=>q=>same(p,q)
 let {places}=label
 if(name!==undefined&&!isName(name)||add&&!isPlace(add))bad()
 if(drop)places=places.filter(p=>!is(drop)(p))
 if(add&&!places.some(is(add)))places=[...places,add]
 if(places.length>PLACES)throw new CommitError('places','地点最多 '+PLACES+' 个')
 return {name:name??label.name,places}
}
export const stampLabel=(world,label)=>stamp({world,...label},'check')

export const kinds=['data','span','manifest','index','root']
const pageHash=(p,payload)=>new Hasher().update(canonical([p.world,p.job,p.no,p.kind,p.codec,p.rev,p.length])).update(payload).finish()
// payload 是独占一块 ArrayBuffer 的字节，之后不能再改。
export function makePage(world,epoch,job,no,kind,payload){
 if(payload.length>PAGE)throw new RangeError('页太大：'+payload.length)
 if(no>0xffffffff)throw new CommitError('overflow','页号到了上限')
 const p={world,job,no,kind,codec:1,rev:[epoch,job],length:payload.length}
 p.hash=pageHash(p,payload)
 p.payload=payload.buffer.byteLength===payload.length?payload.buffer:payload.slice().buffer
 return p
}
export const refOf=p=>[p.job,p.no,p.length,p.hash]
// 按引用核对一页，返回载荷字节。kind 是应有的页种类。
export function checkPage(world,ref,kind,p){
 const key=[world,ref[0],ref[1]],bad=what=>{throw damaged('blobs',key,what,{type:kind})}
 if(p===undefined)bad('缺页')
 if(!(p.payload instanceof ArrayBuffer)||p.world!==world||p.job!==ref[0]||p.no!==ref[1]||!isRev(p.rev)||p.rev[1]!==p.job)bad('页头和键不符')
 if(p.codec!==1)bad('不认识的页编码 '+p.codec)
 if(p.kind!==kind)bad(`页种类是 ${p.kind}，应为 ${kind}`)
 if(p.length!==ref[2]||p.payload.byteLength!==ref[2])bad(`长度 ${p.payload.byteLength}，应为 ${ref[2]}`)
 const payload=new Uint8Array(p.payload)
 if(p.hash!==ref[3]||pageHash(p,payload)!==ref[3])bad('摘要不符')
 return payload
}
// a 是库里的，可能已经坏了。
export const samePage=(a,b)=>a?.payload instanceof ArrayBuffer&&isRev(a.rev)&&['world','job','no','kind','codec','length','hash'].every(k=>a[k]===b[k])&&same(a.rev,b.rev)&&equal(new Uint8Array(a.payload),new Uint8Array(b.payload))
export function equal(a,b){
 if(a.length!==b.length)return false
 for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false
 return true
}
// 根页、跨度页和清单内页都很小，整页解析。
export function readJson(world,ref,payload,ok,type){
 const bad=what=>damaged('blobs',[world,ref[0],ref[1]],what,{type})
 let x
 try{x=parse(payload)}catch(e){throw bad(e.message)}
 if(!ok(x))throw bad('载荷不合格式')
 return x
}
export function readRoot(world,ref,payload){
 const r=readJson(world,ref,payload,isRoot,'root')
 if(r.world!==world)throw damaged('blobs',[world,ref[0],ref[1]],'根属于别的世界',{type:'root'})
 return r
}
const list=f=>x=>Array.isArray(x)&&x.length>0&&x.every(f)
export const isSpan=shape({level:n=>is32(n)&&n>0,parts:list(isValueRef)})
export const isNode=shape({level:n=>is32(n)&&n>0,children:list(tuple(isKey,isKey,isU,isRef))})

// 从 at 起读一个条目 ["键",["代次","变化"],值]，返回键、修订、值的起止和下一字节的位置。格式不对抛 SyntaxError。
// 值是 null、对象或 ValueRef，对象只找到配对的括号，内容由 Rust 载入时检查。
const QUOTE=34,COMMA=44,OPEN=91,SHUT=93,BRACE=123,UNBRACE=125,BACK=92
const ascii=(b,from,to)=>{
 let s=''
 for(let i=from;i<to;i++)s+=String.fromCharCode(b[i])
 return s
}
export function readEntry(b,at,end=b.length){
 const bad=what=>{throw new SyntaxError(what+'，在第 '+at+' 字节')}
 const expect=s=>{for(let i=0;i<s.length;i++)if(b[at++]!==s.charCodeAt(i))bad('条目应有 '+s)}
 const word=()=>{
  const from=at
  while(at<end&&b[at]!==QUOTE)at++
  return ascii(b,from,at)
 }
 const start=at
 expect('["')
 const key=word()
 expect('",["')
 const epoch=word()
 expect('","')
 const change=word()
 expect('"],')
 if(!isKey(key)||!isU(epoch)||!isU(change))bad('键或修订不合格式')
 const from=at
 if(b[at]===BRACE){
  let depth=0
  do{
   const c=b[at++]
   if(c===QUOTE){
    while(b[at]!==QUOTE){if(at>=end)bad('条目没有结束');at+=b[at]===BACK?2:1}
    at++
   }else if(c===BRACE||c===OPEN)depth++
   else if(c===UNBRACE||c===SHUT)depth--
   else if(at>end)bad('条目没有结束')
  }while(depth)
 }else if(b[at]===OPEN){
  while(at<end&&!(b[at]===SHUT&&b[at+1]===SHUT))at++
  at+=2
 }else expect('null')
 const to=at
 expect(']')
 if(at>end)bad('条目没有结束')
 return {key,rev:[epoch,change],start,from,to,end:at,kind:b[from]===BRACE?'value':b[from]===OPEN?'ref':'deleted'}
}
// 叶页是 {"entries":[条目,…],"level":0}，逐条切开，不解析记录值。
const HEAD=encode('{"entries":['),TAIL=encode('],"level":0}')
export const LEAF=HEAD.length+TAIL.length
export function joinLeaf(entries,size){
 const out=new Uint8Array(size)
 out.set(HEAD)
 let at=HEAD.length
 entries.forEach((e,i)=>{
  if(i)out[at++]=COMMA
  out.set(e,at)
  at+=e.length
 })
 out.set(TAIL,at)
 return out
}
export const isLeaf=b=>b.length>=LEAF&&equal(b.subarray(0,HEAD.length),HEAD)
export function*splitLeaf(b){
 const end=b.length-TAIL.length
 if(!isLeaf(b)||!equal(b.subarray(end),TAIL))throw new SyntaxError('叶页首尾不对')
 for(let at=HEAD.length;at<end;){
  if(at>HEAD.length&&b[at++]!==COMMA)throw new SyntaxError('条目之间缺逗号')
  const e=readEntry(b,at,end)
  yield e
  at=e.end
 }
}
