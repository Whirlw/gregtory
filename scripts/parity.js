import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
const read=path=>JSON.parse(readFileSync('public/'+path,'utf8'))
const packs=read('pack.json').map(id=>read('mods/'+id+'.json'))
const scenario=read('workshop.json')
const {instance:{exports:core}}=await WebAssembly.instantiate(readFileSync('public/core.wasm'))
function experiment(){
 const bytes=Buffer.from(JSON.stringify([packs,scenario,2400,6000]))
 const ptr=core.reserve(bytes.length)
 new Uint8Array(core.memory.buffer,ptr,bytes.length).set(bytes)
 const length=core.experiment()
 const result=JSON.parse(Buffer.from(core.memory.buffer,core.output(),length).toString())
 assert.ok(!result.error,result.error)
 return result[1]
}
const native=JSON.parse(execFileSync(process.execPath,['scripts/core.js','run','--release','--example','m0','--','public'],{encoding:'utf8'}))
assert.deepEqual(experiment(),native)
packs.reverse()
assert.deepEqual(experiment(),native)
const base=packs.find(p=>p.id==='base')
base.recipes.find(r=>r.id==='base:run_press').duration_ticks=80
assert.equal(experiment()[3].devices.press.batches,75)
console.log('Native and WASM reports match, reversed pack order and runtime recipe edit passed')
