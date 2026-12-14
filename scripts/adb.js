// 开发服务插件：每 3 秒查一次 adb 设备，给新连上的安卓设备做 adb reverse，手机上的 localhost:<端口> 就指向本机开发服务。
// 设了环境变量 PHONE（无线调试地址，如 192.168.1.20:5555；手机在几个网络间换时用逗号、分号或空格隔开多个）时，
// 哪个地址都没连上就按顺序逐个 adb connect，连上一个即停，断线、换网回来也能接上。
// 没装 adb 时什么都不做。反向转发连的是本机 127.0.0.1，所以 vite.config.js 让开发服务只听 IPv4 回环。
import {execFile} from 'node:child_process'
const adb=process.env.ADB||'adb'
// 成功返回输出，失败返回 false，没有 adb 返回 null
const run=(...a)=>new Promise(ok=>execFile(adb,a,{timeout:8000,windowsHide:true},(e,out)=>ok(e?e.code==='ENOENT'?null:false:out)))
// 设备号 → 状态（device、offline、unauthorized…）
const devices=async()=>{const l=await run('devices');return l&&new Map(l.split('\n').slice(1).map(l=>l.trim().split(/\s+/)).filter(l=>l[1]))}
export default ()=>({name:'adb-reverse',apply:'serve',configureServer(server){
 const http=server.httpServer
 if(!http)return
 http.once('listening',()=>{
  const port=http.address().port,addrs=(process.env.PHONE||'').split(/[\s,;]+/).filter(Boolean),log=m=>server.config.logger.info(m,{timestamp:true})
  let busy=false,timer
  const tick=async()=>{
   if(busy)return
   busy=true
   try{
    let state=await devices()
    if(state===null)return clearInterval(timer)
    if(addrs.length&&state&&!addrs.some(a=>state.get(a)==='device')){
     for(const a of addrs){
      if(state.has(a))await run('disconnect',a)
      if((await run('connect',a)||'').includes('connected to'))break
     }
     state=await devices()
    }
    if(!state)return
    // 断线重连后转发就没了，所以每轮按设备上实际的转发表判断，不记已转发过的设备
    for(const[s,st]of state){
     if(st!=='device')continue
     const list=await run('-s',s,'reverse','--list')
     if(list===false||list.includes('tcp:'+port+' '))continue
     if(await run('-s',s,'reverse','tcp:'+port,'tcp:'+port)!==false)log(`手机 ${s} 已转发，手机上打开 http://localhost:${port}/`)
    }
   }finally{busy=false}
  }
  timer=setInterval(tick,3000)
  timer.unref()
  http.once('close',()=>clearInterval(timer))
  tick()
 })
}})
