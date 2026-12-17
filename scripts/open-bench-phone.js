// 只连本次 localhost 来源的页面。adb 的输出可能带设备地址、窗口名，不带进报告。
import {execFileSync} from 'node:child_process'
import {sleep,until} from './open-bench-tab.js'
const apps={
 edge:{pkg:'com.microsoft.emmx',name:'Edge',sockets:['edge_devtools_remote','com.microsoft.emmx_devtools_remote','chrome_devtools_remote']},
 chrome:{pkg:'com.android.chrome',name:'Chrome',sockets:['chrome_devtools_remote']},
}
export function thermal(text){
 const number=re=>{const v=re.exec(text)?.[1];return v===undefined?null:+v}
 const battery=number(/^\s*temperature:\s*(-?\d+)/mi),status=number(/^\s*status:\s*(\d+)/mi)
 const power=[...text.matchAll(/^\s*(AC|USB|Wireless|Dock) powered:\s*(true|false)/gmi)]
 const temperatures=[],cpuKHz={},gpuHz={}
 // 只看当前读数，后面 HAL 的门限、历史记录不混进来。
 for(const [,line] of text.split(/(?:Temperature thresholds|CachedTemperatureThresholds|TemperatureThreshold\{)/i)[0].matchAll(/Temperature\{([^}]+)\}/gi)){
  const get=k=>new RegExp('\\b(?:m)?'+k+'\\s*=\\s*([^,}]+)','i').exec(line)?.[1].trim()
  const c=Number(get('Value')),name=get('Name')
  if(name&&Number.isFinite(c))temperatures.push({name,c,type:get('Type'),status:get('Status')})
 }
 for(const [,path,n] of text.matchAll(/^freq (\S+) (\d+)\s*$/gm))if(+n>0)(path.includes('/cpufreq/')?cpuKHz:gpuHz)[path]=+n
 return {batteryC:battery===null?null:battery/10,charging:status===null||status===1?null:status===2,plugged:power.length?power.some(m=>m[2]==='true'):null,
  status:number(/Thermal Status\s*[:=]\s*(\d+)/i),temperatures,cpuKHz,gpuHz}
}
const sensors='dumpsys battery; dumpsys thermalservice; for p in /sys/devices/system/cpu/cpufreq/policy*/scaling_max_freq /sys/class/kgsl/kgsl-3d0/max_gpuclk /sys/class/kgsl/kgsl-3d0/devfreq/max_freq /sys/class/devfreq/*gpu*/max_freq; do v=$(cat "$p" 2>/dev/null) && echo freq "$p" "$v"; done; true'
export function safeTabs(list,origin,force){
 const pages=list.filter(t=>t.type==='page')
 if(!pages.some(t=>t.url.startsWith(origin+'/')))throw Error('找不到自己的标签页，不能强杀')
 if(!force&&pages.length!==1)throw Error('浏览器里有别的标签页，拒绝强杀。确认可以一起结束才加 --force-tabs')
}
export async function phone(page,port,away,{browser='edge','force-tabs':force},disconnect){
 const app=Object.hasOwn(apps,browser)&&apps[browser]
 if(!app)throw Error('--browser 只支持 edge 或 chrome')
 const {pkg,name,sockets}=app,origin=new URL(page).origin,remote='tcp:'+port
 const run=(...a)=>{try{return execFileSync(process.env.ADB||'adb',a,{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim()}catch{return null}}
 const devices=()=>(run('devices')??'').split('\n').slice(1).map(l=>l.trim().split(/\s+/)).filter(([,s])=>s==='device').map(([d])=>d)
 const addresses=(process.env.PHONE||'').split(/[,;\s]+/).filter(Boolean)
 let device
 for(const a of addresses){run('connect',a);if(devices().includes(a)){device=a;break}}
 if(!device){const all=devices();if(all.length!==1)throw Error('需要一台在线的手机，或用 PHONE 指定');device=all[0]}
 const adb=(...a)=>run('-s',device,...a),shell=s=>adb('shell',s)
 const online=async()=>{
  await until(async()=>{
   if(adb('get-state')==='device')return true
   if(addresses.includes(device))run('connect',device)
   await sleep(800)
  },'原手机重新连上 adb',45000)
 }
 const paths=shell('pm path '+pkg)
 if(!paths?.includes('package:')){
  await online()
  if(!shell('pm path '+pkg)?.includes('package:'))throw Error('手机没装 '+name+'，或 adb 查不到这个包')
 }
 const look=()=>{
  const s=shell('dumpsys power | grep -iE "mWakefulness=|lastUserActivityTime="; dumpsys window | grep -m1 -E "isKeyguardShowing=|mShowingLockscreen="; dumpsys media_session | grep -E "package=|state=PLAYING" && echo media-end; dumpsys activity activities | grep -m1 topResumedActivity; true')
  if(!s)return null
  const [,t,ago]=/lastUserActivityTime=(\d+) \((\d+) ms/i.exec(s)??[]
  if(!/mWakefulness=Awake/.test(s)||!/(isKeyguardShowing|mShowingLockscreen)=false/.test(s))throw Error('手机锁着、黑屏或查不到锁屏状态')
  // 点过页面以后游戏自己的声音也算一个，只看别的应用。
  const media=s.slice(0,s.indexOf('media-end')).split(/(?=\bpackage=)/)
  if(!s.includes('media-end')||media.some(m=>m.includes('state=PLAYING')&&!m.startsWith('package='+pkg)))throw Error('手机在放媒体，或查不到播放状态')
  if(!t)throw Error('查不到手机最近一次操作')
  return {t:+t,ago:+ago,front:s.includes(pkg+'/')}
 }
 const first=look()
 if(!first||first.ago<=120000)throw Error('手机两分钟内有人碰过，或读不到状态')
 const launches=new Set()
 let mark=first.t,watch,local,root,owned=false,paused=false,version,target,stopped=false
 const guard=(s,front=true)=>{
  if(stopped||!s||s.t>mark||front&&!s.front)throw Error('有人碰了手机、切走了或查不到前台')
 }
 const inspect=async(front=true)=>{
  const s=look()
  if(s)return guard(s,front)
  await online()
  guard(look(),front)
 }
 const reverse=()=>{
  const list=adb('reverse','--list')
  if(list===null)return false
  const row=list.split('\n').map(l=>l.trim().split(/\s+/)).find(a=>a.at(-2)===remote)
  if(row){
   if(!owned||row.at(-1)!==remote)throw Error('手机端口已有转发，换个端口再跑')
   return true
  }
  return owned=adb('reverse','--no-rebind',remote,remote)!==null
 }
 const unforward=()=>{if(local)adb('forward','--remove','tcp:'+local);local=root=null}
 const json=async path=>{
  const r=await fetch(root+path,{signal:AbortSignal.timeout(2000)})
  if(!r.ok)throw Error('调试端口没有回应')
  return r.json()
 }
 const mine=t=>t.type==='page'&&t.url.startsWith(origin+'/')
 // Edge 有的版本沿用 Chromium 的名字。必须同时认出包和本次页面。
 async function connect(id,url){
  unforward()
  return until(async()=>{
   await online()
   if(!reverse())return
   for(const socket of sockets){
    const p=adb('forward','tcp:0','localabstract:'+socket)
    if(!/^\d+$/.test(p))continue
    local=p;root='http://127.0.0.1:'+p+'/json/'
    try{
     const v=await json('version')
     if(!v['Android-Package']||v['Android-Package']===pkg){
      const list=await json('list'),tab=list.find(t=>mine(t)&&(!id||id===t.id)&&(!url||t.url===url))
      if(tab?.webSocketDebuggerUrl){version=v.Browser;target=tab.id;return tab}
     }
    }catch{}
    unforward()
   }
   await sleep(300)
  },name+' 的调试页面',45000)
 }
 async function pages(){
  let list=await json('list').catch(()=>null)
  if(!list){await connect(target);list=await json('list')}
  if(!list.some(t=>mine(t)&&t.id===target))throw Error('自己的标签页已离开，停止操作')
  return list
 }
 async function start(url){
  await online()
  await until(async()=>{await online();return reverse()},'手机端口转发')
  await inspect(false)
  if(url===page)url+='?launch='+Date.now()
  const launch=()=>shell("am start -W -a android.intent.action.VIEW -d '"+url+"' -p "+pkg)
  let r=launch()
  if(r===null){
   await online()
   await inspect(false)
   if(!reverse())throw Error('重连后端口转发失败')
   if(!look()?.front)r=launch()
  }
  if(/Error:/.test(r))throw Error(name+' 启动失败')
  await online()
  const s=look()
  if(!s?.front)throw Error(name+' 不在前台')
  mark=s.t
  const tab=await connect(null,url)
  await sleep(1600)
  await inspect()
  const all=(await pages()).filter(mine)
  // 浏览器恢复上次的页面时，保留新开的那张。
  if(!all.some(t=>t.id===tab.id))throw Error('新开的标签页已离开')
  for(const t of all)if(t.id!==target&&launches.has(t.url))await fetch(root+'close/'+t.id,{signal:AbortSignal.timeout(3000)})
  launches.add(url);launches.add(page)
  return tab.webSocketDebuggerUrl
 }
 function done(){
  clearInterval(watch)
  unforward()
  if(owned)adb('reverse','--remove',remote)
  owned=false
 }
 async function allowed(override){
  await online()
  const list=await pages()
  await inspect()
  safeTabs(list,origin,override)
 }
 try{
  const url=await start(page)
  watch=setInterval(()=>{
   if(paused||stopped)return
   try{const s=look();if(s)guard(s);else disconnect()}
   catch(e){clearInterval(watch);stopped=true;away(e.message)}
  },2500)
  return {
   name:version+'（'+name+'），Android '+shell('getprop ro.build.version.release')+'，'+shell('getprop ro.soc.model'),url,done,
   async reconnect(clean=false){const tab=await connect(target);if(!clean)await inspect();return tab.webSocketDebuggerUrl},
   async sensors(){await online();await inspect();return thermal(shell(sensors)??'')},
   async own(){return (await pages()).some(t=>mine(t)&&t.id===target)},
   home(){paused=true;shell('input keyevent 3');mark=look()?.t??mark},
   front(){
    guard(look(),false)
    const component=shell('cmd package resolve-activity --brief -c android.intent.category.LAUNCHER '+pkg)?.split('\n').at(-1).trim()
    if(!component?.startsWith(pkg+'/'))throw Error('找不到 '+name+' 的启动入口')
    shell('am start -W -n '+component);mark=look()?.t??mark;paused=false
   },
   alone:async()=>{const l=await pages();return l.filter(t=>t.type==='page').length===1},
   check:()=>allowed(force===true),
   async kill(url,check){
    paused=true
    try{
     for(let i=0;;i++){
      await online()
      await check?.()
      const list=await pages()
      await inspect()
      safeTabs(list,origin,force===true)
      const r=shell('am force-stop '+pkg)
      await online()
      const state=shell('if pidof '+pkg+' >/dev/null; then echo live; else echo gone; fi')
      if(state==='gone')break
      if(i===2||r!==null&&state==='live')throw Error('不能确认 '+name+' 已结束')
     }
     unforward()
     return await start(url)
    }finally{paused=false}
   },
  }
 }catch(e){done();throw e}
}
