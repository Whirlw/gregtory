// IndexedDB 探针：在真实的浏览器里量提交耗时、看持久性模式和存储能力，再反复强杀进程、重开核对。
// node scripts/probe.js [chrome|desktop|phone] [--quick]，缺省 chrome。结果表记在 docs/operations/open-storage.md。
// chrome 和 desktop 用临时文件夹当用户目录，只杀自己起的进程，跑完删掉。desktop 要先有 release/Gregtory.exe 或 Gregtory-debug.exe。
// phone 只在自己开的 localhost 标签页里操作，不强杀手机上的浏览器。
import {spawn,execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {inject,serve} from './store-host.js'
const quick=process.argv.includes('--quick'),target=process.argv.slice(2).find(a=>!a.startsWith('--'))??'chrome'
const PORT=5197,sleep=ms=>new Promise(go=>setTimeout(go,ms))
const until=async(f,what,ms=30000)=>{
 for(const end=Date.now()+ms;;await sleep(50)){
  const v=await f()
  if(v)return v
  if(Date.now()>end)throw Error('等不到'+what)
 }
}
const freePort=()=>new Promise(go=>{const s=createServer().listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>go(port))})})
// 只连一个标签页的调试会话。手机上不能用 Playwright 的 connectOverCDP，它会接管全部标签页。
async function attach(port,match){
 const page=await until(async()=>(await fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json(),()=>[])).find(t=>t.type==='page'&&match(t.url)),'调试页面')
 const socket=new WebSocket(page.webSocketDebuggerUrl),waiting=new Map()
 let id=0,acked=()=>{}
 socket.onmessage=({data})=>{
  const m=JSON.parse(data)
  if(m.method==='Runtime.bindingCalled')return acked(+m.params.payload)
  const w=waiting.get(m.id)
  waiting.delete(m.id)
  m.error?w?.no(Error(m.error.message)):w?.ok(m.result)
 }
 // 进程被杀时连接断开，没回来的调用都算失败。
 socket.onclose=()=>{for(const w of waiting.values())w.no(Error('连接断开'))}
 await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=()=>no(Error('连不上调试端口'))})
 const send=(method,params={})=>new Promise((ok,no)=>{waiting.set(++id,{ok,no});socket.send(JSON.stringify({id,method,params}))})
 return {
  version:(await fetch(`http://127.0.0.1:${port}/json/version`).then(r=>r.json())).Browser,
  send,
  close:()=>socket.close(),
  onAck:f=>{acked=f},
  async evaluate(fn,arg){
   const expression=typeof fn==='function'?`(${fn})(${JSON.stringify(arg)??''})`:fn
   const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
   if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text)
   return r.result.value
  }
 }
}
async function ready(page){
 // 标签页的地址先变，文档后换，太早注入会进了初始的空白页。
 await until(()=>page.evaluate(()=>document.readyState==='complete'&&location.origin!=='null').catch(()=>false),'页面载入')
 await inject(page)
 await page.send('Runtime.enable')
 await page.send('Runtime.addBinding',{name:'ackedText'})
 await page.evaluate(()=>{globalThis.acked=n=>ackedText(String(n))})
 return page
}
// 连子进程一起强制结束，等它真的没了再返回。
async function killTree(child){
 const gone=child.exitCode!==null||new Promise(go=>child.once('exit',go))
 execFileSync('taskkill',['/PID',child.pid,'/T','/F'],{stdio:'ignore'})
 await gone
}
// 每个目标返回 open() → {page,kill}，重复打开时用同一个用户目录。
const targets={
 async chrome(dir){
  const exe=[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].map(d=>join(d??'','Google/Chrome/Application/chrome.exe')).find(existsSync)
  if(!exe)throw Error('没有找到 Chrome')
  const {url}=server
  return async()=>{
   const port=await freePort()
   const child=spawn(exe,['--headless=new','--user-data-dir='+dir,'--remote-debugging-port='+port,'--no-first-run','--no-default-browser-check',url],{stdio:'ignore'})
   return {page:await ready(await attach(port,u=>u.startsWith(url))),kill:()=>killTree(child)}
  }
 },
 async desktop(dir){
  const exe=['release/Gregtory.exe','release/Gregtory-debug.exe'].find(existsSync)
  if(!exe)throw Error('先跑 npm run desktop')
  console.log('程序 '+exe)
  return async()=>{
   const port=await freePort()
   // 外壳按 LOCALAPPDATA 找数据目录，改掉它就碰不到玩家的存档。
   const env={...process.env,LOCALAPPDATA:dir,WEBVIEW2_USER_DATA_FOLDER:join(dir,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}
   const child=spawn(exe,[],{stdio:'ignore',env})
   return {page:await ready(await attach(port,u=>u.includes('game'))),kill:()=>killTree(child)}
  }
 },
 async phone(){
  const bin=process.env.ADB||'adb'
  const run=(...a)=>{try{return execFileSync(bin,a,{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']}).trim()}catch{return ''}}
  const online=()=>run('devices').split('\n').slice(1).map(l=>l.trim().split(/\s+/)).filter(([,s])=>s==='device').map(([d])=>d)
  for(const a of (process.env.PHONE||'').split(/[\s,;]+/).filter(Boolean)){
   if(online().length)break
   run('connect',a)
  }
  const [device]=online()
  if(!device)throw Error('手机连不上，记为未测')
  const adb=(...a)=>run('-s',device,...a)
  adb('reverse','tcp:'+PORT,'tcp:'+PORT)
  const port=adb('forward','tcp:0','localabstract:chrome_devtools_remote')
  console.log(`设备 ${adb('shell','getprop','ro.product.model')}，Android ${adb('shell','getprop','ro.build.version.release')}`)
  cleanup.push(()=>{adb('forward','--remove','tcp:'+port);adb('reverse','--remove','tcp:'+PORT)})
  return async()=>{
   adb('shell','am','start','-a','android.intent.action.VIEW','-d',server.url)
   const page=await ready(await attach(port,u=>u.startsWith(server.url)))
   return {page,close:()=>page.send('Page.close')}
  }
 }
}
const at=(sorted,p)=>sorted[Math.min(sorted.length-1,Math.ceil(sorted.length*p)-1)]
const kb=n=>n>=1048576?n/1048576+' MB':n/1024+' KB'
async function timing(page){
 console.log('\n| 间隔 | 单批 | 页 | 提示 | 生效 | 次数 | p50 | p95 | p99 | 最长 |\n| ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |')
 const row=async(gap,total,size,durability,count)=>{
  if(quick)count=20
  const {mode,times}=await page.evaluate(o=>store.timing(o),{page:size,total,durability,count,gap})
  times.sort((a,b)=>a-b)
  console.log(`| ${gap||'无'} | ${kb(total)} | ${kb(size)} | ${durability} | ${mode} | ${count} | ${[at(times,.5),at(times,.95),at(times,.99),times.at(-1)].map(t=>t.toFixed(1)).join(' | ')} |`)
 }
 // 玩家操作合并窗口 250 毫秒时的节奏，再是不停地写，看后台整理跟不上时的长尾。
 for(const [total,size] of [[65536,4096],[262144,65536],[1048576,262144]])for(const d of ['strict','relaxed'])await row(250,total,size,d,200)
 for(const total of [65536,262144,1048576,4194304])for(const size of [4096,65536,262144])if(size<=total)for(const d of ['strict','relaxed'])await row(0,total,size,d,total>1048576?100:300)
 console.log('单位毫秒，从发起事务到 complete。')
}
// 写到一半杀进程，重开核对，接着写，再杀。杀的时刻随机，落在哪一步都有。
async function killing(open){
 const rounds=quick?3:10
 for(const durability of ['strict','relaxed']){
  const job={name:'store-kill-'+durability,page:65536,count:8,durability}
  let acked=0,ahead=0
  for(let i=0;;i++){
   const app=await open()
   try{
    const {seq,problems}=await app.page.evaluate(o=>store.audit(o),job)
    if(seq<acked)problems.push(`确认到 ${acked}，重开只有 ${seq}`)
    if(problems.length)throw Error(`强杀 ${durability} 第 ${i} 次之后：${problems.join('；')}`)
    if(seq>acked)ahead++
    acked=seq
    if(i===rounds)break
    app.page.onAck(n=>{acked=n})
    app.page.evaluate(o=>store.writer(o),job).catch(()=>{})
    await until(()=>acked>seq,'第一批确认')
    await sleep(Math.random()*600)
   }finally{await app.kill()}
  }
  console.log(`强杀 ${durability}：${rounds} 次，共 ${acked} 批（每批 8 页 × 64 KB），已确认的全在，没有半批；${ahead} 次多出已写入但没收到确认的批`)
 }
}
const cleanup=[],server=await serve(PORT),dir=mkdtempSync(join(tmpdir(),'gregtory-probe-'))
try{
 if(!targets[target])throw Error('目标是 chrome、desktop 或 phone')
 const open=await targets[target](dir),app=await open()
 try{
  console.log('浏览器 '+app.page.version)
  console.log('页面',await app.page.evaluate(()=>store.environment()))
  console.log('Worker',await app.page.evaluate(()=>store.inWorker('environment')))
  console.log('Worker 一致性测试',await app.page.evaluate(()=>store.inWorker('suite')),'条')
  await timing(app.page)
 }finally{await (app.kill??app.close)()}
 if(app.kill){
  const files=readdirSync(dir,{recursive:true}).filter(f=>/IndexedDB.[^\\/]+$/.test(f))
  console.log('\n落盘：'+files.map(f=>f.split(/[\\/]/).at(-1)).join('、'))
  await killing(open)
 }else console.log('强杀：未测')
}catch(e){
 console.error('探针失败：'+e.message)
 process.exitCode=1
}finally{
 for(const f of cleanup)f()
 server.close()
 // 刚被杀的进程可能还占着文件。
 rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:200})
}
