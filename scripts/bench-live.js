import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const json=p=>JSON.parse(readFileSync('public/'+p+'.json'))
const packs=json('pack').map(k=>json('mods/'+k))
const workshop=json('workshop')
const {instance:{exports:core}}=await WebAssembly.instantiate(readFileSync('public/core.wasm'))
function call(request){
 const bytes=Buffer.from(JSON.stringify(request))
 const ptr=core.reserve(bytes.length)
 new Uint8Array(core.memory.buffer,ptr,bytes.length).set(bytes)
 const length=core.live()
 const result=JSON.parse(Buffer.from(core.memory.buffer,core.output(),length))
 assert.ok(!result.error,result.error)
 return result
}
function sample(n,fn){
 const times=[]
 for(let i=0;i<n;i++){
  const t=performance.now();fn(i);times.push(performance.now()-t)
 }
 times.sort((a,b)=>a-b)
 return times[Math.ceil(n*.95)-1].toFixed(3)
}
// Tile the same 16 x 12 workshop across a 3-layer map. No fixed links.
for(const copies of [1,16,160]){
 const width=256,height=12*Math.ceil(copies/16)
 const scenario={size:[width,height,3],nodes:[],fixtures:[],links:[],cases:[]}
 for(let n=0;n<copies;n++){
  const cell=i=>i%64-24+16*(n%16)+width*(Math.floor(i/64)%64-26+12*Math.floor(n/16)+height*Math.floor(i/4096))
  for(const node of workshop.nodes)scenario.nodes.push({...node,cell:cell(node.cell),key:n+'.'+node.key})
  for(const [i,id,links] of workshop.fixtures)scenario.fixtures.push([cell(i),id,links])
 }
 const begin=performance.now()
 call({op:'init',scenario,packs})
 const ms=performance.now()-begin
 const step=()=>call({op:'step',ticks:4,index:6*width+8})
 for(let i=0;i<600;i++)step()
 const cycle=sample(500,step)
 let max=0
 const edit=sample(100,base=>{
  const data=call(base%2?{op:'undo',base}:{op:'edit',base,edits:[[width*(height+6)+8,0,0]]})
  max=Math.max(max,data.visited)
 })
 assert.ok(max<25)
 console.log(copies+' workshops | '+(scenario.nodes.length+scenario.fixtures.length)+' cells | init '+ms.toFixed(1)+'ms | 4 ticks P95 '+cycle+'ms | cut/undo P95 '+edit+'ms | visited '+max)
}
