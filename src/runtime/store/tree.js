// 把按键排好的条目流打成页：数据页、跨度页、清单树或索引树。同样的输入和作业号总是得到同样的页，
// 所以重传以后能和已经写下的页逐字节比较。输入格式见 docs/architecture/open-world-store.md 的「条目流」。
import {CommitError,INLINE,LEAF,PAGE,canonical,encode,isLeaf,isNode,joinLeaf,makePage,readEntry,readJson,refOf,splitLeaf} from './codec.js'
const LF=10
// 叶和内页的目标大小。索引叶按改动复制，小一些。
const TARGET={manifest:PAGE,index:32*1024}
export const bad=what=>new CommitError('input',what)

// 把任意切开的分片还原成一行一个条目。一行可以跨很多片。
export class Lines{
 #rest=[];
 *push(chunk){
  let at=0
  for(let n;(n=chunk.indexOf(LF,at))>=0;at=n+1)yield this.#take(chunk.subarray(at,n))
  if(at<chunk.length)this.#rest.push(chunk.subarray(at))
 }
 #take(last){
  if(!this.#rest.length)return last
  const line=concat([...this.#rest,last])
  this.#rest=[]
  return line
 }
 finish(){if(this.#rest.length)throw bad('最后一个条目没有写完')}
}
export function concat(parts){
 if(parts.length===1)return parts[0]
 const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0))
 let at=0
 for(const p of parts){out.set(p,at);at+=p.length}
 return out
}
// 一个作业的页。refs 留着全部引用供封口前核对，out 是还没写进库的页，由提交方取走。
export class Pages{
 refs=[]
 out=[]
 bytes=0
 constructor(world,epoch,job){Object.assign(this,{world,epoch,job})}
 add(kind,payload){
  const p=makePage(this.world,this.epoch,this.job,this.refs.length,kind,payload),ref=refOf(p)
  this.refs.push({kind,ref})
  this.out.push(p)
  this.bytes+=p.length
  return ref
 }
 json(kind,x){return this.add(kind,encode(canonical(x)))}
}
// 超过内联上限的值：切成数据页，装不进一页再用跨度页分层，返回 ValueRef。
export function spill(pages,value){
 let parts=[]
 for(let at=0;at<value.length;at+=PAGE){
  const piece=value.slice(at,at+PAGE)
  parts.push([String(piece.length),0,pages.add('data',piece)])
 }
 for(let level=1;parts.length>1;level++){
  const up=[]
  for(const group of pack(parts,`{"level":${level},"parts":[]}`.length,PAGE)){
   const bytes=group.reduce((n,p)=>n+Number(p[0]),0)
   up.push([String(bytes),level,pages.json('span',{level,parts:group})])
  }
  parts=up
 }
 return parts[0]
}
// 按顺序装，装不下就开新的一组。
function*pack(items,empty,limit){
 let group=[],size=empty
 for(const x of items){
  const n=canonical(x).length+1
  if(group.length&&size+n-1>limit){yield group;group=[];size=empty}
  group.push(x)
  size+=n
 }
 yield group
}
// 自底向上的清单树或索引树。kind 是 manifest 或 index，索引里不允许墓碑。
export class Tree{
 #entries=[]
 #size=LEAF
 #nodes=[]
 #last=null
 #first=null
 count=0n
 constructor(pages,kind){Object.assign(this,{pages,kind})}
 // 规范字节的一个条目 ["键",[代次,变化],值]，值总是完整的。返回键和值，提交方用来检查 world 记录。
 line(b){
  let e
  try{e=readEntry(b,0)}catch(e){throw bad(e.message)}
  if(e.end!==b.length)throw bad(e.key+' 后面有多余的字节')
  if(e.kind==='ref'||e.kind==='deleted'&&this.kind==='index')throw bad(e.key+' 的值必须是完整的记录')
  const value=b.subarray(e.from,e.to)
  if(value.length>INLINE){
   const ref=spill(this.pages,value)
   this.add(e.key,concat([b.subarray(0,e.from),encode(canonical(ref)+']')]))
  }else this.add(e.key,b)
  return {key:e.key,value:e.kind==='value'?value:null}
 }
 // 条目字节原样放进叶页。
 add(key,entry){
  if(this.#last!==null&&!(this.#last<key))throw bad(`键没有严格递增：${this.#last} 之后是 ${key}`)
  const n=entry.length+(this.#entries.length?1:0)
  if(this.#entries.length&&this.#size+n>TARGET[this.kind])this.#flush()
  if(!this.#entries.length)this.#first=key
  this.#size+=entry.length+(this.#entries.length?1:0)
  this.#entries.push(entry)
  this.#last=key
  this.count++
 }
 #flush(){
  const payload=joinLeaf(this.#entries,this.#size)
  this.#nodes.push([this.#first,this.#last,String(this.#entries.length),this.pages.add(this.kind,payload)])
  this.#entries=[]
  this.#size=LEAF
 }
 // 写完剩下的页，返回顶页引用。空树是一个没有条目的叶。
 finish(){
  if(this.#entries.length||!this.#nodes.length)this.#flush()
  let nodes=this.#nodes
  for(let level=1;nodes.length>1;level++){
   const up=[]
   for(const children of pack(nodes,`{"children":[],"level":${level}}`.length,TARGET[this.kind])){
    const count=String(children.reduce((n,c)=>n+BigInt(c[2]),0n))
    up.push([children[0][0],children.at(-1)[1],count,this.pages.json(this.kind,{children,level})])
   }
   nodes=up
  }
  return nodes[0][3]
 }
}

// 旧索引改出新索引：没有改动的页原样引用，只重写改动的叶和它们的祖先。一项是叶里的一个条目 {first,last,count,bytes}，
// 或者内页里的一个子页 {first,last,count,node}，node 就是写进内页的 [首键,末键,条数,引用]。
const itemOf=node=>({first:node[0],last:node[1],count:BigInt(node[2]),node})
const sizeOf=x=>x.bytes?x.bytes.length:canonical(x.node).length
// 同一层相邻的项攒够了就切成一页。只有一个子页的内页先不写，记成 {first,last,count,lone,level}，lone 是那个子页：
// 它要是在顶上就用不着，旁边又来了别的才真的写出来。
class Level{
 #items=[]
 #size=0
 #out=[]
 #lone=null
 constructor(pages,level){
  Object.assign(this,{pages,level})
  this.empty=level?`{"children":[],"level":${level}}`.length:LEAF
 }
 get #full(){return this.empty+this.#size+this.#items.length-1}
 add(items){
  for(const x of items)if(x.lone&&!this.#lone&&!this.#items.length&&!this.#out.length)this.#lone=x
  else{this.#settle();this.#push(x)}
 }
 #settle(){
  const x=this.#lone
  this.#lone=null
  if(x)this.#push(x)
 }
 #push(x){
  x=this.#solid(x)
  this.#items.push(x)
  this.#size+=sizeOf(x)
  if(this.#full>=2*TARGET.index)this.#cut(TARGET.index)
 }
 #solid(x){return x.lone?itemOf([x.first,x.last,String(x.count),this.pages.json('index',{children:[this.#solid(x.lone).node],level:x.level})]):x}
 // 一整页旧的没有改动。前面攒着的太少，不值得自成一页时返回 false，调用方把这页拆开并进来。
 keep(node){
  this.#settle()
  if(this.#items.length&&this.#full<TARGET.index/4)return false
  this.#flush()
  this.#out.push(node)
  return true
 }
 // 从头上切一页，装到 goal 为止。
 #cut(goal){
  let n=0,size=this.empty-1
  do size+=sizeOf(this.#items[n++])+1
  while(n<this.#items.length&&size<goal&&size+sizeOf(this.#items[n])+1<=TARGET.index)
  const part=this.#items.splice(0,n)
  this.#size-=size+1-this.empty-n
  const ref=this.level?this.pages.json('index',{children:part.map(x=>x.node),level:this.level}):this.pages.add('index',joinLeaf(part.map(x=>x.bytes),size))
  this.#out.push([part[0].first,part.at(-1).last,String(part.reduce((n,x)=>n+x.count,0n)),ref])
 }
 // 剩下的装不进一页就对半切，免得留下一页满的和一页几乎空的，下次一改又溢出。
 #flush(){while(this.#items.length)this.#cut(this.#full>TARGET.index?this.#full/2:TARGET.index)}
 // 返回这一层的各页。
 finish(){
  const one=this.#lone??(this.level&&!this.#out.length&&this.#items.length===1?this.#items[0]:null)
  if(one)return [{first:one.first,last:one.last,count:one.count,lone:one,level:this.level}]
  this.#flush()
  return this.#out.map(itemOf)
 }
}
// ops 按键排好，每个是 {key,entry}，entry 是条目的原样字节，null 是删除。flush() 在攒够一段时把页写走。
// 返回 {top,count}，count 是新索引的记录数。
export async function amend(reader,pages,top,ops,flush){
 // 刚打出来的页可能还没写进库。
 const read=async ref=>{const p=pages.out.find(p=>p.job===ref[0]&&p.no===ref[1]);return parsed(ref,p?new Uint8Array(p.payload):await reader.page('index',ref))}
 const parsed=(ref,payload)=>isLeaf(payload)?{level:0,items:Array.from(splitLeaf(payload),e=>({first:e.key,last:e.key,count:1n,bytes:payload.subarray(e.start,e.end)}))}
  :(n=>({level:n.level,items:n.children.map(itemOf)}))(readJson(reader.world,ref,payload,isNode,'index'))
 const merge=(items,ops)=>{
  const out=[]
  let i=0
  for(const {key,entry} of ops){
   while(i<items.length&&items[i].first<key)out.push(items[i++])
   if(i<items.length&&items[i].first===key)i++
   if(entry)out.push({first:key,last:key,count:1n,bytes:entry})
  }
  return out.concat(items.slice(i))
 }
 // 一页改完之后里面的各项。改动归到首键不大于它的最后一个子页。
 const change=async({level,items},ops)=>{
  if(!level)return merge(items,ops)
  const out=new Level(pages,level-1),parts=[]
  for(let i=0,at=0;i<items.length;i++){
   let to=at
   while(to<ops.length&&(i===items.length-1||ops[to].key<items[i+1].first))to++
   parts.push(ops.slice(at,to))
   at=to
  }
  const olds=reader.pages(()=>'index',items.filter((_,i)=>parts[i].length).map(x=>x.node[3]))
  for(const [i,x] of items.entries()){
   const ref=x.node[3]
   if(parts[i].length)out.add(await change(parsed(ref,(await olds.next()).value),parts[i]))
   else if(!out.keep(x.node))out.add((await read(ref)).items)
   if(pages.bytes>PAGE)await flush()
  }
  return out.finish()
 }
 const old=await read(top)
 let {level}=old,items=await change(old,ops)
 const count=String(items.reduce((n,x)=>n+x.count,0n))
 if(!items.length)return {top:new Tree(pages,'index').finish(),count}
 // 顶上只剩一个子页时不留这一层。
 for(;items.length===1&&items[0].lone;level--)items=[items[0].lone]
 while(level&&items.length===1){const n=await read(items[0].node[3]);if(!n.level||n.items.length>1)return {top:items[0].node[3],count};level=n.level;items=n.items}
 for(;;level++){
  const l=new Level(pages,level)
  l.add(items)
  items=l.finish()
  if(items.length===1)return {top:items[0].node[3],count}
 }
}
