// 提交协议里不靠注入故障的部分：编码样例、建世界、提交、载入、大批、接管、存储 Worker 重启。
// node 里对内存后端跑，浏览器里对真实 IndexedDB 和真实的存储 Worker 跑，由 store-commit.js 和 store-commit-page.js 调用。
import {INLINE,PAGE,canonical,encode,decode,parse,utf8,isU,nextU,nextSeq,seqOf,toSeq,stampBatch,splitLeaf,joinLeaf,LEAF} from '../src/runtime/store/codec.js'
import {Lines,Pages,Tree,spill} from '../src/runtime/store/tree.js'
import {Reader} from '../src/runtime/store/restore.js'
import {Fake,blobValue,chunks,collect,fails,join,machineValue,ok,packHash,paramsHash,random,same,worldValue} from './store-kit.js'

// 协议第 2.6 节的样例，长度是文档里写明的。
const samplePlayer={picking:{left:2,origin:{x:-1,y:0,z:0},spot:'rock',time:10,tool:null,waste:false},quests:[],queue:[],seen:[],stock:{},tools:{}}
const sampleManifest=`{"entries":[["player",["1","9"],{"picking":{"left":2,"origin":{"x":-1,"y":0,"z":0},"spot":"rock","time":10,"tool":null,"waste":false},"quests":[],"queue":[],"seen":[],"stock":{},"tools":{}}],["world",["1","10"],{"block":32,"format":2,"generator":{"id":"tpl","params":{},"paramsHash":"${paramsHash}","seed":"7","version":1},"height":64,"id":"w","mode":"normal","nextId":"1","packs":[{"hash":"${packHash}","id":"base","version":"1"}],"rng":{},"rules":1,"scenario":"start","tick":"8"}]],"level":0}`
const throws=(f,what)=>{try{f()}catch(e){return e}throw Error(what+'：应当报错')}
export async function codec(){
 same(canonical(samplePlayer).length,157,'player 样例长度')
 same(canonical(worldValue('w',8)).length,310,'world 样例长度')
 // 同一串条目打成清单和索引，内容逐字节相同，摘要不同。
 const entries=[['player',['1','9'],samplePlayer],['world',['1','10'],worldValue('w',8)]],made={}
 for(const [kind,job] of [['manifest','2'],['index','3']]){
  const pages=new Pages('w','1',job),tree=new Tree(pages,kind)
  for(const line of new Lines().push(join(chunks(entries))))tree.line(line)
  made[kind]=tree.finish()
  same(pages.out.length,1,'样例只有一页')
  same(decode(new Uint8Array(pages.out[0].payload)),sampleManifest,kind+' 样例')
  same([made[kind][0],made[kind][1],made[kind][2]],[job,0,534],kind+' 引用')
  if(kind==='index'){
   const root=pages.json('root',{world:'w',seq:toSeq(1),tick:'8',batch:'2',digest:'5'.repeat(32),count:'2',index:['3',0,534,'6'.repeat(32)]})
   same(root.slice(0,3),['3',1,172],'根样例')
   same(decode(new Uint8Array(pages.out[1].payload)),`{"batch":"2","count":"2","digest":"${'5'.repeat(32)}","index":["3",0,534,"${'6'.repeat(32)}"],"seq":"0000000000000001","tick":"8","world":"w"}`,'根样例内容')
  }
 }
 ok(made.manifest[3]!==made.index[3],'页种类和作业号进摘要')
 const batch=stampBatch({world:'w',epoch:'1',batch:'2',seq:toSeq(1),prev:toSeq(0),prevHash:'4'.repeat(32),tick:'8',count:'2',manifest:['2',0,534,'3'.repeat(32)]})
 same(batch.digest,stampBatch({...batch,digest:'改过'}).digest,'批次摘要不含自己')
 // 规范 JSON：转义、字段按 UTF-8 字节排序、拒绝写不出的值。
 same(canonical({b:'\b\t\n\f\r\u0001"\\/é \u007f',a:[null,true,-5]}),'{"a":[null,true,-5],"b":"\\b\\t\\n\\f\\r\\u0001\\"\\\\/é \u007f"}','转义')
 same(canonical({'𠮷':1,'￿':2,'':3,'10':4,'9':5,'a':6}),'{"10":4,"9":5,"a":6,"":3,"￿":2,"𠮷":1}','字段先后')
 const words=['a','ab','中','𠮷','','￿','','a𠮷','a￿']
 for(const a of words)for(const b of words){
  const x=encode(a),y=encode(b)
  let i=0
  while(i<x.length&&i<y.length&&x[i]===y[i])i++
  same(Math.sign(utf8(a,b)),Math.sign(i<x.length&&i<y.length?x[i]-y[i]:x.length-y.length),`${a} 和 ${b} 的先后`)
 }
 for(const x of [1.5,-0,NaN,2**53,undefined,()=>0,'\ud800',{a:undefined},new Map(),1n])throws(()=>canonical(x),'写 '+String(x))
 for(const s of ['{"a":1,"a":1}','{"b":1,"a":1}',' {}','{"a":1.0}','{"a":-0}','"\\u0041"','"\\/"','[1,]','﻿{}','{"a":"\\ud800"}'])throws(()=>parse(encode(s)),'读 '+s)
 throws(()=>parse(new Uint8Array([34,0xff,34])),'坏的 UTF-8')
 same([0,1,41,42,43].map(toSeq).slice(2),['0000000000000029','000000000000002a','000000000000002b'],'Seq')
 same([nextSeq('00000000000000ff'),nextU('18446744073709551614'),String(seqOf('ffffffffffffffff'))],['0000000000000100','18446744073709551615','18446744073709551615'],'递增')
 for(const f of [()=>nextSeq('f'.repeat(16)),()=>nextU('18446744073709551615')])same(throws(f,'溢出').code,'overflow','溢出')
 same(['0','7','18446744073709551615','18446744073709551616','01','-1','',7,'99999999999999999999'].map(isU),[true,true,true,false,false,false,false,false,false],'U')
 // 4 KiB 整的内联，多一个字节就进数据页。
 for(const [bytes,kinds] of [[INLINE,['manifest']],[INLINE+1,['data','manifest']],[PAGE,['data','manifest']],[PAGE+1,['data','data','span','manifest']]]){
  const value=blobValue(bytes,bytes),pages=new Pages('w','1','2'),tree=new Tree(pages,'manifest')
  same(encode(canonical(value)).length,bytes,'造的记录大小')
  for(const line of new Lines().push(join(chunks([['terrain/0/0',['1','1'],value]]))))tree.line(line)
  tree.finish()
  same(pages.out.map(p=>p.kind),kinds,bytes+' 字节的记录')
 }
 // 引用多到一页放不下时再加一层。
 {
  const tree=new Tree(new Pages('w','1','2'),'index')
  for(let i=0;i<60000;i++)tree.add('machine/'+String(i).padStart(6,'0'),encode(`["machine/${String(i).padStart(6,'0')}",["1","1"],{}]`))
  const top=tree.finish(),levels=tree.pages.out.filter(p=>p.no===top[1]).map(p=>parse(new Uint8Array(p.payload)).level)
  same(levels,[1],'索引高度')
  ok(tree.pages.out.every(p=>p.length<=32768),'索引页不超过 32 KiB')
  // 跨度页两层要 900 MB 的值，用每片只有一个字节的假值代替。
  const pages=new Pages('w','1','2'),n=6000,v=spill(pages,{length:n*PAGE,slice:at=>new Uint8Array([at/PAGE])})
  same([v[0],v[1]],[String(n),2],'两层跨度页')
  ok(pages.out.every(p=>p.length<=PAGE),'跨度页不超过一页')
  const reader=new Reader({read:(_,fn)=>fn({get:async(_,k)=>pages.out[k[2]]})},'w')
  same([...await reader.value(v,'2')].every((b,i)=>b===i%256),true,'读回两层跨度')
  same((await fails(reader.value(['6001',2,v[2]],'2'),'damaged','总长不符')).place.key,['w','2',v[2][1]],'坏的跨度页')
  await fails(reader.value(v,'3'),'damaged','别的作业的页')
 }
 // 分片切在任何地方，打出来的页都一样。
 const many=[['a',['1','1'],blobValue(9000,1)],['b',['1','2'],null],['c',['1','3'],{a:'中\n]}"'}]]
 const build=cut=>{const pages=new Pages('w','1','2'),tree=new Tree(pages,'manifest'),l=new Lines();for(const c of chunks(many,cut))for(const line of l.push(c))tree.line(line);l.finish();return tree.finish()}
 for(const cut of [1,2,3,7,100,5000])same(build(cut),build(1e6),'每片 '+cut)
 // 叶页按字节切开，字符串里的括号和引号不算结构。
 const parts=['["k",["1","1"],{"a":"]}\\\\\\"","b":[{}]}]','["l",["1","2"],null]','["m",["1","3"],["9000",0,["2",1,9000,"'+'1'.repeat(32)+'"]]]'].map(encode)
 const size=LEAF+parts.reduce((n,p)=>n+p.length,0)+2,leaf=joinLeaf(parts,size)
 same([...splitLeaf(leaf)].map(e=>[e.key,e.rev[1],e.kind,decode(leaf.subarray(e.start,e.end))]),[['k','1','value',decode(parts[0])],['l','2','deleted',decode(parts[1])],['m','3','ref',decode(parts[2])]],'切叶页')
 for(let cut=1;cut<size;cut++)throws(()=>[...splitLeaf(leaf.slice(0,cut))],'截到 '+cut)
 // 提交方交来的条目不对，打包时就拒绝。
 for(const [what,text] of [['乱序','["b",["1","1"],{}]\n["a",["1","1"],{}]\n'],['重复','["a",["1","1"],{}]\n["a",["1","2"],{}]\n'],['值是引用','["a",["1","1"],["5000",0,["2",1,5000,"'+'1'.repeat(32)+'"]]]\n'],['多余','["a",["1","1"],{}]x\n'],['没有结束','["a",["1","1"],{]\n'],['修订','["a",["01","1"],{}]\n'],['空白','["a", ["1","1"],{}]\n'],['键','["中",["1","1"],{}]\n']])
  same(throws(()=>{const t=new Tree(new Pages('w','1','2'),'manifest');for(const l of new Lines().push(encode(text)))t.line(l)},what).code,'input',what)
 same(throws(()=>{const t=new Tree(new Pages('w','1','2'),'index');t.line(encode('["a",["1","1"],null]'))},'索引墓碑').code,'input','索引墓碑')
 same(throws(()=>{const l=new Lines();[...l.push(encode('["a"'))];l.finish()},'半行').code,'input','半行')
}

// 一个窗口：window() 给出 {spawn,kill}，spawn 交给 Store，kill 让它背后的存储 Worker 无声无息地死掉。
const tests={
 async '建世界、提交、载入逐字节一致'(env){
  const s=env.store(),f=new Fake('w').start()
  for(let i=0;i<300;i++)f.put('machine/'+i,machineValue(i))
  f.put('terrain/-1/0',blobValue(10000,1))
  f.put('terrain/0/0',blobValue(600000,2))
  const s0=await s.create('w',f.take(5000))
  same([s0.seq,s0.batch,s0.epoch],[toSeq(0),'1','1'],'S0')
  const r=random(5)
  for(let n=1;n<=12;n++){
   f.step(r(3))
   for(let i=0;i<20;i++){const k='machine/'+r(330);r(4)?f.put(k,machineValue(r(330),r)):f.state.has(k)&&f.delete(k)}
   if(n%4===0)f.put('terrain/0/0',blobValue(300000+n,n))
   if(n===6)f.delete('terrain/-1/0')
   let id,head
   const ack=await s.commit({...f.take(1+r(90000)),async sealed(x){id=x;head=await s.check()}})
   same([ack.seq,ack.tick],[toSeq(n),String(f.tick)],'第 '+n+' 批')
   same([id,head.seq],[ack,toSeq(n-1)],'发布之前先给出身份')
   if(n%3===0)same((await collect(x=>s.load(x))).text,f.text,'第 '+n+' 批之后载入')
  }
  same(await s.diagnose('w').then(d=>[d.status,d.reach.seq]),['ok',toSeq(12)],'完整校验')
  await s.release()
  // 另一个窗口只读打开，再取得写权。
  const b=env.store(),seen=await b.open('w')
  same([seen.writing,seen.held,seen.seq],[false,false,toSeq(12)],'只读')
  const {text,meta}=await collect(x=>b.load(x))
  same([text===f.text,meta.count],[true,String(f.state.size)],'只读载入')
  await fails(Promise.resolve().then(()=>b.commit(f.step().take())),'readonly','只读不能提交')
  same(await b.open('w',{write:true}).then(h=>[h.writing,h.epoch]),[true,'2'],'空闲的写权')
  await fails(env.store().create('w',f.take()),'taken','重复的世界 ID')
  await fails(env.store().open('没有'),'missing','没有的世界')
  await b.release()
 },
 async '不合格的批次写不进去，也不影响后面'(env){
  const s=env.store(),bad=new Fake('x').start().take()
  await fails(s.create('w',bad),'input','world 记录的 ID 不符')
  await s.release({abandon:true})
  await s.create('w2',new Fake('w2').start().take())
  const g=new Fake('w2').start().step()
  g.put('machine/1',machineValue(1))
  const t=g.take()
  for(const [what,x] of [['条数不符',{...t,count:'9'}],['Tick 不符',{...t,tick:'5'}],['没有 world',{...t,count:'1',chunks:()=>chunks([['a',['1','1'],{}]])}]]){
   await fails(s.commit(x),'input',what)
   same(s.pending,true,'失败的批次还在')
   // 内容不对的批次重试也没用，只能放弃写权重来。
   await s.release({abandon:true})
   same((await s.open('w2',{write:true})).seq,toSeq(0),what+'之后的头')
  }
  same((await s.commit(t)).seq,toSeq(1),'正确的批次')
  await s.release()
 },
 async '大批：4 MB、一万条小记录、一条 1 MB 记录'(env){
  const s=env.store(),f=new Fake('w').start(),out=[]
  await s.create('w',f.take())
  const measure=async(what,t)=>{
   const before=await env.count('w'),bytes=t.parts.reduce((n,c)=>n+c.length,0)
   await s.commit(t)
   const after=await env.count('w')
   out.push({what,bytes,pages:after.blobs-before.blobs,commits:env.commits?after.commits-before.commits:null})
  }
  for(let i=0;i<16;i++)f.put('terrain/'+i+'/0',blobValue(262144,i+1))
  await measure('4 MB 地形，16 条各 256 KB',f.step().take())
  for(let i=0;i<10000;i++)f.put('machine/'+i,machineValue(i))
  await measure('一万条机器',f.step().take())
  f.put('terrain/99/0',blobValue(1<<20,7))
  await measure('一条 1 MB 记录',f.step().take())
  f.put('machine/5',machineValue(5))
  await measure('一条机器',f.step().take())
  same((await collect(x=>s.load(x))).text,f.text,'大批之后载入')
  // 16 页数据加 1 页清单；一万条内联在几十页里；1 MB 是 4 页数据、1 页跨度、1 页清单；小批两个事务。
  same([out[0].pages,out[2].pages,out[3].pages],[17,6,1],'页数')
  ok(out[1].pages<40,'一万条写了 '+out[1].pages+' 页')
  // 申请、每 1 MiB 一段、封口、发布。
  if(env.commits)same(out.map(o=>o.commits),[8,8,5,2],'事务数')
  await s.release()
  return out
 },
 async '两个窗口：有回应就只读，确认后接管，旧窗口停下'(env){
  let lost=0
  const a=env.store({onlost:()=>lost++}),b=env.store(),f=new Fake('w').start()
  await a.create('w',f.take())
  await a.commit(f.step().take())
  const seen=await b.open('w',{write:true})
  same([seen.writing,seen.epoch,seen.held],[false,'1',true],'持有者还在，只读')
  same((await a.commit(f.step().take())).seq,toSeq(2),'持有者不受影响')
  // 看到的代次已经过期就不接管；序号变了没关系。
  same((await b.open('w',{write:true,force:true,expect:'9'})).writing,false,'代次对不上')
  same(await b.open('w',{write:true,force:true,expect:seen.epoch}).then(h=>[h.writing,h.epoch,h.seq]),[true,'2',toSeq(2)],'接管到最新的头')
  for(let i=0;i<200&&!lost;i++)await new Promise(go=>setTimeout(go,5))
  same([lost,a.lost],[1,true],'旧窗口收到通知')
  await fails(Promise.resolve().then(()=>a.commit(f.step().take())),'lost','旧窗口提交')
  const g=new Fake('w',{epoch:'2'}).start().step(9)
  same((await b.commit(g.take())).seq,toSeq(3),'新窗口提交')
  // 旧窗口丢弃改动，重新以只读打开。
  same(await a.open('w',{write:true}).then(h=>[h.writing,h.seq]),[false,toSeq(3)],'旧窗口重新打开')
  await b.release()
  same((await a.open('w',{write:true})).epoch,'3','放开之后能取得')
  await a.release()
 },
 async '持有者死了，自动接管'(env){
  const a=env.store(),b=env.store(),f=new Fake('w').start()
  await a.create('w',f.take())
  await a.commit(f.step().take())
  a.window.kill()
  same(await b.open('w',{write:true}).then(h=>[h.writing,h.epoch,h.seq]),[true,'2',toSeq(1)],'没有回应')
  same((await collect(x=>b.load(x))).text,f.text,'内容')
  await b.release()
 },
 async '存储 Worker 中途死掉，续传同一批'(env){
  const f=new Fake('w').start(),s=env.store()
  await s.create('w',f.take())
  for(let i=0;i<9000;i++)f.put('machine/'+i,machineValue(i))
  for(const at of [0,3,12]){
   const t=f.step().take()
   let killed=false
   const flight=s.commit({...t,chunks:async function*(){
    for(const [i,c] of t.chunks().entries()){
     if(i===at&&!killed){killed=true;s.window.kill();setTimeout(()=>s.fail(),20)}
     yield c
    }
   }})
   const ack=await flight
   same(ack.epoch,'1','代次不变')
   for(let i=0;i<9000;i++)f.put('machine/'+i,machineValue(i+at))
  }
  const last=f.step().take()
  same((await s.commit(last)).seq,toSeq(4),'之后照常')
  same((await collect(x=>s.load(x))).text,f.text,'内容')
  await s.release()
 },
 async '压实、书签、导出、回收'(env){
  const s=env.store(),f=new Fake('w').start(),r=random(9),texts=[]
  const go=async()=>{
   f.step()
   for(let i=0;i<10;i++)f.put('machine/'+r(2000),machineValue(r(1e6),r))
   if(!r(5))f.put('terrain/0/'+r(3),blobValue(30000+r(300000),r(1e6)))
   const t=f.take()
   await s.commit(t)
   texts.push(f.text)
  }
  const read=async(w,from,want,what)=>ok((await collect(x=>s.records(w,from,x))).text===want,what)
  for(let i=0;i<2000;i++)f.put('machine/'+i,machineValue(i))
  await s.create('w',f.take())
  texts.push(f.text)
  while(texts.length<11)await go()
  await s.bookmark('十')
  await s.compact()
  while(texts.length<21)await go()
  const out=await s.pin({seq:toSeq(15)})
  await s.compact()
  // 边压实、回收边提交、改固定点。
  const work=s.compact().then(()=>s.collect())
  for(let i=0;i<8;i++)await go()
  await s.bookmark('早',toSeq(18))
  await work
  await Promise.all([s.compact(),go(),s.bookmark('十一',toSeq(21))])
  const before=(await env.count('w')).blobs
  await s.collect()
  const after=(await env.count('w')).blobs
  ok(after<before,'回收删了页：'+before+' 到 '+after)
  for(const [name,n] of [['十',10],['早',18],['十一',21]])await read('w',{name},texts[n],'书签 '+name)
  await read('w',{job:out.job},texts[15],'导出')
  await s.unpin(out.job)
  same(await s.diagnose('w').then(d=>[d.status,d.reach.seq,d.bookmarks.every(b=>b.ok)]),['ok',toSeq(texts.length-1),true],'诊断')
  // 搬成新世界、列出、删掉。
  const made=await s.branch('w',{name:'早'})
  same((await s.list()).map(w=>[w.world,w.held,w.bookmarks.length]).sort(),[[made.world,false,0],['w',true,3]].sort(),'目录')
  await s.remove(made.world)
  same([(await s.list()).length,(await env.count(made.world)).blobs],[1,0],'删掉了')
  // 压实到一半存储 Worker 没了，接着用；又被别的窗口接管。
  for(let i=0;i<3;i++){
   await go()
   const half=s.compact().catch(e=>e.code)
   await new Promise(go=>setTimeout(go,i*4))
   s.window.kill()
   s.fail()
   await half
   await go()
   await s.compact()
  }
  ok((await collect(x=>s.load(x))).text===texts.at(-1),'重启之后')
  await go()
  const b=env.store(),half=Promise.all([s.compact().catch(e=>e.code),s.collect().catch(e=>e.code)])
  same((await b.open('w',{write:true,force:true})).writing,true,'接管')
  await half
  await b.compact()
  for(const n of ['十','早','十一'])await b.unbookmark(n)
  await b.collect()
  ok((await collect(x=>b.load(x))).text===texts.at(-1),'接管之后')
  same((await b.diagnose('w')).status,'ok','接管之后的诊断')
  await b.release()
 }
}
// env.prepare(第几条) 换一个空库，返回 {store(options),count(world),commits}，env.finish 收尾。返回 [条数, 大批的页数和事务数]。
export async function commitSuite(env){
 await codec()
 let n=0,sizes
 for(const [title,test] of Object.entries(tests)){
  const e=await env.prepare(n++)
  try{sizes=await test(e)??sizes}catch(x){throw Error(title+'：'+x.message,{cause:x})}
  await e.finish()
 }
 return {count:n+1,sizes}
}
