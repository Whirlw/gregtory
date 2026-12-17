// MurmurHash3 x86 128（种子 0）和世界摘要，与 crates/sim-core/src/open/hash.rs 逐位相同，共用 tests/data/open/hash.json 的向量。
// 用来发现损坏、分辨内容，不防有意构造的碰撞。
const encoder=new TextEncoder()
const bytes=v=>typeof v==='string'?encoder.encode(v):v
const rot=(x,r)=>x<<r|x>>>32-r
const mul=Math.imul
const fmix=h=>{h^=h>>>16;h=mul(h,0x85ebca6b);h^=h>>>13;h=mul(h,0xc2b2ae35);return h^h>>>16}
const mix=h=>{h[0]+=h[1]+h[2]+h[3];h[1]+=h[0];h[2]+=h[0];h[3]+=h[0]}
export class Hasher{
 #h=new Int32Array(4)
 #tail=new Uint8Array(16)
 #length=0
 #blocks(b,at,end){
  let [h1,h2,h3,h4]=this.#h
  for(;at<end;at+=16){
   h1^=mul(rot(mul(b[at]|b[at+1]<<8|b[at+2]<<16|b[at+3]<<24,0x239b961b),15),0xab0e9789)
   h1=mul(rot(h1,19)+h2|0,5)+0x561ccd1b|0
   h2^=mul(rot(mul(b[at+4]|b[at+5]<<8|b[at+6]<<16|b[at+7]<<24,0xab0e9789),16),0x38b34ae5)
   h2=mul(rot(h2,17)+h3|0,5)+0x0bcaa747|0
   h3^=mul(rot(mul(b[at+8]|b[at+9]<<8|b[at+10]<<16|b[at+11]<<24,0x38b34ae5),17),0xa1e38b93)
   h3=mul(rot(h3,15)+h4|0,5)+0x96cd1c35|0
   h4^=mul(rot(mul(b[at+12]|b[at+13]<<8|b[at+14]<<16|b[at+15]<<24,0xa1e38b93),18),0x239b961b)
   h4=mul(rot(h4,13)+h1|0,5)+0x32ac3b17|0
  }
  this.#h.set([h1,h2,h3,h4])
 }
 // 分几次喂都一样。
 update(value){
  const b=bytes(value),held=this.#length%16
  let at=0
  this.#length+=b.length
  if(held){
   at=Math.min(b.length,16-held)
   this.#tail.set(b.subarray(0,at),held)
   if(held+at<16)return this
   this.#blocks(this.#tail,0,16)
  }
  const end=at+(b.length-at&~15)
  this.#blocks(b,at,end)
  this.#tail.set(b.subarray(end))
  return this
 }
 // 32 位小写十六进制：结果的 16 个字节，每个字是小端。不改动自身，可以接着喂。
 finish(){
  const t=this.#tail.slice().fill(0,this.#length%16),h=this.#h.slice()
  const k=i=>t[i]|t[i+1]<<8|t[i+2]<<16|t[i+3]<<24
  h[0]^=mul(rot(mul(k(0),0x239b961b),15),0xab0e9789)
  h[1]^=mul(rot(mul(k(4),0xab0e9789),16),0x38b34ae5)
  h[2]^=mul(rot(mul(k(8),0x38b34ae5),17),0xa1e38b93)
  h[3]^=mul(rot(mul(k(12),0xa1e38b93),18),0x239b961b)
  for(let i=0;i<4;i++)h[i]^=this.#length
  mix(h)
  for(let i=0;i<4;i++)h[i]=fmix(h[i])
  mix(h)
  const out=new DataView(new ArrayBuffer(16))
  h.forEach((x,i)=>out.setInt32(i*4,x,true))
  return Array.from(new Uint8Array(out.buffer),x=>x.toString(16).padStart(2,'0')).join('')
 }
}
export const hash=value=>new Hasher().update(value).finish()
const before=(a,b)=>{
 const n=Math.min(a.length,b.length)
 for(let i=0;i<n;i++)if(a[i]!==b[i])return a[i]<b[i]
 return a.length<b.length
}
// 整个世界的摘要：按键的字节序逐条喂，每条是紧凑 JSON 的 [键,值的十进制字节数]，后面接值本身。
// 引号定出键的结尾，长度定出值的结尾，两组不同的记录不会拼成同一串字节。
export class Digest{
 #hash=new Hasher()
 #last=null
 add(key,value){
  const k=encoder.encode(key),v=bytes(value)
  if(this.#last&&!before(this.#last,k))throw Error('order')
  this.#hash.update(JSON.stringify([key,String(v.length)])).update(v)
  this.#last=k
  return this
 }
 finish(){return this.#hash.finish()}
}
// [键, 值] 的任意顺序列表。键相同就报错。
export function digest(records){
 const d=new Digest()
 const list=Array.from(records,([k,v])=>[encoder.encode(k),k,v]).sort(([a],[b])=>before(a,b)?-1:before(b,a)?1:0)
 for(const [,k,v] of list)d.add(k,v)
 return d.finish()
}
