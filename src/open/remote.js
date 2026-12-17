// 模拟 Worker 在页面这一侧：命令变成 Promise，状态、视口的包和钟各走各的回调。协议见 docs/architecture/open-world-store.md 的「给界面的接口」。
export function createRemote(on={}){
 let worker
 try{worker=new Worker(new URL('../runtime/open-worker.js',import.meta.url),{type:'module'})}
 catch{throw Error('无法启动游戏核心。')}
 const calls=new Map()
 let next=0,dead=null,bury
 // Worker 死了就以原因失败，等别的消息的人拿它一起等。
 const death=new Promise((_,no)=>bury=no)
 death.catch(()=>{})
 worker.postMessage({core:new URL('/core.wasm',location.href).href,name:'factory.open'})
 worker.onmessage=({data})=>{
  if(data.view)return on.view?.(data.view,data.tick)
  if(data.state)return on.state?.(data.state)
  if(data.still!==undefined)return on.clock?.(data)
  const c=calls.get(data.id)
  if(data.progress!==undefined)return c?.progress?.(data.progress)
  calls.delete(data.id)
  if(data.error)c?.no(Object.assign(Error(data.error.message),data.error));else c?.ok(data.value)
 }
 // Worker 没起来，或者里面有没接住的错：等着的都算失败。
 worker.onerror=e=>{
  e.preventDefault?.()
  dead=Object.assign(Error(e.message||'后台程序没有起来'),{code:'crash'})
  // 先让界面知道已经停下，等着的命令再失败。
  bury(dead)
  for(const c of calls.values())c.no(dead)
  calls.clear()
  // 内存已经不能信，不能让它接着自动保存。
  worker.terminate()
 }
 return {
  death,
  // progress(进度)；signal 中止时取消，只有导出和导入认它。
  call:(op,args,{progress,signal}={})=>new Promise((ok,no)=>{
   if(dead)return no(dead)
   const id=++next
   calls.set(id,{ok,no,progress});worker.postMessage({id,op,args})
   signal?.addEventListener('abort',()=>worker.postMessage({cancel:id}))
  }),
  view(commands){worker.postMessage({view:commands})},
  sight(on){worker.postMessage({sight:on})},
  stop(){worker.terminate()},
 }
}
