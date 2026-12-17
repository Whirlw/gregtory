// 写者切换和恢复的测试，只在 node 里对内存后端跑：提交协议第 9.5 节 W1 到 W11、第 11 节贯穿示例、
// 几个窗口随机交错、每一页和每一条逐个损坏。由 store.js 调用。
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {Link} from '../src/runtime/store/link.js'
import {Writer} from '../src/runtime/store/commit.js'
import {lineOf,records,trace} from '../src/runtime/store/restore.js'
import {Pages,Tree,concat} from '../src/runtime/store/tree.js'
import {canonical,nextU,stampBatch,stampHead,toSeq} from '../src/runtime/store/codec.js'
import {hash} from '../src/runtime/store/hash.js'
import {Air,Fake,blobValue,collect,fails,machineValue,ok,playerValue,random,same,working} from './store-kit.js'
import {ALL,ALLOC,DB,isTx,num,opened,recover,state,stop} from './store-window.js'
import RECORDS from '../crates/sim-core/tests/data/open/records.json' with {type:'json'}

// 第 11 节的四个边界。extra 给第 42 批以后各加一条大记录，让它们分段写。
function example(extra){
 const f=new Fake('w'),east={face:0,id:'1',pos:{x:0,y:0,z:0}},west={face:2,id:'2',pos:{x:2,y:0,z:0}}
 const a=(stock,credit,served)=>({anchor:{x:0,y:0,z:0},...working(0,null),hatches:[],machine:'warehouse',ports:[{at:[0,0,0],credit,face:0,mode:2,rate:5,resource:'copper',served}],recipe:null,rot:0,slots:[{produced:'0',resource:'copper',stock}],stopped:false})
 const b=(stock,credit,done=null)=>({anchor:{x:2,y:0,z:0},...working(0,done),hatches:[],machine:'warehouse',ports:[{at:[0,0,0],credit,face:2,mode:1,rate:5,resource:'copper',served:null}],recipe:'pressPlate',rot:0,slots:[{produced:'0',resource:'copper',stock},{produced:'0',resource:'plate',stock:0}],stopped:done===null})
 const pipe=credit=>({cells:[{credit,i:1,links:5,pipe:'itemPipe'}]})
 const members=hash(canonical([[0,0,0,1,0,'1'],[0,0,1,0],[0,0,2,1,2,'2']])),net=due=>({due,first:{x:0,y:0,z:0},left:null,members,next:east,since:null,sleeping:false})
 const texts={},batches={}
 const seal=n=>{
  if(extra&&n>41)f.put('terrain/9/'+n,blobValue(1300000,n))
  batches[n]=f.take()
  texts[n]=f.text
 }
 f.tick=163
 f.nextId='4'
 f.put('player',playerValue({brick:'4'}))
 f.put('machine/1',a(10,'10',null))
 f.put('machine/2',b(0,'10'))
 f.put('pipes/0/0/0/0',pipe('10'))
 f.put('network/3',net('164'))
 seal(41)
 f.step()
 f.put('machine/1',a(7,'0',west))
 f.put('machine/2',b(3,'0'))
 f.put('pipes/0/0/0/0',pipe('0'))
 f.put('network/3',net('168'))
 seal(42)
 f.step()
 f.put('machine/2',b(2,'0',168))
 seal(43)
 f.nextId='5'
 f.put('player',playerValue({brick:'2'}))
 f.put('machine/4',{anchor:{x:31,y:-1,z:0},...working(0,null),hatches:[],machine:'block',ports:[],recipe:null,rot:0,slots:[],stopped:false})
 seal(44)
 return {texts,batches}
}
// 从恢复出的条目流读第 11.4 节的表：A 铜、B 铜、在制投入、板预留、建材、机器 4、下一 ID、Tick。
// 后面接着第 11.2 节的三项：B 的 done 和 energy、域的 due。
function ledger(text){
 const f=Fake.from('w',text,'1'),at=k=>f.state.get(k)?.[1],b=at('machine/2'),run=b.done===null?0:1,{due}=at('network/3')
 return [at('machine/1').slots[0].stock,b.slots[0].stock,run,run,+at('player').stock.brick,!!at('machine/4'),+f.nextId,f.tick,b.done,b.energy,due]
}
const LEDGER={41:[10,0,0,0,4,false,4,163,null,'0','164'],42:[7,3,0,0,4,false,4,164,null,'0','168'],43:[7,2,1,1,4,false,4,165,'168','8','168'],44:[7,2,1,1,2,true,5,165,'168','8','168']}
// 头在 41、最后一次的代次是 6 的盘，内容是示例的基线。S0 到 S40 只是时钟在走。
async function at41(extra){
 const {texts,batches}=example(extra),disk=new Disk(),s=opened(disk),f=Fake.from('w',texts[41],'1')
 f.tick=122
 f.put('player',f.state.get('player')[1])
 for(const [k,[,v]] of [...f.state])f.put(k,v)
 await s.create('w',f.take())
 for(let n=1;n<41;n++){
  if(n%8===0){await s.release();await s.open('w',{write:true})}
  await s.commit(f.step().take())
 }
 await s.commit(batches[41])
 await s.release()
 stop(s)
 same([state(disk).seq,state(disk).epoch,state(disk).held],[41,'6',false],'起点')
 return {disk,texts,batches}
}

// 造的记录和规则一侧写出来的字段必须一样多、一样名字，不然测的就不是会存进去的东西。
function shaped(){
 const kind=k=>k.split('/')[0],keys=v=>Object.keys(v).sort(),want=new Map(Object.entries(RECORDS).map(([k,v])=>[kind(k),keys(JSON.parse(v))]))
 const rows=example().texts[44].split('\n').slice(0,-1).map(l=>JSON.parse(l)).map(([k,,v])=>[k,v])
 for(const [k,v] of [...rows,['machine/造的',machineValue(1)]])same(keys(v),want.get(kind(k)),k+' 的字段')
}
async function walkthrough(){
 shaped()
 let points=0
 for(const extra of [false,true]){
  let {disk,texts,batches}=await at41(extra)
  for(const n of [41,42,43,44])same(ledger(texts[n]),LEDGER[n],'夹具 '+n)
  for(const n of [42,43,44]){
   // 先冻结这一批和下一批，再去写：后面的变化已经在内存里了，恢复结果里不能有。
   for(const how of ['kill','lost']){
    let acked=false,mark=0
    const all=await sweep(disk,async client=>{
     const s=opened({client:()=>client})
     acked=false
     try{
      await s.open('w',{write:true})
      mark=client.points.length
      await s.commit(batches[n])
      acked=true
     }finally{s.close()}
    },async(client,point,_,d)=>{
     const last=isTx(ALL,'ack')(point),before=point.stores?.join()===ALLOC||!point.stores
     const what=`${n}，${how} ${JSON.stringify(point)}`,r=await recover(d,texts)
     // C1 到 C12 是前一批，C14 以后是这一批；lost 时进程还在，自己查明后走完。
     same(r.seq,how==='lost'||last?n:n-1,what)
     if(before)ok(how==='lost'||!acked,what)
     const {text}=await collect(x=>r.s.load(x)),got=ledger(text)
     same(got,LEDGER[r.seq],what)
     // 铜一件不多一件不少；机器 4 和扣掉的建材总是一起出现。
     same([got[0]+got[1]+got[2],got[5]],[10,got[4]===2],what+' 对账')
     stop(r.s)
    },{how})
    points+=all.length
    ok(mark>0,'')
   }
   // 真正提交，往下走。代次由新窗口递增。
   const s=opened(disk)
   await s.open('w',{write:true})
   await s.commit(batches[n])
   same(ledger((await collect(x=>s.load(x))).text),LEDGER[n],'提交 '+n)
   stop(s)
  }
 }
 console.log(`贯穿示例：41 到 44，整批和分段各一遍，断了 ${points} 处，物料都对得上`)
}

async function takeovers(){
 for(const extra of [false,true]){
  const b=await at41(extra),t42=b.batches[42],sealed=['43','7','sealed'].join()
  // 旧窗口代次 7 准备 42。hold 在它停住时兑现。
  const scene=async(options)=>{
   const disk=b.disk.copy(),air=new Air(),old=opened(disk,air,options)
   same((await old.open('w',{write:true})).epoch,'7','旧代次')
   return {disk,air,old,fresh:()=>opened(disk,air)}
  }
  // 封口的回话扣下，旧窗口停在「准备好了，还没请求发布」。
  const prepared=async()=>{
   let go,hit
   const reached=new Promise(r=>{hit=r}),x=await scene({tap(d,send){if(d.value?.top&&!go){go=()=>send(d);hit()}else send(d)}})
   const flight=x.old.commit(t42).then(ack=>({ack}),error=>({error}))
   await reached
   return {...x,flight,go}
  }
  const held=async on=>{
   const x=await scene(),f=x.old.window.client.fault({on:isTx(ALL,on),how:'hold'}),flight=x.old.commit(t42).then(ack=>({ack}),error=>({error}))
   await f.hit
   return {...x,flight,go:f.release}
  }
  const take=s=>s.open('w',{write:true,force:true,expect:'7'})
  const is=(disk,epoch,seq,what)=>{const n=state(disk);same([n.epoch,n.seq,n.journal.length],[epoch,seq,seq],what);return n}
  const ends=async(disk,seq,what,epoch)=>{const r=await recover(disk,b.texts);same([r.seq,epoch&&r.head.epoch],[seq,epoch],what+' 恢复');same(ledger((await collect(x=>r.s.load(x))).text),LEDGER[seq],what);stop(r.s)}

  {// W1：新窗口只读打开，旧窗口还能发布。
   const {disk,old,fresh,flight,go}=await prepared(),now=is(disk,'7',41,'W1'),s=fresh()
   same(now.stages.map(x=>x.replace(/,\d+$/,'')),[extra?sealed:'43,7,writing'],'W1 旧作业')
   same((await s.open('w')).writing,false,'W1 只读')
   ok((await collect(x=>s.load(x))).text===b.texts[41],'W1 只读载入')
   same((await s.open('w',{write:true})).writing,false,'W1 不打扰持有者')
   const copy=disk.copy()
   await ends(copy,41,'W1','8')
   go()
   same((await flight).ack.seq,toSeq(42),'W1 旧写权仍有效')
   stop(old,s)
  }
  {// W2：接管排着队，旧发布没有提交就没了。
   const {disk,old,fresh}=await held('commit'),s=fresh(),taking=take(s)
   for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r))
   is(disk,'7',41,'W2')
   await ends(disk.copy(),41,'W2','8')
   stop(old)
   same([(await taking).epoch,(await taking).seq],['8',toSeq(41)],'W2 接着接管')
   stop(s)
   await ends(disk,41,'W2','9')
  }
  {// W3：旧发布先提交，接管必须读到 42。
   const {disk,old,fresh,flight,go}=await held('commit'),s=fresh(),taking=take(s)
   for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r))
   const f=s.window.client.fault({on:isTx(ALLOC,'commit'),how:'hold'})
   go()
   await f.hit
   is(disk,'7',42,'W3')
   await ends(disk.copy(),42,'W3')
   f.release()
   same([(await taking).epoch,(await taking).seq],['8',toSeq(42)],'W3 接管读到 42')
   same((await flight).ack?.seq,toSeq(42),'W3 旧窗口的确认')
   stop(old,s)
  }
  {// W4：接管事务已经写了新代次，然后回滚。
   const {disk,old,fresh,flight,go}=await prepared(),s=fresh()
   await s.open('w')
   s.window.client.fault({on:isTx(ALLOC,'commit'),how:'abort'})
   await fails(take(s),'abort','W4')
   is(disk,'7',41,'W4')
   same(s.writing,false,'W4 没有写权')
   await ends(disk.copy(),41,'W4','8')
   go()
   same((await flight).ack.seq,toSeq(42),'W4 旧窗口照常')
   stop(old,s)
  }
  // W5：接管结果未知。没提交就再接管一次；提交了，新代次分不清是谁的，要重新问过再接管。
  for(const [on,epoch] of [['commit','8'],['ack','9']]){
   const {disk,old,fresh}=await prepared(),s=fresh()
   await s.open('w')
   s.window.client.fault({on:isTx(ALLOC,on),how:'lost'})
   same(await take(s).then(h=>[h.writing,h.epoch,h.seq]),[true,epoch,toSeq(41)],'W5 '+on)
   is(disk,epoch,41,'W5')
   stop(old,s)
   await ends(disk,41,'W5')
   const x=await prepared(),n=x.fresh()
   await n.open('w')
   n.window.client.fault({on:isTx(ALLOC,on),how:'kill'})
   ok((await take(n).catch(e=>e)) instanceof Error,'W5 被杀')
   is(x.disk,on==='commit'?'7':'8',41,'W5 被杀')
   stop(x.old,n)
   await ends(x.disk,41,'W5 被杀')
  }
  {// W6、W7、W10、W11：接管先提交。
   const {disk,old,fresh,flight,go}=await prepared(),s=fresh(),link=new Link(old.window.client.open,DB),stale=await Writer.resume(link,'w','7')
   same(await take(s).then(h=>[h.epoch,h.seq]),['8',toSeq(41)],'W6')
   same(is(disk,'8',41,'W6').stages.map(x=>x.replace(/,\d+$/,'')),[extra?sealed:'43,7,writing'],'W6 旧作业留着')
   await ends(disk.copy(),41,'W6','9')
   const before=canonical(Object.entries(disk.dump(DB)).map(([k,v])=>[k,v.map(([k])=>k)]))+canonical(state(disk).head)
   go()
   const {error}=await flight
   same([error?.code,error?.published,old.lost,old.pending],['lost',false,true,true],'W7 旧窗口被拒绝，内存还在')
   // W10：旧窗口的换根、清日志、清页都被同一道检查挡住。
   const first=disk.dump(DB).blobs[0][0]
   for(const [stores,fn] of [
    [['heads','blobs','staging'],(t,h)=>t.put('heads',['w',0],{...h,root:null})],
    [['heads','journal','staging'],t=>t.clear('journal',['w'])],
    [['heads','blobs','staging'],t=>t.delete('blobs',first)]
   ])await fails(stale.write(stores,fn),'lost','W10')
   await fails(stale.abandon(),'lost','W10 废弃作业')
   await fails(stale.begin({request:'9',prev:toSeq(41),prevHash:state(disk).head.digest,tick:'164',count:'1'}),'lost','W10 申请')
   await stale.release()
   same(canonical(Object.entries(disk.dump(DB)).map(([k,v])=>[k,v.map(([k])=>k)]))+canonical(state(disk).head),before,'W7、W10 盘上没有变化')
   // W11：新窗口发布自己的 42，旧窗口再来核实，只得到「没有发布」。
   const g=Fake.from('w',b.texts[41],'8')
   g.step().put('player',playerValue({brick:'3'}))
   const ack=await s.commit(g.take()),now=is(disk,'8',42,'W11')
   same([now.journal[41].epoch,now.journal[41].batch===ack.batch,ack.batch],['8',true,'44'],'W11 是新写者的批次')
   await fails(stale.settle({batch:'43',seq:toSeq(42),prev:toSeq(41),prevHash:'0'.repeat(32),tick:'164',digest:'0'.repeat(32)}),'lost','W11 旧窗口核实').then(e=>same(e.published,false,'W11 没有发布'))
   const r=await recover(disk,{42:g.text})
   same(r.seq,42,'W11 只有新批内容')
   stop(old,s,r.s)
  }
  {// W8：旧发布先提交，确认丢了，随后接管。旧窗口只能知道 42 已经发布，拿不回写权。
   const x=await scene({tap(d,send,s){if(d.value?.request&&d.value.epoch){s.window.kill();hit()}else send(d)}})
   let hit
   const reached=new Promise(r=>{hit=r}),flight=x.old.commit(t42).then(ack=>({ack}),error=>({error}))
   await reached
   const s=x.fresh()
   same(await take(s).then(h=>[h.epoch,h.seq]),['8',toSeq(42)],'W8')
   is(x.disk,'8',42,'W8')
   x.old.fail()
   const {error}=await flight
   same([error?.code,error?.published,x.old.lost],['lost',true,true],'W8 旧窗口')
   is(x.disk,'8',42,'W8 没有重发')
   stop(x.old,s)
   await ends(x.disk,42,'W8','9')
  }
  // W9：接管后载入途中又断了，重开从头载入。
  for(const seq of [41,42])for(const n of [1,9,20]){
   const x=seq===41?await prepared():await scene()
   if(seq===42)await x.old.commit(t42)
   const s=x.fresh()
   await take(s)
   const f=s.window.client.fault({on:'read',how:'kill',n})
   ok((await collect(g=>s.load(g)).catch(e=>e)) instanceof Error,'W9 载入中断')
   ok(f.point,'W9 没有断在载入途中')
   is(x.disk,'8',seq,'W9')
   stop(x.old,s)
   await ends(x.disk,seq,'W9','9')
  }
 }
 // 两个窗口同时接管，只有一个成功，另一个退回只读。
 for(let seed=0;seed<8;seed++){
  const disk=new Disk({seed}),air=new Air(),old=opened(disk,air)
  await old.create('w',new Fake('w').start().take())
  const two=[opened(disk,air),opened(disk,air)]
  const got=await Promise.all(two.map(s=>s.open('w',{write:true,force:true,expect:'1'})))
  same([got.filter(h=>h.writing).length,state(disk).epoch],[1,'2'],'同时接管')
  same(got.map(h=>h.epoch),['2','2'],'都看到新代次')
  stop(old,...two)
 }
 console.log('写者切换：W1 到 W11，整批和分段各一遍，同时接管只有一个成功')
}

// 几个窗口同时玩一个世界：提交、接管、重试、被杀、丢回执、停住再醒。每个窗口从自己载入的内容往下改。
async function contest(seed){
 const r=random(seed*7919+1),disk=new Disk({seed}),air=new Air(),made=new Map(),acks=[],tally={}
 const count=k=>{tally[k]=(tally[k]??0)+1}
 {
  const s=opened(disk,air),f=new Fake('w').start()
  for(let i=0;i<10;i++)f.put('machine/'+i,machineValue(i))
  await s.create('w',f.take())
  made.set('0',f.text)
  stop(s)
 }
 const tick=async()=>{for(let i=r(12);i>0;i--)await new Promise(go=>setImmediate(go))}
 const play=async name=>{
  let s=opened(disk,air),f=null,next
  for(let turn=0;turn<9;turn++){
   if(r(3)===0){
    const how=['kill','lost','abort','quota','hold'][r(5)],{client}=s.window
    if(client&&!client.dead){const x=client.fault({how,n:1+r(25)});if(how==='hold')x.hit.then(tick).then(x.release)}
   }
   await tick()
   try{
    if(!f){
     // 取得了写权、载入失败的，只重新载入。
     const head=s.writing&&!s.lost?{...s.head,writing:true}:await s.open('w',{write:true,force:r(3)>0})
     const {text,meta}=await collect(x=>s.load(x)),from=state(disk)
     // 载入的总是某个已提交边界的完整内容。
     const row=from.journal[num(meta.seq)-1]
     ok(text===made.get(row?row.epoch+'/'+num(row.seq):'0'),`${name} 载入的不是提交 ${meta.seq}`)
     count(head.writing?'接管':'只读')
     if(head.writing)f=Fake.from('w',text,head.epoch);else continue
    }
    if(!s.pending){
     f.step()
     for(let i=0;i<3;i++){const k='machine/'+r(15);r(4)?f.put(k,machineValue(r(99),r)):f.state.has(k)&&f.delete(k)}
     if(r(4)===0)f.put('terrain/0/'+r(3),blobValue(1200000,r(2)))
     const t=f.take()
     made.set(s.head.epoch+'/'+(num(s.head.seq)+1),f.text)
     next=s.commit(t)
    }else next=s.retry()
    acks.push(await next)
    count('提交')
    if(r(8)===0){await s.release();f=null;count('放开')}
   }catch(e){
    count(e.code??e.reason??'bug')
    if(!['lost','closed','worker','abort','quota','unknown'].includes(e.code))throw e
    // 写权没了：丢弃内存，重新打开。进程死了：换一个新进程。
    if(s.window.client.dead){stop(s);s=opened(disk,air);f=null}
    else if(e.code==='lost'||!s.writing)f=null
   }
  }
  stop(s)
 }
 await Promise.all(['甲','乙','丙'].slice(0,2+seed%2).map(play))
 // 单链、没有空洞，确认过的都在，内容等于那一批冻结时的样子。
 const {journal,seq,stages}=state(disk)
 same(journal.map(j=>num(j.seq)),Array.from({length:seq},(_,i)=>i+1),'日志连续')
 journal.forEach((j,i)=>{if(i)same([j.prev,j.prevHash],[journal[i-1].seq,journal[i-1].digest],'链')})
 same(new Set(journal.map(j=>j.batch)).size,journal.length,'批次 ID 不重复')
 for(const a of acks)same([journal[num(a.seq)-1]?.batch,journal[num(a.seq)-1]?.digest],[a.batch,a.digest],'确认过的批次还在')
 same(new Set(acks.map(a=>a.seq)).size,acks.length,'一个序号只确认一次')
 for(const x of stages)ok(!journal.some(j=>j.batch===x.split(',')[0]),'发布过的作业没有描述')
 for(let n=1;n<=seq;n++)ok(made.has(journal[n-1].epoch+'/'+n),'来历不明的批次')
 const want=n=>n?made.get(journal[n-1].epoch+'/'+n):made.get('0'),last=await recover(disk,{[seq]:want(seq)})
 stop(last.s)
 return {tally,seq}
}
async function contested(){
 const all={}
 let batches=0
 for(let seed=1;seed<=40;seed++){
  const {tally,seq}=await contest(seed).catch(e=>{throw Error('种子 '+seed+'：'+e.message,{cause:e})})
  batches+=seq
  for(const [k,n] of Object.entries(tally))all[k]=(all[k]??0)+n
 }
 for(const k of ['接管','提交','lost','abort','quota','只读','放开'])ok(all[k]>0,'随机交错没有碰到 '+k)
 console.log(`随机交错：40 个种子，${batches} 批，`+Object.entries(all).map(([k,n])=>k+' '+n).join('，'))
}

// 真正的压实还没有：测试自己把当前边界整份重写成新根，只为得到两个根。
async function newRoot(disk,s){
 const w=await Writer.resume(new Link(s.window.client.open,DB),'w',s.head.epoch),{head}=w,t=await trace(w.reader,head.root,head.seq)
 const job=await w.write(['heads'],(t,h)=>{const high=nextU(h.high),n=stampHead({...h,high});t.put('heads',['w',0],n);t.put('heads',['w',1],n);return high})
 const pages=new Pages('w',w.epoch,job),tree=new Tree(pages,'index')
 for await(const r of records(w.reader,t))tree.line(concat(lineOf(r)).slice(0,-1))
 const count=String(tree.count),index=tree.finish(),root=pages.json('root',{world:'w',seq:head.seq,tick:head.tick,batch:head.batch,digest:head.digest,count,index})
 await w.write(['heads','blobs'],(t,h)=>{
  for(const p of pages.out)t.add('blobs',['w',job,p.no],p)
  const n=stampHead({...h,previous:h.root,root})
  t.put('heads',['w',0],n)
  t.put('heads',['w',1],n)
 })
 await w.link.close()
 return job
}
async function damages(){
 const disk=new Disk(),s=opened(disk),f=new Fake('w').start(),texts=[]
 for(let i=0;i<150;i++)f.put('machine/'+i,machineValue(i))
 f.put('terrain/0/0',blobValue(9000,1))
 const put=async go=>{const t=f.take();texts.push(f.text);await go(t)}
 await put(t=>s.create('w',t))
 let root
 for(let n=1;n<=5;n++){
  f.step().put('machine/'+n,machineValue(n+9))
  if(n===2)f.put('terrain/1/0',blobValue(300000,2))
  if(n===4)f.put('terrain/0/0',blobValue(5000,3))
  if(n===5)f.delete('machine/7')
  await put(t=>s.commit(t))
  if(n===3)root=await newRoot(disk,s)
 }
 stop(s)
 // 载入要么给出正确的完整内容，要么报出坏的位置；边界取两个根里走得最远的。
 const look=async d=>{
  const s=opened(d),before=canonical(d.dump(DB).heads.map(([,h])=>h??null))
  await s.open('w').catch(e=>{if(e.code!=='damaged')throw e})
  const got=await collect(x=>s.load(x)).then(({text,meta})=>({seq:num(meta.seq),right:text===texts[5]}),e=>({code:e.code,key:e.place?.key,store:e.place?.store,at:num(e.place?.seq)}))
  const b=await s.diagnose('w'),write=await s.open('w',{write:true}).then(()=>'写',e=>e.code)
  stop(s)
  if(got.code)same(write==='写'||canonical(d.dump(DB).heads.map(([,h])=>h??null))===before,true,'损坏之后没有动头')
  return {got,write,reach:num(b.reach?.seq),root:b.reach?.root[0]??null,status:b.status,faults:b.faults}
 }
 const clean=await look(disk.copy())
 same([clean.got,clean.reach,clean.root,clean.faults],[{seq:5,right:true},5,root,[]],'没坏时')
 const hit=async(what,store,key,change,want)=>{
  const d=disk.copy()
  d.damage(DB,store,key,change)
  const x=await look(d)
  same([x.got.code,x.got.store,x.got.key,x.reach,x.root],[...want],what)
  return x
 }
 const journal=n=>['w',toSeq(n)],flip=v=>{new Uint8Array(v.payload)[v.length>>1]^=1;return v},job=n=>disk.dump(DB).journal[n-1][1].batch
 await hit('末批清单','blobs',['w',job(5),0],flip,['damaged','blobs',['w',job(5),0],4,root])
 await hit('末批清单缺页','blobs',['w',job(5),0],undefined,['damaged','blobs',['w',job(5),0],4,root])
 await hit('日志缺一条','journal',journal(4),undefined,['damaged','journal',journal(4),3,root])
 await hit('日志改了 Tick','journal',journal(4),v=>({...v,tick:'9'}),['damaged','journal',journal(4),3,root])
 await hit('日志换成另一条合格的','journal',journal(5),v=>stampBatch({...v,prevHash:'0'.repeat(32)}),['damaged','journal',journal(5),4,root])
 const current=disk.dump(DB).heads[0][1].root
 await hit('当前根','blobs',['w',current[0],current[1]],flip,['damaged','blobs',['w',current[0],current[1]],5,'1'])
 await hit('当前根的索引','blobs',['w',root,disk.dump(DB).blobs.filter(([k,p])=>k[1]===root&&p.kind==='index')[0][0][2]],undefined,['damaged','blobs',['w',root,disk.dump(DB).blobs.filter(([k,p])=>k[1]===root&&p.kind==='index')[0][0][2]],5,'1'])
 // 头：一份坏了只能看不能写，两份不同不自动选，都没了也不当成没有这个世界。
 for(const change of [undefined,v=>({...v,seq:toSeq(9)})]){
  const x=await hit('一份头','heads',['w',1],change,['damaged','heads',['w',1],5,root])
  same(x.write,'damaged','头坏了不能取得写权')
 }
 const d=disk.copy()
 d.damage(DB,'heads',['w',1],v=>stampHead({...v,epoch:'9'}))
 same(await look(d).then(x=>[x.got.code,x.got.key,x.reach,x.write]),['damaged',['w'],null,'damaged'],'两份头不同')
 d.damage(DB,'heads',['w',0])
 d.damage(DB,'heads',['w',1])
 {
  const s=opened(d)
  await fails(s.open('w'),'damaged','头都没了')
  await fails(s.create('w',new Fake('w').start().take()),'taken','头都没了也不能重建')
  stop(s)
 }
 const e=disk.copy()
 for(const i of [0,1])e.damage(DB,'heads',['w',i],v=>stampHead({...v,digest:'7'.repeat(32)}))
 same(await look(e).then(x=>[x.got.code,x.got.key,x.reach]),['damaged',['w'],4],'头和末批对不上')
 // 逐条弄坏盘上的每一页、每一条日志：丢了，翻转一位，换成别的页。
 let silent=0,loud=0
 const r=random(3),all=disk.dump(DB)
 for(const store of ['blobs','journal'])for(const [key,value] of all[store])for(const way of ['丢','翻','换']){
  const d=disk.copy()
  d.damage(DB,store,key,way==='丢'?undefined:v=>{
   if(way==='换'){const rows=all[store].filter(([k])=>canonical(k)!==canonical(key));return structuredClone(rows[r(rows.length)][1])}
   if(store==='journal')return {...v,count:v.count+'1'}
   new Uint8Array(v.payload)[r(v.length)]^=1<<r(8)
   return v
  })
  const what=`${way} ${store} ${canonical(key)} ${value.kind??''}`,x=await look(d)
  if(x.got.code){
   loud++
   same([x.got.code,x.got.store,x.got.key],['damaged',store,key],what)
   ok(x.reach!==null&&x.reach>=3,what+' 还有一条路')
  }else{silent++;same(x.got,{seq:5,right:true},what)}
  // 不在任何路上的没有；只在上一根那条路上的由完整校验报出来。
  ok(x.faults.some(p=>canonical(p.key)===canonical(key)),what+' 完整校验没有发现')
 }
 ok(loud>20&&silent>5,'两种都碰到过')
 console.log(`损坏：头、根、索引、清单、数据页、日志逐条弄坏 ${loud+silent} 次，载入报出位置 ${loud} 次，其余不在当前路径上，完整校验全部发现`)
}
export async function writerTests(){
 await walkthrough()
 await takeovers()
 await damages()
 await contested()
}
if(process.argv[1]?.endsWith('store-writers.js'))await writerTests()
