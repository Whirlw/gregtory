// 开放世界的性能测量：真实 Chrome 里完整的界面、模拟 Worker、存储 Worker 和画面，读现有的 dist/，端口随机，用户目录是临时的。
// node scripts/open-bench.js [项目…] [--名字=值…]：不写项目就跑默认的一档。项目、参数和各档数字见 docs/operations/open-bench.md。
// 结果打在屏幕上，原始数字放在 target/open-bench/。只报数，不断言快慢。
import {createServer} from 'node:http'
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {dirname,extname,join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {cpus} from 'node:os'
import {spawn} from 'node:child_process'
import * as probe from './open-bench-probe.js'
import {phone} from './open-bench-phone.js'
import {cases,checkCommit,damage,ledger,readLedger,retryRotation,snapshot} from './open-bench-power.js'
import {attach,chrome,integrated,renderer,sleep,webview} from './open-bench-tab.js'
import {SCENE} from '../src/open/scene.js'
import {walk} from './open-bench-walk.js'
import {BUS,WELL,packs,wells,world} from './open-bench-world.js'
const START=process.cwd()
process.chdir(fileURLToPath(new URL('..',import.meta.url)))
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
 if(path==='/index.html')return data.toString().replace('<meta',`<script>${flags.gpu?'('+probe.low+')();':''}(${probe.page})()</script>\n<meta`)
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
 const hook={}
 const server=createServer((req,res)=>{
  const sealed=hook.sealed&&/^\/sealed\/([a-f0-9]{16})$/.exec(req.url)
  if(sealed&&req.method==='POST'&&req.headers.origin==='http://localhost:'+server.address().port){
   try{hook.sealed(sealed[1]);return res.writeHead(204).end()}
   catch(e){hook.error=e;return res.writeHead(500).end()}
  }
  const mark=/^\/frozen\/([a-f0-9]{16})\/([a-f0-9]{32})$/.exec(req.url)
  if(mark&&req.method==='POST'&&hook.record&&req.headers.origin==='http://localhost:'+server.address().port){
   try{hook.record({seq:mark[1],digest:mark[2]});return res.writeHead(204).end()}
   catch(e){hook.error=e;return res.writeHead(500).end()}
  }
  const path=decodeURIComponent(new URL(req.url,'http://x').pathname).replace(/^\/$/,'/index.html'),data=body(path)
  if(data===null)return res.writeHead(404).end()
  // 跨源隔离的页面才有微秒级的钟，也才量得到 Worker 的内存。
  res.writeHead(200,{'Content-Type':types[extname(path)]??'application/octet-stream','Cache-Control':'no-store',...isolate&&{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}}).end(data)
 })
 return new Promise((ok,no)=>server.once('error',no).listen(port,'127.0.0.1',()=>ok({hook,url:'http://localhost:'+server.address().port,port:server.address().port,close:()=>{server.closeAllConnections();server.close()}})))
}

// ---- 数字 ----
export const at=(list,q)=>{if(!list.length)return NaN;const l=[...list].sort((a,b)=>a-b);return l[Math.min(l.length-1,Math.ceil(l.length*q)-1)]}
const sum=l=>l.reduce((a,b)=>a+b,0),mean=l=>sum(l)/l.length,most=l=>l.reduce((a,b)=>Math.max(a,b),0)
const f=(n,d=1)=>n===null||n===undefined||Number.isNaN(n)?'—':n.toFixed(d),mb=(n,d=1)=>n?f(n/1048576,d)+' MB':'—'
const spread=(l,d=1)=>l?.length?[.5,.95,.99,1].map(q=>f(at(l,q),d)).join(' / '):'—'
const results=[],report=()=>writeFileSync(OUT+'last.json',JSON.stringify(results))
async function gpu(tab,name,game=false){
 const card=await tab.evaluate(renderer,{game,low:!!flags.gpu})
 if(!game||flags.gpu){
  if(!results.some(r=>r.browser===name&&r.renderer===card)){
   const mode=flags.phone?'手机':flags.window?'窗口':'无头'
   say('浏览器 '+name+'，'+mode+'，画图 '+(card??'问不到'))
   results.push({name:'环境',browser:name,mode,renderer:card})
   report()
  }
  if(flags.gpu&&!integrated(card))throw Error('没有确认用上集成显卡，实际为 '+(card??'未知')+'，可换窗口或无头模式重试')
 }
}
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
 const dir=options.dir??mkdtempSync(OUT+'tmp/p-'),server=await serve(options.port,options),b={server,dir}
 // 浏览器的全部进程一共占多少内存：私有的工作集。另起一个 PowerShell 每半秒量一次，量得慢，峰值可能偏低。
 let meter,now=0,top=0
 const start=async()=>{
  const app=b.app=await chrome(dir,{low:!!flags.gpu,window:flags.window,args:options.args}),tab=b.tab=await attach(app.url,t=>b.tell?.(t))
  await gpu(tab,app.name)
  await tab.send('Emulation.setDeviceMetricsOverride',{width:1280,height:720,deviceScaleFactor:1,mobile:false})
  Object.assign(b,{tab,app,name:app.name})
  meter=spawn('pwsh',['-NoProfile','-Command',`$root=${app.child.pid};while($true){$all=Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -Property ProcessId,ParentProcessId;$ids=@($root);do{$n=$ids.Count;$ids+=@($all|?{$ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId}|%{$_.ProcessId})}while($ids.Count -gt $n);(Get-Process -Id $ids -ErrorAction SilentlyContinue|Measure-Object PrivateMemorySize64 -Sum).Sum;Start-Sleep -Milliseconds 300}`],{stdio:['ignore','pipe','ignore']})
  meter.stdout.on('data',d=>{const n=+String(d).trim().split(/\s+/).at(-1);if(n){now=n;top=Math.max(top,n)}})
 }
 // 先杀再断开：杀的途中浏览器还在跑，它说的话要听到最后一句。
 const stop=async()=>{meter?.kill();await b.app?.kill();b.tab?.close();b.tab=b.app=null}
 const close=async()=>{await stop();server.close();if(!options.dir)rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:200})}
 try{await start()}catch(e){await close();throw e}
 return Object.assign(b,{memory:()=>now,peak(){const n=top;top=now;return n},async restart(){await stop();await start()},idle:stop,start,close})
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
// 手机只用本次服务的来源。重连后取页面里同一条命令的结果，不能把建拆再发一遍。
async function pocket(){
 const server=await serve(),b={server,phone:true},tab={}
 let app,cdp,closing,serial=0
 const join=async url=>{
  cdp?.close()
  const tell=t=>t==='stop'?away('有人操作页面或页面已隐藏'):b.tell?.(t)
  try{cdp=await attach(url,tell)}
  catch{cdp=await attach(await app.reconnect(!!closing),tell)}
  Object.assign(tab,cdp,{runOnce:cdp.evaluate})
  tab.evaluate=async(fn,arg)=>{
   const key=++serial
   const call=()=>cdp.evaluate(`([key,arg])=>{
    if(globalThis.benchCall?.key!==key)globalThis.benchCall={key,value:Promise.resolve().then(()=>(${fn})(arg))}
    return globalThis.benchCall.value
   }`,[key,arg])
   try{return await call()}catch(e){
    if(e.message!=='连接断开'||closing)throw e
    await join(await app.reconnect())
    return call()
   }
  }
  tab.goto=async url=>{
   try{await cdp.goto(url)}catch(e){
    if(e.message!=='连接断开'||closing)throw e
    await join(await app.reconnect())
    await cdp.goto(url)
   }
   const awake=await tab.evaluate(async()=>{
    try{globalThis.benchLock=await navigator.wakeLock.request('screen');return !benchLock.released}catch{return false}
   })
   if(b.long&&!awake)throw Error('页面没有取得屏幕常亮权限')
  }
 }
 const close=()=>closing??=(async()=>{
  try{
   if(app&&await app.own()){
    if(!cdp||cdp.closed)await join(await app.reconnect(true))
    await cdp.goto('about:blank')
    await cdp.send('Storage.clearDataForOrigin',{origin:server.url,storageTypes:'all'})
    await cdp.send('Page.close').catch(()=>{})
   }
  }catch(e){say('手机清理未完成，来源 '+server.url+'，'+e.message);process.exitCode=1}
  finally{process.off('SIGINT',interrupt);cdp?.close();app?.done();server.close()}
 })()
 const away=why=>{
  if(closing)return
  say('停手：'+why)
  results.push({name:'中止',why});report()
  close().finally(()=>process.exit(3))
 }
 const interrupt=()=>away('手动中止')
 try{
  app=await phone(server.url+BENCH,server.port,away,flags,()=>cdp?.close())
  process.once('SIGINT',interrupt)
  await join(app.url)
  const kill=app.kill
  app.kill=async(url,check)=>join(await kill(url,check))
  return Object.assign(b,{tab,app,name:app.name,memory:()=>null,peak:()=>null,idle(){},
   restart:()=>tab.goto(server.url+BENCH),close})
 }catch(e){await close();throw e}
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
 if(flags.gpu)await gpu(tab,'游戏画布',true)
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
  if(globalThis.benchStop)throw Error('手机有人在用')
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
     if(flags.gpu)await gpu(b.tab,'游戏画布',true)
     if(flags.profile)writeFileSync(OUT+`start-${name}-${n}.cpuprofile`,JSON.stringify((await b.tab.send('Profiler.stop')).profile))
     list.push(await b.tab.evaluate(async()=>{const r=await bench.take(),m=r.page.marks,z=performance.timeOrigin;return {script:r.store.first-z,read:r.sim.fed.at(-1)[1]-r.store.first,wait:r.sim.load[0]-r.sim.fed.at(-1)[1],load:r.sim.load[1]-r.sim.load[0],enter:m.entered-r.store.first,first:m.painted-r.sim.load[1],all:m.painted-z,open:m.painted-r.store.first}}))
     // 图标在能操作之后才补。等它补完，记下用时和这段时间里的长任务。
     Object.assign(list.at(-1),await b.tab.evaluate(async()=>{const root=document.documentElement;while(root.dataset.icons==='pending'&&performance.now()<120000)await new Promise(go=>setTimeout(go,50));const r=await bench.take();const entered=r.page.marks.entered-performance.timeOrigin;return {icons:performance.now()-entered,jank:Math.max(0,...r.page.tasks.filter(([t])=>t>entered).map(([,d])=>d)),tasks:r.page.tasks.map(([t,d])=>[Math.round(t-entered),d])}}))
     await leave(b)
    }
    const c=k=>`${f(at(list.map(l=>l[k]),.5),0)}/${f(at(list.map(l=>l[k]),.95),0)}`
    say(`  ${name}：脚本到开库 ${c('script')}，读取 ${c('read')}，载入 ${c('load')}，到画面补齐 ${c('first')}；从开库算，进到世界 ${c('enter')}，画面补齐 ${c('open')}，从打开网页算 ${c('all')}；图标补完 ${c('icons')}，其间最长的任务 ${c('jank')}（p50/p95，${list.length} 次）`)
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
  const minutes=+(flags.minutes??(b.phone?30:3))
  if(!Number.isSafeInteger(minutes)||minutes<1)throw Error('分钟数要填正整数')
  b.long=true
  const homes=[[0,0],[100000,100000]],made=await world(wasm,bytes,plan(+(flags.size??10000),+(flags.active??.1),{homes})),{id}=await install(b,made)
  await enter(b,id)
  if(b.phone)await b.tab.evaluate(()=>{
   const stop=()=>{if(globalThis.benchFinished)return;globalThis.benchStop=true;benchLock.release();globalThis.benchTell?.('stop')}
   for(const k of ['pointerdown','keydown','touchstart'])addEventListener(k,stop,{once:true,capture:true})
   document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()})
  })
  say(`\n■ 长跑 ${minutes} 分钟，时间用毫秒，内存用 MB`)
  const rows=[],pumps=wells(made.note),start=Date.now(),sample=()=>b.phone?b.app.sensors():null
  results.push({name:'长跑',minutes,plan:made.note.plan,initial:await sample(),rows})
  report()
  for(let m=1;m<=minutes;m++){
   if(m>1&&WELL(m-1)!==WELL(m-2))await b.tab.evaluate(async({pumps,stopped})=>{for(const at of pumps)await wild.remote.call('command',{op:'stop',at,stopped})},{pumps,stopped:!WELL(m-1)})
   const r=await measure(b,Math.max(1,Math.min(60,(start+m*60000-Date.now())/1000)),{warm:0,during:churn})
   const elapsed=(Date.now()-start)/1000
   const row={minute:m,elapsed,secs:r.secs,tps:r.tps,tick:r.tick[3],age:at(r.ages,.99),frame:[.5,.95,.99,1].map(q=>at(r.frames,q)),slice99:at(r.slices,.99),sliceMax:most(r.slices),
    wasm:r.wasm,process:b.memory(),commit:r.writes.commit,keep:r.writes.keep,long:r.long.length,longMs:r.long,levels:r.levels,blocks:r.extra.blocks}
   rows.push(row);report()
   row.thermal=await sample()
   row.heap=b.phone?await b.tab.evaluate(()=>performance.memory?.usedJSHeapSize??null):await heap(b)
   if(b.phone&&!row.heap)row.heap=await b.tab.send('Runtime.getHeapUsage').then(r=>r.usedSize,()=>null)
   row.disk=await disk(b,id)
   report()
   say(`  第 ${m} 分，${f(row.tps)} TPS，p99：Tick ${f(row.tick,2)}，帧 ${f(row.frame[2])}，年龄 ${f(row.age,0)}，编码 ${f(row.slice99,2)}；长任务 ${row.long}；WASM ${mb(row.wasm)}，页面 ${mb(row.heap)}，进程 ${mb(row.process)}，库 ${mb(row.disk)}；日志 ${mb(row.commit)}，维护 ${mb(row.keep)}`)
   if(b.phone){
    say('    '+JSON.stringify(row.thermal))
    if(!await b.tab.evaluate(()=>globalThis.benchLock?.released===false&&!document.hidden))throw Error('常亮已失效或页面切到了后台')
   }
  }
  if(b.phone)await b.tab.evaluate(()=>{globalThis.benchFinished=true})
  b.long=false
  await leave(b)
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
 async 强杀(b0){
  if(b0.phone){
   await b0.app.check()
   return drill(b0,+(flags.times??25))
  }
  await b0.idle()
  const b=await (flags.desktop?shell():desk())
  try{await drill(b,+(flags.times??50))}finally{await b.close()}
 },
}
const DRILL={entities:3400,active:1}
async function readBack(b,id){
 await b.tab.goto(b.server.url+BENCH)
 return b.tab.evaluate(async({id,packs,slots})=>{
  globalThis.g=boot()
  const s=await g.call('open',{world:id,packs,scenario:'start',slots})
  if(!s.writing)throw Error('没有取得写权')
  return {seq:s.saved.seq,tick:s.saved.tick,digest:await g.call('digest')}
 },{id,packs,slots:SCENE.slots})
}
// 实际做一次修改，不能只看 save 有没有返回值，提交号必须前进。
async function advance(b,prev,mode){
 const saved=await b.tab.evaluate(async mode=>{
  await g.call('step',{ticks:40})
  const at={x:500,y:500,z:30}
  await g.call('command',{op:'place',edits:[{at,id:'base:chest',rot:0}]})
  await g.call('command',{op:'place',edits:[{at,id:null}]})
  const s=await g.call('save')
  for(let n=0;!bench.frozen.some(f=>f.seq===s.seq);n++){
   if(n>1000)throw Error('没有收到冻结时的摘要')
   await new Promise(go=>setTimeout(go,5))
  }
  if(mode){
   const {store}=await bench.take()
   if(!store.journal.some(j=>j.seq===s.seq&&j.durability===mode))throw Error('发布事务没有报告 '+mode)
   bench.reset()
  }
  return {...s,digest:bench.frozen.find(f=>f.seq===s.seq).digest}
 },mode)
 if(!saved.seq||saved.seq<=prev)throw Error('接着玩以后没有新的提交')
 return saved
}
async function resume(b,prev){
 await b.tab.evaluate(()=>bench.set({marks:true}))
 const saved=await advance(b,prev.seq)
 if(BigInt(saved.tick)<=BigInt(prev.tick))throw Error('恢复后 Tick 没有前进')
 await b.tab.evaluate(async()=>{await g.call('close');g.stop()})
 return saved
}
function witness(b,marks,add=()=>{}){
 b.server.hook.record=m=>{
  if(marks.has(m.seq)){
   if(marks.get(m.seq)!==m.digest)throw Error('同一提交号收到两份不同的摘要')
   return
  }
  add(m);marks.set(m.seq,m.digest)
 }
 return b.tab.evaluate(()=>bench.set({marks:true,witness:true}))
}
async function drill(b,times){
 if(!Number.isSafeInteger(times)||times<1)throw Error('强杀次数要填正整数')
 const made=await world(wasm,bytes,DRILL),marks=new Map(),where={},rows=[],{id}=await install(b,made)
 let saved=null,job=null,last=null
 const result={name:'强杀',times,ahead:0,where,rows}
 results.push(result)
 b.tell=text=>{
  const m=JSON.parse(text)
  if(m.digest){marks.set(m.seq,m.digest);last=m.seq}
  else if(m.job!==undefined)job=m.job
  else if(m.saved&&(!saved||m.saved>saved))saved=m.saved
 }
 for(let n=0;;n++){
  const acked=saved,r=await readBack(b,id)
  if(flags.debug)say(JSON.stringify([n,acked,r,marks.get(r.seq),last]))
  if(n){
   checkCommit(acked,marks,r)
   if(r.seq>acked)result.ahead++
  }
  const next=await resume(b,r)
  marks.set(next.seq,next.digest)
  saved=last=next.seq
  if(n){
   rows.push({acked,...r,next:next.seq})
   report()
   say('  第 '+n+' 次，确认到 '+acked+'，重开 '+r.seq+'，摘要相同，再存到 '+next.seq)
  }
  if(n===times)break
  job=null
  // 手机上让恢复出来的旧标签页停在空的探子页，不能让它抢先打开世界。
  if(!b.phone&&n%2){
   await b.tab.goto(b.server.url+'/?worlds='+id);await ready(b.tab)
   if(flags.gpu)await gpu(b.tab,'游戏画布',true)
  }else{
   await readBack(b,id)
   await b.tab.evaluate(()=>{globalThis.wild={remote:{call:(op,args)=>g.call(op,args)},view:{pose(){}},stream:{waiting:0,blocks:new Map()}}})
  }
  // 上一轮没发布的序号可以复用。旧摘要不能拿来核对下一轮。
  marks.clear();marks.set(next.seq,next.digest)
  if(b.server.hook)await witness(b,marks)
  await b.tab.evaluate(async()=>{await bench.set({marks:true,squeezing:true});await wild.remote.call('speed',{speed:8})})
  // 留着页面自行建拆，强杀时不要重发这条命令。
  ;(b.tab.runOnce??b.tab.evaluate)(churn,60).catch(()=>{})
  await sleep(150+Math.random()*2600)
  const state=job==='gc'?'回收':job?'压实':'',phase=[last!==saved&&'保存',state].filter(Boolean).join('＋')||'建造'
  where[phase]=(where[phase]??0)+1
  if(b.phone){
   await b.app.kill(b.server.url+BENCH,async()=>{
    const seq=await b.tab.evaluate(()=>bench.saved)
    if(seq>saved)saved=seq
   })
  }else await b.restart()
 }
 b.tell=null
 if(b.server.hook)b.server.hook.record=null
 say(`\n■ 强杀 ${times} 次（${b.name}），每次重开都核对了提交号、摘要和继续保存，${result.ahead} 次多出未收到确认的提交。杀的时刻：${JSON.stringify(where)}`)
}

// 已经在根上时 compact 也会成功。预热可以算自动换过的根，截断那次必须真的换根。
async function compact(tab,seq,warm=false){
 return tab.evaluate(async({seq,warm})=>{
  const before=await bench.keep('idle'),result=await bench.keep('compact'),after=await bench.keep('idle')
  if(result.seq!==seq||!Number.isInteger(before.compacts)||!after.compacts||!warm&&after.compacts!==before.compacts+1)throw Error('没有在提交 '+seq+' 换根')
  return after.compacts
 },{seq,warm})
}
// 每次独立造库。预热时一直在产，每批建拆，换过一次根后再积一段日志。
async function trial(made,row,attempt){
 const b=await desk({args:['--disable-features=IdbSqliteOnDiskRollout']})
 try{
  const {id}=await install(b,made),base=await readBack(b,id),marks=new Map()
  const {tab,server:{hook,port}}=b
  await witness(b,marks)
  row.attempt=attempt
  const batches=32+(row.round-1)%8+5*(attempt-1)
  let strict=base,before
  for(let i=1;i<batches;i++){
   strict=await advance(b,strict.seq,'strict')
   if(i===16){
    await compact(tab,strict.seq,true)
    row.warmRoot=strict.seq
   }
  }
  // 恰好触发自动压实时，再积一批日志，否则下一次压实不会写库。
  const idle=()=>tab.evaluate(()=>bench.keep('idle'))
  let stats=await idle()
  for(let i=batches;;i++){
   const prior=stats.compacts
   strict=await advance(b,strict.seq,'strict')
   stats=await idle()
   if(!stats.compacts)throw Error('预热期间没有完成压实')
   if(stats.compacts===prior){row.batches=i;break}
   if(i>=batches+2)throw Error('连续自动压实，无法留下待压实的日志')
  }
  if(BigInt(strict.tick)<=BigInt(base.tick))throw Error('预热时 Tick 没有前进')
  row.acked=strict.seq
  row.compacts=stats.compacts
  if(row.phase==='日志批'){
   await tab.evaluate(()=>bench.set({keeping:false}))
   before=snapshot(b.dir,port)
   await tab.evaluate(()=>bench.relax())
   row.relaxed=(await advance(b,strict.seq,'relaxed')).seq
  }else{
   // 新根页和封口仍是严格写。截断只覆盖后面的换根事务，提交号不变。
   hook.sealed=seq=>{
    if(seq!==strict.seq||before)throw Error('压实封口的提交号或次数不符')
    before=snapshot(b.dir,port)
   }
   await tab.evaluate(()=>bench.relax('swap'))
   row.compacts=await compact(tab,strict.seq)
   if(hook.error)throw hook.error
   row.swap=await tab.evaluate(async()=>(await bench.take()).store.swap)
   if(!before||row.swap?.durability!=='relaxed')throw Error('没有确认严格封口和宽松换根')
  }
  await b.idle()
  Object.assign(row,damage(b.dir,port,before,row.mode))
  await b.start()
  const r=row.recovered=await readBack(b,id)
  checkCommit(strict.seq,marks,r)
  row.next=(await resume(b,r)).seq
 }finally{await b.close()}
}
// 断电 --times=N，每轮两个位置各做三种截断。轮换重试不计入轮数。
async function simulate(){
 let made
 for(const spec of cases(flags.times===true?NaN:+(flags.times??1))){
  made??=await world(wasm,bytes,DRILL)
  const row={name:'断电模拟',...spec,retries:[]},label='第 '+spec.round+' 轮，'+spec.phase+'，'+spec.mode
  results.push(row)
  let sample
  try{
   await retryRotation(attempt=>{
    sample={...spec}
    return trial(made,sample,attempt)
   },(attempt,why)=>{
    row.retries.push({attempt,why})
    say(label+'，'+why+'，换新库重试')
   })
   say(label+'，严格确认到 '+sample.acked+'，重开 '+sample.recovered.seq+'，摘要相同，再存到 '+sample.next)
  }catch(e){row.error=e.message;say(label+' 失败，'+e.message);process.exitCode=1}
  finally{Object.assign(row,sample);report()}
 }
}
// 真断电只由人操作。核对在副本里做，原始目录留作复查。
async function power(prepare){
 const run=flags.run??'trial'
 if(!/^[a-zA-Z0-9_-]{1,40}$/.test(run))throw Error('--run 用字母、数字、下划线或短横线')
 const root=resolve(OUT,'power',run),dir=join(root,'profile'),file=join(root,'witness.jsonl')
 if(!prepare){
  const {meta,acked,marks,partial}=readLedger(file)
  if(partial)say('对照记录末行不完整，只核对最后一个完整确认')
  const tmp=mkdtempSync(join(root,'check-'))
  let b
  try{
   cpSync(dir,tmp,{recursive:true})
   b=await desk({dir:tmp,port:meta.port})
   const r=await readBack(b,meta.id)
   checkCommit(acked,marks,r)
   const next=(await resume(b,r)).seq
   results.push({name:'断电核对',acked,...r,next,partial})
   say('严格确认到 '+acked+'，重开 '+r.seq+'，摘要相同，再存到 '+next)
  }finally{report();await b?.close();rmSync(tmp,{recursive:true,force:true,maxRetries:20,retryDelay:200})}
  return
 }
 if(existsSync(root))throw Error('这次演练的目录已经存在，换一个 --run')
 mkdirSync(root,{recursive:true})
 const b=await desk({dir}),marks=new Map()
 let book
 try{
  const {id}=await install(b,await world(wasm,bytes,DRILL))
  let {seq}=await readBack(b,id)
  book=ledger(file,{port:b.server.port,id})
  await witness(b,marks,book.add)
  let recorded=seq
  const confirm=saved=>{
   if(!saved||saved<=recorded)return
   const digest=marks.get(saved)
   if(!digest)throw Error('没有收到已确认批次的冻结摘要')
   book.add({seq:saved,digest,ack:true})
   recorded=saved
  }
  let failure
  b.tell=t=>{try{confirm(JSON.parse(t).saved)}catch(e){failure=e}}
  for(;;){
   const saved=await advance(b,seq,'strict')
   if(failure)throw failure
   checkCommit(seq,marks,saved)
   seq=saved.seq
   confirm(seq)
   say('严格确认和摘要已记到 '+seq+'，可在接下来的写入中断电')
   await sleep(250)
  }
 }finally{b.tell=null;await b.close();book?.close()}
}

// ---- 入口 ----
async function main(){
 say(`机器 ${cpus()[0].model.trim()}，node ${process.version}，dist ${DIST}`)
 if(flags.browser!==undefined&&!flags.phone)throw Error('--browser 只用于手机')
 if(flags.gpu!==undefined&&(flags.gpu!=='low'||flags.phone||flags.desktop||flags.bake))throw Error('--gpu=low 只用于桌面 Chrome')
 if(flags.phone&&(flags.desktop||flags.port||flags.bake))throw Error('手机用独立的随机端口，不能指定桌面版或端口')
 if(picked.some(k=>['断电','断电准备','断电核对'].includes(k))){
  if(picked.length!==1||flags.phone||flags.desktop||flags.bake)throw Error('断电演练单独用桌面 Chrome 跑')
  return picked[0]==='断电'?simulate():power(picked[0]==='断电准备')
 }
 if(flags.bake){
  const {path}=await world(wasm,bytes,DRILL);shared.set('/world/'+path.split('/').at(-1),path)
  return bake(flags.bake)
 }
 if(flags.desktop)return items.强杀({idle(){}})
 const b=await open()
 try{
  if(b.phone)await gpu(b.tab,b.name)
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
  report()
  await b.close()
 }
}
if(import.meta.url===pathToFileURL(resolve(START,process.argv[1])).href)await main()
