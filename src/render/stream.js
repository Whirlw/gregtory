import {BLOCK,MIN,MAX,REACH} from './grid.js'
import {pitch} from './chunks.js'
import {JSONS,BLOCKS,TILES,FLOWS,unpack,json,block,change,tile,flows} from './wire.js'
import {SIDE,depth} from './far.js'
// 开放世界的画面从哪里来：按镜头算出要哪些块，向核心要，解开、烘好地面，再分帧装进 chunks 和 soil，用不着了就释放。
// 协议见 docs/architecture/open-world-view.md。这里只读：怎么看都不影响模拟和存档。
// FLIGHT：同时在要的块数，连同等着烘地面的。STEP、SPAN：一帧最多装几块、装入最多花多少毫秒。
// LEAST、MOST：缓存的块数上下限，中间取当前要用的两倍。BYTES：缓存占的字节上限，正在用的块不受它限制。
export const LIMITS={FLIGHT:24,STEP:2,SPAN:4,LEAST:96,MOST:320,WANT:256,BYTES:256*2**20,TILES:96,TILE_FLIGHT:8,PATCH:64}
const TIMEOUT=5000,RETRY=500,TALL=8
const name=(a,b)=>a+','+b,low=Math.floor(MIN/BLOCK),high=Math.floor(MAX/BLOCK)
// send 收一组 JSON 命令。packet 收核心发来的一包。on 是动态数据的回调：run、player、gather、detail，以及 change：装着的块或它们的内容变了。
export function createStream({send,registry,reg,tone,on={}}){
 // 不再等的块，告诉核心别替它留意改动。
 let quit=[]
 const blocks=new Map(),pending=new Map(),ready=new Map(),tiles=new Map(),asked=new Map(),running=new Set()
 const stats={requests:0,late:0,gaps:0,installed:0,released:0,peak:0,bytes:0,upload:0,decode:0,build:0}
 let t,view,kinds,session=null,gen=1,req=0,want=new Map(),views=new Map(),chart=[],box=null,lod='near',seen='',turned=true,tick=0,closed=false,hello
 const opened=new Promise(done=>hello=done)
 // 烘地面的 Worker，留一半的核给模拟和画面。
 const bakers=[]
 let turn=0
 function hire(){
  const n=Math.min(3,Math.max(1,(navigator.hardwareConcurrency??4)>>1))
  for(let i=0;i<n;i++){
   const w=new Worker(new URL('./soil-worker.js',import.meta.url),{type:'module'})
   w.postMessage(kinds)
   w.onmessage=({data:{key,token,baked}})=>{
    const p=pending.get(key)
    if(p?.req!==token)return
    p.baked=baked;ready.set(key,p);view?.draw()
   }
   bakers.push(w)
  }
 }
 function greet(m,s){
  session=s
  const index=new Map(registry.map((m,i)=>[m?.id,i]))
  t={machines:m.machines.map(id=>index.get(id)),hatches:m.hatches,resources:m.resources,spots:m.spots.map(id=>reg.spots[id]),floors:m.floors.map(id=>reg.floors[id])}
  kinds=t.floors
  hire();hello({layers:m.layers,kinds,tables:t})
 }
 // 新的一代：先前要的一律不等了，回应到了也不要。
 function renew(){
  gen++
  for(const k of pending.keys())cancel(k)
  asked.clear()
 }
 function forget(k){pending.delete(k);ready.delete(k)}
 function cancel(k){const {a,b}=pending.get(k);forget(k);if(!blocks.has(k))quit.push([a,b])}
 // 按镜头重算要哪些块、哪些摘要。看得见的先要，外面一圈预取，都从近到远。
 function plan(){
  const {state,space,chunks}=view,next=state.far?'far':'near',unit=view.unit(),[x0,y0,x1,y1]=view.cover(state.far?0:Math.max(TALL,chunks.roof())*pitch)
  if(next!==lod){lod=next;renew()}
  want=new Map();views=new Map()
  if(lod==='near'){
   const top=Math.max(TALL,chunks.roof())*pitch,clip=v=>Math.min(high,Math.max(low,v)),list=[]
   const r=[Math.floor(x0/BLOCK)-1,Math.floor(y0/BLOCK)-1,Math.floor(x1/BLOCK)+1,Math.floor(y1/BLOCK)+1].map(clip)
   for(let b=r[1];b<=r[3];b++)for(let a=r[0];a<=r[2];a++){
    const x=a*BLOCK,y=b*BLOCK,on=view.sees(x,y,x+BLOCK,y+BLOCK,top)
    if(!on&&!view.sees(x-BLOCK,y-BLOCK,x+2*BLOCK,y+2*BLOCK,top))continue
    list.push([Math.hypot(x+BLOCK/2-space.x,y+BLOCK/2-space.y)+(on?0:1e6),a,b,on])
   }
   list.sort((p,q)=>p[0]-q[0])
   for(const [,a,b,on] of list.slice(0,LIMITS.WANT))want.set(name(a,b),{a,b,on})
   if(box&&(r[0]>box[2]||r[2]<box[0]||r[1]>box[3]||r[3]<box[1]))renew()
   box=r
   // 不要了的请求让出位置。
   for(const k of pending.keys())if(!want.has(k))cancel(k)
  }else{
   const level=depth(unit),s=SIDE*2**level,clip=v=>Math.min(Math.floor(MAX/s),Math.max(Math.floor(MIN/s),v)),list=[]
   const r=[x0/s,y0/s,x1/s,y1/s].map(v=>clip(Math.floor(v)))
   for(let b=r[1];b<=r[3];b++)for(let a=r[0];a<=r[2];a++)if(view.sees(a*s,b*s,a*s+s,b*s+s,0))list.push([Math.hypot(a*s+s/2-space.x,b*s+s/2-space.y),level,a,b])
   for(const [,l,a,b] of list.sort((p,q)=>p[0]-q[0]).slice(0,LIMITS.TILES))views.set(name(l,name(a,b)),[l,a,b])
   box=[Math.floor(x0/BLOCK),Math.floor(y0/BLOCK),Math.floor(x1/BLOCK),Math.floor(y1/BLOCK)].map(v=>Math.min(high,Math.max(low,v)))
  }
  const z=[0,state.above?chunks.n-1:state.layer],key=JSON.stringify([gen,lod,box,z])
  if(key!==seen){seen=key;send([{op:'watch',gen,lod,rect:box,z}])}
 }
 // 还缺的补上请求：看得见的缺块和版本断了的块一视同仁，按 want 的次序。
 function pump(){
  if(!view||closed)return
  if(quit.length){send([{op:'drop',list:quit}]);quit=[]}
  const now=performance.now(),list=[],more=[]
  for(const [k,w] of want){
   const p=pending.get(k)
   if(p){
    // 等得太久，或核心说过一会儿再来：换一个号重新要，原先那个回应到了也不认。
    if(p.data||now<p.until)continue
   }else if(pending.size>=LIMITS.FLIGHT||blocks.has(k)&&!blocks.get(k).stale)continue
   pending.set(k,{a:w.a,b:w.b,req:++req,until:now+TIMEOUT,later:p?.later??[]})
   list.push([w.a,w.b,req])
  }
  for(const [k,[l,a,b]] of [...views,...chart.map(c=>[name(c[0],name(c[1],c[2])),c])]){
   const p=asked.get(k)
   if(p?now<p.until:asked.size>=LIMITS.TILE_FLIGHT||tiles.has(k)&&!tiles.get(k).stale)continue
   asked.set(k,{req:++req,until:now+TIMEOUT});more.push([l,a,b,req])
  }
  const out=[]
  if(list.length)out.push({op:'fetch',gen,list})
  if(more.length)out.push({op:'tiles',gen,list:more})
  stats.requests+=list.length+more.length
  if(out.length)send(out)
 }
 // 一包里的改动同一次画出来。
 function packet(buffer){
  if(closed)return
  const {session:s,parts}=unpack(buffer)
  for(const p of parts){
   const m=p.kind===JSONS?json(p.bytes):null
   if(m?.type==='hello'){if(session===null)greet(m,s);continue}
   if(s!==session||!view)continue
   if(p.kind===BLOCKS)arrive(p)
   else if(p.kind===TILES)survey(p)
   else if(p.kind===FLOWS){if(p.gen===gen)stream_(p)}
   else if(m){const own={patch,check,stale,wait,worn,run}[m.type];own?own(m,p):on[m.type]?.(m)}
  }
  pump();view?.draw()
 }
 function arrive({gen:g,req:r,bytes}){
  const v=new DataView(bytes.buffer,bytes.byteOffset),k=name(v.getInt32(0,true),v.getInt32(4,true)),p=pending.get(k)
  if(g!==gen||p?.req!==r||p.data){stats.late++;return}
  const t0=performance.now()
  p.data=block(bytes,t)
  // 运转标志在解开时就记下：等地面烘好期间到的 run 比它新，不能等装入时再盖回去。
  for(const m of p.data.machines)mark(m.id,m.running)
  stats.decode=Math.max(stats.decode,performance.now()-t0)
  bakers[turn++%bakers.length].postMessage({key:k,token:r,floor:p.data.floor,x:p.data.x,y:p.data.y})
 }
 const key=([a,b])=>name(a,b)
 function patch(m){
  const list=[]
  for(const [a,b,hold,from] of m.blocks){
   const k=name(a,b),h=blocks.get(k),p=pending.get(k)
   if(p?.req===hold){p.later.push({m,from});if(p.later.length>LIMITS.PATCH)p.later=[null]}
   if(h?.hold!==hold||h.stale||h.rev>=m.to)continue
   if(h.rev!==from){h.stale=true;stats.gaps++;continue}
   list.push(h)
  }
  if(list.length)edit(m,list)
 }
 function edit(m,list){
  for(const h of list)h.rev=m.to
  view.chunks.apply(change(m,t),list.map(h=>h.block))
  for(const x of m.set??[])mark(x[0],x[7]&1)
  for(const id of m.gone??[])running.delete(id)
  turned=true
  on.change?.()
 }
 const mark=(id,on)=>on?running.add(id):running.delete(id)
 // 版本对不上的重取，正看着的照旧画着，到了整块换掉。
 function check(m){for(const [a,b,hold,rev] of m.list){const h=blocks.get(name(a,b));if(h?.hold===hold&&h.rev<rev&&!h.stale){h.stale=true;stats.gaps++}}}
 function stale(m){for(const [a,b,hold] of m.list){const h=blocks.get(name(a,b)),p=pending.get(name(a,b));if(h?.hold===hold)h.stale=true;if(p?.req===hold)cancel(name(a,b))}}
 function wait(m){for(const [a,b,r] of m.list){const p=pending.get(name(a,b));if(p?.req===r)p.until=performance.now()+RETRY}}
 function worn(m){for(const [l,a,b,hold] of m.list){const x=tiles.get(name(l,name(a,b)));if(x?.hold===hold)x.stale=true}}
 function run(m,{gen:g}){
  if(g!==gen)return
  if(m.all)running.clear()
  for(const id of m.on)running.add(id)
  for(const id of m.off??[])running.delete(id)
  on.run?.(busy())
 }
 // 在运转的机器里已经装入的那些的锚点格。
 const busy=()=>[...running].map(id=>view.chunks.things.get('m'+id)?.i).filter(i=>i!==undefined)
 function stream_({bytes}){
  const {list}=flows(bytes),out=[]
  for(let k=0;k<list.length;k+=4){
   if(Math.max(Math.abs(list[k]-view.space.x),Math.abs(list[k+1]-view.space.y))<REACH)out.push(view.chunks.index(list[k],list[k+1],list[k+2]),list[k+3])
  }
  view.flows(out)
 }
 function survey({gen:g,req:r,bytes}){
  const v=new DataView(bytes.buffer,bytes.byteOffset),k=name(v.getUint32(12,true),name(v.getInt32(0,true),v.getInt32(4,true))),p=asked.get(k)
  if(g!==gen||p?.req!==r){stats.late++;return}
  asked.delete(k)
  tiles.delete(k);tiles.set(k,{...tile(bytes,t,tone),hold:r})
  view.far.drop(k);self.summaries++
 }
 // 装入一块，连同它的地面。等地面烘好期间到的改动接着补上。
 function install(k,p){
  const {chunks,soil}=view,t0=performance.now(),d=p.data,old=blocks.get(k)
  const size=chunks.load(d),slot=chunks.slot(d.x,d.y)
  stats.build=Math.max(stats.build,performance.now()-t0)
  const ground=soil.add(slot,d.x,d.y,BLOCK,BLOCK,p.baked),h={hold:p.req,rev:d.rev,slot,block:chunks.blocks.get(slot),x:d.x,y:d.y,bytes:size+ground,used:tick}
  if(old)stats.bytes-=old.bytes
  forget(k);blocks.set(k,h)
  stats.bytes+=h.bytes;stats.installed++
  on.change?.()
  for(const e of p.later){
   if(!e||h.rev!==e.from&&h.rev<e.m.to){h.stale=true;break}
   if(h.rev===e.from)edit(e.m,[h])
  }
  return h.bytes
 }
 function release(k){
  const h=blocks.get(k)
  if(!h)return
  blocks.delete(k);view.chunks.drop(h.x,h.y);view.soil.drop(h.slot)
  stats.bytes-=h.bytes;stats.released++
  on.change?.()
  return [h.x/BLOCK,h.y/BLOCK]
 }
 function let_go(list){if(list.length)send([{op:'drop',list}])}
 // 超出上限时从最久没用的放起。
 function trim(){
  const cap=Math.min(LIMITS.MOST,Math.max(LIMITS.LEAST,2*want.size)),gone=[]
  if(blocks.size>cap||stats.bytes>LIMITS.BYTES)for(const [k] of [...blocks].sort((a,b)=>a[1].used-b[1].used)){
   if(blocks.size<=cap&&stats.bytes<=LIMITS.BYTES)break
   if(!want.has(k))gone.push(release(k))
  }
  // 断了版本又不在看的，不值得重取。
  for(const [k,h] of blocks)if(h.stale&&!want.has(k))gone.push(release(k))
  let_go(gone)
  const loose=[],used=new Set([...views.keys(),...chart.map(c=>name(c[0],name(c[1],c[2])))])
  for(const [k,x] of tiles){
   if(tiles.size<=LIMITS.TILES)break
   if(!used.has(k)){tiles.delete(k);view.far.drop(k);loose.push([x.level,x.x,x.y])}
  }
  if(loose.length)send([{op:'loose',list:loose}])
 }
 // 每次重画之前由 view 调：装入到了的，把还缺的地方标出来。
 function frame(){
  if(closed)return
  const t0=performance.now()
  tick++
  if(turned){turned=false;plan()}
  let n=0,bytes=0
  for(const k of want.keys()){
   const p=ready.get(k)
   if(!p)continue
   if(n>=LIMITS.STEP||n&&performance.now()-t0>LIMITS.SPAN){view.draw();break}
   bytes+=install(k,p);n++;turned=true
  }
  if(turned){turned=false;plan()}
  stats.upload=Math.max(stats.upload,bytes)
  for(const k of want.keys()){const h=blocks.get(k);if(h)h.used=tick}
  pump();trim()
  stats.peak=Math.max(stats.peak,blocks.size)
  if(lod==='near')view.far.wait([...want].filter(([k,w])=>w.on&&!blocks.has(k)).map(([,w])=>[w.a*BLOCK,w.b*BLOCK]))
  else{
   for(const [k,[l,a,b]] of views){
    const x=tiles.get(k),drawn=view.far.tiles.get(k)
    if(x){tiles.delete(k);tiles.set(k,x)}
    if(!drawn||x&&!drawn.map)view.far.add(k,l,a,b,x?.rgba)
   }
   for(const k of view.far.tiles.keys())if(!views.has(k))view.far.drop(k)
  }
 }
 const clock=setInterval(pump,RETRY)
 const self={
  stats,blocks,pending,tiles,running,busy,opened,packet,release,summaries:0,
  get gen(){return gen},
  // 还差几块几片才把眼前的补齐，镜头刚动过、还没重算时至少是 1。
  get waiting(){return +turned+pending.size+[...want.keys()].filter(k=>!blocks.has(k)&&!pending.has(k)).length+chart.filter(([l,a,b])=>!tiles.has(name(l,name(a,b)))).length+(lod==='far'?[...views.keys()].filter(k=>!tiles.has(k)).length:0)},
  // 接上画面。
  attach(v){
   view=v
   v.chunks.rocky=[null,...t.spots]
   Object.assign(v.state,{arrive:frame,turned(){turned=true},
    // 镜头要换原点了：离新原点太远的块，格号会和近处的重号，先放掉。
    leap(x,y){
     const gone=[]
     for(const [k,h] of blocks)if(Math.max(Math.abs(h.x-x),Math.abs(h.y-y))>REACH/2)gone.push(release(k))
     let_go(gone)
    },
    // 显卡的内容丢了：地面的像素没有留底，全部重新要。
    lost:reset})
   v.draw()
  },
  // 小地图要的摘要。
  chart(list){chart=list;pump()},
  summary:(l,a,b)=>tiles.get(name(l,name(a,b)))?.rgba,
  // 看一台机器的详情，which 是 {id} 或 {at:{x,y,z}}，null 是不看了。
  inspect(which){send([{op:'detail',which}])},
  // 楼层变了。
  layer(){turned=true},
  close(){closed=true;clearInterval(clock);for(const w of bakers)w.terminate();send([{op:'close'}])},
 }
 function reset(){let_go([...blocks.keys()].map(release));turned=true;renew();for(const k of view.far.tiles.keys())view.far.drop(k)}
 return self
}
