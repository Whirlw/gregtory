// 性能测量和强杀演练用的浏览器：只连自己开的一个标签页，桌面、桌面版和手机走同一套调试协议。
// 手机上不能用 Playwright 的 connectOverCDP，它会接管全部标签页。
import {spawn,execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {createServer} from 'node:net'
import {join,resolve} from 'node:path'
export const sleep=ms=>new Promise(go=>setTimeout(go,ms))
export async function until(f,what,ms=30000){
 for(const end=Date.now()+ms;;await sleep(50)){
  const v=await f()
  if(v)return v
  if(Date.now()>end)throw Error('等不到'+what)
 }
}
export const freePort=()=>new Promise(go=>{const s=createServer().listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>go(port))})})
// 接上一个标签页。tell(文本) 收页面里 benchTell 报来的话。
export async function attach(url,tell=()=>{}){
 const socket=new WebSocket(url),waiting=new Map(),errors=[],on=new Map()
 let id=0,closed=false
 socket.onmessage=({data})=>{
  const m=JSON.parse(data)
  if(m.method==='Runtime.bindingCalled')return tell(m.params.payload)
  if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text)
  if(m.method)return on.get(m.method)?.(m.params)
  const w=waiting.get(m.id)
  waiting.delete(m.id)
  m.error?w?.no(Error(m.error.message)):w?.ok(m.result)
 }
 socket.onclose=()=>{closed=true;for(const w of waiting.values())w.no(Error('连接断开'))}
 await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=()=>no(Error('连不上调试端口'))})
 const send=(method,params={})=>new Promise((ok,no)=>{if(closed)return no(Error('连接断开'));waiting.set(++id,{ok,no});socket.send(JSON.stringify({id,method,params}))})
 // 没存上就离开会问一句，测量里一律离开。
 on.set('Page.javascriptDialogOpening',()=>send('Page.handleJavaScriptDialog',{accept:true}))
 await send('Page.enable');await send('Runtime.enable');await send('Runtime.addBinding',{name:'benchTell'})
 return {
  send,errors,on,close:()=>socket.close(),
  async evaluate(fn,arg){
   const r=await send('Runtime.evaluate',{expression:`(${fn})(${JSON.stringify(arg)??''})`,awaitPromise:true,returnByValue:true,userGesture:true})
   if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text)
   return r.result.value
  },
  async goto(url){
   const loaded=new Promise(go=>on.set('Page.loadEventFired',go)),r=await send('Page.navigate',{url})
   if(r.errorText)throw Error(url+'：'+r.errorText)
   await loaded
  },
  async shot(){return Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64')},
 }
}
// 连子进程一起强制结束，等它真的没了再返回。
export async function killTree(child){
 const gone=child.exitCode!==null||new Promise(go=>child.once('exit',go))
 try{execFileSync('taskkill',['/PID',child.pid,'/T','/F'],{stdio:'ignore'})}catch{}
 await gone
}
// 本机 Chrome，dir 是临时的用户目录。无头的默认用软件画图，指明用显卡。
export async function chrome(dir,{args=[]}={}){
 const exe=[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].map(d=>join(d??'','Google/Chrome/Application/chrome.exe')).find(existsSync)
 if(!exe)throw Error('没有找到 Chrome')
 const port=await freePort()
 const child=spawn(exe,['--headless=new','--user-data-dir='+resolve(dir),'--remote-debugging-port='+port,'--no-first-run','--no-default-browser-check','--window-size=1280,720','--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist','--enable-blink-features=ForceEagerMeasureMemory',...args,'about:blank'],{stdio:'ignore'})
 const list=()=>fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json(),()=>[])
 const tab=await until(async()=>(await list()).find(t=>t.type==='page'),'调试页面')
 const {Browser}=await fetch(`http://127.0.0.1:${port}/json/version`).then(r=>r.json())
 return {name:Browser,child,url:tab.webSocketDebuggerUrl,kill:()=>killTree(child)}
}
// 桌面版的 exe。外壳按 LOCALAPPDATA 找数据目录，改掉它就碰不到玩家的存档。
export async function webview(dir,exe){
 const port=await freePort(),home=resolve(dir)
 const child=spawn(resolve(exe),[],{stdio:'ignore',env:{...process.env,LOCALAPPDATA:home,WEBVIEW2_USER_DATA_FOLDER:join(home,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}})
 const root=`http://127.0.0.1:${port}/json/`,tab=await until(async()=>(await fetch(root+'list').then(r=>r.json(),()=>[])).find(t=>t.type==='page'&&t.url.includes('game')),'桌面版的页面')
 const {Browser}=await fetch(root+'version').then(r=>r.json())
 return {name:'桌面版（WebView2 '+Browser.replace(/^.*\//,'')+'）',child,url:tab.webSocketDebuggerUrl,kill:()=>killTree(child)}
}
// 用户手机上的浏览器，只开自己的一个标签页。地址取环境变量 PHONE，取法同 scripts/phone.js，不往外打印。port 是本机服务的端口，转发到手机上同一个端口。
// 手机锁着、黑着、在放媒体或者两分钟内有人碰过就不开始。测的时候一直看着：有人碰了、切走了、锁了，就叫 away(原因)。只看不改系统设置。
const APP='com.microsoft.emmx'
export async function phone(page,port,away=()=>{}){
 const bin=process.env.ADB||'adb',run=(...a)=>{try{return execFileSync(bin,a,{encoding:'utf8',timeout:15000,stdio:['ignore','pipe','ignore']}).trim()}catch{return ''}}
 const online=()=>run('devices').split('\n').slice(1).map(l=>l.trim().split(/\s+/)).filter(([,s])=>s==='device').map(([d])=>d)
 for(const a of (process.env.PHONE||'').split(/[\s,;]+/).filter(Boolean)){if(online().length)break;run('connect',a)}
 const [device]=online()
 if(!device)throw Error('手机连不上')
 const adb=(...a)=>run('-s',device,...a)
 // 最近一次有人碰是什么时候，按手机开机以来的毫秒。
 const look=()=>{
  const all=adb('shell','dumpsys power | grep -E "mWakefulness=|lastUserActivityTime="; dumpsys window | grep -m1 -E "isKeyguardShowing="; dumpsys media_session | grep -c "state=PLAYING"; dumpsys activity activities | grep -m1 topResumedActivity'),[,touched,ago]=/lastUserActivityTime=(\d+) \((\d+) ms/.exec(all)??[]
  return {awake:/mWakefulness=Awake/.test(all),open:/isKeyguardShowing=false/.test(all),playing:!/^0\r?$/m.test(all),front:all.includes(APP+'/'),touched:+touched,ago:+ago}
 }
 const now=look()
 if(!now.awake||!now.open)throw Error('手机锁着或者黑着屏')
 if(now.playing)throw Error('手机在放东西，有人在用')
 if(!(now.ago>120000))throw Error('手机两分钟内有人碰过')
 adb('reverse','tcp:'+port,'tcp:'+port)
 const local=adb('forward','tcp:0','localabstract:chrome_devtools_remote'),root=`http://127.0.0.1:${local}/json/`,mine=t=>t.type==='page'&&t.url.startsWith(`http://localhost:${port}/`)
 const pages=async()=>(await fetch(root+'list').then(r=>r.json(),()=>[])).filter(t=>t.type==='page')
 let watch,mark,fresh=true
 // 浏览器重开时可能把上次的标签页也恢复出来：自己的只留一个，别的不动。
 const start=async url=>{adb('shell','am','start','-a','android.intent.action.VIEW','-p',APP,'-d',`'${url}'`);await until(async()=>(await pages()).find(mine),'手机上的标签页',30000);await sleep(2000);const [tab,...rest]=(await pages()).filter(mine);for(const t of rest)await fetch(root+'close/'+t.id).catch(()=>{});fresh=true;return tab.webSocketDebuggerUrl}
 const undo=()=>{clearInterval(watch);adb('forward','--remove','tcp:'+local);adb('reverse','--remove','tcp:'+port)}
 try{
  const url=await start(page),{Browser}=await fetch(root+'version').then(r=>r.json())
  // 自己按过主屏键、开过浏览器之后，重新记一次。
  watch=setInterval(()=>{
   if(fresh===null)return
   const s=look()
   if(fresh){fresh=false;mark=s.touched;return}
   const why=!s.awake||!s.open?'手机锁了或者黑了':!s.front?'手机切到了别的应用':s.touched>mark+500?'有人碰了手机':''
   if(why){clearInterval(watch);away(why)}
  },4000)
  return {
   name:Browser+'（Edge），Android '+adb('shell','getprop','ro.build.version.release')+'，'+adb('shell','getprop','ro.soc.model'),url,done:undo,
   home(){fresh=null;adb('shell','input','keyevent','3')},
   front(){adb('shell','am','start','-n',adb('shell','cmd','package','resolve-activity','--brief','-c','android.intent.category.LAUNCHER',APP).split('\n').at(-1).trim());fresh=true},
   // 除了自己这一个，没有别的标签页。只数个数。
   alone:async()=>{const l=await pages();return l.length===1&&mine(l[0])},
   // 强制结束，再打开 url，返回新标签页的调试地址。
   async kill(url){fresh=null;adb('shell','am','force-stop',APP);await sleep(1500);return start(url)},
  }
 }catch(e){undo();throw e}
}
