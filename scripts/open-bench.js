// 开放世界的性能测量：真实 Chrome 里完整的界面、模拟 Worker、存储 Worker 和画面，读现有的 dist/，端口随机，用户目录是临时的。
// node scripts/open-bench.js [项目…] [--名字=值…]：不写项目就跑默认的一档。项目、参数和各档数字见 docs/operations/open-bench.md。
// 结果打在屏幕上，原始数字放在 target/open-bench/。只报数，不断言快慢。
import {createServer} from 'node:http'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {dirname,extname,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {cpus} from 'node:os'
import {spawn} from 'node:child_process'
import * as probe from './open-bench-probe.js'
import {attach,chrome,phone,sleep,webview} from './open-bench-tab.js'
import {SCENE} from '../src/open/scene.js'
import {walk} from './open-bench-walk.js'
import {BUS,WELL,packs,wells,world} from './open-bench-world.js'
const START=process.cwd()
process.chdir(new URL('..',import.meta.url).pathname.slice(1))
const OUT='target/open-bench/'
const flags=Object.fromEntries(process.argv.slice(2).filter(a=>a.startsWith('--')).map(a=>{const [k,...v]=a.slice(2).split('=');return [k,v.length?v.join('='):true]}))
const picked=process.argv.slice(2).filter(a=>!a.startsWith('--'))
const DIST=flags.dist??'dist/',bytes=readFileSync(join(DIST,'core.wasm')),wasm=new WebAssembly.Module(bytes)
const assets=readdirSync(join(DIST,'assets')),simulation='/assets/'+assets.find(f=>/^open-worker-.*js$/.test(f))
mkdirSync(OUT,{recursive:true})

// ---- 服务 ----
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.woff2':'font/woff2','.mp3':'audio/mpeg'}
const shared=new Map(),BENCH='/bench.html'
// 网站上的一个文件，探子已经插好；没有就是 null。桌面版把这些写进它自己的 dist 里，见 bake。
function body(path){
 if(path===BENCH)return `<!doctype html><meta charset="utf-8"><title>bench</title><script>(${probe.page})();(${probe.plain})(${JSON.stringify(simulation)})</script>`
 if(shared.has(path))return readFileSync(shared.get(path))
 const file=join(DIST,path)
 if(!existsSync(file)||!statSync(file).isFile())return null
 const data=readFileSync(file)
 if(path==='/index.html')return data.toString().replace('<meta',`<script>(${probe.page})()</script>\n<meta`)
 if(path===simulation)return `(${probe.simulation})();\n`+data
 if(/^\/assets\/worker-.*js$/.test(path)&&data.includes('indexedDB'))return `(${probe.storage})();\n`+data
 return data
}
function bake(dir){
 rmSync(dir,{recursive:true,force:true})
 for(const e of [BENCH.slice(1),...shared.keys(),...readdirSync(DIST,{recursive:true})].map(p=>'/'+p.replaceAll('\\','/').replace(/^\//,''))){
  const data=body(e)
  if(data!==null){mkdirSync(dirname(join(dir,e)),{recursive:true});writeFileSync(join(dir,e),data)}
 }
}
function serve(port=0,{isolate=true}={}){
 const server=createServer((req,res)=>{
  const path=decodeURIComponent(new URL(req.url,'http://x').pathname).replace(/^\/$/,'/index.html'),data=body(path)
  if(data===null)return res.writeHead(404).end()
  // 跨源隔离的页面才有微秒级的钟，也才量得到 Worker 的内存。
  res.writeHead(200,{'Content-Type':types[extname(path)]??'application/octet-stream','Cache-Control':'no-store',...isolate&&{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}}).end(data)
 })
 return new Promise((ok,no)=>server.once('error',no).listen(port,'127.0.0.1',()=>ok({url:'http://localhost:'+server.address().port,port:server.address().port,close:()=>{server.closeAllConnections();server.close()}})))
}

// ---- 数字 ----
export const at=(list,q)=>{if(!list.length)return NaN;const l=[...list].sort((a,b)=>a-b);return l[Math.min(l.length-1,Math.ceil(l.length*q)-1)]}
const sum=l=>l.reduce((a,b)=>a+b,0),mean=l=>sum(l)/l.length,most=l=>l.reduce((a,b)=>Math.max(a,b),0)
const f=(n,d=1)=>n===null||n===undefined||Number.isNaN(n)?'—':n.toFixed(d),mb=(n,d=1)=>n?f(n/1048576,d)+' MB':'—'
const spread=(l,d=1)=>l?.length?[.5,.95,.99,1].map(q=>f(at(l,q),d)).join(' / '):'—'
const results=[]
const say=text=>console.log(text)
function digest({page,sim,store}){
 const secs=(sim.to-sim.from)/1000,ticks=sum(sim.steps.map(s=>s[0])),each=sim.steps.flatMap(([n,ms])=>n===1?[ms]:Array(Math.min(n,400)).fill(ms/n))
 return {secs,ticks,tps:ticks/secs,tick:[mean(each),at(each,.5),at(each,.95),at(each,.99),most(each)],share:sum(sim.steps.map(s=>s[1]))/secs/1000,
  pulse:sim.pulses,slices:sim.slices,freeze:sim.calls.freeze??[],seal:sim.calls.seal??[],ack:sim.calls.ack??[],ages:sim.ages,acks:sim.acks,
  batches:sim.batches,records:sim.records,bytes:sim.bytes,dirty:sim.dirty,frozen:sim.frozen,wasm:sim.wasm,others:sim.others,
  commits:store.commits,kept:store.kept??[],writes:store.writes,txs:store.txs,jobs:store.jobs.map(j=>[j.kind,j.to?j.to-j.from:null]),errors:store.errors,
  long:page.tasks.map(t=>t[1]).filter(d=>d>=50),state:page.heard.state??[],view:page.heard.view??[],clock:page.heard.clock??[],frames:page.frames,levels:page.levels,looks:sim.looks}
}
function print(name,r){
 const halts=r.levels.filter(l=>l==='halt').length,lates=r.levels.filter(l=>l==='late').length
 say(`\n■ ${name}（${f(r.secs,0)} 秒）`)
 say(`  Tick  ${f(r.tps)} TPS，均值 ${f(r.tick[0],2)}，p50/p95/p99/最慢 ${r.tick.slice(1).map(n=>f(n,2)).join(' / ')} 毫秒；推进占 Worker ${f(r.share*100,0)}%；一轮定时器最长 ${f(most(r.pulse))}`)
 if(r.batches)say(`  存档  ${r.batches} 批 ${r.records} 条 ${mb(r.bytes)}；冻结 ${spread(r.freeze,2)}，编码一片 ${spread(r.slices,2)}，封口 ${spread(r.seal,2)}，确认 ${spread(r.ack,2)}`)
 if(r.batches)say(`        未确认年龄（每 Tick 取样）${spread(r.ages,0)}，每批从最早的变化到确认 ${spread(r.acks,0)} 毫秒；脏键最多 ${r.dirty}，冻结最多 ${mb(r.frozen)}；迟 ${lates} 停 ${halts}`)
 if(r.txs)say(`        写库 提交 ${mb(r.writes.commit)}（${f(r.writes.commit/r.bytes,2)} 倍），维护 ${mb(r.writes.keep)}（${f(r.writes.keep/r.bytes,2)} 倍）；写事务 ${spread(r.commits)} 毫秒；维护作业 ${r.jobs.length} 个 最长 ${f(most(r.jobs.map(j=>j[1]??0)),0)} 毫秒${Object.keys(r.errors).length?'；出错 '+JSON.stringify(r.errors):''}`)
 say(`  画面  每帧 ${spread(r.frames)}；主线程处理：存档状态 ${spread(r.state,2)}（${r.state.length} 次），视口包 ${spread(r.view,2)}；长任务 ${r.long.length} 个${r.long.length?' 最长 '+f(most(r.long),0):''}`)
 say(`  内存  WASM ${mb(r.wasm)}${r.heap?'，JS '+mb(r.heap):''}${r.disk?'，库里 '+mb(r.disk):''}`)
 results.push({name,...r,pulse:undefined,ages:undefined,frames:undefined,looks:undefined,view:undefined,summary:{age99:at(r.ages,.99),pulse99:at(r.pulse,.99),frame:[.5,.95,.99].map(q=>at(r.frames,q)),view:[.5,.99,1].map(q=>at(r.view,q))}})
}

// ---- 一次打开的浏览器 ----
export async function desk(options={}){
 mkdirSync(OUT+'tmp',{recursive:true})
 const dir=mkdtempSync(OUT+'tmp/p-'),server=await serve(0,options),b={server}
 // 浏览器的全部进程一共占多少内存：私有的工作集。另起一个 PowerShell 每半秒量一次，量得慢，峰值可能偏低。
 let meter,now=0,top=0
 const start=async()=>{
  const app=await chrome(dir),tab=await attach(app.url,t=>b.tell?.(t))
  await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false})
  Object.assign(b,{tab,app,name:app.name})
  meter=spawn('pwsh',['-NoProfile','-Command',`$root=${app.child.pid};while($true){$all=Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -Property ProcessId,ParentProcessId;$ids=@($root);do{$n=$ids.Count;$ids+=@($all|?{$ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId}|%{$_.ProcessId})}while($ids.Count -gt $n);(Get-Process -Id $ids -ErrorAction SilentlyContinue|Measure-Object PrivateMemorySize64 -Sum).Sum;Start-Sleep -Milliseconds 300}`],{stdio:['ignore','pipe','ignore']})
  meter.stdout.on('data',d=>{const n=+String(d).trim().split(/\s+/).at(-1);if(n){now=n;top=Math.max(top,n)}})
 }
 // 先杀再断开：杀的途中浏览器还在跑，它说的话要听到最后一句。
 const stop=async()=>{meter?.kill();await b.app?.kill();b.tab?.close();b.tab=b.app=null}
 await start()
 return Object.assign(b,{memory:()=>now,peak(){const n=top;top=now;return n},async restart(){await stop();await start()},idle:stop,
  async close(){await stop();server.close();rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:200})}})
}
// 桌面版：--desktop=程序。程序要用 --bake=文件夹 生成的 dist 编译，探子和要装的世界才在里面，见 docs/operations/open-bench.md。
async function shell(){
 mkdirSync(OUT+'tmp',{recursive:true})
 const dir=mkdtempSync(OUT+'tmp/w-'),b={server:{url:'http://game.localhost'}}
 const start=async()=>{const app=await webview(dir,flags.desktop);Object.assign(b,{app,name:app.name,tab:await attach(app.url,t=>b.tell?.(t))})}
 const stop=async()=>{await b.app?.kill();b.tab?.close()}
 await start()
 return Object.assign(b,{async restart(){await stop();await start()},async close(){await stop();rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:200})}})
}
// 手机：同样的用法，不结束浏览器，restart 只是换到空白页再来。离开时清掉自己这个端口下的全部数据，关掉标签页。有人要用手机就立刻停。
async function pocket(){
 const server=await serve(+(flags.port??0)),b={server}
 let app,tab
 const clear=async()=>{
  try{if(tab){await tab.send('Page.navigate',{url:'about:blank'});await tab.send('Storage.clearDataForOrigin',{origin:server.url,storageTypes:'all'});await tab.send('Page.close')}}
  finally{tab?.close();app?.done();server.close()}
 }
 try{app=await phone(server.url+BENCH,server.port,why=>{say('\n停手：'+why);clear().catch(()=>{}).finally(()=>process.exit(3))})}catch(e){server.close();throw e}
 const join=async url=>{
  const next=await attach(url,t=>b.tell?.(t)),goto=next.goto
  // 量的时候别黑屏：网页自己的常亮，标签页关掉就失效。
  next.goto=async url=>{await goto(url);await next.evaluate(()=>{navigator.wakeLock?.request('screen').catch(()=>{})})}
  return Object.assign(tab??={},next)
 }
 await join(app.url)
 const kill=app.kill;app.kill=async url=>{tab.close();await join(await kill(url))}
 return Object.assign(b,{tab,app,name:app.name,phone:true,memory:()=>null,peak:()=>null,idle(){},restart:()=>tab.send('Page.navigate',{url:'about:blank'}).then(()=>sleep(500)),close:clear})
}
const open=options=>flags.phone?pocket():desk(options)
const ready=tab=>tab.evaluate(async()=>{
 for(let n=0;!window.wild||document.documentElement.classList.contains('lobby')||wild.stream.waiting;n++){
  if(n>300)throw Error('世界没有打开：'+document.getElementById('worldsState')?.textContent)
  await new Promise(go=>setTimeout(go,50))
 }
})
// 把造好的世界导进这个浏览器，返回 {id,…}。
export async function install({tab,server},made){
 const path='/world/'+made.path.split('/').at(-1)
 shared.set(path,made.path)
 await tab.goto(server.url+BENCH)
 return tab.evaluate(async({path,packs,slots})=>{
  const file=await (await fetch(path)).blob(),s=boot(),start=performance.now()
  const {world}=await s.call('import',{file,packs,scenarios:{start:{slots}}}),ms=performance.now()-start
  s.stop()
  return {id:world,ms}
 },{path,packs,slots:SCENE.slots})
}
// 打开世界，镜头停在厂区中间，走一段量一段。mode 是三种存档状态之一。
const MODES={关:{saving:false,keeping:false},日志:{saving:true,keeping:false},压实:{saving:true,keeping:true,squeezing:true},平常:{saving:true,keeping:true}}
export async function enter({tab,server},id,{mode='平常',zoom=.35,at:[x,y]=[0,0]}={}){
 await tab.goto(server.url+'/?worlds='+id)
 await ready(tab)
 await tab.evaluate(async({set,pose})=>{await bench.set(set);wild.view.pose(pose)},{set:{squeezing:false,...MODES[mode]},pose:[.32,.91,zoom,x,y]})
 await ready(tab)
}
export async function measure({tab},seconds,{speed=1,during,warm=2}={}){
 await tab.evaluate(speed=>wild.remote.call('speed',{speed}),speed)
 await sleep(warm*1000)
 await tab.evaluate(()=>{bench.reset();bench.frames(true)})
 const extra=during?await tab.evaluate(during,seconds):(await sleep(seconds*1000),null)
 const raw=await tab.evaluate(async()=>{const r=await bench.take();bench.frames(false);return r})
 return Object.assign(digest(raw),{extra})
}
const disk=({tab},id)=>tab.evaluate(async id=>{const r=await wild.remote.call('measure',{world:id});return typeof r==='number'?r:r.bytes??JSON.stringify(r)},id)
const heap=({tab})=>tab.evaluate(()=>bench.heap())
const leave=({tab})=>tab.evaluate(()=>wild.remote.call('close').catch(()=>{}))
const plan=(entities,active,more)=>({entities,active,...more})
const title=n=>n>=10000?n/10000+' 万':n/1000+' 千'
const centre=note=>{const m=note.spots[Math.floor(note.spots.length/20)]??note.spots[0];return [m[0]+9,m[1]+6]}

// 在页面里跑：每 120 毫秒建或拆一小段跨块的产线，隔几秒跳到十万格外的另一片。命令都走正式的消息。
const churn=async seconds=>{
 const end=performance.now()+seconds*1000,replies=[],jumps=[],wait=ms=>new Promise(go=>setTimeout(go,ms)),frame=()=>new Promise(go=>requestAnimationFrame(go))
 const why={}
 let refused=0,home=0,built=false
 const send=async(op,args)=>{const t=performance.now();try{await wild.remote.call('command',{op,...args})}catch(e){if(e.code==='halt'||e.code==='unsaved')await wait(200);refused++;why[e.code??e.message]=(why[e.code??e.message]??0)+1}replies.push(performance.now()-t)}
 // (30,-3) 起的一排，横跨 x=32 的块界，架在二十层上，不碰地形。
 const set=id=>({edits:[...Array(8).keys()].flatMap(k=>[{at:{x:home+26+k,y:home-1,z:20},...!id?{id:null}:k%3?{id:'base:item_pipe',links:5}:{id:'base:chest',rot:0}},{at:{x:home+26+k,y:home,z:20},...id?{id:'base:fluid_pipe',links:5}:{id:null}}])})
 for(let n=0;performance.now()<end;n++){
  await send('place',set(!built));built=!built
  if(n%24===23&&!built){
   home=home?0:100000
   const t=performance.now();wild.view.pose([.32,.91,.35,home,home])
   do await frame();while(wild.stream.waiting&&performance.now()-t<10000)
   jumps.push(performance.now()-t)
  }
  await wait(100)
 }
 if(built)await send('place',set(false))
 return {replies,jumps,refused,why,blocks:wild.stream.blocks.size}
}
// 在页面里跑：隔一会儿放一个、拆一个孤零零的箱子，记下命令多久有回音。
const poke=async seconds=>{
 const replies=[],end=performance.now()+seconds*1000
 for(let n=0;performance.now()<end;n++){
  const t=performance.now()
  await wild.remote.call('command',{op:'place',edits:[{at:{x:26,y:-9,z:25},...n%2?{id:null}:{id:'base:chest',rot:0}}]}).catch(()=>{})
  replies.push(performance.now()-t);await new Promise(go=>setTimeout(go,130))
 }
 const {real}=wild.keep.now
 return {replies,real}
}
const items={
 // 预算表第二行：实体数 × 活跃比例 × 存档状态。--size=1000,10000 --active=.01,.1,1 --mode=关,日志,压实 --seconds=20 --sync
 async 负载(b){
  const list=(k,d)=>String(flags[k]??d).split(','),seconds=+(flags.seconds??20)
  for(const size of list('size','1000,10000').map(Number))for(const active of list('active','.1,1').map(Number)){
   const made=await world(wasm,bytes,plan(size,active,flags.sync&&{sync:true})),{id}=await install(b,made),{note}=made
   for(const mode of list('mode','关,日志,压实')){
    await enter(b,id,{mode,at:centre(note)})
    const r=await measure(b,seconds)
    if(mode!=='关'){r.disk=await disk(b,id)}
    r.heap=await heap(b)
    print(`${title(size)}实体 ${active*100}% 活跃${flags.sync?'（同一 Tick 开始）':''}，存档：${mode}`,r)
    if(mode===list('mode','关,日志,压实').at(-1))for(const speed of list('speeds','20').map(Number).filter(Boolean)){
     const r=await measure(b,Math.min(seconds,10),{speed,during:poke})
     say(`  ${speed} 倍速：${f(r.tps,0)} TPS（要 ${20*speed}），一轮定时器 ${spread(r.pulse,0)} 毫秒，命令来回 ${spread(r.extra.replies,0)}，未确认年龄 ${spread(r.ages,0)}`)
     results.push({name:'倍速',size,active,speed,tps:r.tps,pulse:[.5,.99,1].map(q=>at(r.pulse,q)),replies:[.5,.99,1].map(q=>at(r.extra.replies,q)),ages:[.5,.99,1].map(q=>at(r.ages,q))})
    }
    if(mode!=='关')await leave(b)
   }
  }
 },

 // 同样的大小，全部从同一个 Tick 开始：一起结算、一起完工，每 Tick 的长尾最坏就是这样。
 async 齐步(b){flags.sync=true;flags.size??='10000';flags.active??='.1,1';flags.mode??='日志';flags.speeds??='0';try{await items.负载(b)}finally{flags.sync=false}},
 // 预算表第一行：暂停的世界，镜头走过一万块再回来。业务写入应当是零，驻留的块、显卡对象和 WASM 内存要回落。
 async 镜头(b){
  const made=await world(wasm,bytes,plan(1000,.1)),{id}=await install(b,made)
  await enter(b,id,{zoom:.35})
  await b.tab.evaluate(()=>wild.remote.call('speed',{speed:0}));await b.tab.evaluate(()=>wild.remote.call('save'));await sleep(3000)
  const look=()=>b.tab.evaluate(async()=>{const r=await bench.take(),{info}=wild.view.renderer;return {blocks:wild.stream.blocks.size,geometries:info.memory.geometries,textures:info.memory.textures,buffers:alive.Buffer,wasm:r.sim.wasm,txs:r.store.txs,bytes:r.sim.bytes}})
  await b.tab.evaluate(()=>bench.reset())
  const want=+(flags.blocks??10000),before=await look(),trail=[],watch=setInterval(()=>look().then(l=>trail.push([l.wasm,l.buffers]),()=>{}),20000),walked=await b.tab.evaluate(async want=>{
   bench.frames(true)
   const from=wild.stream.stats.installed,start=performance.now()
   for(let k=1;wild.stream.stats.installed-from<want;k++){
    wild.view.pan(1.2,.35);await new Promise(go=>requestAnimationFrame(go))
    // 连续走一段，再跳到没去过的地方，装得快些。
    if(k%40===0){wild.view.pose([.32,.91,.2,k*23,(k/40%2?1:-1)*k*3]);for(let n=0;n<200&&wild.stream.waiting;n++)await new Promise(go=>setTimeout(go,10))}
   }
   bench.frames(false)
   return {installed:wild.stream.stats.installed-from,ms:performance.now()-start,stats:{...wild.stream.stats}}
  },want)
  clearInterval(watch)
  const frames=await b.tab.evaluate(async()=>(await bench.take()).page)
  await b.tab.evaluate(()=>wild.view.pose([.32,.91,.35,0,0]));await ready(b.tab);await sleep(1500)
  const after=await look()
  say(`\n■ 暂停时镜头走过 ${walked.installed} 块（${f(walked.ms/1000,0)} 秒）\n  业务写入 ${after.txs} 个写事务 ${after.bytes} 字节；每帧 ${spread(frames.frames)} 毫秒，长任务 ${frames.tasks.filter(t=>t[1]>=50).length} 个`)
  for(const [k,n] of [['驻留的块','blocks'],['几何','geometries'],['贴图','textures'],['显卡缓冲','buffers'],['WASM 字节','wasm']])say(`  ${k} 出发前 ${before[n]}，回来后 ${after[n]}`)
  say(`  途中每 20 秒：WASM ${trail.map(t=>mb(t[0])).join('、')}；显卡缓冲 ${trail.map(t=>t[1]).join('、')}`)
  results.push({name:'镜头',trail,before,after,walked,frames:[.5,.95,.99,1].map(q=>at(frames.frames,q))})
  await leave(b)
 },
 // 边玩边走：真实速度平移镜头，看流式装入时的帧时间。
 async 平移(b){
  const made=await world(wasm,bytes,plan(+String(flags.size??10000).split(',').at(-1),.1)),{id}=await install(b,made)
  for(const zoom of [1,.35,.2]){
   await enter(b,id,{zoom,at:centre(made.note)})
   const r=await measure(b,+(flags.seconds??15),{during:async seconds=>{
    const end=performance.now()+seconds*1000
    let last=performance.now()
    for(let now;(now=performance.now())<end;last=now){const d=(now-last)/1000*14/Math.max(.35,wild.view.unit()/64);wild.view.pan(d,d*.3);await new Promise(go=>requestAnimationFrame(go))}
    return {...wild.stream.stats}
   }})
   print(`平移，缩放 ${zoom}`,r);say(`  装入 ${r.extra.installed} 块`)
   await leave(b)
  }
 },
 // 预算表第三行：相隔十万格的两片厂区，不停建拆、跨块改管、来回跳，同时一直压实。
 async 连续(b){
  const homes=[[0,0],[100000,100000]],made=await world(wasm,bytes,plan(+String(flags.size??10000).split(',').at(-1),.1,{homes})),{id}=await install(b,made)
  await enter(b,id,{mode:'压实'})
  const r=await measure(b,+(flags.seconds??60),{during:churn})
  r.disk=await disk(b,id);r.heap=await heap(b)
  print('连续建拆、十万格来回跳、一直压实',r)
  say(`  命令来回 ${spread(r.extra.replies)} 毫秒（${r.extra.replies.length} 条，拒绝 ${JSON.stringify(r.extra.why)}）；跳转到画面补齐 ${spread(r.extra.jumps,0)} 毫秒；驻留 ${r.extra.blocks} 块`)
  results.at(-1).extra=undefined
  await leave(b)
 },
 // 预算表第四行：每次都是新的浏览器进程。--runs=次数
 async 启动(b0){
  await b0.idle()
  const rows=String(flags.rows??'平常,日志,压实,磁盘').split(',')
  for(const size of String(flags.size??'10000').split(',').map(Number)){
   const made=await world(wasm,bytes,plan(size,.1)),b=b0.phone?b0:await desk()
   let {id}=await install(b,made)
   const row=async(name,before)=>{
    const list=[]
    for(let n=0;n<+(flags.runs??10);n++){
     if(before)await before(n)
     await b.restart()
     // --profile 留下主线程的剖析，DevTools 的「性能」里打得开。
     if(flags.profile){await b.tab.send('Profiler.enable');await b.tab.send('Profiler.setSamplingInterval',{interval:200});await b.tab.send('Profiler.start')}
     await b.tab.goto(b.server.url+'/?worlds='+id)
     await ready(b.tab)
     if(flags.profile)writeFileSync(OUT+`start-${name}-${n}.cpuprofile`,JSON.stringify((await b.tab.send('Profiler.stop')).profile))
     list.push(await b.tab.evaluate(async()=>{const r=await bench.take(),m=r.page.marks,z=performance.timeOrigin;return {script:r.store.first-z,read:r.sim.fed.at(-1)[1]-r.store.first,wait:r.sim.load[0]-r.sim.fed.at(-1)[1],load:r.sim.load[1]-r.sim.load[0],enter:m.entered-r.store.first,first:m.painted-r.sim.load[1],all:m.painted-z,open:m.painted-r.store.first}}))
     await leave(b)
    }
    const c=k=>`${f(at(list.map(l=>l[k]),.5),0)}/${f(at(list.map(l=>l[k]),.95),0)}`
    say(`  ${name}：脚本到开库 ${c('script')}，读取 ${c('read')}，载入 ${c('load')}，到画面补齐 ${c('first')}；从开库算，进到世界 ${c('enter')}，画面补齐 ${c('open')}，从打开网页算 ${c('all')}（p50/p95，${list.length} 次）`)
    results.push({name:'启动 '+size+' '+name,list})
   }
   try{
    say(`\n■ 冷启动，${title(size)}实体，毫秒`)
    if(rows.includes('平常'))await row('平常')
    // 攒到差一批就压实：119 批日志，一批也没压。
    const still=async()=>{await enter(b,id,{mode:'日志'});await b.tab.evaluate(()=>wild.remote.call('speed',{speed:0}))}
    const pile=async n=>{await b.tab.evaluate(async n=>{for(let i=0;i<n;i++){await wild.remote.call('step',{ticks:4});await wild.remote.call('save')}},n)}
    if(rows.includes('日志')){
     await still();await b.tab.evaluate(async()=>{await bench.set({keeping:true});await bench.keep('compact');await bench.set({keeping:false})});await pile(+(flags.batches??115));await leave(b)
     await row('日志积满 '+(flags.batches??115)+' 批')
    }
    // 每次都在压实换根前后把浏览器杀掉，留下双根和没做完的作业。
    if(rows.includes('压实'))await row(b.phone?'压实到一半离开':'压实到一半被杀',async()=>{
     await enter(b,id,{mode:'压实'});await sleep(700+Math.random()*900)
    })
    if(!rows.includes('磁盘'))continue
    const usage=await b.tab.evaluate(async()=>(await navigator.storage.estimate()).usage)
    const limit=quotaSize=>b.tab.send('Storage.overrideQuotaForOrigin',{origin:b.server.url,quotaSize})
    await b.tab.goto(b.server.url+'/?worlds='+id);await ready(b.tab);await limit(Math.round(usage*1.02)+2e6)
    await b.tab.evaluate(async()=>{await bench.set({squeezing:false,keeping:true});bench.reset();await wild.remote.call('speed',{speed:8})});await sleep(+(flags.seconds??25)*1000)
    const r=digest(await b.tab.evaluate(()=>bench.take()))
    print('磁盘只剩约 '+mb(usage*.02+2e6)+'，8 倍速',r)
    say('  最后的状态 '+JSON.stringify(await b.tab.evaluate(()=>{const {level,error,fault}=wild.keep.now;return {level,error,fault}})))
    await limit();await leave(b)
    await row('磁盘趋满之后')
   }finally{if(b!==b0)await b.close()}
  }
 },
 // 一片很大的管网：端口数 2000，管段 5000。切断和接上、存货流动时的一 Tick，都在 WASM 里。
 async 总线(b){
  const made=await world(wasm,bytes,plan(340,1,{bus:+(flags.ports??1000)*2})),{id}=await install(b,made)
  await enter(b,id,{mode:'日志',at:[2500,BUS.y],zoom:.35})
  const r=await measure(b,20)
  print(`总线 ${(flags.ports??1000)*2} 个箱子`,r)
  const cut=await b.tab.evaluate(async({x,y,z})=>{
   const out={cut:[],join:[]},go=async(k,links)=>{const t=performance.now();await wild.remote.call('command',{op:'place',edits:[{at:{x,y,z},id:'base:item_pipe',links}]});out[k].push(performance.now()-t);await new Promise(go=>setTimeout(go,120))}
   await wild.remote.call('speed',{speed:0})
   for(let n=0;n<15;n++){await go('cut',4);await go('join',5)}
   const {sim}=await bench.take()
   return {...out,place:sim.calls.place}
  },{x:Math.floor((flags.ports??1000)/2)*5+2,y:BUS.y,z:BUS.z})
  say(`  切断 ${spread(cut.cut)}，接上 ${spread(cut.join)} 毫秒（命令来回）；WASM 里 ${spread(cut.place)}`)
  results.push({name:'总线切接',...cut});await leave(b)
 },
 // 平常地玩很久：自动保存、自动维护，隔一会儿建拆一次、跳一次。看内存和数据库是不是一直涨。--minutes=30
 async 长跑(b){
  const minutes=+(flags.minutes??3),homes=[[0,0],[100000,100000]],made=await world(wasm,bytes,plan(+(flags.size??10000),+(flags.active??.1),{homes})),{id}=await install(b,made)
  await enter(b,id)
  say(`\n■ 长跑 ${minutes} 分钟\n  分  TPS  Tick p99  年龄 p99  WASM   JS      浏览器进程   库里     日志写入  维护写入  长任务`)
  const rows=[]
  const pumps=wells(made.note)
  for(let m=1;m<=minutes;m++){
   if(m>1&&WELL(m-1)!==WELL(m-2))await b.tab.evaluate(async({pumps,stopped})=>{for(const at of pumps)await wild.remote.call('command',{op:'stop',at,stopped})},{pumps,stopped:!WELL(m-1)})
   const r=await measure(b,60-(m>1?4:2),{warm:0,during:churn})
   r.disk=await disk(b,id);r.heap=await heap(b);r.process=b.memory?.()??null
   rows.push({minute:m,tps:r.tps,tick:r.tick[3],age:at(r.ages,.99),wasm:r.wasm,heap:r.heap,process:r.process,disk:r.disk,commit:r.writes.commit,keep:r.writes.keep,long:r.long.length,levels:r.levels,blocks:r.extra.blocks})
   if(m<4||m%Math.ceil(minutes/12)===0||m===minutes)say(`  ${String(m).padEnd(3)} ${f(r.tps)} ${f(r.tick[3],2).padStart(6)} ${f(at(r.ages,.99),0).padStart(9)}   ${mb(r.wasm)} ${mb(r.heap)} ${mb(r.process,0)} ${mb(r.disk)} ${mb(r.writes.commit)} ${mb(r.writes.keep)} ${r.long.length}`)
  }
  results.push({name:'长跑',rows});await leave(b)
 },
 // 导出、导入的内存和耗时。--files= 写实体数，或者「155000箱」这样只有空箱子的世界（造接近上限的大文件用）
 async 搬运(b0){
  await b0.idle()
  for(const spec of String(flags.files??'10000,100000').split(',')){
   const made=await world(wasm,bytes,/箱$/.test(spec)?plan(340,1,{chests:parseInt(spec),warm:40}):plan(+spec,.1)),b=b0.phone?b0:await desk()
   try{
    say(`\n■ 搬运 ${spec}：${made.note.records} 条，解开 ${mb(made.note.raw)}，文件 ${mb(made.note.bytes)}`)
    const path='/world/x';shared.set(path,made.path)
    await b.tab.goto(b.server.url+BENCH)
    const idle=b.memory(),step=async(name,fn,arg)=>{
     b.peak();let r
     try{r=await b.tab.evaluate(fn,arg)}catch(e){r={error:e.message.slice(0,200)}}
     say(`  ${name}：${r.error?'没做成，'+r.error:f(r.ms/1000,1)+' 秒'}；浏览器进程峰值 ${mb(b.peak(),0)}（平时 ${mb(idle,0)}）${r.more?'；'+r.more:''}`)
     results.push({name:'搬运 '+spec+' '+name,...r,peak:b.peak()})
     return r
    }
    const {error}=await step('导入',async({path,packs,slots})=>{
     globalThis.g=boot();const file=await (await fetch(path)).blob();bench.reset();const t=performance.now()
     globalThis.id=(await g.call('import',{file,packs,scenarios:{start:{slots}}})).world
     const ms=performance.now()-t,{sim}=await bench.take();return {ms,more:'WASM '+[sim.wasm,...sim.others].map(n=>(n/1048576).toFixed(0)+' MB').join('、')}
    },{path,packs,slots:SCENE.slots})
    if(error)continue
    await step('打开',async({packs,slots})=>{const t=performance.now();g.stop();g=boot();await g.call('open',{world:id,packs,scenario:'start',slots});const ms=performance.now()-t,{sim}=await bench.take(['sim','store']);return {ms,more:'载入占 '+(sim.load[1]-sim.load[0]).toFixed(0)+' 毫秒，WASM '+(sim.wasm/1048576).toFixed(0)+' MB'}},{packs,slots:SCENE.slots})
    await step('第一次保存',async()=>{const t=performance.now();await g.call('step',{ticks:4});await g.call('save');return {ms:performance.now()-t}})
    await step('导出成 Blob',async()=>{const t=performance.now(),r=await g.call('export',{});globalThis.blob=r.file;return {ms:performance.now()-t,more:(r.file.size/1048576).toFixed(1)+' MB'}})
    // 没有 CompressionStream 的浏览器写不压缩的文件，同样大的世界文件最大。
    await step('导出成不压缩的 Blob',async({packs,slots})=>{
     await g.call('close');g.stop();globalThis.blob=null;g=boot('plain');await g.call('open',{world:id,packs,scenario:'start',slots})
     const t=performance.now(),r=await g.call('export',{});globalThis.blob=r.file;return {ms:performance.now()-t,more:(r.file.size/1048576).toFixed(1)+' MB'}
    },{packs,slots:SCENE.slots})
    await step('导入不压缩的',async({packs,slots})=>{
     await g.call('close');g.stop();g=boot();const t=performance.now();await g.call('import',{file:blob,packs,scenarios:{start:{slots}}});return {ms:performance.now()-t}
    },{packs,slots:SCENE.slots})
   }finally{if(b!==b0)await b.close()}
  }
 },
 // 手机上从头走一遍，见 open-bench-walk.js。不带 --phone 时在桌面上照手机的大小跑，只用来调脚本。
 async 走查(b){
  if(!b.phone){await b.tab.send('Emulation.setDeviceMetricsOverride',{width:424,height:933,deviceScaleFactor:3,mobile:true});await b.tab.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5})}
  try{results.push({name:'走查',notes:await walk(b,{url:b.server.url,out:OUT,say})})}finally{if(!b.phone){await b.tab.send('Emulation.clearDeviceMetricsOverride');await b.tab.send('Emulation.setTouchEmulationEnabled',{enabled:false})}}
 },
 // 反复强杀整个浏览器：在建拆、保存、压实、回收的途中随机挑一刻，重开核对摘要是那个提交冻结时的样子，再接着玩一段。--times=次数
 async 强杀(b0){await b0.idle();const b=await (flags.desktop?shell():desk());try{await drill(b,+(flags.times??50))}finally{await b.close()}},
}
const DRILL={entities:3400,active:1}
async function drill(b,times){
 const made=await world(wasm,bytes,DRILL),marks=new Map(),where={},{id}=b.installed??await install(b,made)
 let saved=null,job=null,last=null,ahead=0,unknown=-1
 b.tell=text=>{
  const m=JSON.parse(text)
  if(m.digest){marks.set(m.seq,m.digest);last=m.seq}
  else if(m.job!==undefined)job=m.job
  else if(m.saved&&(saved===null||m.saved>saved))saved=m.saved
 }
 const check=async n=>{
  const acked=saved
  await b.tab.goto(b.server.url+BENCH)
  const r=await b.tab.evaluate(async({id,packs,slots})=>{
   globalThis.g=boot()
   const s=await g.call('open',{world:id,packs,scenario:'start',slots})
   if(!s.writing)throw Error('没有取得写权')
   return {seq:s.saved.seq,digest:await g.call('digest')}
  },{id,packs,slots:SCENE.slots})
  if(flags.debug)say(JSON.stringify([n,acked,r,marks.get(r.seq),last]))
  if(acked!==null&&r.seq<acked)throw Error(`确认到 ${acked}，重开只有 ${r.seq}`)
  if(acked!==null&&r.seq>acked)ahead++
  // 头一次是导入时的样子。之后的都该记着，没记着的那次什么也没验到。
  if(!marks.has(r.seq))unknown++
  else if(marks.get(r.seq)!==r.digest)throw Error('提交 '+r.seq+' 的摘要不是冻结时的样子')
  // 接着玩：走一段、建一样、存得上。
  await b.tab.evaluate(async()=>{
   await bench.set({marks:true});await g.call('step',{ticks:40})
   const at={x:500,y:500,z:30};await g.call('command',{op:'place',edits:[{at,id:'base:chest',rot:0}]});await g.call('command',{op:'place',edits:[{at,id:null}]})
   const s=await g.call('save');if(!s)throw Error('存不上');while(!bench.frozen.some(f=>f.seq===s.seq))await new Promise(go=>setTimeout(go,5));await g.call('close');g.stop()
  })
 }
 for(let n=0;;n++){
  await check(n)
  if(n===times)break
  job=null
  // 一半在正式的界面里，一半只开两个 Worker，后者开得快、命令更密。
  if(n%2){
   await b.tab.goto(b.server.url+'/?worlds='+id);await ready(b.tab)
   await b.tab.evaluate(()=>bench.set({marks:true,squeezing:true}))
   b.tab.evaluate(churn,60).catch(()=>{})
  }else{
   await b.tab.goto(b.server.url+BENCH)
   await b.tab.evaluate(async({id,packs,slots})=>{
    globalThis.g=boot();await g.call('open',{world:id,packs,scenario:'start',slots});await bench.set({marks:true,squeezing:true});await g.call('speed',{speed:8})
    globalThis.wild={remote:{call:(op,args)=>g.call(op,args)},view:{pose(){}},stream:{waiting:0,blocks:new Map()}}
   },{id,packs,slots:SCENE.slots})
   b.tab.evaluate(churn,60).catch(()=>{})
  }
  await sleep(150+Math.random()*2600)
  const state=job==='gc'?'回收':job?'压实':'';where[[last!==saved&&'保存',state].filter(Boolean).join('＋')||'建造']=(where[[last!==saved&&'保存',state].filter(Boolean).join('＋')||'建造']??0)+1
  await b.restart()
 }
 say(`\n■ 强杀 ${times} 次（${b.name}）：每次重开的摘要都等于那个提交冻结时的样子，确认过的全在，接着能玩；${ahead} 次多出已落盘但没来得及确认的提交，${unknown} 次的提交号没来得及记下摘要\n  杀的时刻：${Object.entries(where).map(([k,n])=>k+' '+n).join('，')}`)
 results.push({name:'强杀',times,ahead,unknown,where})
}

// ---- 入口 ----
async function main(){
 say(`机器 ${cpus()[0].model.trim()}，node ${process.version}，dist ${DIST}`)
 if(flags.bake){
  const {path}=await world(wasm,bytes,DRILL);shared.set('/world/'+path.split('/').at(-1),path)
  return bake(flags.bake)
 }
 if(flags.desktop)return items.强杀({idle(){}})
 const b=await open()
 try{
  say('浏览器 '+b.name+'，画图 '+await b.tab.evaluate(()=>{const g=document.createElement('canvas').getContext('webgl2'),e=g.getExtension('WEBGL_debug_renderer_info');return g.getParameter(e?e.UNMASKED_RENDERER_WEBGL:g.RENDERER)}))
  // 默认的一档，桌面约五分钟；手机的另外一档先走查一遍。写了项目就照各项自己的默认值。
  const tier=flags.phone?[['走查','负载','总线','平移','连续','启动','搬运'],{size:'1000,10000',active:'.1',mode:'日志,压实',seconds:15,runs:5,files:'10000'}]:[['负载','总线','平移','连续','启动','强杀'],{size:'10000',active:'.1',seconds:10,runs:5,times:10}]
  if(!picked.length)for(const [k,v] of Object.entries(tier[1]))flags[k]??=v
  for(const k of picked.length?picked:tier[0]){
   if(!Object.hasOwn(items,k))throw Error('没有这一项：'+k+'。有 '+Object.keys(items).join('、'))
   await items[k](b)
   if(b.tab?.errors.length)throw Error('页面报错：'+b.tab.errors.splice(0).join('\n'))
  }
 }catch(e){say('\n没做完：'+e.stack);process.exitCode=1}
 finally{
  await b.close().catch(()=>{})
  writeFileSync(OUT+'last.json',JSON.stringify(results))
 }
}
if(import.meta.url===pathToFileURL(resolve(START,process.argv[1])).href)await main()
