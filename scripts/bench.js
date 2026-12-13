import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {performance} from 'node:perf_hooks'
import {Scene} from 'three'
import {Chunks} from '../src/render/chunks.js'
import {createModels} from '../src/render/models.js'
import pack from '../public/mods/base.json' with {type:'json'}
const base={size:[64,64,3],catalog:[null,...pack.machines]}
// 只测几何合批，不加载贴图：给模型一个占位的图集。
const models=createModels({uv:()=>[0,0,1,1],layers:()=>[]},Object.fromEntries(pack.resources.map(r=>[r.id,r])))

const {instance:{exports:core}}=await WebAssembly.instantiate(readFileSync('public/core.wasm'))
function dispatch(command){
 const input=Buffer.from(JSON.stringify(command)),ptr=core.reserve(input.length)
 new Uint8Array(core.memory.buffer,ptr,input.length).set(input)
 const len=core.dispatch()
 const result=JSON.parse(Buffer.from(core.memory.buffer,core.output(),len).toString())
 assert.equal(result.error,undefined)
 return result
}
for(const count of [100,1000,10000]){
 const chunks=new Chunks(new Scene(),base.size,base.catalog,models)
 const start=performance.now()
 const edits=Array.from({length:count},(_,i)=>[i,1+i%12,0])
 chunks.patch(dispatch({op:'init',size:base.size,kinds:base.catalog.length-1,edits}))
 const load=performance.now()-start
 const samples=[]
 for(let base=0;base<220;base++){
  const t=performance.now()
  const delta=dispatch({op:'edit',base,edits:[[65,base%2?6:0,0]]})
  assert.equal(delta.edits.length,1)
  assert.equal(chunks.patch(delta),1)
  if(base>=20)samples.push(performance.now()-t)
 }
 samples.sort((a,b)=>a-b)
 console.log(count+' machines | load '+load.toFixed(1)+' ms | edit P50 '+samples[99].toFixed(3)+' ms P95 '+samples[189].toFixed(3)+' ms')
}
