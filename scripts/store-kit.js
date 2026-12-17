// 存储测试共用：按协议第 3 节的形状造记录和批次，加几个断言。node 和浏览器都用，不依赖 node 的模块。
import {canonical,encode,decode} from '../src/runtime/store/codec.js'
export const show=v=>JSON.stringify(v,(k,v)=>v instanceof Uint8Array||v instanceof ArrayBuffer?`${v.byteLength} 字节`:typeof v==='bigint'?String(v):v instanceof Map?[...v]:v===undefined?'undefined':v)
export const ok=(x,what)=>{if(!x)throw Error(what)}
export const same=(got,want,what)=>{if(show(got)!==show(want))throw Error(`${what}：得到 ${show(got).slice(0,2000)}，应为 ${show(want).slice(0,2000)}`)}
// 必须失败，返回错误。code 是应有的 code 或 reason。
export const fails=async(p,code,what)=>{
 const e=await p.then(v=>{throw Error(`${what}：应当以 ${code} 失败，却得到 ${show(v)}`)},e=>e)
 if((e.code??e.reason)!==code)throw Error(`${what}：应当以 ${code} 失败，却是 ${e.stack}`,{cause:e})
 return e
}
export function random(seed){
 let x=seed>>>0||1
 const next=n=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x%n}
 next(1);next(1)
 return next
}
export const paramsHash='a'.repeat(32),packHash='b'.repeat(32)
export const worldValue=(id,tick,nextId='1')=>({block:32,format:2,generator:{id:'tpl',params:{},paramsHash,seed:'7',version:1},height:64,id,mode:'normal',nextId,packs:[{hash:packHash,id:'base',version:'1'}],rng:{},rules:1,scenario:'start',tick:String(tick)})
export const playerValue=(stock={})=>({picking:null,quests:[],queue:[],seen:[],stock,tools:{}})
// 开着工的一批在 done 那一 Tick 完成，整批的能量开工时就记上了。一批 4 Tick，每 Tick 2。
export const working=(batches,done)=>({batches:String(batches),done:done===null?null:String(done),energy:String((batches+(done===null?0:1))*8)})
export const machineValue=(n,r=()=>0)=>({
 anchor:{x:n*3-50,y:0-n,z:0},...working(r(1000),r(4)?1+r(1e6):null),hatches:[],machine:'base:press',
 ports:[{at:[0,0,0],credit:String(r(25)),face:2,mode:1,rate:5,resource:'base:copper',served:null},{at:[1,0,0],credit:'10',face:0,mode:2,rate:5,resource:'base:plate',served:null}],
 recipe:'base:pressPlate',rot:0,slots:[{produced:'0',resource:'base:copper',stock:r(64)},{produced:String(r(5000)),resource:'base:plate',stock:r(64)}],stopped:false
})
// 一条指定大小的记录，内容随种子变，含中文、引号和转义，考验按字节切页。
export function blobValue(bytes,seed){
 const r=random(seed),parts=['"\\{[]},\n','铜板','𠮷','x']
 let text=''
 for(let n=encode(canonical({text:''})).length;n<bytes;){
  const p=n+12<bytes?parts[r(4)]:'x'
  text+=p
  n+=encode(canonical(p)).length-2
 }
 return {text}
}
// 一批变化：[[键,修订,值或 null]…] 变成条目流，再按 cut 的大小切开。
export const lines=entries=>entries.map(([key,rev,value])=>canonical([key,rev,value])+'\n').join('')
export function slice(bytes,cut=65536){
 const out=[]
 for(let at=0;at<bytes.length;at+=cut)out.push(bytes.slice(at,at+cut))
 return out
}
export const chunks=(entries,cut)=>slice(encode(lines(entries)),cut)
// 一个假世界：state 是当前记录，change() 攒出下一批，states[序号] 是每个已提交边界的全部记录。
export class Fake{
 state=new Map()
 tick=0
 nextId='1'
 #change=0
 #dirty=new Set()
 #request=0
 constructor(id,{epoch='1'}={}){this.id=id;this.epoch=epoch}
 put(key,value){this.state.set(key,[[this.epoch,String(++this.#change)],value]);this.#dirty.add(key)}
 delete(key){this.state.delete(key);this.#dirty.add(key)}
 start(){this.put('player',playerValue());return this}
 // 封口：写上 world，返回 commit 和 create 要的参数。chunks() 每次给一份新的，交出去就不归这里了。
 take(cut){
  this.put('world',worldValue(this.id,this.tick,this.nextId))
  const keys=[...this.#dirty].sort()
  this.#dirty.clear()
  const entries=keys.map(k=>{const now=this.state.get(k);return now?[k,...now]:[k,[this.epoch,String(++this.#change)],null]})
  const parts=chunks(entries,cut)
  return {request:String(++this.#request),tick:String(this.tick),count:String(entries.length),parts,chunks:()=>parts.map(p=>p.slice())}
 }
 // 从载入的条目流接着玩。
 static from(id,text,epoch){
  const f=new Fake(id,{epoch})
  for(const line of text.split('\n').slice(0,-1)){const [key,rev,value]=JSON.parse(line);f.state.set(key,[rev,value])}
  const w=f.state.get('world')[1]
  f.tick=Number(w.tick)
  f.nextId=w.nextId
  return f
 }
 step(ticks=1){this.tick+=ticks;return this}
 // 当前全部记录的条目流文本，和载入得到的逐字节比较。
 get text(){return lines([...this.state.keys()].sort().map(k=>[k,...this.state.get(k)]))}
}
export const collect=async load=>{
 const parts=[]
 const meta=await load(b=>{parts.push(b.slice())})
 return {meta,text:decode(join(parts))}
}
export function join(parts){
 const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0))
 let at=0
 for(const p of parts){out.set(p,at);at+=p.length}
 return out
}
// 假的频道和计时器。同一个 Air 上的窗口互相听得到；时间只在 tick 里走。
export class Air{
 #links=new Set()
 channel=()=>{
  const link={onmessage:null,muted:false,postMessage:data=>{
   if(link.muted)return
   for(const o of this.#links)if(o!==link)queueMicrotask(()=>{if(!o.muted)o.onmessage?.({data:structuredClone(data)})})
  },close:()=>this.#links.delete(link)}
  this.#links.add(link)
  return link
 }
 // 没有真的等，够别的窗口回话就行。
 wait=()=>new Promise(go=>setTimeout(go,0))
 get options(){return {channel:this.channel,wait:this.wait,locks:undefined}}
}
