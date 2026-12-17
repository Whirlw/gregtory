// 视口查询的端到端测试：真实的 WASM 世界接真实的 stream.js、wire.js 和 chunks.js，在 node 里跑，只有画的那一层是假的。
// 构建和 OPEN_BUILT、OPEN_WASM 同 open-window.js。后面写名字只跑那几项，SEED=数 换一组随机。
import {execFileSync} from 'node:child_process'
import * as T from 'three'
import {code,read} from './open-window.js'
import {ok,random,same,show} from './store-kit.js'
import {Core} from '../src/runtime/open.js'
import {BLOCK,endless,snap} from '../src/render/grid.js'
import {tones} from '../src/render/far.js'
import {Chunks} from '../src/render/chunks.js'
import {BLOCKS,FLOWS,JSONS,TILES,block,json,unpack} from '../src/render/wire.js'

// 钟和定时器都归测试拨：超时重取、每秒的核对不用真等，同一个种子每次走得一样。
const real=performance.now.bind(performance),timers=new Map()
let clock=0
performance.now=()=>clock
globalThis.setInterval=(f,gap)=>{const t={f,gap,at:clock+gap};timers.set(t,t);return t}
globalThis.clearInterval=t=>timers.delete(t)
function pass(ms){
 for(const end=clock+ms;clock<end;){
  clock++
  for(const t of [...timers.values()])if(clock>=t.at){t.at+=t.gap;t.f()}
 }
}
// 烘地面的 Worker：不烘，晚一会儿交回。
const bakes=[],dice=random(7)
globalThis.Worker=class{
 postMessage(m){if(m.key)bakes.push({at:clock+dice(120),done:()=>this.onmessage({data:{key:m.key,token:m.token,baked:{}}})})}
 terminate(){}
}
const {createStream}=await import('../src/render/stream.js'),{createFake}=await import('../src/render/fake.js')

// 内容包去掉花费和等待，其余和游戏一样。
const pack=JSON.parse(read('public/mods/base.json')),SIDE=64,Z=62,WRENCH='base:steel_wrench',PIPE='base:item_pipe',CHEST='base:chest'
for(const m of [...pack.machines,...pack.hatches]){delete m.cost;delete m.unlock;delete m.floor}
for(const s of pack.spots)s.time=1
for(const m of pack.materials)m.uses=1e6
const {reg,registry}=(()=>{
 // 客户端的定义表是旧核心算出来的，同 lab.js。
 const x=new WebAssembly.Instance(code,{}).exports,packs=JSON.parse(read('public/pack.json')).map(id=>JSON.parse(read('public/mods/'+id+'.json')))
 const bytes=new TextEncoder().encode(JSON.stringify([packs,JSON.parse(read('public/workshop.json')),1,1])),at=x.reserve(bytes.length)
 new Uint8Array(x.memory.buffer,at,bytes.length).set(bytes)
 const n=x.experiment(),out=JSON.parse(new TextDecoder().decode(new Uint8Array(x.memory.buffer,x.output(),n)))
 if(out.error)throw Error(out.error)
 const keep=k=>Object.fromEntries(Object.entries(out[0][k]).filter(([id])=>id.startsWith('base:')))
 const reg={...out[0],...Object.fromEntries(['machines','hatches','resources','spots','floors'].map(k=>[k,keep(k)]))}
 return {reg,registry:[null,...Object.values(reg.machines)]}
})()
const WILD={id:'wild',version:1,seed:'1',params:{template:{id:'start',version:1}}}

// 一份 WASM 里的一个世界，带 runtime-wasm 给视口的几个入口。
class World{
 constructor(mode='creative',land,seed='1'){
  this.x=new WebAssembly.Instance(code,{}).exports;this.core=new Core(this.x);this.mode=mode
  this.core.call('new',{packs:[pack],land,setup:{id:'w',scenario:'s',mode,height:64,slots:2**40,stock:{},generator:{...WILD,seed}}})
  if(mode==='creative')this.core.call('give',{resource:WRENCH,amount:1})
 }
 get pages(){return this.x.memory.buffer.byteLength>>>16}
 look(session){ok(this.x.open_view_start(session)===0,'有世界就接得上视口')}
 say(commands){
  const bytes=new TextEncoder().encode(JSON.stringify(commands)),at=this.x.open_view_reserve(bytes.length)
  new Uint8Array(this.x.memory.buffer,at,bytes.length).set(bytes)
  return this.x.open_view_call()
 }
 ask(commands){ok(this.say(commands)===0,'命令应当认得：'+show(commands))}
 // 取到空为止，顺手记下最慢的一次。
 *packets(){
  for(let n,t=real();(n=this.x.open_view_next(clock))!==0;t=real()){
   this.slow=Math.max(this.slow??0,real()-t)
   if(n>0)yield new Uint8Array(this.x.memory.buffer,this.x.open_view_output(),n).slice().buffer
  }
 }
 // 从头接一个视口，把这些块和摘要整块取一遍：[块号 → 净荷, 摘要号 → 净荷, hello]。
 whole(session,blocks,tiles=[]){
  this.look(session)
  const got=[new Map(),new Map(),null]
  this.ask([{op:'fetch',gen:1,list:blocks.map(([a,b],i)=>[a,b,i+1])},{op:'tiles',gen:1,list:tiles.map(([l,a,b],i)=>[l,a,b,i+1])}])
  for(const buffer of this.packets())for(const p of unpack(buffer).parts){
   const v=new DataView(p.bytes.buffer,p.bytes.byteOffset)
   if(p.kind===BLOCKS)got[0].set([v.getInt32(0,true),v.getInt32(4,true)].join(),p.bytes)
   if(p.kind===TILES)got[1].set([v.getUint32(12,true),v.getInt32(0,true),v.getInt32(4,true)].join(),p.bytes)
   if(p.kind===JSONS&&json(p.bytes).type==='hello')got[2]=json(p.bytes)
  }
  ok(got[0].size===blocks.length&&got[1].size===tiles.length&&got[2],'整块取应当一次答全')
  return got
 }
}
// 几份世界收同样的命令，答复也要一样。拒绝不算错，返回拒绝的原因。
function tell(worlds,op,args){
 const replies=worlds.map(w=>{try{return [w.core.call(op,args)]}catch(e){if(!e.code)throw e;return e.code}})
 for(const r of replies)same(r,replies[0],op)
 return replies[0]
}

// 画面的替身：块表是真的，模型只有一个方块，地面和远景只记数。
const cube=new T.BoxGeometry(),paint=new T.MeshBasicMaterial(),models={depth:paint,rock:()=>({geometry:cube,material:paint,rock:true}),tile:()=>({geometry:cube,material:paint}),unit:()=>'item'}
function screen(layers,kinds,x,y){
 const space=Object.assign(endless(layers),{x,y}),chunks=new Chunks(new T.Scene(),space,registry,models,{kinds}),tiles=new Map(),slots=new Set()
 return {
  space,chunks,wide:40,zoom:3,state:{far:false,layer:0,above:true},draw(){},list:[],flows(l){this.list=l},
  soil:{slots,add(slot){slots.add(slot);return 1e5},drop(slot){slots.delete(slot)}},
  far:{tiles,add(k,l,a,b,map){tiles.set(k,{map})},drop(k){tiles.delete(k)},wait(){}},
  unit(){return this.zoom},
  cover(){const w=this.state.far?240/this.zoom:this.wide;return [space.x-w,space.y-w,space.x+w,space.y+w]},
  sees(a,b,c,d){const [x0,y0,x1,y1]=this.cover();return a<=x1&&c>=x0&&b<=y1&&d>=y0},
 }
}
// 一块在块表里的全部内容，写成能比的样子。
function shot(chunks,x,y){
 const b=chunks.block(x,y),at=i=>chunks.point(i).join(),cells=[],rocks=[]
 b.layers.forEach((l,z)=>l?.cells.forEach((id,k)=>{if(id)cells.push([z,k,id,at(l.owner[k]),l.rots[k],l.links[k]].join())}))
 b.rocks.forEach((r,z)=>r?.forEach((v,k)=>{if(v)rocks.push([z,k,v===255?v:chunks.rocky[v].id].join())}))
 const things=[...b.things].map(key=>{
  const t=chunks.things.get(key),sides=m=>t.list.map(c=>[at(c),m.get(c)]).filter(e=>e[1])
  return [key[0]==='m'?key:'s',at(t.i),t.item.id,t.rot,t.sign??'',t.mask??'',t.bare??'',JSON.stringify([sides(chunks.hatches),sides(chunks.ports)])].join('#')
 })
 return {floor:[...b.floor].join(),rocks,cells,things:things.sort()}
}
// 一个客户端接一个世界。lose 是每包丢掉的机会（百分之几），late 是最多晚到多少毫秒，晚得不一样次序就乱。
async function client(world,{session=1,seed=1,lose=0,late=0,at:[x,y]=[0,0]}={}){
 const r=random(seed),out=[],wire=[],heard=[],self={lose,late,world,sent:0,lost:0,swapped:0,bytes:0,heard}
 const on=Object.fromEntries(['player','gather','detail'].map(k=>[k,m=>heard.push(m)]))
 const stream=createStream({send:c=>out.push(...c),registry,reg,tone:tones(reg),on})
 let last=0
 // Worker 的一轮：先听命令，再把能发的都发掉。
 self.serve=()=>{
  self.watch=out.findLast(m=>m.op==='watch')??self.watch
  if(out.length)world.ask(out.splice(0))
  for(const buffer of world.packets()){
   self.sent++;self.bytes+=buffer.byteLength
   if(self.sent>1&&r(100)<self.lose){self.lost++;continue}
   const due=clock+(self.late?r(self.late):0)
   if(due<last)self.swapped++
   last=Math.max(last,due);wire.push({due,buffer})
  }
 }
 // 过一帧。
 self.frame=()=>{
  pass(16)
  for(const list of [wire,bakes])for(let k=0;k<list.length;)if((list[k].due??list[k].at)<=clock){
   const [e]=list.splice(k,1);e.buffer?stream.packet(e.buffer):e.done()
  }else k++
  self.view?.state.arrive()
 }
 world.look(session);self.serve()
 for(const {buffer} of wire.splice(0))stream.packet(buffer)
 const {layers,kinds,tables}=await stream.opened
 self.view=screen(layers,kinds,x,y);self.stream=stream;self.tables=tables;self.kinds=kinds
 stream.attach(self.view)
 self.move=(x,y)=>{const {space,state}=self.view;state.leap(x,y);space.x=x;space.y=y;state.turned()}
 // 不再丢包，等到什么都不缺、最后的改动也核对过。
 self.settle=step=>{
  Object.assign(self,{lose:0,late:0})
  for(let n=0,quiet=0;quiet<260;n++){
   if(n>4000)throw Error('等不到补齐：还差 '+stream.waiting)
   step?.(n);self.serve();self.frame()
   quiet=wire.length||bakes.length||stream.waiting||[...stream.blocks.values()].some(h=>h.stale)||self.view.state.far&&[...self.view.far.tiles.keys()].some(k=>stream.tiles.get(k).stale)?0:quiet+1
  }
 }
 self.close=()=>{stream.close();bakes.length=0;self.serve();same([...world.packets()].length,0,'断开以后什么都不发')}
 return self
}
// 客户端手里的每一块和另一份世界里整块重取的一样，连同块表登记的台数。
function agree(c,twin,session){
 const held=[...c.stream.blocks.values()].map(h=>[h.x/BLOCK,h.y/BLOCK]),[blocks]=twin.whole(session,held),{x,y}=c.view.space
 const fresh=screen(64,c.kinds,x,y).chunks
 fresh.rocky=[null,...c.tables.spots]
 // 运转状态只管 watch 范围里的。
 const on=new Set(),all=new Set(),[x0,y0,x1,y1]=c.watch.rect
 for(const bytes of blocks.values()){
  const d=block(bytes,c.tables)
  fresh.load(d)
  if(d.x>=x0*BLOCK&&d.x<=x1*BLOCK&&d.y>=y0*BLOCK&&d.y<=y1*BLOCK)for(const m of d.machines){all.add(m.id);if(m.running)on.add(m.id)}
 }
 for(const [a,b] of held){
  const [got,want]=[c.view.chunks,fresh].map(t=>shot(t,a*BLOCK,b*BLOCK))
  for(const k of Object.keys(want))if(show(got[k])!==show(want[k])){
   const [g,w]=[got[k],want[k]].map(v=>Array.isArray(v)?v:[v])
   throw Error(`块 ${a},${b} 的 ${k} 不同：多了 ${show(g.filter(e=>!w.includes(e)).slice(0,5))}，少了 ${show(w.filter(e=>!g.includes(e)).slice(0,5))}`)
  }
 }
 const count=t=>[Array.from(t.tally,n=>n||0).join().replace(/(,0)+$/,''),Array.from(t.built,n=>n||0).join().replace(/(,0)+$/,'')]
 same(count(c.view.chunks),count(fresh),'台数和各层的格数')
 return {held,on,all}
}

const tests={
 // 生成器的固定向量在 WASM 里重算，原生的一遍在 tests/open_gen.rs。
 gen(){
  execFileSync(process.execPath,['scripts/core.js','rustc','--locked','--release','-p','sim-core','--example','terrain','--target','wasm32-unknown-unknown','--target-dir','target/open-view','--','-C','link-arg=--export=vectors'],{stdio:['ignore','ignore','inherit'],cwd:new URL('..',import.meta.url)})
  const r=new WebAssembly.Instance(new WebAssembly.Module(read('target/open-view/wasm32-unknown-unknown/release/examples/terrain.wasm')),{}).exports.vectors()
  ok((r&65535)>0&&r>>>16===(r&65535),`生成器在 WASM 里应当和原生相同：${r>>>16}/${r&65535}`)
  console.log('生成器：'+(r&65535)+' 块固定向量在 WASM 里和原生逐字节相同')
 },
 // 同一片地、同样的机器和管道，假数据源和核心各编一遍。
 async fake(){
  const X=-96,N=192,fake=createFake(reg),{tables}=fake,legend={},rows=[],spots=[]
  tables.floors.forEach((id,k)=>legend[String.fromCharCode(97+k)]=id)
  // 假数据源的东西都从它编出来的块里读，读的办法和下面比较时是同一个。
  const span=[];for(let b=-3;b<3;b++)for(let a=-3;a<3;a++)span.push([a,b])
  const old=span.map(([a,b])=>layout(fake.block(a,b,1))),ores=new Map(),ground=new Set()
  for(const s of old.flatMap(l=>l.spots)){
   const size=reg.spots[tables.spots[s[3]]].size,cells=[]
   for(let j=0;j<size[1];j++)for(let i=0;i<size[0];i++)cells.push([s[0]+i,s[1]+j])
   if(!cells.every(c=>c.every(v=>v>=X&&v<X+N)))continue
   ores.set(s.slice(0,3).join(),s)
   for(const c of cells)ground.add(c.join())
  }
  for(let y=X;y<X+N;y++){
   let row=''
   for(let x=X;x<X+N;x++){
    const [f,k,h]=fake.column(x,y)
    row+=String.fromCharCode(97+f)
    for(let z=ground.has(x+','+y)?1:0;z<h;z++)spots.push([x-X+N*(y-X+N*z),tables.spots[k]])
   }
   rows.push(row)
  }
  for(const [x,y,z,k] of ores.values())spots.push([x-X+N*(y-X+N*z),tables.spots[k]])
  const world=new World('creative',{name:'fake',corner:[X,X],scenario:{size:[N,N,64],floor:{legend,rows},spots}})
  // 机器的 Id 由核心定，假数据源照着重建一遍。
  const list=[...new Map(old.flatMap(l=>l.machines).map(m=>[m.id,m])).values()],pipes=old.flatMap(l=>l.pipes)
  fake.edit({raze:fake.machines(X-99,X-99,X+N+99,X+N+99).map(m=>m[0])})
  const place=edits=>world.core.call('place',{edits,tool:WRENCH}),at=([x,y,z])=>({x,y,z}),id=p=>world.core.call('inspect',{at:at(p)}).id
  // 舱位开局就装好的核心自己会装，其余的按假数据源列的补上。
  const build=(p,kind,rot)=>{
   place([{at:at(p),id:tables.machines[kind],rot}])
   const m={id:id(p),x:p[0],y:p[1],z:p[2],rot,machine:tables.machines[kind],full:true}
   fake.edit({build:[m]})
   return m
  }
  const mount=m=>{
   for(const [dx,dy,dz,f,h] of fake.machines(m.x,m.y,m.x,m.y).find(r=>r[0]===m.id)[8])try{world.core.call('hatch',{at:at([m.x+dx,m.y+dy,m.z+dz]),face:f,hatch:tables.hatches[h-1],tool:WRENCH})}catch(e){if(!e.code)throw e}
  }
  for(const m of list){const [x,y,z]=m.at;if([x,y].every(v=>v>=X&&v<X+N-3))mount(build(m.at,m.kind,m.rot))}
  const inside=p=>p.slice(0,2).every(v=>v>=X&&v<X+N)
  for(const p of pipes.filter(p=>!inside(p)))throw Error('管道出了这片地：'+p)
  // 假数据源的管道有几格穿过矿和山，核心不让建，两边都不要。
  for(const [x,y,z,k,links] of pipes)try{place([{at:{x,y,z},id:tables.machines[k],links}])}catch(e){if(!e.code)throw e;fake.edit({lay:[[x,y,z,null,0]]})}
  const compare=(list,why)=>{
   const [blocks,tiles,hello]=world.whole(1,list,[[0,-1,-1],[0,0,0],[1,-1,-1]])
   for(const k of Object.keys(tables))same(hello[k],tables[k],'编号表 '+k)
   const sum={}
   for(const [a,b] of list){
    const [mine,theirs]=[layout(blocks.get(a+','+b)),layout(fake.block(a,b,mine_(blocks.get(a+','+b))))]
    for(const k of Object.keys(theirs)){same(mine[k],theirs[k],`${why}：块 ${a},${b} 的 ${k}`);if(Array.isArray(mine[k]))sum[k]=(sum[k]??0)+mine[k].length}
   }
   return [sum,tiles]
  }
  const mine_=bytes=>new DataView(bytes.buffer,bytes.byteOffset).getUint32(8,true)
  // 最外面一圈挨着图的边，假数据源那里还有地，不比。
  const inner=span.filter(([a,b])=>a>-3&&a<2&&b>-3&&b<2),[sum,tiles]=compare(inner,'整块')
  ok(sum.machines>8&&sum.pipes>60&&sum.spots>20&&sum.rocks>100,'这片地上什么都要有：'+show(sum))
  // 摘要：假数据源不画嵌在山里露着的矿，也不管层高，只比类别。
  let cells=0
  for(const [k,bytes] of tiles){
   const [l,a,b]=k.split(',').map(Number),theirs=fake.tile(l,a,b,1),step=2**l
   same([...bytes.subarray(0,8),...bytes.subarray(12,16)],[...theirs.subarray(0,8),...theirs.subarray(12,16)],'摘要的开头')
   same(bytes.length,theirs.length,'摘要的长度')
   for(let i=0;i<SIDE*SIDE;i++){
    const at=16+4*i,[m,t]=[bytes,theirs].map(b=>[...b.subarray(at,at+4)]),x=(a*SIDE+i%SIDE)*step,y=(b*SIDE+Math.floor(i/SIDE))*step
    if([x,y].some(v=>v<X||v+step>X+N)||m[3]>=16&&t[3]!==m[3])continue
    same([m[0],m[1],m[3],m[3]===2||m[3]===3||!m[3]?m[2]:0],[t[0],t[1],t[3],t[3]===2||t[3]===3||!t[3]?t[2]:0],`${k} 档摘要的 ${x},${y}`)
    cells++
   }
  }
  ok(cells>8000,'摘要比到的采样太少：'+cells)
  // 同一批改动，两边各发一条 patch。
  const got=[]
  const send=fake.connect(b=>got.push(...unpack(b).parts))
  world.look(1)
  const ask=[{op:'watch',gen:1,lod:'near',rect:[-2,-2,1,1],z:[0,63]},{op:'fetch',gen:1,list:inner.map(([a,b],i)=>[a,b,i+1])}]
  send(ask);world.ask(ask);for(const b of world.packets())b
  await null
  const patches=async()=>{
   await null;pass(60)
   const mine=[...world.packets()].flatMap(b=>unpack(b).parts),of=l=>l.splice(0).filter(p=>p.kind===JSONS).map(p=>json(p.bytes)).filter(m=>m.type==='patch')
   return [of(mine),of(got)]
  }
  const norm=p=>{
   const sort=l=>(l??[]).map(v=>JSON.stringify(v)).sort()
   return {keys:Object.keys(p).filter(k=>!Array.isArray(p[k])||p[k].length).sort().join(),blocks:sort(p.blocks.map(b=>b.slice(0,3))),
    set:sort(p.set?.map(m=>[...m.slice(0,7),m[7]&2,m[8].map(f=>f.slice(0,5))])),gone:sort(p.gone),pipes:sort(p.pipes),air:sort(p.air),bare:sort(p.bare)}
  }
  await patches()
  const both=async(what,f)=>{f();const [mine,theirs]=await patches();same(mine.length,1,what);same(norm(mine[0]),norm(theirs.reduce((a,b)=>({...a,...b,set:b.set})) ),what)}
  let m
  await both('建一台跨四块的机器',()=>{m=build([-2,-1,20],tables.machines.indexOf('base:miner'),1)})
  await both('铺管',()=>{
   const lay=[[31,-1,20,PIPE,1],[32,-1,20,PIPE,4]].map(([x,...r])=>[x-32,...r].map((v,i)=>i===1?v-8:v))
   place(lay.map(([x,y,z,id,links])=>({at:{x,y,z},id,links})));fake.edit({lay})
  })
  await both('拆机器',()=>{place([{at:at([-2,-1,20]),id:null}]);fake.edit({raze:[m.id]})})
  // 挖开山，直到露出一处埋着的矿。
  const hid=fake.buried(-60,-60,59,59).filter(([x,y,k])=>ores.has([x,y,0].join()))
  ok(hid.length,'这片地里应当埋着矿')
  let bared=false
  dig:for(const [x,y,k] of hid){
   // 从最近的露天处一格一格挖过去。
   const size=reg.spots[k].size,open=([a,b])=>!fake.column(a,b)[2]||dug.has(a+','+b),dug=new Set(),from=new Map(),queue=[]
   for(let j=0;j<size[1];j++)for(let i=0;i<size[0];i++){queue.push([x+i,y+j]);from.set([x+i,y+j].join(),null)}
   let end
   for(const c of queue){
    if(open(c)){end=c;break}
    for(const [p,q] of [[1,0],[-1,0],[0,1],[0,-1]]){const n=[c[0]+p,c[1]+q];if(!from.has(n.join())&&!(ground.has(n.join())&&fake.column(...n)[2])&&Math.max(...n.map(Math.abs))<62){from.set(n.join(),c);queue.push(n)}}
   }
   for(let c=end&&from.get(end.join());c&&from.get(c.join());c=from.get(c.join())){
    const [a,b]=c
    await both('挖 '+c,()=>{
     world.core.call('gather',{at:{x:a,y:b,z:0},tool:WRENCH})
     for(let n=0;world.core.call('player').gathering;n++){ok(n<100,'挖不完');world.core.call('step',{ticks:1})}
     fake.edit({dig:[[a,b,0]]})
    })
    dug.add(a+','+b)
   }
   if(end){bared=!fake.buried(x,y,x,y).some(h=>h[0]===x&&h[1]===y);if(bared)break dig}
  }
  ok(bared,'应当挖出了埋着的矿')
  compare(inner,'改过以后')
  fake.stop()
  console.log(`和 fake.js 对照：${inner.length} 块、摘要 ${cells} 个采样、增量的布局和内容都相同（${show(sum)}）`)
 },
 // 随便建、拆、采、装舱室，边平移边跳，包会丢会乱。最后客户端和另一份从没接过这条视口的世界整块重取的相同。
 async play(){
  const seeds=process.env.SEED?[Number(process.env.SEED)]:[1,2,3,4],total={}
  for(const seed of seeds)for(const mode of ['creative','sandbox']){
   const [lose,late]=[[0,0],[8,180],[0,180],[8,0]][seed%4],clean=!lose&&!late,world=new World(mode),twin=new World(mode),both=[world,twin],r=random(seed*97+(mode==='sandbox'))
   const c=await client(world,{seed,lose,late}),{view,stream}=c,{space,chunks}=view
   const near=(n=40)=>[space.x-n+r(2*n),space.y-n+r(2*n)],did={},count=(op,x)=>{const k=op+(Array.isArray(x)?'':' '+x);did[k]=(did[k]??0)+1;return Array.isArray(x)}
   const kinds=pack.machines.filter(m=>!m.pipe).map(m=>m.id),standing=()=>[...chunks.things].filter(([k,t])=>k[0]==='m'&&chunks.point(t.i)[2]<50).map(([,t])=>t)
   const acts={
    build(){const [x,y]=near();return ['place',{edits:[{at:{x,y,z:r(3)},id:r(3)?kinds[r(kinds.length)]:r(2)?'base:press':'base:kiln',rot:r(4)}]}]},
    // 压在块角上。
    corner(){const [x,y]=near().map(v=>snap(v)-1);return ['place',{edits:[{at:{x,y,z:8+r(3)},id:r(2)?'base:miner':'base:crusher',rot:r(4)}]}]},
    pipes(){const [x,y]=near(),z=r(3),n=2+r(30);return ['place',{edits:Array.from({length:n},(_,i)=>({at:{x:x+i,y,z},id:PIPE,links:(i?4:0)|(i<n-1?1:0)}))}]},
    link(){const [x,y]=near();for(const [,[px,py,pz]] of pipes(x,y))return ['place',{edits:[{at:{x:px,y:py,z:pz},id:PIPE,links:r(16)}]}]},
    raze(){const l=standing();if(!l.length)return;const [x,y,z]=chunks.point(l[r(l.length)].i);return ['place',{edits:[{at:{x,y,z},id:null}]}]},
    cut(){const [x,y]=near();for(const [,[px,py,pz]] of pipes(x,y))return ['place',{edits:[{at:{x:px,y:py,z:pz},id:null}]}]},
    hatch(){
     const id=r(2)?'base:item_in':'base:item_out',empty=chunks.free(id),full=[...chunks.hatches].flatMap(([i,l])=>l.map((h,f)=>h&&[i,f]).filter(Boolean))
     const l=r(3)?empty:full;if(!l.length)return
     const [i,face]=l[r(l.length)],[x,y,z]=chunks.point(i);return ['hatch',{at:{x,y,z},face,hatch:l===empty?id:null}]
    },
    stop(){const l=standing();if(!l.length)return;const [x,y,z]=chunks.point(l[r(l.length)].i);return ['stop',{at:{x,y,z},stopped:!!r(2)}]},
    // 看见什么采什么，多半是山。
    gather(){
     const [x,y]=near();let best,least=1e9
     for(const b of chunks.blocks.values())b.rocks.forEach((l,z)=>l?.forEach((v,k)=>{
      const u=k%34-1,w=Math.floor(k/34)-1,d=Math.abs(b.x+u-x)+Math.abs(b.y+w-y)+z
      if(v&&v<255&&u>=0&&w>=0&&u<32&&w<32&&d<least&&chunks.open(b,u,w,z)){least=d;best={x:b.x+u,y:b.y+w,z}}
     }))
     if(best)return ['gather',{at:best,tool:WRENCH}]
    },
    pick(){const l=[...chunks.things.values()].filter(t=>t.bare);if(!l.length)return;const [x,y,z]=chunks.point(l[r(l.length)].i);return ['gather',{at:{x,y,z},tool:WRENCH}]},
    undo(){return ['undo',{}]}
   }
   const pipes=function*(x,y){for(const b of chunks.near(x,y,32))for(let z=0;z<3;z++)for(let k=0;k<1024;k++)if(b.layers[z]?.cells[k]&&registry[b.layers[z].cells[k]].pipe&&!r(6))yield [0,[b.x+k%32,b.y+(k>>5),z]]}
   const names=Object.keys(acts),act=()=>{
    const name=names[r(names.length)],cmd=acts[name]()
    if(cmd)count(name,tell(both,cmd[0],{...cmd[1],...mode==='creative'&&{tool:WRENCH}}))
   }
   // 一处一直开着的炉子和一条一直走货的管。
   const furnace={x:-3,y:4,z:Z-4},belt=[...Array(40)].map((_,i)=>({at:{x:i-20,y:5,z:Z},id:PIPE,links:5}))
   tell(both,'place',{edits:[{at:furnace,id:'base:furnace'},{at:{x:-21,y:5,z:Z},id:CHEST},{at:{x:20,y:5,z:Z},id:CHEST},...belt]})
   let arrows=0,ran=0
   const turn=n=>{
    if(mode==='creative'&&n%40===0){
     for(const id of ['base:ore','base:log'])tell(both,'give',{resource:id,amount:99})
     for(const id of ['base:ore','base:log'])tell(both,'put',{at:furnace,resource:id,amount:9})
     tell(both,'put',{at:{x:-21,y:5,z:Z},resource:'base:ore',amount:60});tell(both,'take',{at:{x:20,y:5,z:Z},resource:'base:ore',amount:60})
    }
    tell(both,'step',{ticks:1});c.serve()
    for(let k=0;k<3;k++)c.frame()
    arrows=Math.max(arrows,view.list.length/2);ran=Math.max(ran,stream.running.size)
   }
   for(let n=0;n<900;n++){
    if(n%3===0)act()
    if(n%25===0)c.move(space.x+r(40)-20,space.y+r(40)-20)
    // 跳到块角、负坐标、坐标的两头，再跳回来；中间看一眼远景。
    if(n%150===149)c.move(...[[0,0],[-64,-64],[3000,-5000],[-(2**31)+20,2**31-40],[-33,31]][r(5)])
    if(n%220===100)Object.assign(view.state,{far:true}),view.zoom=[3,1.5,.75][r(3)],view.state.turned()
    if(n%220===130)Object.assign(view.state,{far:false}),view.state.turned()
    turn(n)
   }
   c.move(0,0);for(let n=0;n<40;n++)turn(n)
    c.settle()
   const {on,all,held}=agree(c,twin,1)
   // 运转状态和「摘要旧了」都只说一次变化，丢了或乱了次序就对不上，所以只在包按次序到齐的几遍比。
   if(clean)for(const id of all)same(stream.running.has(id),on.has(id),id+' 的运转状态')
   same(world.core.call('digest'),twin.core.call('digest'),'看着的世界和没人看的世界')
   // 远景同样：取来的摘要和重取的相同，旧了的都换过。
   Object.assign(view.state,{far:true});view.zoom=1.5;view.state.turned();c.settle()
   const keys=[...stream.tiles.keys()].map(k=>k.split(',').map(Number)).filter(k=>!stream.tiles.get(k.join()).stale),[,tiles]=twin.whole(2,[],keys)
   const {tile}=await import('../src/render/wire.js'),tone=tones(reg)
   if(clean)for(const k of keys)ok(Buffer.compare(Buffer.from(stream.tiles.get(k.join()).rgba),Buffer.from(tile(tiles.get(k.join()),c.tables,tone).rgba))===0,'摘要 '+k+' 和重取的不同')
   ok(keys.length>8,'远景应当有摘要')
   if(lose)ok(c.lost>20&&stream.stats.gaps>0,'应当丢过包、断过版本')
   if(late)ok(c.swapped>20,'应当乱过次序')
   const n=Object.values(did).reduce((a,b)=>a+b,0),good=names.map(k=>k+' '+(did[k]??0))
   for(const k of names)total[k]=(total[k]??0)+(did[k]??0)
   if(mode==='creative'){ok(arrows>=40,'管道上应当有货在走：'+arrows);ok(ran>0,'炉子应当开过');ok(['player','gather'].every(t=>c.heard.some(m=>m.type===t)),'库存和采集应当说过')}
   console.log(`种子 ${seed} ${mode}：${n} 条命令（成了 ${good.join('、')}），${c.sent} 包，丢 ${c.lost}，乱 ${c.swapped}，断 ${stream.stats.gaps}，装入 ${stream.stats.installed} 块，最后 ${held.length} 块${clean?`、${keys.length} 片摘要、运转状态`:''}与重取相同`)
   c.close()
  }
  if(seeds.length>1)for(const k of Object.keys(total))ok(total[k]>4,k+' 几乎没成过：'+show(total))
 },
 // 存档在途、取整个世界的途中，视口照样答，几个接口互不打扰。
 async save(){
  const world=new World(),plain=new World(),both=[world,plain]
  const c=await client(world,{seed:5}),edits=[]
  for(let i=0;i<3000;i++)edits.push({at:{x:2*(i%60)-60,y:2*Math.floor(i/60)-50,z:30},id:CHEST})
  tell(both,'place',{edits})
  const lines=w=>{const list=[];for(let b;(b=w.core.encode(4<<10)).length;){list.push(Buffer.from(b));if(w===world){c.serve();c.frame()}}return Buffer.concat(list)}
  tell(both,'initial',{epoch:'1',request:'1'})
  // 冻结之后世界接着变，编出来的还是冻结那时的。
  tell(both,'place',{edits:edits.slice(0,500).map(e=>({...e,id:null})),tool:WRENCH})
  ok(Buffer.compare(lines(world),lines(plain))===0,'冻结的一批应当逐字节相同')
  const all=w=>{w.core.call('dump');const list=[];for(let b;(b=w.core.dump(4<<10)).length;){list.push(Buffer.from(b));if(w===world){c.serve();c.frame();c.move(list.length%50,0)}}return Buffer.concat(list)}
  ok(Buffer.compare(all(world),all(plain))===0,'从内存取的世界应当逐字节相同')
  c.settle();agree(c,plain,1)
  same(world.core.call('digest'),plain.core.call('digest'),'看着和不看')
  // 换了世界，旧的视口不再答话，要另接一个。
  const x=world.x;x.open_drop()
  world.core.call('new',{packs:[pack],setup:{id:'v',scenario:'s',mode:'sandbox',height:64,slots:9,stock:null,generator:WILD}})
  same([world.say([]),x.open_view_next(clock)],[-1,0],'换了世界之后')
  same([world.look(2),world.say([]),x.open_view_next(clock)>0],[undefined,0,true],'重新接上之后')
  for(const bad of [[{op:'look'}],{op:'close'},[{op:'watch',gen:1}]])same(world.say(bad),-1,'认不得的命令')
  const none=new WebAssembly.Instance(code,{}).exports
  same([none.open_view_start(1),none.open_view_next(0)],[-1,0],'没有世界时')
  console.log('存档编码和从内存导出的途中视口照常，编出的字节不变；换世界后要重新接')
 },
 // 走过一万块，中间不停地取，内存不再涨。
 async walk(){
  const world=new World(),list=[]
  world.look(1);for(const b of world.packets())b
  let pages=0,early=0,blocks=0
  for(let n=0;n<10000;n+=20){
   const row=Array.from({length:20},(_,i)=>[n+i-5000,Math.floor(n/100)%7,n+i+1])
   world.ask([{op:'watch',gen:1,lod:'near',rect:[n-5000,0,n-4980,6],z:[0,63]},{op:'fetch',gen:1,list:row}])
   for(const b of world.packets())blocks+=unpack(b).parts.filter(p=>p.kind===BLOCKS).length
   world.ask([{op:'drop',list:row.map(r=>r.slice(0,2))}]);pass(50)
   if(n===2000)early=world.pages
   pages=world.pages
  }
  same(blocks,10000,'走过的块');same(pages,early,'走过两千块之后 WASM 的页数')
  console.log(`走过 ${blocks} 块：WASM 内存停在 ${(pages/16).toFixed(1)} MB`)
 },
 // 不断言快慢，只报数。
 async cost(){
  const world=new World('sandbox'),times=(n,f)=>{const l=[];for(let k=0;k<n;k++){const t=real();f(k);l.push(real()-t)}l.sort((a,b)=>a-b);return `中位 ${l[n>>1].toFixed(3)}，最慢 ${l.at(-1).toFixed(3)} 毫秒`}
  let req=0
  const fetch=(w,a,b)=>{w.ask([{op:'fetch',gen:1,list:[[a,b,++req]]}]);for(const p of w.packets())p}
  const rocky=(a,b)=>{world.ask([{op:'fetch',gen:1,list:[[a,b,++req]]}]);let n=0;for(const p of world.packets())for(const q of unpack(p).parts)if(q.kind===BLOCKS){const v=new DataView(q.bytes.buffer,q.bytes.byteOffset),at=v.getUint32(16,true);if(at)for(let k=0;k<34*34;k++)n+=q.bytes[at+k]>0}return n}
  world.look(1)
  const plain=[],hills=[]
  for(let k=0;plain.length<100||hills.length<100;k++){const p=[k%60-30,10+Math.floor(k/60)],n=rocky(...p);if(n<60&&plain.length<100)plain.push(p);if(n>500&&hills.length<100)hills.push(p)}
  for(const [name,list] of [['空地',plain],['山地',hills]]){
   const fresh=new World('sandbox');fresh.look(1);for(const p of fresh.packets())p
   // 先跑热。
   for(let k=0;k<200;k++)fetch(fresh,k-5000,0)
   console.log(`${name}一块：头一次 ${times(100,k=>fetch(fresh,...list[k]))}；地形已在缓存里 ${times(100,k=>fetch(fresh,...list[k]))}`)
  }
  for(const l of [0,1,2]){
   const fresh=new World('sandbox');fresh.look(1);for(const p of fresh.packets())p
   const tile=k=>{fresh.ask([{op:'tiles',gen:1,list:[[l,40+k,7,++req]]}]);for(const p of fresh.packets())p}
   for(let k=0;k<10;k++)tile(50+k)
   fresh.slow=0
   console.log(`第 ${l} 档摘要一片：${times(20,tile)}，其中一步最慢 ${fresh.slow.toFixed(3)} 毫秒`)
  }
  for(const side of [10,100]){
   const w=new World('sandbox')
   for(let j=0;j<side;j++)w.core.call('place',{edits:Array.from({length:side},(_,i)=>[CHEST,PIPE,PIPE].map((id,k)=>({at:{x:3*i-150+k,y:3*j-150,z:40},id,links:k?5:0}))).flat()})
   w.look(1);w.ask([{op:'watch',gen:1,lod:'near',rect:[-5,-5,-4,-4],z:[0,63]}]);for(const p of w.packets())p
   w.core.call('step',{ticks:100})
   const block=times(200,k=>fetch(w,-4+k%3,-4+Math.floor(k/3)%3)),idle=times(2000,()=>{clock+=.01;w.core.call('step',{ticks:1});for(const p of w.packets())p}),bare=(()=>{const v=new World('sandbox');return times(2000,()=>v.core.call('step',{ticks:1}))})()
   const patch=times(200,k=>{pass(50);w.core.call(k%2?'undo':'place',{edits:[{at:{x:-149,y:-150,z:41},id:PIPE}]});for(const p of w.packets())p})
   console.log(`${side*side} 台机器：一块 ${block}；静止的一 Tick 连取包 ${idle}（空世界不接视口 ${bare}）；改一格连增量 ${patch}`)
  }
 },
}
// 照协议把一块拆成各段，除了各表之间的次序和占不满的补齐，什么都要对得上；返回的内容排过序。
function layout(bytes){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length),u32=a=>v.getUint32(a,true),i32=a=>v.getInt32(a,true),u16=a=>v.getUint16(a,true),n=34*34
 let end=64
 const section=(at,size,what)=>{same(at,end,what+'的位置');for(end+=size;end%4;end++)same(bytes[end],0,what+'后面的补齐')}
 section(u32(12),38*38,'地板')
 const rocky=u32(16)
 if(rocky)section(rocky,2*n,'岩体')
 const odd=[],spots=[],machines=[],pipes=[],solid=new Map()
 const at=u32(20),count=u32(24);section(at,4*count,'例外')
 if(rocky)for(let k=0;k<n;k++)for(let z=0;z<bytes[rocky+n+k];z++)solid.set(k+','+z,bytes[rocky+k])
 for(let k=0;k<count;k++){const a=at+4*k;odd.push(a);bytes[a+3]?solid.set(u16(a)+','+bytes[a+2],bytes[a+3]):solid.delete(u16(a)+','+bytes[a+2])}
 let a=u32(28);section(a,16*u32(32),'资源点')
 for(;a<end;a+=16){same([...bytes.subarray(a+13,a+16)],[0,0,0],'资源点的补零');spots.push([i32(a),i32(a+4),u16(a+8),u16(a+10),bytes[a+12]])}
 a=u32(36);same(a,end,'机器的位置')
 for(let k=u32(40);k--;){
  const faces=[],m=a
  for(let j=bytes[m+23],f=m+24;j--;f+=8)faces.push([...bytes.subarray(f,f+4),u16(f+4)].join())
  machines.push({id:String((BigInt(u32(m+4))<<32n)|BigInt(u32(m))),at:[i32(m+8),i32(m+12),u16(m+16)],kind:u16(m+18),rot:bytes[m+20],mask:bytes[m+21],flags:bytes[m+22]&2,faces:faces.sort()})
  a+=24+8*bytes[m+23]
 }
 end=a;a=u32(44);section(a,8*u32(48),'管道')
 for(;a<end;a+=8){const c=u16(a);same(bytes[a+7],0,'管道的保留');pipes.push([i32(0)*32+c%32,i32(4)*32+(c>>5),u16(a+2),u16(a+4),bytes[a+6]])}
 same(end,bytes.length,'一块的长度');same([u32(52),u32(56),u32(60)],[0,0,0],'块头的保留')
 const sort=l=>l.sort((p,q)=>JSON.stringify(p)<JSON.stringify(q)?-1:1)
 return {head:[i32(0),i32(4)].join(),floor:[...bytes.subarray(64,64+38*38)].join(),rocks:[...solid].map(e=>e.join()).sort(),spots:sort(spots),machines:sort(machines),pipes:sort(pipes)}
}

const names=process.argv.slice(2)
for(const k of names)ok(tests[k],'没有这一项：'+k+'。有 '+Object.keys(tests).join('、'))
for(const k of names.length?names:Object.keys(tests))await tests[k]()
