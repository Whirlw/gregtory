// 从根加日志读出完整记录集合，边读边校验，不执行玩法规则。过程见提交协议第 10 节。
// 出错一律抛 damaged，place 指到坏的页、日志或头，绝不跳过坏的部分继续给数据。
import {CommitError,STORES,ZERO,checkBatch,checkPage,damaged,encode,initDigest,isLeaf,isNode,isRef,isSpan,isValueRef,judgeHeads,nextSeq,parse,readJson,readRoot,splitLeaf} from './codec.js'
import {concat} from './tree.js'
// 一次只读事务最多取多少载荷。
const FETCH=4<<20
// 沿日志走的时候一次先取多少批。一批一个事务的话，一直在写的世界压实永远追不上。
const AHEAD=32
const idOf=ref=>ref[0]+'/'+ref[1]

// 除了头，这个世界还有没有留下东西。
export const remains=(t,world)=>Promise.all(['journal','blobs','staging'].map(s=>t.keys(s,[world],{limit:1}))).then(a=>a.some(k=>k.length))
// 只读事务的外壳，link 见 link.js。一个 Reader 只读一个世界。
// gate 在每次取页之前等一下，维护作业靠它暂停和停下。seen 给回收用：走过的页记在 pages 里，走过的整棵子树和大值不再走第二遍，
// 也就不产出里面的记录，只有条数照算。
export class Reader{
 bytes=0
 // 先取来的页，还没有校验，用到时才校验。
 #warm=new Map()
 constructor(link,world,{gate=()=>{},seen=null,fetch=FETCH}={}){Object.assign(this,{link,world,gate,seen,fetch})}
 #again(what){
  if(!this.seen)return false
  const key=JSON.stringify(what)
  return this.seen.trees.has(key)||(this.seen.trees.add(key),false)
 }
 // 两份头都没有、数据还在，是头丢了，不是没有这个世界。
 async heads(){
  const [rows,left]=await this.link.read(STORES,t=>Promise.all([Promise.all([0,1].map(i=>t.get('heads',[this.world,i]))),remains(t,this.world)])),r=judgeHeads(this.world,rows)
  if(r.missing&&left)return {head:null,faults:[damaged('heads',[this.world],'两份头都缺失，数据还在',{type:'headless'})]}
  return r
 }
 // 要求两份头都完好且相同。
 async head(){
  const {head,missing,faults}=await this.heads()
  if(missing)throw new CommitError('missing','没有世界 '+this.world)
  if(faults.length)throw faults[0]
  return head
 }
 // 按引用取页，逐页产出校验过的载荷，顺序和 refs 一致。kindOf(第几个) 是应有的页种类。
 async *pages(kindOf,refs){
  for(let at=0;at<refs.length;){
   const part=[],first=at
   for(let n=0;at<refs.length&&(!part.length||n+refs[at][2]<=this.fetch);at++){part.push(refs[at]);n+=refs[at][2]}
   const rows=new Map(part.map(r=>[idOf(r),this.#warm.get(idOf(r))])),cold=part.filter(r=>!rows.get(idOf(r)))
   for(const r of part)this.#warm.delete(idOf(r))
   if(cold.length){
    await this.gate()
    for(const [i,p] of (await this.#fetch(cold)).entries())rows.set(idOf(cold[i]),p)
   }
   for(const [i,ref] of part.entries()){
    const payload=checkPage(this.world,ref,kindOf(first+i),rows.get(idOf(ref)))
    this.bytes+=payload.length
    this.seen?.pages.add(idOf(ref))
    yield payload
   }
  }
 }
 #fetch(refs){return this.link.read('blobs',t=>Promise.all(refs.map(r=>t.get('blobs',[this.world,r[0],r[1]]))))}
 // from 起、到 to 为止的几条日志，没有校验，序号到条目的映射。顺便把它们清单的顶页先取来。
 async batches(from,to){
  await this.gate()
  const rows=await this.link.read('journal',t=>t.scan('journal',{from:[this.world,from],to:[this.world,to+'\0']},{limit:AHEAD})),tops=[]
  let n=0
  for(const [,b] of rows)if(isRef(b?.manifest)&&(n+=b.manifest[2])<=this.fetch)tops.push(b.manifest)
  this.#warm=new Map(tops.length?(await this.#fetch(tops)).map((p,i)=>[idOf(tops[i]),p]):[])
  return new Map(rows.map(([k,b])=>[k[1],b]))
 }
 async page(kind,ref){for await(const p of this.pages(()=>kind,[ref]))return p}
 // 大值：按层拼接数据页。job 不为空时只许引用这个作业的页。
 async value(v,job=null,from=null){
  const parts=[]
  const walk=async([bytes,level,ref],from)=>{
   if(job!==null&&ref[0]!==job)throw damaged('blobs',from??[this.world,ref[0],ref[1]],`引用了别的作业 ${ref[0]} 的页`,{type:'manifest'})
   if(this.#again([bytes,level,ref]))return
   const key=[this.world,ref[0],ref[1]],payload=await this.page(level?'span':'data',ref)
   if(!level){
    if(String(payload.length)!==bytes)throw damaged('blobs',key,'数据页长度和引用不符',{type:'data'})
    return void parts.push(payload)
   }
   const span=readJson(this.world,ref,payload,isSpan,'span')
   if(span.level!==level||span.parts.some(p=>p[1]!==level-1)||String(span.parts.reduce((n,p)=>n+BigInt(p[0]),0n))!==bytes)throw damaged('blobs',key,'跨度页的层级或总长不符',{type:'span'})
   for(const p of span.parts)await walk(p,key)
  }
  await walk(v,from)
  return concat(parts)
 }
 // 按键序走一棵树，产出 {key,kind,prefix,value,entry}：prefix 是 ["键",[代次,变化], ，value 是完整值的字节，删除是 null，
 // entry 是叶页里的原样字节，大值在里面是引用。
 // top 是顶页引用；want 是应有的记录数；job 见 value。
 async *tree(kind,top,want,job=null){
  let last=null,count=0n
  const reader=this
  const bad=(ref,what,record)=>{throw damaged('blobs',[this.world,ref[0],ref[1]],what,{type:kind,...record&&{record}})}
  // nodes 是同一层的 [首键,末键,条数,引用]，顶页没有首末键。level 是这一层应有的层级，顶页不限。
  async function*walk(nodes,level){
   if(job!==null)for(const n of nodes)if(n[3][0]!==job)bad(n[3],'清单引用了别的作业的页')
   const skip=nodes.map(n=>reader.#again([kind,level,n])),pages=reader.pages(()=>kind,nodes.filter((_,i)=>!skip[i]).map(n=>n[3]))
   for(const [i,[first,end,size,ref]] of nodes.entries()){
    // 同一棵子树已经在别的根下面核对过，父页的键范围又是有序的。
    if(skip[i]){if(size===null)return void(count=null);count+=BigInt(size);last=end;continue}
    const {value:payload}=await pages.next(),before=count
    const record=first===null?undefined:[first,end]
    if(isLeaf(payload)){
     if(level>0)bad(ref,'层级不符',record)
     let start=null,n=0
     const entries=splitLeaf(payload)
     for(;;){
      let e
      try{const step=entries.next();if(step.done)break;e=step.value}catch(x){bad(ref,x.message,record)}
      if(last!==null&&!(last<e.key))bad(ref,'键没有严格递增：'+e.key,e.key)
      if(e.kind==='deleted'&&kind==='index')bad(ref,'索引里有墓碑',e.key)
      start??=e.key
      last=e.key
      count++
      n++
      let value=e.kind==='deleted'?null:payload.subarray(e.from,e.to)
      if(e.kind==='ref'){
       let v
       try{v=parse(value)}catch(x){bad(ref,x.message,e.key)}
       if(!isValueRef(v))bad(ref,'值引用不合格式',e.key)
       try{value=await reader.value(v,job,[reader.world,ref[0],ref[1]])}catch(x){if(x.place)x.place.record??=e.key;throw x}
      }
      yield {key:e.key,kind:e.kind==='deleted'?'deleted':'value',prefix:payload.subarray(e.start,e.from),value,entry:payload.subarray(e.start,e.end)}
     }
     if(!n&&first!==null)bad(ref,'空的叶',record)
     if(first!==null&&(start!==first||last!==end))bad(ref,'键范围不符',record)
    }else{
     const node=readJson(reader.world,ref,payload,isNode,kind)
     if(level!==null&&node.level!==level)bad(ref,'层级不符',record)
     const c=node.children
     if(c.some((n,i)=>n[0]>n[1]||i&&c[i-1][1]>=n[0])||first!==null&&(c[0][0]!==first||c.at(-1)[1]!==end))bad(ref,'子页的键范围不符',record)
     yield*walk(c,node.level-1)
    }
    if(size!==null&&String(count-before)!==size)bad(ref,'子树的记录数不符',record)
   }
  }
  yield*walk([[null,null,null,top]],null)
  if(count!==null&&String(count)!==want)bad(top,`记录数是 ${count}，应为 ${want}`)
 }
 // 同一世界从来不原地换包。列表只读快照最右边的 world，真正打开仍核对整个提交。
 async packs(root){
  let ref=(await this.root(root)).index
  for(let i=0;i<64;i++){
   const page=await this.page('index',ref)
   if(isLeaf(page)){
    const e=[...splitLeaf(page)].at(-1)
    if(e?.key!=='world')return null
    const v=page.subarray(e.from,e.to)
    return parse(e.kind==='ref'?await this.value(parse(v)):v).packs
   }
   ref=readJson(this.world,ref,page,isNode,'index').children.at(-1)[3]
  }
 }
 // 读根页，核对它自己的字段。S0 的摘要直接由根算出。
 async root(ref){
  const root=readRoot(this.world,ref,await this.page('root',ref))
  if(root.seq===ZERO&&root.digest!==initDigest(root.world,root.batch,root.seq,root.tick,root.index))throw damaged('blobs',[this.world,ref[0],ref[1]],'初始提交的摘要不符',{type:'root'})
  return root
 }
}

// 从一个根沿日志往后认证，到 seq 为止。每批整批校验完才并进 ops；中途坏了就停在前一批，fault 是原因。
// 返回 {root,seq,tick,batch,digest,ops}，ops 是键到最后一次操作的映射。pick 决定每个操作留下什么，返回 null 就不留。
export async function trace(reader,ref,seq,pick=op=>op){
 const root=await reader.root(ref),{world}=reader
 const at={ref,root,seq:root.seq,tick:root.tick,batch:root.batch,digest:root.digest,ops:new Map(),fault:null}
 if(root.seq>seq)throw damaged('blobs',[world,ref[0],ref[1]],`根的序号 ${root.seq} 在目标 ${seq} 之后`,{type:'root'})
 let rows=new Map()
 while(at.seq<seq){
  const next=nextSeq(at.seq),key=[world,next]
  try{
   if(!rows.has(next))rows=await reader.batches(next,seq)
   const b=checkBatch(key,rows.get(next))
   if(b.prevHash!==at.digest)throw damaged('journal',key,'和前一批接不上',{type:'chain'})
   if(BigInt(b.tick)<BigInt(at.tick))throw damaged('journal',key,'Tick 倒退',{type:'chain'})
   const ops=[]
   for await(const op of reader.tree('manifest',b.manifest,b.count,b.batch)){const x=pick(op);if(x)ops.push(x)}
   for(const op of ops)at.ops.set(op.key,op)
   Object.assign(at,{seq:next,tick:b.tick,batch:b.batch,digest:b.digest})
  }catch(e){
   if(!e.place)throw e
   e.place.seq??=next
   at.fault=e
   break
  }
 }
 return at
}
export const isFinal=(t,head)=>t.seq===head.seq&&t.tick===head.tick&&t.batch===head.batch&&t.digest===head.digest
// 索引和日志按键归并，产出 trace 所到边界上的全部有效记录，键严格递增。
export async function*records(reader,t){
 const ops=[...t.ops.values()].sort((a,b)=>a.key<b.key?-1:1)
 let i=0
 for await(const base of reader.tree('index',t.root.index,t.root.count)){
  while(i<ops.length&&ops[i].key<base.key){if(ops[i].value)yield ops[i];i++}
  if(i<ops.length&&ops[i].key===base.key){if(ops[i].value)yield ops[i];i++}
  else yield base
 }
 for(;i<ops.length;i++)if(ops[i].value)yield ops[i]
}
// 全部记录，末尾核对必有的两条，以及 world 记录和边界一致。
export async function*checkedRecords(reader,t){
 const seen=new Map()
 for await(const r of records(reader,t)){
  if(r.key==='world'||r.key==='player')seen.set(r.key,r.value)
  yield r
 }
 const bad=(what,record)=>{throw damaged('blobs',[reader.world,t.ref[0],t.ref[1]],what,{seq:t.seq,type:'record',record})}
 for(const k of ['world','player'])if(!seen.has(k))bad('缺少记录 '+k,k)
 const {fault}=readWorld(seen.get('world'),reader.world,t.tick)
 if(fault)bad(fault,'world')
}
// 读 world 记录。它的 ID 和 Tick 必须和批次一致，fault 是不一致的原因。
export function readWorld(value,world,tick){
 let w
 try{w=parse(value)}catch(e){return {fault:'world 记录：'+e.message}}
 const {scenario,mode}=w
 if(w.id!==world)return {fault:'world 记录的 ID 是 '+w.id}
 if(w.tick!==tick)return {fault:`world 记录的 Tick 是 ${w.tick}，提交的是 ${tick}`}
 if(![scenario,mode].every(x=>typeof x==='string'&&x))return {fault:'world 记录没有场景或模式'}
 return {scenario,mode,packs:w.packs}
}
const SHUT=encode(']\n')
export const lineOf=r=>[r.prefix,r.value,SHUT]

// 读出一个固定点 {root,seq,digest} 上的全部记录。sink(字节) 依次收到条目流的分片，和提交时的输入同一种格式。
// 只有整个函数正常返回，收到的数据才能用；抛错时前面的分片要丢掉。
export async function stream(reader,point,sink,size=256*1024){
 const t=await reach(reader,point)
 let parts=[],bytes=0,count=0n
 const flush=async()=>{const all=parts;parts=[];bytes=0;await sink(concat(all))}
 for await(const r of checkedRecords(reader,t)){
  count++
  for(const p of lineOf(r)){parts.push(p);bytes+=p.length}
  if(bytes>=size)await flush()
 }
 if(bytes)await flush()
 const {seq,tick,batch,digest}=t
 return {world:reader.world,seq,tick,batch,digest,count:String(count)}
}
// 走到固定点为止，路上有一处不对就抛错。
export async function reach(reader,point,pick){
 const t=await trace(reader,point.root,point.seq,pick)
 if(t.fault)throw t.fault
 if(point.digest!==undefined&&t.digest!==point.digest||point.base!==undefined&&point.base!==t.root.seq)throw damaged('heads',[reader.world],'固定点和它指的提交对不上',{seq:point.seq,type:'final'})
 return t
}
// 正常载入：从 head 的当前根恢复到 head.seq。
export async function load(reader,head,sink,size){
 if(head.state!=='ready')throw new CommitError(head.state,'世界还不能用：'+head.state)
 const r=await stream(reader,head,sink,size)
 if(!isFinal(r,head))throw damaged('heads',[reader.world],'头和最后一批对不上',{seq:head.seq,type:'final'})
 return r
}
