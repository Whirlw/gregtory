// 一批怎样提交的测试，只在 node 里对内存后端跑：提交协议第 9.2 节 C1 到 C17，再把每个断点都断一次。
// 由 store.js 调用。写者切换、示例和损坏在 store-writers.js，和浏览器共用的部分在 store-commit-suite.js。
import {Disk,sweep} from '../src/runtime/store/memory.js'
import {Link} from '../src/runtime/store/link.js'
import {Writer} from '../src/runtime/store/commit.js'
import {STORES,nextU,stampHead,toSeq} from '../src/runtime/store/codec.js'
import {commitSuite} from './store-commit-suite.js'
import {Air,Fake,blobValue,collect,fails,machineValue,ok,same} from './store-kit.js'
import {ALL,ALLOC,DB,PAGES,after,isTx,num,opened,recover,state,stop,writes} from './store-window.js'
// 提交 A=1 已完成、准备提交 N=2 的盘。big 时 N 超过一个事务，要分段写页、封口再发布。
async function base(big){
 const disk=new Disk(),s=opened(disk),f=new Fake('w').start(),texts=[]
 const step=async(t,make)=>{texts.push(f.text);await make(t)}
 for(let i=0;i<2500;i++)f.put('machine/'+i,machineValue(i))
 await step(f.take(),t=>s.create('w',t))
 f.step().put('machine/1',machineValue(7))
 await step(f.take(),t=>s.commit(t))
 f.step().put('a',blobValue(600000,1))
 if(big)for(let i=0;i<2500;i++)f.put('machine/'+i,machineValue(i+1))
 const next=f.take()
 texts.push(f.text)
 stop(s)
 // N 之后再来一批，看续上之后还能不能走。
 return {disk,next,texts,after(epoch){
  const g=new Fake('w',{epoch})
  g.state=new Map(f.state)
  g.tick=f.tick
  g.step(9).put('machine/2',machineValue(99))
  return {t:g.take(),text:g.text}
 }}
}
async function commits(){
 const small=await base(false),large=await base(true)
 // 从 A 出发以代次 2 接着提交 N。arrange(进程) 布置故障。返回结果和现场。
 const scene=async(b,arrange,options)=>{
  const disk=b.disk.copy(),s=opened(disk,undefined,options),head=await s.open('w',{write:true})
  same([head.epoch,state(disk).seq],['2',1],'起点')
  const from=s.window.client.points.length,f=arrange?.(s.window.client)
  const result=await s.commit(b.next).then(ack=>({ack}),error=>({error}))
  if(f)ok(f.point,'故障没有落下')
  return {disk,s,result,points:s.window.client.points.slice(from),now:state(disk)}
 }
 // 进程死了重开：序号、内容都对，旧批不会自己发布，接着提交时序号紧接、作业号不复用。
 const reopened=async(name,b,disk,seq)=>{
  const was=state(disk),r=await recover(disk,b.texts)
  same([r.seq,r.head.epoch,state(disk).journal.length],[seq,nextU(was.epoch),was.journal.length],name+' 恢复')
  const ack=await r.s.commit(b.after(r.head.epoch).t)
  same([ack.seq,ack.batch],[toSeq(seq+1),nextU(was.high)],name+' 之后的提交')
  stop(r.s)
 }
 // 断在某处、进程死掉。want 是盘上应有的样子，pages 是本批在盘上的页种类。
 const broken=async(name,b,on,{pages=[],...want},seq,n=1)=>{
  const {disk,s,now,result}=await scene(b,c=>c.fault({on,how:'kill',n}))
  stop(s)
  same({seq:now.seq,high:now.high,stages:now.stages,journal:now.journal.length},want,name+' 盘上')
  same(now.pages('3').map(p=>p.kind),pages,name+' 的页')
  ok(result.error,name+' 不应得到确认')
  await reopened(name,b,disk,seq)
 }

 // C1、C2：还没碰存储，内存里的改动随进程消失。
 await reopened('C1、C2',small,small.disk.copy(),1)
 for(const b of [small,large]){
  await broken('C3',b,isTx(ALLOC,'commit'),{seq:1,high:'2',stages:[],journal:1},1)
  await broken('C4',b,isTx(ALLOC,'ack'),{seq:1,high:'3',stages:['3,2,writing,0'],journal:1},1)
 }
 // 大批的页：600 KB 的记录是三页数据加一页跨度，然后是清单叶，最后是顶页。分两段写，第三个事务封口。
 const normal=await scene(large),whole=normal.now.pages('3').map(p=>p.kind)
 stop(normal.s)
 same(whole.slice(0,4),['data','data','data','span'],'大批开头的页')
 same(normal.points.filter(p=>p.kind==='commit').map(p=>p.stores.join()),[ALLOC,PAGES,PAGES,PAGES,ALL],'大批的事务')
 const half=await scene(large,c=>c.fault({on:isTx(PAGES,'ack'),how:'kill'})),first=half.now.pages('3').length
 stop(half.s)
 ok(first>4&&first<whole.length,'第一段写到部分清单为止')
 const writing=n=>({seq:1,high:'3',stages:['3,2,writing,'+n],journal:1,pages:whole.slice(0,n)})
 const sealed={...writing(whole.length),stages:['3,2,sealed,'+whole.length]}
 await broken('C5',large,isTx(PAGES,'commit'),writing(0),1)
 await broken('C6',large,isTx(PAGES,'ack'),writing(first),1)
 await broken('C7',large,isTx(PAGES,'commit'),writing(first),1,2)
 await broken('C8',large,isTx(PAGES,'commit'),writing(whole.length),1,3)
 await broken('C9',large,isTx(PAGES,'ack'),sealed,1,3)
 // 小批没有 C5 到 C9：申请之后的下一个写事务就是发布。
 const quick=await scene(small),few=quick.now.pages('3').map(p=>p.kind)
 stop(quick.s)
 same(quick.points.filter(p=>p.kind==='commit').map(p=>p.stores.join()),[ALLOC,ALL],'小批的事务')
 for(const b of [small,large]){
  // 发布回滚时，大批停在封口，小批的页一起消失，停在刚申请。
  const left=b===large?sealed:writing(0),all=b===large?whole:few
  for(const [name,on] of [['C10',()=>writes('journal')],['C11',()=>after(writes('journal'),writes('heads'))],['C12',()=>isTx(ALL,'commit')]]){
   await broken(name,b,on(),left,1)
   const {disk,s,result,now}=await scene(b,c=>c.fault({on:on(),how:'abort'}))
   same([result.error.code,s.pending,now.seq,now.stages,now.journal.length,now.pages('3').length],['abort',true,1,left.stages,1,left.pages.length],name+' 回滚')
   // 同一批原样重试，作业号不变，只发布一次。
   const ack=await s.retry()
   same([ack.seq,ack.batch,state(disk).journal.length],[toSeq(2),'3',2],name+' 重试')
   stop(s)
   await reopened(name,b,disk,2)
  }
  // C13：结局未知。进程还在就先读头和日志再决定，没写进去的重发同一批，写进去的不再写。
  for(const [on,times] of [['commit',2],['ack',1]]){
   const {disk,s,result,points}=await scene(b,c=>c.fault({on:isTx(ALL,on),how:'lost'}))
   same([result.ack?.seq,result.ack?.batch,state(disk).journal.length],[toSeq(2),'3',2],'C13 '+on)
   same(points.filter(isTx(ALL,'commit')).length,times,'C13 发布事务的次数')
   const next=points.slice(points.findIndex(isTx(ALL,on))+1).slice(0,3)
   same(next.map(p=>[p.kind,p.store]),[['read','heads'],['read','heads'],['read','journal']],'C13 先核实')
   stop(s)
   await reopened('C13',b,disk,2)
  }
  await broken('C13',b,isTx(ALL,'commit'),left,1)
  // C14：已经提交，complete 没有送达。作业描述没了，日志在，页齐全。
  await broken('C14',b,isTx(ALL,'ack'),{seq:2,high:'3',stages:[],journal:2,pages:all},2)
  // C15：事务完成，确认没能发出。进程死了恢复 N；只是存储 Worker 死了，重启后查到已经发布，不再写。
  for(const dead of [true,false]){
   let cut=false
   const {disk,s,result}=await scene(b,null,{tap(d,send,s){
    if(cut||!d.value?.request||!d.value.epoch)return send(d)
    cut=true
    s.window.kill()
    setTimeout(()=>dead?s.close():s.fail())
   }})
   const now=state(disk)
   same([cut,now.seq,now.journal.length,now.stages],[true,2,2,[]],'C15 盘上')
   if(dead)ok(result.error,'C15 进程死了')
   else{
    same([result.ack?.seq,result.ack?.batch,result.ack?.epoch],[toSeq(2),'3','2'],'C15 重启后查到')
    same(s.window.client.points.filter(p=>p.kind==='commit').length,0,'C15 没有再写')
   }
   stop(s)
   await reopened('C15',b,disk,2)
  }
  // C16：确认重复到达、迟到、内容是别的批次的，都不会让一批应用两次，也不会错认。
  {
   const acks=[]
   let swap=false
   const {disk,s,result}=await scene(b,null,{tap(d,send){
    if(!d.value?.request||!d.value.epoch)return send(d)
    if(swap){swap=false;return send({...d,value:acks[0].d.value})}
    send(d)
    send(d)
    acks.push({d,send})
   }})
   same([result.ack.seq,acks.length],[toSeq(2),1],'C16 重复到达')
   const {t,text}=b.after('2')
   swap=true
   await fails(s.commit({...t,chunks:async function*(){for(const c of t.chunks()){acks[0].send(acks[0].d);yield c}}}),'history','C16 收到旧批次的确认')
   same([s.pending,s.head.seq],[true,toSeq(2)],'C16 没有错认')
   const n=disk.commits,ack=await s.retry()
   same([ack.seq,disk.commits-n,state(disk).journal.length],[toSeq(3),0,3],'C16 查明已经发布')
   ok((await collect(x=>s.load(x))).text===text,'C16 内容')
   stop(s)
  }
  // C17：确认之后又有改动，还没提交就死了。
  const {disk,s}=await scene(b)
  stop(s)
  await reopened('C17',b,disk,2)
 }
 {
  // C16：发布请求本身重复到达。
  const disk=small.disk.copy(),w=await Writer.create(new Link(disk.client().open,DB),'n',{request:'1',tick:'0',count:'2'}),f=new Fake('n').start()
  const put=async(request,t,head)=>{
   await w.begin({request,prev:head?.seq,prevHash:head?.digest,tick:t.tick,count:t.count})
   for(const c of t.chunks())await w.page(c)
   return w.seal()
  }
  const zero=await put('1',f.take()),a0=await w.publish(zero),one=await put('2',f.step().take(),a0),a1=await w.publish(one),n=disk.commits
  same([await w.publish(one),await w.publish(one),disk.commits],[a1,a1,n],'C16 重复发布')
  await fails(w.publish(zero),'history','C16 重发更早的批次')
  await fails(w.publish({...one,digest:zero.digest}),'conflict','C16 同序号另一批')
  await fails(w.begin({request:'2',prev:a0.seq,prevHash:a0.digest,tick:'1',count:'1'}),'stale','C16 发布过的请求再来')
 }
 // 准备途中已经写好的页坏了。丢了的由重发补上，作业不变；内容变了的整个作业放弃，换新作业号重写。
 for(const [what,change,batch] of [['丢了一页',undefined,'3'],['坏了一页',v=>{new Uint8Array(v.payload)[9]^=1;return v},'4']]){
  const disk=large.disk.copy(),s=opened(disk)
  let hit=false
  await s.open('w',{write:true})
  const ack=await s.commit({...large.next,chunks:async function*(){
   for(const [i,c] of large.next.chunks().entries()){
    if(i===large.next.parts.length-1&&!hit){
     while(!state(disk).pages('3').length)await new Promise(go=>setImmediate(go))
     disk.damage(DB,'blobs',['w','3',1],change)
     hit=true
    }
    yield c
   }
  }})
  same([hit,ack.seq,ack.batch],[true,toSeq(2),batch],what)
  same(state(disk).stages,batch==='3'?[]:['3,2,abandoned,'+whole.length],what+'的旧作业')
  stop(s)
  await reopened(what,large,disk,2)
 }
 {
  // 封口之后、发布之前，头变成了别的历史：不能接上去。
  const disk=small.disk.copy(),s=opened(disk,undefined,{tap(d,send){
   if(d.value?.top)for(const i of [0,1])disk.damage(DB,'heads',['w',i],h=>stampHead({...h,digest:'7'.repeat(32)}))
   send(d)
  }})
  await s.open('w',{write:true})
  await fails(s.commit(small.next),'history','头变了')
  same([state(disk).seq,state(disk).journal.length],[1,1],'头变了不发布')
  stop(s)
 }
 {
  // 封口之后、发布之前少了一页：发布查出来，从头重发补上，身份不变。
  let ids=[]
  const disk=large.disk.copy(),s=opened(disk)
  await s.open('w',{write:true})
  const ack=await s.commit({...large.next,sealed(id){if(ids.push(id.digest)===1)disk.damage(DB,'blobs',['w','3',1])}})
  same([ack.seq,ack.batch,ids],[toSeq(2),'3',[ack.digest,ack.digest]],'封口后少了一页')
  stop(s)
  await reopened('封口后少了一页',large,disk,2)
 }
 // S0：C1 到 C12 没有能玩的世界，C13 由 state 判定，C14 起是 S0。
 const blank=new Disk()
 ;(await blank.client().open(DB,STORES)).close()
 for(const n of [40,3800]){
  const f=new Fake('n').start()
  for(let i=0;i<n;i++)f.put('machine/'+i,machineValue(i))
  const t=f.take(),run=async at=>{
   const disk=blank.copy(),s=opened(disk)
   await fails(s.open('n'),'missing','还没有世界')
   const {client}=s.window
   if(at)client.fault({on:['commit','ack'],how:'kill',n:at})
   const result=await s.create('n',t).then(ack=>({ack}),error=>({error}))
   stop(s)
   return {disk,result,marks:client.points.filter(p=>p.kind==='commit')}
  }
  const {marks,result}=await run()
  same([result.ack.seq,marks.map(p=>p.stores.join())],[toSeq(0),n===40?[ALL,ALLOC,ALL]:[ALL,ALLOC,PAGES,PAGES,PAGES,ALL]],'S0 的事务')
  for(let at=1;at<=marks.length*2;at++){
   const {disk,result}=await run(at),now=state(disk,'n'),what=`S0 断在第 ${at} 处`,last=at===marks.length*2
   ok(result.error,what)
   same(now.state,at===1?undefined:last?'ready':'creating',what)
   if(last){const r=await recover(disk,[f.text],{world:'n'});same(r.seq,0,what);stop(r.s);continue}
   const s=opened(disk)
   await fails(s.open('n',{write:true}),at===1?'missing':'creating',what)
   // 占过的 ID 不能再用，没占上的可以。
   if(at>1)await fails(s.create('n',t),'taken',what);else await s.create('n',t)
   stop(s)
  }
 }
 console.log('提交：C1 到 C17，小批合并和大批分段各一遍，S0 另外一遍')
}

// 几批提交的每一个断点都断一次。
async function swept(){
 const disk=new Disk(),texts=[],batches=[]
 {
  const s=opened(disk),f=new Fake('w').start()
  for(let i=0;i<40;i++)f.put('machine/'+i,machineValue(i))
  await s.create('w',f.take())
  texts.push(f.text)
  stop(s)
  // 一小批、一大批、再一小批，大批含分片的记录和删除。
  const g=new Fake('w',{epoch:'2'}),push=()=>{batches.push(g.take());texts.push(g.text)}
  g.state=new Map(f.state)
  g.step().put('machine/3',machineValue(50))
  push()
  g.step().put('terrain/0/0',blobValue(700000,3))
  g.delete('machine/5')
  g.put('terrain/1/0',blobValue(400000,4))
  push()
  g.step().put('machine/5',machineValue(6))
  push()
 }
 const counts=[]
 for(const how of ['kill','lost','abort','quota','full']){
  const seen=new Set()
  let acked
  const points=await sweep(disk,async(client,d)=>{
   // 明确失败就原样重试，和游戏里一样。盘满的要等玩家腾出地方。
   const s=opened({client:()=>client}),retry=async f=>{
    for(let n=0;;n++)try{return await f(n)}catch(e){if(client.dead||n>2||!['abort','quota','unknown'].includes(e.code))throw e;if(d)d.full=null}
   }
   acked=0
   try{
    ok((await retry(()=>s.open('w',{write:true}))).writing,'写权')
    ok((await retry(()=>collect(x=>s.load(x)))).text===texts[0],'载入')
    for(const b of batches){const ack=await retry(n=>n?s.retry():s.commit(b));same(num(ack.seq),++acked,'确认的序号')}
    return acked
   }finally{s.close()}
  },async(client,point,{value,error},d)=>{
   const what=how+' '+JSON.stringify(point),{seq,journal}=state(d)
   same(journal.length,seq,what+' 日志和头')
   ok(seq===acked||seq===acked+1,`${what}：确认到 ${acked}，头在 ${seq}`)
   // 进程没死就必须自己走完。
   if(how!=='kill')same([error?.stack,value,seq],[undefined,3,3],what)
   const r=await recover(d,texts).catch(e=>{throw Error(what+'：'+e.message,{cause:e})})
   same(r.seq,seq,what)
   stop(r.s)
   seen.add(seq)
  },{how})
  if(how==='kill')same([...seen].sort(),[0,1,2,3],'每个前缀都碰到过')
  counts.push(how+' '+points.length+' 处')
 }
 console.log('逐个断点中断：'+counts.join('，')+'，恢复的都是头所指的完整前缀')
}
export async function commitTests(){
 let sizes
 for(const seed of [undefined,1,2]){
  const r=await commitSuite({prepare(){
   const disk=new Disk({seed}),air=new Air(),all=[]
   return {
    store(options){const s=opened(disk,air,options);all.push(s);return s},
    count:world=>({blobs:disk.dump(DB).blobs.filter(([k])=>k[0]===world).length,commits:disk.commits}),
    commits:true,
    finish:()=>stop(...all)
   }
  }})
  sizes=r.sizes
  if(seed===2)console.log(`编码和提交的共用部分：${r.count} 条，先来后到和两个种子`)
 }
 for(const {what,bytes,pages,commits} of sizes)console.log(`  ${what}：收到 ${(bytes/1e6).toFixed(2)} MB，${pages} 页，${commits} 个写事务`)
 await commits()
 await swept()
}
if(process.argv[1]?.endsWith('store-commit.js'))await commitTests()
