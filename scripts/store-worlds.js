// 损坏的诊断和恢复副本、世界目录、删除、搬成新世界，只在 node 里对内存后端跑。损坏按提交协议第 10.3 节的表逐行来。由 store.js 调用。
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {canonical,decode,encode,makePage,refOf,stampBatch,stampHead,stampStage,toSeq} from '../src/runtime/store/codec.js'
import {Air,Fake,blobValue,collect,fails,machineValue,ok,same} from './store-kit.js'
import {DB,num,opened,state,stop} from './store-window.js'
import {intact,keeper} from './store-keep.js'

// 双根 4、8，头 12。书签：开头走 (0,1]，近处走 (8,10]。terrain/0/0 在 S0，7 写了 terrain/1/0，11 写了要分层的 terrain/2/0。
async function seeded(){
 const disk=new Disk(),f=new Fake('w').start(),texts=[],s=opened(disk)
 for(let i=0;i<150;i++)f.put('machine/'+i,machineValue(i))
 f.put('terrain/3/0',blobValue(9000,9))
 await s.create('w',f.take())
 texts.push(f.text)
 for(let n=1;n<=12;n++){
  f.step(10).put('machine/'+n,machineValue(n+500))
  if(n===2)f.put('terrain/0/0',blobValue(5000,1))
  if(n===7)f.put('terrain/1/0',blobValue(6000,2))
  if(n===11)f.put('terrain/2/0',blobValue(300000,3))
  await s.commit(f.take())
  texts.push(f.text)
  if(n===1)await s.bookmark('开头')
  if(n===10)await s.bookmark('近处')
  if(n===4||n===8)await s.compact()
 }
 await s.release()
 stop(s)
 return {disk,texts}
}
const rootOf=(disk,which='root')=>state(disk).head[which]
const pageOf=(disk,ref)=>disk.dump(DB).blobs.find(([k])=>k[1]===ref[0]&&k[2]===ref[1])[1]
const json=p=>JSON.parse(decode(new Uint8Array(p.payload)))
const flip=v=>{new Uint8Array(v.payload)[v.length>>1]^=1;return v}
const heads=(d,change)=>{for(const i of [0,1])d.damage(DB,'heads',['w',i],v=>stampHead(change(v)))}
// 某条记录的值在第 n 批的哪些页里。
const valuePages=(disk,n)=>{const {batch}=disk.dump(DB).journal.find(([k])=>k[1]===toSeq(n))[1];return disk.dump(DB).blobs.filter(([k])=>k[1]===batch).map(([k,p])=>[k,p.kind])}
async function damages(){
 const {disk,texts}=await seeded(),before=d=>canonical(JSON.parse(JSON.stringify(d.dump(DB),(k,v)=>v instanceof ArrayBuffer?[...new Uint8Array(v.slice(0,64))]:v)))
 // 弄坏以后：诊断给出的状态、边界、路径、丢掉的范围和坏处的种类；窗口打不开或者载入报错；不动原来的库；按边界做出来的副本内容正确。
 const row=async(what,hurt,{status,reach,path,types,marks=[true,true],opens=false,lost=reach===12||reach===null?null:[reach+1,12],choices})=>{
  const d=disk.copy()
  await hurt(d)
  const was=before(d),s=opened(d,undefined,{auto:true}),x=await s.diagnose('w')
  same([x.status,num(x.reach?.seq),x.reach?.path??null,x.lost&&[num(x.lost.from),num(x.lost.to)]],[status,reach,path??null,lost],what)
  same([...new Set(x.faults.map(f=>f.type))].sort(),types.sort(),what+' 的种类')
  ok(x.faults.every(f=>f.store&&Array.isArray(f.key)&&f.what),what+' 有位置')
  if(status!=='choose')same(x.bookmarks.map(b=>b.ok),marks,what+' 的书签')
  if(choices)same(x.choices.map(c=>num(c.seq)),choices,what+' 的候选')
  same(before(d),was,what+' 诊断没有写东西')
  // 当前路径走不通就载不出来，也绝不给出别的内容。
  const got=await s.open('w').then(()=>collect(f=>s.load(f))).then(({text})=>text===texts[12],e=>e.code)
  same(got,opens||'damaged',what+' 载入')
  await s.release()
  // 恢复副本：新 ID，内容正好是那个边界，原库一个字节都没变。
  for(const c of [...x.reach?[x.reach]:[],...x.choices]){
   const made=await s.branch('w',{root:c.root,seq:c.seq}),y=opened(d)
   same([num(made.seq),made.tick],[0,c.tick],what+' 副本的边界')
   const {text}=await (await y.open(made.world,{write:true}),collect(f=>y.load(f)))
   same(strip(text),strip(texts[num(c.seq)]),what+' 副本的内容')
   await y.release()
   await y.remove(made.world)
   stop(y)
  }
  const rest=JSON.parse(was)
  for(const store of ['heads','journal','blobs','staging'])same(d.dump(DB)[store].filter(([k])=>k[0]==='w').length,rest[store].length,what+' 原来的 '+store)
  stop(s)
  return {x,d}
 }
 await row('没坏',()=>{},{status:'ok',reach:12,path:'current',types:[],opens:true})
 for(const change of [undefined,v=>({...v,seq:toSeq(9)})])await row('一份头坏了',d=>d.damage(DB,'heads',['w',1],change),{status:'whole',reach:12,path:'current',types:['head']})
 await row('两份头不同',d=>d.damage(DB,'heads',['w',1],v=>stampHead({...v,seq:toSeq(11),digest:d.dump(DB).journal.at(-1)[1].prevHash,batch:d.dump(DB).journal.at(-2)[1].batch,tick:'110'})),{status:'choose',reach:null,types:['conflict'],choices:[12,11]})
 await row('两份头都没了',d=>{d.damage(DB,'heads',['w',0]);d.damage(DB,'heads',['w',1])},{status:'choose',reach:null,types:['headless'],choices:[12]})
 await row('两份头都坏了',d=>{for(const i of [0,1])d.damage(DB,'heads',['w',i],v=>({...v,tick:'9'}))},{status:'choose',reach:null,types:['head'],choices:[12]})
 const key=ref=>['w',ref[0],ref[1]]
 // 近处的书签靠当前根，开头的靠 S0 的根。
 for(const change of [undefined,flip])await row('当前根坏了',d=>d.damage(DB,'blobs',key(rootOf(d)),change),{status:'whole',reach:12,path:'previous',types:['root'],marks:[true,false]})
 const bad=await row('上一根坏了',d=>d.damage(DB,'blobs',key(rootOf(d,'previous')),flip),{status:'whole',reach:12,path:'current',types:['root'],opens:true})
 {
  // 主路径没坏，窗口照常打开。一动手维护就会发现，什么都不删，从此不再写。
  const d=bad.d.copy(),x=await keeper(d),count=()=>['journal','blobs'].map(s=>d.dump(DB)[s].length),n=count()
  await fails(x.k.collect(),'damaged','回收应当发现上一根坏了')
  same([count(),x.found?.place.type,state(d).head.maintenance?.kind],[n,'root','gc'],'发现损坏以后什么都没删')
  await fails(x.commit({request:'1',tick:'130',count:'1',chunks:()=>[]}),'damaged','不再提交')
  await fails(x.k.bookmark('新'),'damaged','不再动固定点')
  await x.w.release()
  x.client.kill()
  // 压实不碰的旧页也坏了：新根要引用它，从头核对时发现，不换根。
  const e=disk.copy(),y=await keeper(e),was=state(e).head.root
  e.damage(DB,'blobs',['w',...json(pageOf(e,json(pageOf(e,was)).index)).children[1][3].slice(0,2)],flip)
  await fails(y.k.compact(),'damaged','沿用的旧页坏了')
  same(state(e).head.root,was,'没有换根')
  y.client.kill()
  same(state(d).held,false,'坏了也能正常放开')
 }
 const root=json(pageOf(disk,rootOf(disk))),top=pageOf(disk,root.index),node=json(top)
 ok(node.level===1&&node.children.length>1,'索引有两层')
 await row('索引缺页',d=>d.damage(DB,'blobs',key(node.children[1][3])),{status:'whole',reach:12,path:'previous',types:['index'],marks:[true,false]})
 // 校验值都对、内容不合规矩的索引：另写一棵，让头指过去。
 const forge=(d,index,count=root.count)=>{
  const pages=[],add=(kind,x)=>{const p=makePage('w','1','900',pages.length,kind,encode(canonical(x)));pages.push(p);return refOf(p)}
  const put=x=>add('index',x.level?{...x,children:x.children.map(c=>Array.isArray(c)?c:[c.first,c.last,c.count,put(c.page)])}:x)
  const at=add('root',{...root,count,index:put(index)})
  const write=d.client()
  return write.open(DB,['heads','journal','blobs','staging']).then(db=>db.tx(['blobs'],'readwrite',t=>{for(const p of pages)t.add('blobs',['w','900',p.no],p)})).then(()=>{write.kill();heads(d,v=>({...v,high:'900',root:at}))})
 }
 const leafAt=n=>json(pageOf(disk,node.children[n][3])),first=leafAt(0)
 const child=(page,over={})=>({first:page.entries[0][0],last:page.entries.at(-1)[0],count:String(page.entries.length),page,...over})
 for(const [what,index] of [
  ['越层',{level:2,children:node.children}],
  ['重键',{level:1,children:[child({level:0,entries:[first.entries[0],...first.entries]}),...node.children.slice(1)]}],
  ['乱序',{level:1,children:[child({level:0,entries:[first.entries[1],first.entries[0],...first.entries.slice(2)]}),...node.children.slice(1)]}],
  ['范围不符',{level:1,children:[child(first,{last:'machine/zzz'}),...node.children.slice(1)]}],
  ['条数不符',{level:1,children:[child({level:0,entries:first.entries.slice(1)},{first:first.entries[0][0],count:node.children[0][2]}),...node.children.slice(1)]}],
  ['墓碑',{level:1,children:[child({level:0,entries:[[first.entries[0][0],first.entries[0][1],null],...first.entries.slice(1)]}),...node.children.slice(1)]}],
  ['少一个子页',{level:1,children:node.children.slice(1)}]
 ])await row('索引'+what,d=>forge(d,index),{status:'whole',reach:12,path:'previous',types:['index']})
 // 当前根引用、日志 7 也引用的数据页：当前根不能用，上一根走到 6。
 const at7=valuePages(disk,7).find(([,k])=>k==='data')[0]
 await row('当前根的数据页坏了',d=>d.damage(DB,'blobs',at7,flip),{status:'partial',reach:6,path:'previous',types:['data'],marks:[true,false]})
 // 两个根都引用的：哪条路都走不通，只剩更早的书签。
 const at2=valuePages(disk,2).find(([,k])=>k==='data')[0]
 await row('共享的数据页坏了',d=>d.damage(DB,'blobs',at2,flip),{status:'none',reach:null,types:['data'],marks:[true,false]})
 await row('日志缺一条',d=>d.damage(DB,'journal',['w',toSeq(10)]),{status:'partial',reach:9,path:'current',types:['journal'],marks:[true,false]})
 await row('当前根之前的日志缺一条',d=>d.damage(DB,'journal',['w',toSeq(6)]),{status:'whole',reach:12,path:'current',types:['journal'],opens:true})
 for(const kind of ['manifest','span','data'])await row('日志的 '+kind+' 页坏了',d=>d.damage(DB,'blobs',valuePages(d,11).find(([,k])=>k===kind)[0],flip),{status:'partial',reach:10,path:'current',types:[kind]})
 await row('断链',d=>d.damage(DB,'journal',['w',toSeq(11)],v=>stampBatch({...v,prevHash:'0'.repeat(32)})),{status:'partial',reach:10,path:'current',types:['chain']})
 await row('头和末批对不上',d=>heads(d,v=>({...v,tick:'121'})),{status:'partial',reach:11,path:'current',types:['final']})
 await row('没发布的作业描述坏了',async d=>{
  const x=await keeper(d)
  await x.w.begin({request:'1',prev:x.w.head.seq,prevHash:x.w.head.digest,tick:'130',count:'2'})
  x.client.kill()
  heads(d,v=>({...v,held:false}))
  d.damage(DB,'staging',['w',state(d).head.high],v=>({...v,written:7}))
 },{status:'ok',reach:12,path:'current',types:['staging'],opens:true}).then(async({d})=>{
  const x=await keeper(d),f=Fake.from('w',texts[12],x.w.epoch)
  await x.commit(f.step().put('machine/1',machineValue(3))??f.take())
  await x.k.collect()
  same(state(d).stages,[],'坏掉的描述清掉了')
  await intact(d,n=>n===13?f.text:texts[n],'描述坏了不影响提交')
  x.client.kill()
 })
 {
  // 整个站点的数据都没了：说没有这个世界，不会自己建一个。
  const s=opened(new Disk())
  same([(await s.diagnose('w')).status,await s.list()],['missing',[]],'空库')
  await fails(s.open('w',{write:true}),'missing','空库')
  stop(s)
 }
 console.log('损坏表：逐行核对了状态、边界、丢掉的范围、种类和书签，恢复副本内容正确，原库没有动过')
}
// 比较两个世界的内容：ID 和修订不算。
const strip=text=>text.split('\n').slice(0,-1).map(line=>{const [k,,v]=JSON.parse(line);if(k==='world')v.id='';return canonical([k,v])}).join('\n')

async function catalog(){
 let clock=1000
 const disk=new Disk(),s=opened(disk,undefined,{now:()=>clock++}),kept={}
 const make=async(id,scenario,mode,ticks)=>{
  const f=new Fake(id).start()
  f.take=(take=>cut=>{const put=f.put;f.put=(k,v)=>put.call(f,k,k==='world'?{...v,scenario,mode}:v);const t=take.call(f,cut);f.put=put;return t})(f.take)
  await s.create(id,f.take())
  for(let i=0;i<ticks;i++){f.step(5).put('machine/1',machineValue(i));await s.commit(f.take())}
  kept[id]=f.text
  return f
 }
 same(await s.list(),[],'空目录')
 await make('a','skyblock','normal',2);await s.bookmark('留','0000000000000001');await s.release()
 await make('b','island','normal',1);await s.release()
 await make('c','island','free',1);await s.release()
 await make('d','island','normal',3);await s.release()
 const seen=await s.list()
 same(seen.map(w=>[w.world,w.scenario,w.mode,w.tick,w.held,w.damaged]),[['c','island','free','5',false,false],['d','island','normal','15',false,false],['b','island','normal','5',false,false],['a','skyblock','normal','10',false,false]],'按场景、模式、最近保存排')
 same(seen[3].bookmarks.map(({name,seq,tick})=>[name,num(seq),tick]),[['留',1,'5']],'书签')
 ok(Number(seen[1].time)>Number(seen[2].time)&&Number(seen[3].bookmarks[0].time)>0,'时间')
 // 删除：别的窗口开着要先确认；删掉以后不再列出，ID 不能再用。
 const t=opened(disk,undefined)
 await fails(s.remove('没有'),'missing','没有的世界')
 {
  const air=new Air(),x=opened(disk,air),y=opened(disk,air)
  await x.open('b',{write:true})
  await fails(y.remove('b'),'held','开着的世界')
  await fails(x.remove('b',{force:true}),'state','自己开着的世界')
  await y.remove('b',{force:true})
  await fails(x.check(),'lost','被删掉的窗口')
  stop(x,y)
 }
 {
  // 原来的窗口死了，正在问的时候又有人打开：不能删。
  const d=disk.copy(),dead=opened(d),next=opened(d),air=new Air(),y=opened(d,air)
  await dead.open('d',{write:true})
  stop(dead)
  air.wait=()=>next.open('d',{write:true,force:true})
  await fails(y.remove('d'),'held','刚打开的世界')
  same((await next.check()).state,'ready','还在')
  stop(next,y)
 }
 same((await s.list()).map(w=>w.world),['c','d','a'],'删掉以后')
 same([...new Set(disk.dump(DB).journal.concat(disk.dump(DB).blobs).map(([k])=>k[0]))].sort(),['a','c','d'],'数据清干净了')
 await fails(s.open('b',{write:true}),'retired','删掉的世界')
 await fails(s.create('b',new Fake('b').start().take()),'taken','删掉的 ID')
 same((await s.diagnose('b')).status,'retired','删掉的世界')
 // 坏了的也列得出来，要确认才能删。
 disk.damage(DB,'heads',['c',0])
 disk.damage(DB,'heads',['d',0])
 disk.damage(DB,'heads',['d',1])
 same((await s.list()).map(w=>[w.world,w.damaged,w.state]),[['c',true,'ready'],['a',false,'ready'],['d',true,null]],'坏了的世界')
 await fails(s.remove('d'),'damaged','坏了的要确认')
 for(const w of ['c','d'])await s.remove(w,{force:true})
 same((await s.list()).map(w=>w.world),['a'],'坏了的也能删')
 stop(t)

 // 删到一半断了：任何时候要么还完整，要么已经不在目录里，接着收拾能清干净。
 const cut=await sweep(disk,async c=>{const w=opened({client:()=>c},undefined);try{await w.remove('a')}finally{stop(w)}},async(_,p,r,d)=>{
  const w=opened(d),all=await w.list()
  if(all.length){same((await w.diagnose('a')).status,'ok','还完整 '+JSON.stringify(p))}
  else{
   await w.tidy()
   same(['journal','blobs','staging'].map(s=>d.dump(DB)[s].filter(([k])=>k[0]==='a').length),[0,0,0],'清干净了 '+JSON.stringify(p))
  }
  stop(w)
 })
 // 建到一半断了的世界，没有窗口在建就收掉。
 {
  const d=disk.copy(),w=opened(d),f=new Fake('half').start()
  f.put('terrain/0/0',blobValue(3000000,1))
  w.window.client?.kill
  await w.list()
  w.window.client.fault({on:p=>p.kind==='ack'&&p.stores?.join()==='heads,blobs,staging',how:'kill'})
  await w.create('half',f.take()).then(()=>{throw Error('应当断了')},()=>{})
  stop(w)
  const y=opened(d)
  same((await y.list()).map(w=>[w.world,w.state]).sort(),[['a','ready'],['half','creating']],'没建完的世界')
  await y.tidy()
  same([(await y.list()).map(w=>w.world),d.dump(DB).blobs.filter(([k])=>k[0]==='half').length],[['a'],0],'收掉了')
  stop(y)
 }
 stop(s)
 console.log('世界目录：按场景和模式列出，坏了的、没建完的都认得出；删除在 '+cut.length+' 个断点中断后都能收拾干净')
}
// 从书签建分支、从记录流建世界：原来的世界不动，新世界完整，断了不会留下能打开的半个世界。
async function copies(){
 const {disk,texts}=await seeded(),s=opened(disk)
 await s.open('w',{write:true})
 const was=canonical(state(disk).head)
 const made=await s.branch('w',{name:'开头'}),now=await s.branch('w'),named=await s.branch('w',{seq:toSeq(9)},'九')
 same([made.world!==now.world,named.world,made.tick,now.tick,named.tick],[true,'九','10','120','90'],'新世界')
 same(canonical(state(disk).head),was,'原来的世界没有动')
 // 名字随便起，不会和对象自带的属性混在一起。
 await fails(s.branch('w',{name:'__proto__'}),'gone','没有的书签')
 for(const name of ['__proto__','constructor'])await s.bookmark(name)
 same([(await s.list()).find(w=>w.world==='w').bookmarks.map(b=>b.name).sort(),(await s.diagnose('w')).bookmarks.length],[['__proto__','constructor','开头','近处'],4],'古怪的名字')
 for(const name of ['__proto__','constructor'])await s.unbookmark(name)
 for(const name of ['','\ud800','长'.repeat(201),5])await fails(s.bookmark(name),'input','不合格的名字')
 await fails(s.branch('w',{seq:toSeq(2)}),'gone','不能单独恢复的提交')
 await fails(s.branch('w',{},'九'),'taken','ID 用过了')
 // 分支自己接着玩，再分一次。
 {
  const y=opened(disk)
  await y.open(made.world,{write:true})
  const {text}=await collect(f=>y.load(f)),f=Fake.from(made.world,text,y.head.epoch)
  same(strip(text),strip(texts[1]),'分支的内容')
  f.step(3).put('machine/1',machineValue(1))
  await y.commit(f.take())
  await y.compact()
  await y.collect()
  await intact(disk,n=>n===1?f.text:text,'分支',{world:made.world})
  await y.release()
  stop(y)
 }
 // 导出：固定住，读出来，原样建成新世界。读的中间照常提交、压实、回收。
 {
  const {job}=await s.pin({name:'近处'}),f=Fake.from('w',texts[12],s.head.epoch)
  let n=0
  const busy=async()=>{
   if(n++)return
   await s.unbookmark('近处')
   f.step().put('machine/5',machineValue(8))
   await s.commit(f.take())
   await s.compact()
   await s.collect()
  }
  const {text,meta}=await collect(sink=>s.records('w',{job},async b=>{sink(b);await busy()}))
  ok(text===texts[10]&&num(meta.seq)===10,'导出的内容')
  // 读到一半取消。
  let stopped
  const reading=s.records('w',{job},async()=>{stopped??=s.unpin(job);await new Promise(go=>setTimeout(go,5))}).then(()=>'读完',e=>e.code)
  ok(['stopped','读完'].includes(await reading),'取消')
  await stopped
  await s.idle()
  same([state(disk).head.exports,state(disk).stages],[{},[]],'解除以后什么都不留')
  await fails(s.records('w',{job},()=>{}),'gone','已经解除')
  await s.release()
  const parts=()=>[encode(text.slice(0,70000)),encode(text.slice(70000))]
  const up=await s.plant('导入',{tick:meta.tick,count:meta.count,chunks:parts})
  same([up.world,up.tick,num(up.seq)],['导入',meta.tick,0],'导入的确认')
  same(strip((await collect(f=>s.records('导入',{},f))).text),strip(texts[10]),'导入的内容')
  await fails(s.plant('坏的',{tick:meta.tick,count:meta.count,chunks:()=>[encode(text.slice(0,-40))]}),'input','截断的文件')
  await s.tidy()
  ok(!(await s.list()).some(w=>w.world==='坏的')&&!disk.dump(DB).blobs.some(([k])=>k[0]==='坏的'),'坏的没有留下')
 }
 stop(s)
 let whole=0
 const base=canonical(state(disk).head)
 const cut=await sweep(disk,async c=>{const w=opened({client:()=>c},undefined);try{await w.branch('w',{},'新')}finally{stop(w)}},async(_,p,r,d)=>{
  const w=opened(d),at=JSON.stringify(p)
  await w.tidy()
  same(canonical(state(d).head),base,'原来的世界 '+at)
  const got=(await w.list()).find(x=>x.world==='新')
  if(got){whole++;same([got.state,(await w.diagnose('新')).status],['ready','ok'],'新世界是完整的 '+at)}
  else same(d.dump(DB).blobs.filter(([k])=>k[0]==='新').length,0,'没建成就不留东西 '+at)
  stop(w)
 })
 ok(whole>0&&whole<cut.length,'两种都碰到过')
 // 没写成、进程还在：自己收拾，不用等谁来整理。
 await sweep(disk,async c=>{const w=opened({client:()=>c},undefined);try{await w.branch('w',{},'新')}finally{stop(w)}},(_,p,r,d)=>{
  const left=['blobs','staging'].map(s=>d.dump(DB)[s].filter(([k])=>k[0]==='新').length),now=state(d,'新').state
  if(now!=='ready')ok(r.error&&now!=='creating'&&!left[0]&&!left[1],'没有收拾 '+JSON.stringify([p,now,left]))
 },{how:'abort'})
 console.log('搬成新世界：书签、提交、头各一次，导出再导入，'+cut.length+' 个断点中断后没有半个世界')
}
export async function worldsTests(){
 await damages()
 await catalog()
 await copies()
}
if(process.argv[1]?.endsWith('store-worlds.js'))await worldsTests()
