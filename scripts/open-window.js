// 开放世界端到端测试在 node 里用的窗口：真实的 WASM 世界，接上内存盘上的存储。
// 先构建 WASM；OPEN_BUILT 有值就用现成的，OPEN_WASM 另指一份。不碰 public/core.wasm。
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {Core,Game,TICK} from '../src/runtime/open.js'
import {fails,ok} from './store-kit.js'
import {num,opened} from './store-window.js'
import {SCENE,act,setup} from './open-kit.js'
export const read=p=>readFileSync(new URL('../'+p,import.meta.url)),json=p=>JSON.parse(read(p))
if(!process.env.OPEN_BUILT&&!process.env.OPEN_WASM)execFileSync(process.execPath,['scripts/core.js','build','--locked','--release','--target','wasm32-unknown-unknown','-p','runtime-wasm'],{stdio:'inherit',cwd:new URL('..',import.meta.url)})
export const wasm=process.env.OPEN_WASM?readFileSync(process.env.OPEN_WASM):read('target/wasm32-unknown-unknown/release/runtime_wasm.wasm'),code=new WebAssembly.Module(wasm)
export const packs=[json('crates/sim-core/tests/data/open/pack.json')],trace=json('crates/sim-core/tests/data/open/trace.json')
// 原生跑同一条轨迹的摘要，钉在 Rust 的测试里。
export const NATIVE=/const TRACE: &str = "([0-9a-f]{32})"/.exec(read('crates/sim-core/tests/open_world.rs'))[1]

// 顺手记下每个冻结边界的摘要：marks[序号]，和推进过几次。after(几 Tick) 在每次推进以后调，测试用它拨时钟、装作出错。
class Marked extends Core{
 marks=[]
 steps=0
 after=()=>{}
 call(op,args){
  if(op==='step')this.steps++
  const r=super.call(op,args)
  if(op==='step')this.after(args.ticks)
  if((op==='freeze'||op==='initial')&&r){const now=this.now;this.marks[num(r.seq)]=super.call('digest');this.now=now}
  return r
 }
}
export const core=()=>new Marked(new WebAssembly.Instance(code,{}).exports)
export const next=()=>new Promise(go=>setImmediate(go))
// 一个进程里的世界。clock 是假的时钟，只有测试拨它才走；now 和 wall 是写进头里的和现在的真实时间，storage 冒充 navigator.storage。
export function game(disk,{air,clock={t:0},states=[],storage,wall,now,...options}={}){
 const c=core()
 let store,timing=false
 const g=new Game({core:c,connect:o=>store=opened(disk,air,{now,...options,...o}),now:()=>clock.t,report:s=>states.push(s),run:on=>{timing=on},rest:next,disk:storage,wall})
 // timing() 是定时器开没开。beat() 当作过了一 Tick 的时间，开着才有 pulse，和 open-worker.js 一样。
 return Object.assign(g,{store,marks:c.marks,clock,states,timing:()=>timing,beat(){clock.t+=TICK;if(timing)g.pulse()},tick:()=>Number(c.now.tick),steps:()=>c.steps,after(f){c.after=f},kill(){store.window.kill();store.close()}})
}
export const create=async(disk,options)=>{const g=game(disk,options);await g.create('w',packs,setup(trace));return g}
export const reopen=async(disk,{use=packs,...options}={})=>{
 const g=game(disk,options)
 try{ok((await g.open('w',{packs:use,...SCENE})).writing,'重开应取得写权');return g}
 catch(e){g.kill();throw e}
}
export const until=async(f,what)=>{for(let n=0;!f();n++){if(n>20000)throw Error('等不到：'+what);await next()}}
// 时间往前走，存储有机会干活。
export const pass=async(g,ms)=>{for(const end=g.clock.t+ms;g.clock.t<end;){g.beat();for(let i=0;i<40;i++)await next()}}
// 没有存储的世界，接口和 Game 一样。
export const bare=c=>({command:(op,args)=>c.call(op,args),query:(op,args)=>c.call(op,args),step:ticks=>c.call('step',{ticks}),digest:()=>c.call('digest'),tick:()=>Number(c.now.tick),core:c})
// 没有存储、从不重开的同一个世界，走到第 n 步。
export function plain(steps){
 const c=core(),g=bare(c)
 c.call('new',{packs,setup:{...setup(trace),id:'w'}})
 return (async()=>{for(const s of steps)await act(g,s);return g})()
}
