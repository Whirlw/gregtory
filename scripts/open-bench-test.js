// 不开浏览器、不连 adb，只检查报告的取值和恢复判据。
import assert from 'node:assert/strict'
import {safeTabs,thermal} from './open-bench-phone.js'
import {adapterLuid,integrated} from './open-bench-tab.js'
import {cases,checkCommit,cutSize,line,recover,retryRotation} from './open-bench-power.js'

const origin='http://localhost:54321',mine={type:'page',url:origin+'/bench.html'},other={type:'page',url:origin+'0/'}
safeTabs([mine,{type:'worker'}],origin,false)
assert.throws(()=>safeTabs([],origin,true))
assert.throws(()=>safeTabs([other],origin,true))
assert.throws(()=>safeTabs([mine,other],origin,false))
assert.throws(()=>safeTabs([mine,mine],origin,false))
safeTabs([mine,other],origin,true)

const sample=thermal(`AC powered: false
 USB powered: true
 status: 2
 temperature: 381
Thermal Status: 0
 Temperature{mValue=51.75, mType=0, mName=cpu0, mStatus=1}
 Temperature{value=-1, type=GPU, name=gpu, status=NONE}
 Temperature{mValue=NaN, mName=bad}
freq /sys/devices/system/cpu/cpufreq/policy0/scaling_max_freq 2000000
freq /sys/class/devfreq/gpu/max_freq 900000000`)
assert.deepEqual([sample.status,sample.batteryC,sample.charging,sample.plugged],[0,38.1,true,true])
assert.deepEqual(sample.temperatures.map(t=>[t.name,t.c]),[['cpu0',51.75],['gpu',-1]])
assert.deepEqual(Object.values(sample.cpuKHz),[2000000])
assert.deepEqual(Object.values(sample.gpuHz),[900000000])
const missing=thermal('')
assert.deepEqual([missing.batteryC,missing.status,missing.charging,missing.plugged],[null,null,null,null])
assert.equal(thermal('status: 5').charging,false)
for(const name of ['Intel(R) UHD Graphics 770','Intel(R) Iris(R) Xe Graphics','AMD Radeon(TM) 780M Graphics'])assert.ok(integrated('ANGLE ('+name+' Direct3D11)'))
for(const name of [null,'WebKit WebGL','NVIDIA GeForce RTX','Intel(R) Arc(TM) A770 Graphics','Intel(R) Iris(R) Xe MAX Graphics','AMD Radeon RX 6600M Graphics','SwiftShader','Intel(R) UHD Graphics Software'])assert.ok(!integrated(name))

const card={Description:'Intel(R) Iris(R) Xe Graphics',AdapterLuid:'123'}
const discrete={Description:'NVIDIA GeForce RTX 3070 Ti Laptop GPU',AdapterLuid:'321'}
assert.equal(adapterLuid([discrete,card]),'0,123')
assert.equal(adapterLuid([{...card,AdapterLuid:String((0x12345678n<<32n)|0xfedcba99n)}]),'305419896,4275878553')
assert.equal(adapterLuid([{...card,AdapterLuid:'-2'}]),'4294967295,4294967294')
for(const AdapterLuid of [undefined,'','0','abc','18446744073709551616'])assert.throws(()=>adapterLuid([discrete,{...card,AdapterLuid}]),/LUID/)

const runs=[...cases(3)]
assert.equal(runs.length,18)
for(const phase of ['日志批','压实换根'])for(const mode of ['丢尾','半截','少一字节']){
 assert.deepEqual(runs.filter(r=>r.phase===phase&&r.mode===mode).map(r=>r.round),[1,2,3])
}
for(const n of [NaN,0,1.1,-1])assert.throws(()=>[...cases(n)])
const before={size:4096,prefix:'相同',manifest:[['MANIFEST-000001',23]],path:'000003.log'},after={...before,size:5096}
assert.deepEqual(['丢尾','半截','少一字节'].map(m=>cutSize(before,after,m)),[4096,4596,5095])
for(const x of [before,{...after,path:'000004.log'},{...after,manifest:[]},{...after,prefix:'已变'}])assert.throws(()=>cutSize(before,x,'丢尾'))
const retried=[]
const rotated=()=>cutSize(before,{...after,path:'000004.log'},'丢尾')
assert.equal(await retryRotation(i=>i===1?rotated():i,i=>retried.push(i)),2)
assert.deepEqual(retried,[1])
await assert.rejects(retryRotation(rotated,()=>{}),/轮换/)
await assert.rejects(retryRotation(()=>{throw Error('恢复失败')},i=>retried.push(i)),/恢复失败/)
assert.deepEqual(retried,[1])
const a={seq:'000000000000000f',digest:'a'.repeat(32)},b={seq:'0000000000000010',digest:'b'.repeat(32)}
const text=[{port:54321,id:'test'},a,{...a,ack:true},b].map(line).join('')
const {acked,marks,partial}=recover(text+'未写完')
assert.ok(partial)
assert.equal(acked,a.seq)
checkCommit(acked,marks,a)
checkCommit(acked,marks,b)
assert.throws(()=>checkCommit(b.seq,marks,a))
assert.throws(()=>checkCommit(acked,marks,{...b,digest:a.digest}))
assert.throws(()=>checkCommit(acked,new Map(),b))
assert.throws(()=>recover(text.replace('test','bad')))
assert.throws(()=>recover(text+line({...b,digest:a.digest,ack:true})))
console.log('手机读数、标签页保护、集显判定、LUID、截断边界、轮换重试和恢复核对通过')
