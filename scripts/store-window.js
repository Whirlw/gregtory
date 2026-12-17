// 存储协议测试在 node 里用的窗口：一块内存盘、盘上的几个进程、每个进程的存储服务和它的客户端，还有现场检查。
import {Service} from '../src/runtime/store/service.js'
import {Store} from '../src/runtime/store/client.js'
import {STORES} from '../src/runtime/store/codec.js'
import {Air,collect,ok,same} from './store-kit.js'
export const DB='factory.open',ALL=STORES.join(),ALLOC='heads,staging',PAGES='heads,blobs,staging'
// 磁盘上的一个窗口。故障注入的 kill 是整个进程没了，模拟一侧也不再继续；window.kill() 只杀存储 Worker，spawn 再起一个。
// solo 为真时故障注入的 kill 也只杀存储 Worker，客户端立刻知道它没了。
// tap(消息,send,窗口) 能改、能丢存储一侧发出的消息。auto 为真才在发布之后自己压实和回收，now 是写进头里的时间。
export function opened(disk,air=new Air(),{tap,auto=false,now,solo=false,...options}={}){
 // 只杀存储 Worker 的那个进程，它之后再说什么都不算窗口没了。
 let alone=null
 const w={client:null,service:null,
  spawn(){
   const {port1,port2}=new MessageChannel(),client=w.client=disk.client()
   const port={
    set onmessage(f){port2.onmessage=f},
    postMessage(data,transfer){
     if(client.dead)return void(solo?client===w.client&&setTimeout(()=>client===w.client&&s.fail()):client===alone||s.close())
     ;(tap??((d,send)=>send(d)))(data,d=>port2.postMessage(d,transfer),s)
    },
    close:()=>port2.close()
   }
   // 被杀的进程连频道上的话也不答。
   const channel=()=>Object.defineProperty(air.channel(),'muted',{get:()=>client.dead})
   w.service=new Service({open:client.open,...air.options,channel,auto,now},port)
   return port1
  },
  kill(){alone=w.client;w.client?.kill()}
 }
 const s=new Store(w.spawn,options)
 s.window=w
 return s
}
export const stop=(...all)=>{for(const s of all){s.window.kill();s.close()}}
export const num=seq=>seq==null?null:parseInt(seq,16)
// 盘上和某个世界有关的一切，够断言用。两份头必须始终相同。
export function state(disk,world='w'){
 const d=disk.dump(DB),mine=s=>d[s].filter(([k])=>k[0]===world).map(([,v])=>v),[a,b]=mine('heads')
 same(a,b,'两份头')
 return {head:a,state:a?.state,seq:num(a?.seq),epoch:a?.epoch,held:a?.held,high:a?.high,
  stages:mine('staging').map(s=>[s.job,s.epoch,s.state,s.written].join()),journal:mine('journal'),pages:job=>mine('blobs').filter(p=>p.job===job)}
}
// 重开：新窗口取得写权、载入，内容必须正好是 texts[序号]。
export async function recover(disk,texts,{world='w',air}={}){
 const s=opened(disk,air),head=await s.open(world,{write:true})
 ok(head.writing,'重开应取得写权')
 const {text,meta}=await collect(x=>s.load(x)),seq=num(head.seq)
 same(meta.seq,head.seq,'载入的序号')
 ok(text===texts[seq],'恢复的内容不是提交 '+seq)
 return {seq,s,head}
}
export const isTx=(stores,kind)=>p=>p.kind===kind&&p.stores?.join()===stores
export const writes=store=>p=>p.kind==='write'&&p.store===store
// 先碰到 first，之后第一次碰到 then。
export const after=(first,then)=>{let seen=false;return p=>{if(seen&&then(p))return true;seen||=first(p);return false}}
