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
  if(m.method==='Runtime.bindingCalled'&&m.params.name==='benchTell')return tell(m.params.payload)
  if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text)
  if(m.method)return on.get(m.method)?.(m.params)
  const w=waiting.get(m.id)
  waiting.delete(m.id)
  m.error?w?.no(Error(m.error.message)):w?.ok(m.result)
 }
 const lost=()=>{closed=true;for(const w of waiting.values())w.no(Error('连接断开'));waiting.clear();on.get('Page.loadEventFired')?.(false)}
 socket.onclose=lost
 await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=()=>no(Error('连不上调试端口'))})
 socket.onerror=lost
 const send=(method,params={})=>new Promise((ok,no)=>{if(closed)return no(Error('连接断开'));waiting.set(++id,{ok,no});socket.send(JSON.stringify({id,method,params}))})
 // 没存上就离开会问一句，测量里一律离开。
 on.set('Page.javascriptDialogOpening',()=>send('Page.handleJavaScriptDialog',{accept:true}).catch(()=>{}))
 await send('Page.enable');await send('Runtime.enable');await send('Runtime.addBinding',{name:'benchTell'})
 return {
  get closed(){return closed},send,errors,on,close(){lost();socket.close()},
  async evaluate(fn,arg){
   const r=await send('Runtime.evaluate',{expression:`(${fn})(${JSON.stringify(arg)??''})`,awaitPromise:true,returnByValue:true,userGesture:true})
   if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text)
   return r.result.value
  },
  async goto(url){
   const loaded=new Promise(go=>on.set('Page.loadEventFired',go))
   const r=await send('Page.navigate',{url})
   if(r.errorText)throw Error(url+'：'+r.errorText)
   if(await loaded===false)throw Error('连接断开')
   on.delete('Page.loadEventFired')
  },
  async shot(){return Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64')},
 }
}
// 连子进程一起强制结束，等它真的没了再返回。
export async function killTree(child){
 if(child.exitCode!==null||child.signalCode!==null||!child.pid)return
 const gone=new Promise(go=>child.once('exit',go))
 try{execFileSync('taskkill',['/PID',child.pid,'/T','/F'],{stdio:'ignore'})}catch{}
 await gone
}
// 注册表的 QWORD 经 PowerShell 读出是 Int64。按十进制文本传，避免 JSON 数字丢低位。
export function adapterLuid(rows){
 for(const {Description,AdapterLuid} of rows){
  if(!integrated(Description)||typeof AdapterLuid!=='string'||!/^-?\d+$/.test(AdapterLuid))continue
  const n=BigInt(AdapterLuid)
  if(!n||n<-(1n<<63n)||n>=(1n<<64n))continue
  const id=BigInt.asUintN(64,n)
  return (id>>32n)+','+(id&0xffffffffn)
 }
 throw Error('DirectX 注册表里找不到可识别的集成显卡及其有效 LUID')
}
export function windowsLuid(){
 const query=String.raw`
  $ErrorActionPreference='Stop'
  [Console]::OutputEncoding=[Text.Encoding]::UTF8
  $rows=foreach($key in Get-ChildItem -LiteralPath 'HKLM:\SOFTWARE\Microsoft\DirectX'){
   $a=Get-ItemProperty -LiteralPath $key.PSPath
   if($a.Description -and $null -ne $a.AdapterLuid){
    [pscustomobject]@{Description=$a.Description;AdapterLuid=[string]$a.AdapterLuid}
   }
  }
  ConvertTo-Json -InputObject @($rows) -Compress`
 let rows
 try{
  const data=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',query],{encoding:'utf8',windowsHide:true,timeout:10000,stdio:['ignore','pipe','ignore']})
  rows=JSON.parse(data.trim())
 }catch{throw Error('读取 Windows DirectX 注册表失败，无法选择集成显卡的 LUID')}
 return adapterLuid(rows)
}
// 本机 Chrome，dir 是临时的用户目录。每次启动都重新查，重启系统后 LUID 会变。
export async function chrome(dir,{args=[],low=false,window=false}={}){
 const exe=[process.env.PROGRAMFILES,process.env['PROGRAMFILES(X86)'],process.env.LOCALAPPDATA].map(d=>join(d??'','Google/Chrome/Application/chrome.exe')).find(existsSync)
 if(!exe)throw Error('没有找到 Chrome')
 const port=await freePort()
 const gpu=low?[process.platform==='win32'?'--use-adapter-luid='+windowsLuid():'--force-low-power-gpu']:[]
 const child=spawn(exe,[...window?[]:['--headless=new'],...gpu,'--user-data-dir='+resolve(dir),'--remote-debugging-port='+port,'--no-first-run','--no-default-browser-check','--window-size=1280,720','--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist','--enable-blink-features=ForceEagerMeasureMemory',...args,'about:blank'],{stdio:'ignore'})
 const list=()=>fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json(),()=>[])
 try{
  const tab=await until(async()=>(await list()).find(t=>t.type==='page'),'调试页面')
  const {Browser}=await fetch(`http://127.0.0.1:${port}/json/version`).then(r=>r.json())
  return {name:Browser,child,url:tab.webSocketDebuggerUrl,kill:()=>killTree(child)}
 }catch(e){await killTree(child);throw e}
}
// 桌面版的 exe。外壳按 LOCALAPPDATA 找数据目录，改掉它就碰不到玩家的存档。
export async function webview(dir,exe){
 const port=await freePort(),home=resolve(dir)
 const child=spawn(resolve(exe),[],{stdio:'ignore',env:{...process.env,LOCALAPPDATA:home,WEBVIEW2_USER_DATA_FOLDER:join(home,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port}})
 const root=`http://127.0.0.1:${port}/json/`,tab=await until(async()=>(await fetch(root+'list').then(r=>r.json(),()=>[])).find(t=>t.type==='page'&&t.url.includes('game')),'桌面版的页面')
 const {Browser}=await fetch(root+'version').then(r=>r.json())
 return {name:'桌面版（WebView2 '+Browser.replace(/^.*\//,'')+'）',child,url:tab.webSocketDebuggerUrl,kill:()=>killTree(child)}
}

export function integrated(name){
 if(!name||/swiftshader|software|warp|basic render|llvmpipe|nvidia|geforce|quadro|radeon rx|xe max|discrete/i.test(name))return false
 return /Intel.*\b(?:U?HD Graphics|Iris(?:\(R\))? (?:Xe|Plus|Pro)|Arc(?:\(TM\))? 1[34]0[VT] Graphics)\b/i.test(name)
  ||/Radeon(?:\(TM\))? (?:6[68]0|7[468]0|8[0129]0|80[56]0)M Graphics\b/i.test(name)
}
// 在游戏自身的 WebGL 上下文上再核对一次，空白页也可以用。
export function renderer({game,low}){
 const g=game?globalThis.wild?.view?.renderer?.getContext():document.createElement('canvas').getContext('webgl2',low?{powerPreference:'low-power'}:{})
 const e=g?.getExtension('WEBGL_debug_renderer_info')
 return e?g.getParameter(e.UNMASKED_RENDERER_WEBGL):null
}
