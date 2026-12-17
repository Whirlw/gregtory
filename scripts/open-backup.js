// 留档、导入导出和玩法命令，真实的 WASM 世界接上内存盘。由 open.js 调用，也能单独跑。
import {Core} from '../src/runtime/open.js'
import {Shelf,save,toBlob} from '../src/runtime/backup.js'
import {pack,peek,unpack} from '../src/runtime/file.js'
import {Disk} from '../src/runtime/store/memory.js'
import {canonical,decode,encode} from '../src/runtime/store/codec.js'
import {MARKS} from '../src/runtime/store/keep.js'
import {Air,collect,fails,join,ok,same} from './store-kit.js'
import {ALL,DB,isTx,num,opened,state,stop} from './store-window.js'
import {SCENE,act,onward,setup} from './open-kit.js'
import {bare,core,create,game,json,next,packs,reopen,trace,until} from './open-window.js'
const full=[json('public/mods/base.json'),json('public/mods/demo.json')],start=json('public/start.json')
const land={name:'start',scenario:start,corner:[-32,-32]},OPENING={packs:full,scenario:'start',slots:60,land}
const scenarios={yard:{slots:SCENE.slots},start:{slots:60,land}}
const rowsOf=text=>text.split('\n').slice(0,-1).map(l=>{const [k,,v]=JSON.parse(l);return [k,v]})
// 世界 ID 和修订以外，逐字节相同。
const strip=text=>rowsOf(text).map(([k,v])=>{if(k==='world')delete v.id;return canonical([k,v])}).join('\n')
const inside=async file=>{const parts=[];for await(const b of unpack(file,await peek(file)))parts.push(b);return decode(join(parts))}
const stored=async(disk,world='w')=>{const s=opened(disk);try{return (await collect(f=>s.records(world,{},f))).text}finally{stop(s)}}
const shelf=disk=>new Shelf({store:opened(disk),core})
// 把文件里的记录换个世界 ID，直接载入一个没有存储的世界：导入的世界走多久都该和它一样。
const twin=(text,id,options)=>{
 const c=core()
 c.feed(encode(text.split('\n').slice(0,-1).map(l=>{const [k,r,v]=JSON.parse(l);if(k==='world')v.id=id;return canonical([k,r,v])+'\n'}).join('')))
 c.call('load',options)
 return c
}

async function roundtrip(){
 const disk=new Disk(),g=await create(disk),away=new Disk()
 for(const s of trace.steps.slice(0,12))await act(g,s)
 // 导出的是调用的那一刻，边写边玩：写的时候世界走了几步、存了几批。
 const then=g.digest()
 let n=0
 const slow=()=>{const b=toBlob();return {...b,async write(x){await b.write(x);if(n++<5){g.step(7);await g.save()}}}}
 const out=await g.export({open:slow})
 ok(n>2&&g.digest()!==then,'导出的时候世界在走')
 same([out.memory,out.complete,out.lost,state(disk).head.exports],[false,true,null,{}],'导出')
 const text=await inside(out.file)
 const c=core();c.feed(encode(text));c.call('load',{packs,...SCENE})
 same(c.call('digest'),then,'文件里是导出那一刻的世界')
 // 到另一台设备上导入。
 const there=shelf(away),made=await there.import(out.file,{packs,scenarios})
 ok(strip(await stored(away,made.world))===strip(text),'导入以后的记录')
 const b=game(away)
 await b.open(made.world,{packs,...SCENE})
 const t=twin(text,made.world,{packs,...SCENE})
 same(b.digest(),t.call('digest'),'打开导入的世界')
 same([await onward(b),await onward(bare(t)),await onward(bare(c))],[600,600,600],'都走满了')
 same(b.digest(),t.call('digest'),'再走 600 Tick')
 await b.save()
 // 原来那个也走 600 Tick：除了 ID 全一样。
 const left=await create(new Disk())
 left.kill()
 c.call('initial',{epoch:'1',request:'1'})
 const parts=[];for(let p;(p=c.encode(8192)).length;)parts.push(p.slice())
 ok(strip(decode(join(parts)))===strip(await stored(away,made.world)),'和原来的世界走得一样')
 await b.close()
 // 浏览器没有 CompressionStream 时不压缩，有的浏览器照样读得了。
 const had=globalThis.CompressionStream
 delete globalThis.CompressionStream
 let plain
 try{plain=await g.export()}finally{globalThis.CompressionStream=had}
 same((await peek(plain.file)).gzip,false,'没有压缩')
 const again=await there.import(plain.file,{packs,scenarios})
 ok(again.world!==made.world&&plain.file.size>out.file.size,'再导入一次')
 there.close();g.kill()
 console.log(`导出再导入：记录逐字节相同，再走 600 Tick 摘要相同，导出时照常玩（${(+out.raw/1024).toFixed(0)} KB 压到 ${(out.file.size/1024).toFixed(0)} KB）`)
}

// 规则一侧真的认得出哪样不对。
async function refused(){
 const disk=new Disk(),g=await create(disk)
 for(const s of trace.steps.slice(0,9))await act(g,s)
 const {file}=await g.export(),text=await inside(file),s=shelf(disk)
 const other=structuredClone(packs[0])
 other.recipes[0].duration_ticks++
 const why=async(p,want,what)=>{const e=await fails(p,'incompatible',what);same([e.why,!!e.about],[want,true],what)}
 await why(s.import(file,{packs:[other],scenarios}),'content','内容包变了')
 await why(s.import(file,{packs,scenarios:{start:scenarios.start}}),'scenario','不认识的场景')
 // 改几个字再装成摘要正确的文件。
 const edit=async change=>{
  const rows=text.split('\n').slice(0,-1).map(l=>JSON.parse(l))
  change(new Map(rows.map(r=>[r[0],r[2]])))
  const t=rows.map(r=>canonical(r)+'\n').join(''),out=toBlob()
  await pack(async c=>{await c(encode(t));return {tick:rows.at(-1)[2].tick,count:String(rows.length)}},b=>out.write(b))
  return out.done()
 }
 await why(s.import(await edit(r=>{r.get('world').rules=99}),{packs,scenarios}),'version','规则版本')
 await why(s.import(await edit(r=>{r.get('world').generator.id='别的'}),{packs,scenarios}),'generator','生成器')
 const machine=await fails(s.import(await edit(r=>{r.get([...r.keys()].find(k=>k.startsWith('machine/'))).rot=9}),{packs,scenarios}),'record','不合规矩的记录')
 ok(machine.key.startsWith('machine/'),'指出是哪条')
 same((await s.list()).map(w=>w.world),['w'],'一个都没有建')
 s.close();g.kill()
 console.log('导入时规则一侧拒绝：内容包、场景、规则版本、生成器、不合规矩的记录，都说得出是哪一项')
}

// 停下、丢了写权、只读、存不进去的时候，都导得出来。
async function stuck(){
 const open=async()=>{const disk=new Disk(),air=new Air(),g=await create(disk,{air});for(const s of trace.steps.slice(0,5)){await act(g,s);await g.save()}return {disk,air,g}}
 const loads=async(file,digest,what)=>{const c=core();c.feed(encode(await inside(file)));c.call('load',{packs,...SCENE});same(c.call('digest'),digest,what)}
 {
  // 盘满，连固定点都写不进去。
  const {disk,g}=await open(),was=g.digest()
  disk.full='write'
  const a=await g.export()
  same([a.memory,a.complete],[false,true],'盘满时导出')
  await loads(a.file,was,'盘满时导出')
  g.step(9)
  // 从内存导出的时候世界停住，不然写出来的前后不是同一刻。
  let held=null
  const b=await g.export({open:()=>{const o=toBlob();return {...o,async write(x){held??=await fails((async()=>g.step(1))(),'busy','导出时停住');await o.write(x)}}}})
  same([b.memory,b.complete,!!held],[true,true,true],'有没存进去的')
  await loads(b.file,g.digest(),'有没存进去的')
  disk.full=null
  await g.save()
  same((await g.export()).complete,true,'腾出地方以后')
  g.kill()
 }
 {
  // 被接管，没存进去的变化也想留下。
  const {disk,air,g}=await open(),saved=g.digest()
  g.step(9)
  const b=game(disk,{air})
  await b.open('w',{packs,...SCENE,force:true,expect:'1'})
  await until(()=>g.state.fault==='lost','被接管')
  const a=await g.export()
  same([a.memory,a.complete,g.state.fault],[true,true,'lost'],'被接管以后导出')
  await loads(a.file,g.digest(),'被接管以后导出')
  const c=game(disk,{air})
  same((await c.open('w',{packs,...SCENE})).writing,false,'只读')
  await loads((await c.export()).file,saved,'只读时导出')
  await fails((async()=>c.command('give',{resource:'mini:ore',amount:1}))(),'readonly','只读不能改')
  ok(c.query('player')&&c.query('inspect',{id:'1'}),'只读能看')
  g.kill();b.kill();c.kill()
 }
 {
  // 规则一侧中途停下：内存不能信了，从库里导出。
  const {g}=await open(),saved=g.digest(),call=Core.prototype.call
  g.step(9)
  Core.prototype.call=()=>{throw new WebAssembly.RuntimeError('unreachable')}
  try{(()=>{try{g.step(1)}catch{}})()}finally{Core.prototype.call=call}
  same(g.state.fault,'crash','停下')
  const a=await g.export()
  same([a.memory,a.complete],[false,false],'停下以后导出')
  await loads(a.file,saved,'停下以后导出')
  await fails((async()=>g.query('player'))(),'crash','停下以后不能再问')
  g.kill()
 }
 {
  // 库整个不能用：从内存导出，停住的时候不能改。
  const {disk,g}=await open()
  g.step(9)
  disk.damage(DB,'heads',['w',0]);disk.damage(DB,'heads',['w',1])
  const a=await g.export()
  same([a.memory,a.complete],[true,true],'库不能用')
  await loads(a.file,g.digest(),'库不能用')
  const away=shelf(new Disk())
  await away.import(a.file,{packs,scenarios})
  away.close();g.kill()
 }
 {
  // 取消：什么都不留，接着能玩、能再导出。
  const {disk,g}=await open(),c=new AbortController()
  await fails(g.export({signal:c.signal,progress:()=>c.abort()}),'cancelled','取消')
  same(state(disk).head.exports,{},'取消以后的固定点')
  g.step(1)
  same([(await g.export()).complete,num((await g.about()).exported.seq)],[true,num(g.saved.seq)],'取消以后再导出')
  g.kill()
 }
 console.log('导出：盘满、被接管、只读、规则一侧停下、取消以后都行，库不能用时从内存导出')
}

// 留档的接口和提醒的依据。
async function marks(){
 const disk=new Disk(),wall={t:1e12},air=new Air()
 const g=await create(disk,{air,now:()=>wall.t,wall:()=>wall.t,storage:{persisted:async()=>false,estimate:async()=>({usage:5,quota:9})}})
 same(await g.backup(),{commits:1,since:null,unsaved:false,safe:false,used:5,quota:9},'没有导出过')
 for(let i=0;i<MARKS;i++)await g.mark('第 '+i)
 await fails(g.mark('多'),'limit','满了')
 await act(g,trace.steps[0])
 await g.mark('第 0')
 await g.unmark('第 1')
 const about=await g.about()
 same([about.limit,about.bookmarks.length,about.bookmarks.find(b=>b.name==='第 0').seq],[MARKS,MARKS-1,g.saved.seq],'列出')
 await g.export()
 wall.t+=5000
 for(let i=1;i<4;i++){await act(g,trace.steps[i]);await g.save()}
 g.step(20)
 same(await g.backup(),{commits:3,since:5000,unsaved:true,safe:false,used:5,quota:9},'导出以后')
 // 以前的窗口没写完就关了，留下的固定点看得到、放得开。
 const {job}=await g.store.pin()
 same((await g.about()).exports.map(x=>x.job),[job],'没结束的导出')
 await g.unexport(job)
 same((await g.about()).exports,[],'解除')
 g.kill()
 const h=game(disk,{air,storage:undefined})
 await h.open('w',{packs,...SCENE,force:true})
 same([(await h.backup()).safe,(await h.backup()).commits],[null,3],'问不到浏览器')
 h.kill()
 console.log('留档：最多 '+MARKS+' 个，列出、替换、删除都对；导出提醒的依据算得对')
}

// 在开局模板上用玩法命令玩，每一步按内容包的数字记账。
const at=(x,y)=>[x-32,y-32,0],SPOTS={tree:at(22,23),gravel:at(26,37),rock:at(37,22),copper:at(42,33)}
const find=(list,id)=>full[0][list].find(x=>x.id===id)
class Books{
 want={}
 constructor(g){this.g=g}
 add(amounts,times){for(const [id,n] of Object.entries(amounts??{})){this.want[id]=(this.want[id]??0)+n*times;if(!this.want[id])delete this.want[id]}}
 async gather(spot,id,tool){
  this.g.command('gather',{at:SPOTS[spot],tool})
  this.g.step(120)
  this.add(find('spots',id).yields,1)
  this.check('采 '+id)
 }
 craft(id,count=1){
  const {inputs,outputs,time}=find('crafts',id)
  this.g.command('craft',{craft:id,count})
  this.g.step(time*count+5)
  this.add(inputs,-count);this.add(outputs,count)
  this.check('做 '+id)
 }
 place(id,x,y){
  this.g.command('place',{edits:[{at:at(x,y),id,rot:0}]})
  this.add(find('machines',id).cost,-1)
  this.check('放 '+id)
 }
 // 背包、做到一半的和机器里的加起来。
 check(what){
  const {stock}=this.g.query('player'),got={...stock}
  for(const id of this.in??[])for(const [r,s] of Object.entries(this.g.query('inspect',{id}).slots))if(s.stock)got[r]=(got[r]??0)+s.stock
  same(Object.entries(got).sort(),Object.entries(this.want).sort(),what+' 以后的物料')
 }
}
const opening=async b=>{
 for(let i=0;i<9;i++)await b.gather('tree','base:tree')
 b.craft('base:craft_bench')
 b.place('base:bench',10,10)
 for(let i=0;i<7;i++)await b.gather('gravel','base:gravel')
 b.craft('base:craft_flint_axe')
 b.craft('base:craft_flint_pickaxe')
}
const later=async b=>{
 for(let i=0;i<8;i++)await b.gather('rock','base:rock','base:flint_pickaxe')
 await b.gather('copper','base:copper','base:flint_pickaxe')
 await b.gather('tree','base:tree','base:flint_axe')
 b.craft('base:craft_furnace')
 b.place('base:furnace',13,10)
 const id=b.g.query('inspect',{at:at(13,10)}).id
 b.in=[id]
 b.g.command('put',{at:at(13,10),resource:'base:log',amount:2})
 b.check('放进石炉')
}
async function played(){
 const disk=new Disk(),g=game(disk)
 await g.create('w',full,{scenario:'start',mode:'normal',height:64,slots:60,stock:{}},land)
 const b=new Books(g)
 await opening(b)
 const held=structuredClone(b.want),digest=g.digest()
 const mark=await g.mark('石器'),tools=g.query('player').tools
 // 排了队再取消，材料退回来。
 g.command('craft',{craft:'base:craft_flint_axe',count:1})
 g.command('cancel',{id:g.query('player').queue[0].id})
 b.check('取消以后')
 await later(b)
 await g.save()
 const far=g.digest(),made=await g.branch('石器')
 same(g.digest(),far,'原来的世界没有动')
 // 从留档分出来的：物料、工具都是留档那一刻的，同样地玩下去也到同一个地方。
 const open=async(disk,world)=>{const x=game(disk);await x.open(world,OPENING);return x}
 const y=await open(disk,made.world),c=new Books(y)
 c.want=held
 c.check('分支')
 same([y.state.tick,y.query('player').tools],[mark.tick,tools],'分支的时刻和工具')
 y.command('craft',{craft:'base:craft_flint_axe',count:1})
 y.command('cancel',{id:y.query('player').queue[0].id})
 await later(c)
 same(c.want,b.want,'两边的账')
 await y.save()
 ok(strip(await stored(disk,made.world))===strip(await stored(disk)),'两边玩成一样')
 // 留档直接导出，在另一台设备上导入：也是那一刻。
 const away=new Disk(),s=shelf(away),z=await s.import((await g.export({name:'石器'})).file,{packs:full,scenarios}),w=await open(away,z.world),d=new Books(w)
 d.want=Object.fromEntries(Object.entries(held))
 same(w.state.tick,mark.tick,'导入的时刻')
 const t=core()
 t.call('new',{packs:full,setup:{id:z.world,scenario:'start',mode:'normal',height:64,slots:60,stock:{}},land})
 const u=new Books(bare(t))
 await opening(u)
 same(w.digest(),t.call('digest'),'和从头玩到那一刻的一样')
 ok(digest!==far,'')
 // 重开以后接着玩。
 w.command('gather',{at:SPOTS.tree});w.step(5)
 await w.save();w.kill()
 const v=await open(away,z.world)
 ok(v.query('player').gathering,'采到一半的还在采')
 // 规则拒绝的命令：世界不变，也不算有变化。
 await v.save()
 for(const [op,args,code] of [['deliver',{quest:'没有'},null],['give',{resource:'base:log',amount:1},'creative'],['vanish',{resource:'base:log',amount:1},'creative'],['cancel',{id:9},'order'],['deliver',{quest:'base:q01_wood'},null]]){
  const e=await (async()=>v.command(op,args))().then(()=>null,e=>e)
  ok(e?.name==='Error'&&e.code&&(!code||e.code===code),op+' 应当被拒绝，却是 '+e?.code)
 }
 same([v.state.unsaved,(await fails((async()=>v.command('freeze',{}))(),'input','不是玩家命令')).code],[false,'input'],'拒绝以后')
 for(const x of [g,y,v])x.kill()
 s.close()
 console.log('开局模板：砍树、做工具、采矿、放石炉，逐笔对账；留档、分支、导出导入都回到那一刻，接着玩也对得上')
}
// 名签：名字和地点跟着世界走，不进世界的摘要，谁都能改，坏了也不碍事。
async function labels(){
 const disk=new Disk(),air=new Air(),g=game(disk,{air}),a={name:'矿',at:[-3000,-4567,2]},b={name:'井',at:[2**31-1,-(2**31),0]}
 await g.create('w',packs,setup(trace),undefined,'东边')
 const digest=g.digest(),rows=d=>d.dump(DB).heads.filter(([k])=>k[1]===2)
 const s=shelf(disk)
 same([(await s.list())[0].name,g.state.unsaved],['东边',false],'新建就有名字')
 // 另一个窗口开着、这边只读，也能记地点；两边记的都在，同一个记两遍还是一个。
 const w=game(disk,{air})
 const seen=await w.open('w',{packs,...SCENE})
 same([seen.writing,seen.mode,seen.label],[false,'sandbox',{name:'东边',places:[]}],'打开时带着模式和名签')
 await Promise.all([g.relabel({add:a}),w.relabel({add:b}),w.relabel({add:b})])
 same((await g.relabel({name:'铜山'})).places.map(p=>p.name).sort(),['井','矿'],'两个窗口都记了')
 await g.relabel({drop:b})
 same([(await g.store.label('w')),g.digest(),g.state.unsaved],[{name:'铜山',places:[a]},digest,false],'不动世界')
 await fails(g.relabel({add:{name:'',at:[0,0,0]}}),'input','没有名字的地点')
 await fails(g.relabel({add:{name:'x',at:[0,.5,0]}}),'input','不是整数的地点')
 // 分支、从恢复点分支、导出、从内存导出、导入都带着。
 await g.mark('石器')
 const named=await g.branch('石器',undefined,{name:'岔路'}),plain=await s.branch('w',{})
 same([await s.label(named.world),await s.label(plain.world)],[{name:'岔路',places:[a]},{name:'铜山',places:[a]}],'分支')
 const file=(await g.export()).file,there=shelf(new Disk()),made=await there.import(file,{packs,scenarios,name:'文件名'})
 const want=canonical({name:'铜山',places:[a]})
 same([(await peek(file)).label,await there.label(made.world)].map(canonical),[want,want],'导出再导入')
 disk.full='write';await act(g,trace.steps[0])
 const dumped=await g.export()
 same([dumped.memory,canonical((await peek(dumped.file)).label)],[true,want],'从内存导出')
 disk.full=null
 // 没有名签的旧世界、名签坏了的：没有名字，照样打开，再起名就好了。
 await g.close()
 for(const bad of [undefined,v=>({...v,name:'别的'}),v=>({...v,places:7}),()=>false]){
  disk.damage(DB,'heads',['w',2],bad)
  const r=await reopen(disk)
  same([r.label,(await s.list()).find(x=>x.world==='w').name],[{name:null,places:[]},null],'没有名签')
  same((await r.relabel({name:'又有了'})).name,'又有了','再起名')
  await r.close()
 }
 // 没有名签的旧文件用文件名；描述里的名签不合格式就是坏文件。
 const bare=async more=>{const t=await inside(file),n=t.split('\n'),out=toBlob();await pack(async c=>{await c(encode(t));return {tick:JSON.parse(n.at(-2))[2].tick,count:String(n.length-1)}},x=>out.write(x),{more});return out.done()}
 same(await there.label((await there.import(await bare({}),{packs,scenarios,name:'文件名'})).world),{name:'文件名',places:[]},'旧文件')
 await fails(bare({label:{name:'x',places:[{name:'y',at:[1,2]}]}}).then(f=>there.import(f,{packs,scenarios})),'broken','名签不合格式')
 for(const at of [[2**31,0,0],[0,0,-1],[-0,0,0]])await fails(s.label(named.world,{add:{name:'y',at}}),'input','坐标 '+at)
 // 删掉的世界不留名签；头全丢了的还叫得出名字。
 await s.remove('w')
 same(rows(disk).map(([k])=>k[0]).sort(),[named.world,plain.world].sort(),'删掉以后')
 await fails(s.label('w',{name:'x'}),'retired','删掉的不能改名')
 for(const i of [0,1])disk.damage(DB,'heads',[named.world,i])
 same((await s.list()).find(x=>x.world===named.world).name,'岔路','头丢了')
 s.close();there.close();g.kill();w.kill()
 console.log('名签：新建、改名、两个窗口各记各的、分支、导出导入都带着，不进摘要；没有的和坏了的照样打开')
}
await roundtrip()
await refused()
await stuck()
await marks()
await labels()
await played()
