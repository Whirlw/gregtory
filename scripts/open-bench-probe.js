// 性能测量的探子：服务器把这几个函数的源码插在 dist/ 里两个 Worker 和页面脚本的最前面，正式代码一个字不改。
// 页面上的 bench 是总入口；它和两个 Worker 之间走频道 bench-probe。时刻都用 performance.timeOrigin 起算，三处能对上。

// 模拟 Worker：包住 WASM 的导出，量每一次调用；量定时器里的一整轮；按核心报的脏记录数算未确认的年龄。
export function simulation(){
 const decoder=new TextDecoder(),chan=new BroadcastChannel('bench-probe'),all=new Set(),real=WebAssembly.Instance
 const origin=performance.timeOrigin,clock=()=>origin+performance.now()
 // 演练时先把冻结摘要交给测量进程，发布消息等它收妥再发。
 let witness=false,receipt=null
 async function record({seq,digest}){
  for(let i=0;i<45;i++){
   try{if((await fetch('/frozen/'+seq+'/'+digest,{method:'POST',signal:AbortSignal.timeout(3000)})).ok)return true}catch{}
   await new Promise(go=>setTimeout(go,500))
  }
  return false
 }
 let log,main=null,unsaved=null,flight=null,saving=true,quit=null,marks=false,keeping=true,squeezing=false,port=null,slice=null
 const reset=()=>{log={from:clock(),steps:[],calls:{},looks:[],slices:[],acks:[],ages:[],pulses:[],dirty:0,frozen:0,batches:0,records:0,bytes:0,fed:[],load:null}}
 reset()
 const pieces=()=>{if(slice){log.slices.push(slice.sum);slice=null}}
 function instance(module,imports){
  const x=new real(module,imports).exports,w={...x}
  all.add(new WeakRef(x.memory))
  // 第一个是正在玩的世界，之后的是导入和试载用的。
  if(main)return {exports:x}
  main=x
  let at=0,n=0
  w.reserve=k=>{n=k;return at=x.reserve(k)}
  w.open_call=()=>{
   const head=n>400?decoder.decode(new Uint8Array(x.memory.buffer,at+n-40,40)):decoder.decode(new Uint8Array(x.memory.buffer,at,n)),op=/"op":"(\w+)"\}$/.exec(head)?.[1]??'?'
   pieces()
   const start=performance.now(),r=x.open_call(),cost=performance.now()-start
   // 回应里的 now 在最前面。关掉存档就把脏记录数改写成 0，Game 便以为没有要存的。
   const out=new Uint8Array(x.memory.buffer,x.output(),Math.min(r,400)),text=decoder.decode(out),m=/"dirty":(\d+)/.exec(text),dirty=m?+m[1]:0,now=clock()
   if(m&&!saving&&op!=='load')for(let i=0;i<m[1].length;i++)out[m.index+8+i]=i?32:48
   if(op==='step')log.steps.push([+/"ticks":(\d+)/.exec(head)[1],cost,now])
   else{
    const c=log.calls[op]??=[];if(c.length<2e5)c.push(cost)
    if(op==='load')log.load=[now-cost,now]
   }
   log.dirty=Math.max(log.dirty,dirty);log.frozen=Math.max(log.frozen,+/"bytes":(\d+)/.exec(text)?.[1]||0)
   // 不存档从一次冻结之后开始：那一刻 Game 记着的最早变化正好清掉，年龄不会接着涨。
   if(quit&&(op==='freeze'||!dirty&&unsaved===null&&op==='step')){saving=false;quit();quit=null}
   if(op==='freeze'||op==='initial'){
    const v=/"count":"?(\d+)/.exec(text),seq=/.*"seq":"([0-9a-f]+)"/.exec(decoder.decode(new Uint8Array(x.memory.buffer,x.output(),Math.min(r,2000))))
    flight=unsaved??now;unsaved=dirty?now:null;log.batches++;if(v)log.records+=+v[1]
    if(marks&&seq){
     // 前面那个 seq 是上一个提交的。先把结果抄出来，求摘要会盖掉它。
     const kept=new Uint8Array(x.memory.buffer,x.output(),r).slice(),ask=new TextEncoder().encode('{"op":"digest"}')
     new Uint8Array(x.memory.buffer,x.reserve(ask.length),ask.length).set(ask)
     const k=x.open_call(),digest=/"value":"([0-9a-f]{32})"/.exec(decoder.decode(new Uint8Array(x.memory.buffer,x.output(),k)))[1]
     const frozen={seq:seq[1],digest}
     if(witness)receipt=record(frozen)
     chan.postMessage({frozen})
     // 放回一份同样的输出：下一次 output() 给这一份。
     const p=x.reserve(kept.length);new Uint8Array(x.memory.buffer,p,kept.length).set(kept);swapped=p
    }
   }else if(op==='ack'){if(flight!==null)log.acks.push(now-flight);flight=null}
   else if(dirty&&unsaved===null&&saving)unsaved=now
   if(op==='step')log.ages.push(now-(flight??unsaved??now))
   return r
  }
  let swapped=null
  w.output=()=>{const p=swapped??x.output();swapped=null;return p}
  // 编码一片里连着调很多次 open_encode，合起来才是一次占用 Worker 的时间。满 2 毫秒就让出，下一次调用算新的一片，让出本身可能不到 0.1 毫秒。
  w.open_encode=k=>{
   const start=performance.now(),r=x.open_encode(k),end=performance.now()
   if(slice&&(start-slice.end>.4||slice.end-slice.start>=1.95))pieces()
   slice??={sum:0,start};slice.end=end;slice.sum=end-slice.start
   if(r>0)log.bytes+=r
   if(!r)pieces()
   return r
  }
  w.open_feed=(...a)=>{const start=clock(),r=x.open_feed(...a);log.fed.push([start,clock()]);return r}
  w.open_view_next=t=>{const start=performance.now(),r=x.open_view_next(t);if(r)log.looks.push(performance.now()-start);return r}
  return {exports:w}
 }
 WebAssembly.Instance=instance
 if(self.location.search==='?plain')delete self.CompressionStream
 const timer=self.setInterval
 self.setInterval=(f,gap,...r)=>timer(()=>{const start=performance.now();f();log.pulses.push(performance.now()-start)},gap,...r)
 // 从客户端的端口上给存储 Worker 递话：停维护，或者一直压实。
 const send=MessagePort.prototype.postMessage
 const extra=(id,op,args={})=>port&&send.call(port,{id,op,args})
 MessagePort.prototype.postMessage=function(data,...r){
  if(data?.op&&data.op!=='more'&&this!==port){
   port=this
   this.addEventListener('message',({data})=>{if(data.id===-2&&squeezing)setTimeout(()=>extra(-2,'compact'),50);if(data.id===-3)chan.postMessage({kept:data.value??data.error??true})})
   setTimeout(()=>{if(!keeping)extra(-1,'pause',{on:true});if(squeezing)extra(-2,'compact')})
  }
  if(data?.op==='publish'&&receipt){
   receipt.then(ok=>{if(ok)send.call(this,data,...r);else throw Error('冻结摘要没有送到')})
   return
  }
  return send.call(this,data,...r)
 }
 chan.addEventListener('message',async({data})=>{
  if(data.set){
   const {saving:to=saving}=data.set
   ;({marks=marks,witness=witness}=data.set)
   if(to)saving=true;else if(saving)await new Promise(go=>{quit=go})
   if(data.set.keeping!==undefined&&data.set.keeping!==keeping)extra(-1,'pause',{on:!(keeping=data.set.keeping)})
   if(data.set.squeezing!==undefined){const was=squeezing;squeezing=data.set.squeezing;if(squeezing&&!was)extra(-2,'compact')}
   if(!saving)unsaved=null
   chan.postMessage({did:data.id})
  }
  if(data.keep)extra(-3,data.keep)
  if(data.reset)reset()
  if(data.take){
   pieces()
   const memory=[...all].map(r=>r.deref()?.buffer.byteLength).filter(Boolean)
   chan.postMessage({took:data.take,from:'sim',log:{...log,to:clock(),wasm:main?.memory.buffer.byteLength??0,others:memory.slice(1)}})
  }
 })
}

// 存储 Worker：数写进库里的字节，提交和维护分开；事务从发起到落盘多久；什么时候在压实、在回收。
export function storage(){
 const chan=new BroadcastChannel('bench-probe'),clock=()=>performance.timeOrigin+performance.now(),jobs=new Map()
 let log,relax=false
 const reset=()=>{log={journal:[],writes:{commit:0,keep:0},txs:0,commits:[],jobs:[],first:log?.first??null,deleted:0,errors:{}}}
 reset()
 const size=v=>{
  if(typeof v==='string')return v.length
  if(v instanceof ArrayBuffer||ArrayBuffer.isView(v))return v.byteLength
  if(typeof v==='object'&&v)return Object.entries(v).reduce((n,[k,x])=>n+k.length+size(x),0)
  return 8
 }
 const {transaction}=IDBDatabase.prototype,{put,add,delete:remove}=IDBObjectStore.prototype,flags=new WeakMap()
 IDBDatabase.prototype.transaction=function(stores,mode,...r){
  if(relax===true&&mode==='readwrite')r=[{durability:'relaxed'}]
  const start=clock(),tx=transaction.call(this,stores,mode,...r)
  log.first??=start
  if(mode==='readwrite'){
   log.txs++;const f={keep:false,bytes:0};flags.set(tx,f)
   tx.addEventListener('complete',()=>{
    if(f.seq)log.journal.push({seq:f.seq,durability:tx.durability})
    if(f.swap)log.swap={job:f.swap,durability:tx.durability}
    log.writes[f.keep?'keep':'commit']+=f.bytes;(f.keep?log.kept??=[]:log.commits).push(clock()-start)
    // 只在换根断电演练中拦这一次。这个监听器先于游戏的 oncomplete 注册。
    // 在存储 Worker 内等测量进程记好日志边界，随后才允许换根事务用 relaxed。
    if(f.sealed&&tx.durability==='strict'){
     const req=new XMLHttpRequest()
     req.open('POST','/sealed/'+f.sealed,false)
     req.send()
     if(req.status===204)relax=true
    }
   })
   tx.addEventListener('abort',()=>{const name=tx.error?.name??'abort';log.errors[name]=(log.errors[name]??0)+1})
  }
  return tx
 }
 const seen=(s,v)=>{
  const f=flags.get(s.transaction);if(!f)return
  f.bytes+=size(v)
  if(s.name==='journal')f.seq=v.seq
  if(s.name==='staging'&&v.kind){
   if(relax==='swap'&&v.kind==='compact'&&v.state==='sealed')f.sealed=v.seq
   if(v.kind!=='batch'&&v.kind!=='initial'){f.keep=true;if(!jobs.has(v.job)){const j={kind:v.kind,from:clock(),to:null};jobs.set(v.job,j);log.jobs.push(j);chan.postMessage({job:v.kind})}}
  }
 }
 IDBObjectStore.prototype.put=function(v,...r){seen(this,v);return put.call(this,v,...r)}
 IDBObjectStore.prototype.add=function(v,...r){seen(this,v);return add.call(this,v,...r)}
 IDBObjectStore.prototype.delete=function(k,...r){
  const j=this.name==='staging'&&Array.isArray(k)&&jobs.get(k[1])
  if(relax===true&&j?.kind==='compact')flags.get(this.transaction).swap=k[1]
  if(j&&!j.to){j.to=clock();chan.postMessage({job:null});const f=flags.get(this.transaction);if(f)f.keep=true}
  log.deleted++
  return remove.call(this,k,...r)
 }
 chan.addEventListener('message',({data})=>{
  if(data.reset)reset()
  if(data.relax){relax=data.relax;chan.postMessage({relaxed:true})}
  if(data.take)chan.postMessage({took:data.take,from:'store',log})
 })
}

// 集显测量给 Three.js 的画布也明确传低功耗偏好。选中哪块卡仍要读回核实。
export function low(){
 const get=HTMLCanvasElement.prototype.getContext
 HTMLCanvasElement.prototype.getContext=function(kind,options){
  return get.call(this,kind,kind==='webgl2'?{...options,powerPreference:'low-power'}:options)
 }
}

// 页面：长任务、每帧间隔、处理模拟 Worker 来的消息花的时间（存档引起的是其中的 state），和给测量脚本用的 bench。
export function page(){
 const chan=new BroadcastChannel('bench-probe'),wait=new Map(),heard=new Map(),frozen=[],clock=()=>performance.timeOrigin+performance.now()
 let next=0,log,framing=false
 const reset=()=>{log={tasks:[],frames:[],draws:[],heard:{},levels:[],calls:[]}}
 reset()
 try{new PerformanceObserver(l=>{for(const e of l.getEntries())log.tasks.push([e.startTime,e.duration])}).observe({type:'longtask',buffered:true})}catch{}
 const {set,get}=Object.getOwnPropertyDescriptor(Worker.prototype,'onmessage')
 Object.defineProperty(Worker.prototype,'onmessage',{get,set(f){
  set.call(this,f&&function(e){
   const d=e.data,kind=d?.view?'view':d?.state?'state':d?.still!==undefined?'clock':d?.baked?'soil':'reply',start=performance.now()
   f.call(this,e)
   if(d?.state?.saved){bench.saved=d.state.saved.seq;globalThis.benchTell?.(JSON.stringify({saved:bench.saved}))}
   const l=log.heard[kind]??=[];if(l.length<2e5)l.push(performance.now()-start)
   if(kind==='state'&&log.levels.at(-1)!==d.state.level)log.levels.push(d.state.level)
  })
 }})
 // 世界打开、画面补齐并画出来的时刻。
 const marks={},look=setInterval(()=>{
  if(!globalThis.wild||document.documentElement.classList.contains('lobby'))return
  marks.entered??=clock()
  if(!wild.stream.waiting&&wild.stream.blocks.size){clearInterval(look);requestAnimationFrame(()=>requestAnimationFrame(()=>{marks.painted=clock()}))}
 },4)
 // renderer.info 不数实例矩阵的缓冲，自己数显卡对象的建和删。
 const alive=globalThis.alive={Buffer:0,Texture:0,VertexArray:0}
 for(const k in alive)for(const [name,n] of [['create',1],['delete',-1]]){const p=WebGL2RenderingContext.prototype,f=p[name+k];p[name+k]=function(...a){if(n>0||a[0])alive[k]+=n;return f.apply(this,a)}}
 let last=0
 const frame=t=>{if(framing){if(last)log.frames.push(t-last);last=t;requestAnimationFrame(frame)}}
 chan.onmessage=({data})=>{
  if(data.relaxed)wait.get('relax')?.()
  if(data.frozen){frozen.push(data.frozen);globalThis.benchTell?.(JSON.stringify(data.frozen))}
  if(data.job!==undefined)globalThis.benchTell?.(JSON.stringify({job:data.job}))
  if(data.did)wait.get('set'+data.did)?.()
  if(data.kept!==undefined)wait.get('kept')?.(data.kept)
  // 量占用、列世界的时候另有一个存储 Worker，也会答话：等一小会儿，取写得最多的那份。
  if(data.took){
   const key=data.took+data.from,had=heard.get(key)
   if(!had||data.log.txs>had.txs)heard.set(key,data.log)
   if(!had)setTimeout(()=>{wait.get(key)?.(heard.get(key));heard.delete(key)},data.from==='store'?30:0)
  }
 }
 const until=(key,ms=60000)=>new Promise((ok,no)=>{const t=setTimeout(()=>no(Error('探子没有回应：'+key)),ms);wait.set(key,v=>{clearTimeout(t);wait.delete(key);ok(v)})})
 const bench=globalThis.bench={
  frozen,
  relax(mode=true){const p=until('relax');chan.postMessage({relax:mode});return p},
  reset(){reset();chan.postMessage({reset:true})},
  // saving 存不存档，keeping 自动维护开不开，squeezing 一直压实，marks 每次冻结时报摘要。
  set(options){const id=++next,p=until('set'+id);chan.postMessage({set:options,id});return p},
  keep(op){const p=until('kept',600000);chan.postMessage({keep:op});return p},
  frames(on){if(on&&!framing){framing=true;last=0;requestAnimationFrame(frame)}framing=on},
  async take(only=['sim','store']){
   const id='t'+ ++next,all=only.map(k=>until(id+k))
   chan.postMessage({take:id})
   const [sim,store]=await Promise.all(all)
   return {page:{...log,marks,heap:performance.memory?.usedJSHeapSize??null},sim,store}
  },
  // 页面和全部 Worker 的 JS 堆，要跨源隔离。浏览器挑时候回收垃圾，可能等十几秒。
  async heap(){try{const r=await Promise.race([performance.measureUserAgentSpecificMemory(),new Promise((_,no)=>setTimeout(()=>no(Error('等太久')),40000))]);return r.bytes}catch(e){return null}},
 }
}

// 没有界面的一页：直接起正式的模拟 Worker，用来导入、导出、量占用，和反复开关世界。
export function plain(worker){
 // how 是 plain 时 Worker 里没有 CompressionStream，像老一点的浏览器。
 const boot=how=>{
  const w=new Worker(worker+(how?'?'+how:''),{type:'module'}),calls=new Map()
  let next=0
  const self={state:null,worker:w,progress:null,call:(op,args)=>new Promise((ok,no)=>{const id=++next;calls.set(id,{ok,no});w.postMessage({id,op,args})}),stop:()=>w.terminate()}
  w.onmessage=({data})=>{
   if(data.state){self.state=data.state;return}
   const c=calls.get(data.id)
   if(data.progress!==undefined)return self.progress?.(data.progress)
   if(!c)return
   calls.delete(data.id)
   data.error?c.no(Object.assign(Error(data.error.code+' '+data.error.message),data.error)):c.ok(data.value)
  }
  w.onerror=e=>{for(const c of calls.values())c.no(Error(e.message))}
  w.postMessage({core:location.origin+'/core.wasm',name:'factory.open'})
  return self
 }
 globalThis.boot=boot
}
