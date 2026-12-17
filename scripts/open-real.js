// 本机 Chrome，临时配置和随机回环端口。只在内存里给两个正式 Worker 加探子。
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {createServer} from 'node:http'
import {fileURLToPath} from 'node:url'
import {mkdirSync} from 'node:fs'
import {ok,same} from './store-kit.js'
const path=p=>fileURLToPath(new URL('../'+p,import.meta.url))
process.env.TMP=process.env.TEMP=process.env.TMPDIR=path('target/open-real')
mkdirSync(process.env.TMP,{recursive:true})
const {wasm,packs,trace}=await import('./open-window.js')

// 通过单独的端口触发 Store 自带的维护命令。只暂扣指定的发布请求或它的回执。
function simulation(Store){
 let store,gate,release,worker
 const create=Store.prototype.create,send=MessagePort.prototype.postMessage
 Store.prototype.create=function(...args){store=this;return create.apply(this,args)}
 const Native=self.Worker
 self.Worker=class extends Native{constructor(...args){super(...args);worker=this}}
 MessagePort.prototype.postMessage=function(data,...args){
  if(data?.op==='publish'&&gate){
   const {when,port}=gate
   gate=null
   const held=f=>{release=f;port.postMessage('hit')}
   if(when==='before')return held(()=>send.call(this,data,...args))
   const receive=this.onmessage
   this.onmessage=e=>{
    if(e.data.id!==data.id||!e.data.value)return receive(e)
    this.onmessage=receive
    held(()=>receive(e))
   }
  }
  return send.call(this,data,...args)
 }
 const run=self.onmessage
 self.onmessage=async e=>{
  if(!e.data.probe)return run(e)
  const op=e.data.probe,port=e.ports[0]
  try{
   if(op==='before'||op==='after')gate={when:op,port}
   else if(op==='release')release()
   else if(op==='kill')worker.terminate()
   else await store[op]()
   port.postMessage('ok')
  }catch(err){port.postMessage(err.message)}
 }
}
// 在一次真实事务已经落盘、下一次尚未发起时截住 complete。压实已封口但未换根，回收已删日志但未删页。
function storage(Keeper){
 const events=new BroadcastChannel('real'),send=what=>events.postMessage(what)
 const {transaction}=IDBDatabase.prototype,{put,delete:remove}=IDBObjectStore.prototype
 const stop=new WeakMap()
 IDBDatabase.prototype.transaction=function(...args){
  const tx=transaction.apply(this,args)
  tx.addEventListener('complete',e=>{
   if(!stop.has(tx))return
   e.stopImmediatePropagation()
   send(stop.get(tx))
  })
  return tx
 }
 IDBObjectStore.prototype.put=function(v,...args){
  if(this.transaction.db.name==='break-pages'&&this.name==='staging'&&v.kind==='batch'&&v.written>0)stop.set(this.transaction,'pages')
  if(this.transaction.db.name==='break-compact'&&this.name==='staging'&&v.kind==='compact'&&v.state==='sealed')stop.set(this.transaction,'compact')
  return put.call(this,v,...args)
 }
 IDBObjectStore.prototype.delete=function(...args){
  if(this.transaction.db.name==='break-collect'&&this.name==='journal')stop.set(this.transaction,'collect')
  return remove.apply(this,args)
 }
 const {collect,room}=Keeper.prototype
 Keeper.prototype.collect=async function(){
  send('clean')
  try{return await collect.call(this)}finally{send('cleaned')}
 }
 Keeper.prototype.room=function(fn,again){
  return room.call(this,async()=>{
   send('try')
   try{return await fn()}catch(e){if(e.reason==='quota')send('quota');throw e}
  },again)
 }
}
async function bundle(file,extra=''){
 const stdin={contents:`import './${file}.js'\n${extra}`,resolveDir:path('.')}
 return (await build({stdin,bundle:true,write:false,format:'esm',target:'es2022'})).outputFiles[0].text
}
const files={
 '/':['text/html','<!doctype html><meta charset="utf-8"><script type="module" src="/page.js"></script>'],
 '/core.wasm':['application/wasm',wasm],
 '/page.js':['text/javascript',await bundle('scripts/open-real-page')],
 '/open-worker.js':['text/javascript',await bundle('src/runtime/open-worker',`import {Store} from './src/runtime/store/client.js'\n(${simulation})(Store)`)],
 '/worker.js':['text/javascript',await bundle('src/runtime/store/worker',`import {Keeper} from './src/runtime/store/keep.js'\n(${storage})(Keeper)`)]
}
const server=createServer((req,res)=>{
 const file=files[req.url]
 if(!file)return res.writeHead(404).end()
 res.writeHead(200,{'Content-Type':file[0]}).end(file[1])
})
await new Promise((go,no)=>server.once('error',no).listen(0,'127.0.0.1',go))
let chrome
try{
 chrome=await chromium.launch({channel:'chrome'})
 const context=await chrome.newContext(),origin='http://127.0.0.1:'+server.address().port,errors=[]
 async function tab(){
  const p=await context.newPage()
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(origin)
  await p.evaluate(data=>real.init(data),{packs,trace})
  return p
 }
 const a=await tab(),b=await tab(),cdp=await context.newCDPSession(a)
 const run=(p,op,...args)=>p.evaluate(([op,...args])=>real[op](...args),[op,...args])
 const tests={
  async quota(){
   const limit=quotaSize=>cdp.send('Storage.overrideQuotaForOrigin',{origin,quotaSize})
   await limit(4000000)
   try{await run(a,'full')}finally{await limit()}
   await run(a,'imported')
   console.log('真实配额不足：清理、重试、停下并拒绝命令，从内存导出再导入摘要一致')
   console.log('旧存档隔离：新建、保存、写库失败、导出和导入后所有键值逐字节不变')
  },
  async breaks(){
   for(const point of ['pages','before','after','compact','collect'])await run(a,'crash',point)
   console.log('两个 Worker 中断：分段写页、自动发布前、确认前、压实换根前、回收途中，重开边界和再走 600 Tick 一致')
  },
  async tabs(){
   for(const point of ['before','after']){
    const name='tabs-'+point,want=await run(a,'hold',name,point)
    await run(b,'take',name,want)
    await run(a,'lost',point,want[0])
    await run(b,'owner',want)
   }
   console.log('独立标签页接管：旧页只读，最后一批未发布和已发布都能分清')
  },
  async upgrade(){
   for(const blocked of [false,true]){
    const name='upgrade-'+blocked,want=await run(a,'old',name,blocked)
    await run(b,'upgrade',name,blocked)
    await run(a,'leave')
    await run(b,'verify',name,want)
   }
   console.log('数据库升级：旧页让开，阻塞时报 blocked，等待解除后重试能读回原摘要')
  },
  async cancel(){
   await run(a,'cancel')
   console.log('导出中途取消：返回 cancelled，没有留下固定点，再次导出成功')
  }
 }
 const only=process.argv.slice(2)
 for(const name of only.length?only:Object.keys(tests)){
  ok(Object.hasOwn(tests,name),'没有这项测试：'+name)
  let timer
  const timeout=new Promise((_,no)=>{timer=setTimeout(()=>no(Error(name+' 超时')),45000)})
  try{await Promise.race([tests[name](),timeout])}finally{clearTimeout(timer)}
  same(errors,[],name+' 页面错误')
 }
}finally{await chrome?.close();server.close()}

