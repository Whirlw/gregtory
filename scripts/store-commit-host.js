// 把 store-commit-page.js 和正式的存储 Worker 打包注入页面，在本机 Chrome 的真实 IndexedDB 上跑。由 store.js 调用。
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {serve} from './store-host.js'
const bundle=async file=>(await build({entryPoints:[file],bundle:true,write:false,format:'iife',target:'es2022',define:{'import.meta.url':'""'}})).outputFiles[0].text
async function page(run){
 const [worker,script]=await Promise.all(['src/runtime/store/worker.js','scripts/store-commit-page.js'].map(bundle)),server=await serve(5197)
 let chrome
 try{
  chrome=await chromium.launch({channel:'chrome'})
  const p=await chrome.newPage(),errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.goto(server.url)
  await p.evaluate('globalThis.workerSource='+JSON.stringify(worker)+';'+script)
  await run(p,chrome.version())
  assert.deepEqual(errors,[])
 }finally{await chrome?.close();server.close()}
}
export const commitBrowser=()=>page(async(p,version)=>{
 const {count,sizes}=await p.evaluate(()=>commits.suite())
 console.log(`Chrome ${version}，真实的存储 Worker：编码和提交 ${count} 条，一万条一批写 ${sizes[1].pages} 页`)
})
const at=(times,q)=>[...times].sort((a,b)=>a-b)[Math.min(times.length-1,Math.floor(times.length*q))].toFixed(1)
export const commitBench=()=>page(async(p,version)=>{
 console.log(`Chrome ${version}，从交出字节到确认，毫秒`)
 for(const o of [{records:100,runs:100,gap:0},{records:1000,runs:60,gap:0},{records:10000,runs:40,gap:0},{records:1000,runs:60,gap:1000},{records:10000,runs:60,gap:1000}]){
  const {bytes,times,durability,load,right}=await p.evaluate(o=>commits.timing(o),o)
  assert.ok(right,'载入的内容不对')
  console.log(`${o.records} 条 ${(bytes/1e6).toFixed(2)} MB，${o.gap?'每秒一批':'一批接一批'} ${o.runs} 批：p50 ${at(times,.5)}，p95 ${at(times,.95)}，p99 ${at(times,.99)}，最长 ${at(times,1)}；之后载入 ${load.toFixed(0)}（${durability}）`)
 }
 const mb=n=>(n/1048576).toFixed(1)+' MB'
 for(const o of [{size:5000,change:100,batches:600,gap:0},{size:30000,change:100,batches:300,gap:0},{size:30000,change:3000,batches:60,gap:200}]){
  const r=await p.evaluate(o=>commits.keeping(o),o)
  assert.ok(r.right,'载入的内容不对')
  console.log(`${o.size} 台每批改 ${o.change} 台，${o.gap?'每 '+o.gap+' 毫秒一批':'一批接一批'} ${o.batches} 批 ${mb(r.sent)}：p50 ${at(r.times,.5)}，p95 ${at(r.times,.95)}，p99 ${at(r.times,.99)}，最长 ${at(r.times,1)}；压实 ${r.stats.compacts} 次写 ${mb(r.stats.written)}，回收 ${r.stats.sweeps} 次；页 ${r.base.pages} 最多 ${r.peak.pages} 最后 ${r.last.pages}，字节 ${mb(r.base.bytes)} 最多 ${mb(r.peak.bytes)} 最后 ${mb(r.last.bytes)}，日志最多 ${r.peak.journal}；载入 ${r.load.toFixed(0)}，单独压实 ${r.compact.toFixed(0)}，单独回收 ${r.sweep.toFixed(0)}`)
 }
})
