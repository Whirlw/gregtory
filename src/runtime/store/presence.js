// 问别的窗口是不是正开着这个世界。只决定要不要打扰玩家，答错了也不会坏档：写权由事务里的代次检查保证。
// channel(name) 造一个 BroadcastChannel 样子的东西，locks 是 navigator.locks 或没有，wait(毫秒) 是计时器，都可以换成假的。
const NAME='factory.open'
// 锁空着说明没有活着的窗口占着它，只留一点时间给刚接管、还没拿到锁的。
export const LIMIT=1000,BRIEF=200
const sleep=ms=>new Promise(go=>setTimeout(go,ms))
export class Presence{
 #channel
 #locks
 #wait
 // 世界 → {epoch,release}。正在搬出来的新世界和开着的那个可以同时占着。
 #held=new Map()
 #asked=new Map()
 #next=0
 #me=Math.random().toString(36).slice(2)
 // lost()：别的窗口说它接管了。只是提醒，要再查一次头。
 constructor({channel=n=>new BroadcastChannel(n),locks=globalThis.navigator?.locks,wait=sleep,lost=()=>{}}={}){
  this.#locks=locks
  this.#wait=wait
  this.#channel=channel(NAME)
  this.#channel.onmessage=({data})=>{
   const h=this.#held.get(data.world)
   if(data.ask&&data.epoch===h?.epoch)this.#channel.postMessage({answer:data.ask})
   if(data.answer)this.#asked.get(data.answer)?.(true)
   if(data.taken&&h&&BigInt(data.epoch)>BigInt(h.epoch))lost()
  }
 }
 // 有没有窗口正以这个代次开着这个世界。
 async ask(world,epoch){
  if(this.#held.get(world)?.epoch===epoch)return true
  const limit=await this.#free(world)?BRIEF:LIMIT,id=this.#me+this.#next++
  const answer=new Promise(go=>this.#asked.set(id,go))
  this.#channel.postMessage({ask:id,world,epoch})
  const held=await Promise.race([answer,this.#wait(limit).then(()=>false)])
  this.#asked.delete(id)
  return held
 }
 async #free(world){
  try{return await this.#locks?.request(NAME+'/'+world,{ifAvailable:true},l=>!!l)??false}catch{return false}
 }
 // 取得写权之后：告诉别的窗口，从现在起替这个世界答话。锁用抢的，旧窗口可能冻结着没有放。
 hold(world,epoch){
  this.drop(world)
  let release
  const done=new Promise(go=>{release=go})
  this.#held.set(world,{epoch,release})
  this.tell(world,epoch)
  this.#locks?.request(NAME+'/'+world,{steal:true},()=>done).catch(()=>{})
 }
 // 告诉别的窗口：这个世界的代次已经到了 epoch，拿着更早的就停下。
 tell(world,epoch){this.#channel.postMessage({taken:true,world,epoch})}
 drop(world){
  this.#held.get(world)?.release()
  this.#held.delete(world)
 }
 close(){for(const w of [...this.#held.keys()])this.drop(w);this.#channel.close()}
}
