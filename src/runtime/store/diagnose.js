// 世界坏了以后查清楚：哪里坏了、每条路最远走得到哪个提交。分类和处置见提交协议第 10 节。只读，不修任何东西。
import {CommitError,canonical,checkStage,damaged,refOf,same,seqOf,toSeq} from './codec.js'
import {Reader,checkedRecords,isFinal,trace} from './restore.js'
// 一条路：从一个根沿日志走到 target.seq，日志、索引和全部数据页都核对。走不到就停在最后一个站得住的边界。
// right(走到的边界) 核对它确实是 target。一步都站不住返回 null。
async function walk(reader,ref,target,right,report){
 try{
  for(let goal=target.seq;;){
   const t=await trace(reader,ref,goal)
   let bad=null
   if(t.fault)report(t.fault)
   else if(goal===target.seq&&!right(t))bad=damaged('heads',[reader.world],'头和它指的提交对不上',{seq:goal,type:'final'})
   if(!bad)try{for await(const _ of checkedRecords(reader,t));}catch(e){if(e.place?.type!=='record')throw e;bad=e}
   if(!bad)return {root:ref,base:t.root.seq,seq:t.seq,tick:t.tick,batch:t.batch,digest:t.digest}
   // 最后这一批不能认，退到前一批。根自己就是这一批的话，整个根都不能用。
   if(t.seq===t.root.seq)throw bad
   report(bad)
   goal=toSeq(seqOf(t.seq)-1n)
  }
 }catch(e){
  if(!e.place)throw e
  report(e)
  return null
 }
}
const further=(a,b)=>!a||b&&b.seq>a.seq?b:a
async function inspect(reader,rows,{head,missing,faults:loose}){
 const {world,link}=reader,faults=new Map()
 // 同一处坏在几条路上只报一次，on 是这几条路。
 const report=on=>e=>{
  const id=canonical([e.place.store,e.place.key,e.place.type]),f=faults.get(id)??faults.set(id,{...e.place,on:[]}).get(id)
  if(on&&!f.on.some(x=>same(x,on)))f.on.push(on)
 }
 loose.forEach(report())
 const out={world,state:head?.state??null,status:'none',target:null,reach:null,paths:[],lost:null,choices:[],bookmarks:[],exports:[]}
 const done=()=>({...out,faults:[...faults.values()]})
 if(missing)return {...done(),status:'missing'}
 if(head&&head.state!=='ready')return {...done(),status:head.state}
 const both=async(h,tag,all=[])=>{
  let best=null
  for(const [path,ref] of [['current',h.root],['previous',h.previous]])if(ref){
   const r=await walk(reader,ref,h,t=>isFinal(t,h),report({path,...tag}))
   if(r)all.push({...r,path})
   best=further(best,r&&{...r,path})
  }
  return best
 }
 // 没有发布过的作业坏了不影响已经发布的。
 for(const [key,s] of await link.read('staging',t=>t.scan('staging',[world])))try{checkStage(key,s)}catch(e){report()(e)}
 if(!head){
  if(rows.every(r=>r!==undefined)&&loose.some(e=>e.place.type==='conflict')){
   // 两份头都站得住却不同：各自走一遍，由人来选。
   for(const i of [0,1]){const r=await both(rows[i],{head:i});if(r)out.choices.push({...r,head:i})}
  }else{
   // 头都没了：翻出每一个根，沿日志能走多远走多远。最大的号不等于提交过的头，只列出来给人看。
   const roots=[],last=(await link.read('journal',t=>t.keys('journal',[world],{limit:1,reverse:true})))[0]?.[1]
   for(let from=[world];;){
    const part=await link.read('blobs',t=>t.scan('blobs',{from,to:[world+'\0']},{limit:64}))
    for(const [,p] of part)if(p?.kind==='root')roots.push(refOf(p))
    if(part.length<64)break
    from=[...part.at(-1)[0],0]
   }
   for(const ref of roots){
    const base=await reader.root(ref).catch(()=>null),goal=last>base?.seq?last:base?.seq
    const r=base&&await walk(reader,ref,{seq:goal},()=>true,report({path:'root',root:ref[0]}))
    // 几个根走到同一个提交，留一个就够。
    if(r&&!out.choices.some(c=>c.seq===r.seq&&c.digest===r.digest))out.choices.push({...r,head:null})
   }
   out.choices.sort((a,b)=>a.seq<b.seq?1:-1)
  }
  return {...done(),status:out.choices.length?'choose':'none'}
 }
 out.target={seq:head.seq,tick:head.tick,time:head.time}
 out.reach=await both(head,{},out.paths)
 for(const [name,m] of Object.entries(head.bookmarks)){
  const r=await walk(reader,m.root,m,t=>t.digest===m.digest&&t.root.seq===m.base,report({path:'bookmark',name}))
  out.bookmarks.push({name,seq:m.seq,tick:m.tick,time:m.time,ok:r?.seq===m.seq})
 }
 for(const [job,p] of Object.entries(head.exports)){
  const r=await walk(reader,p.root,p,t=>t.digest===p.digest&&t.root.seq===p.base,report({path:'export',job}))
  out.exports.push({job,seq:p.seq,ok:r?.seq===p.seq})
 }
 if(out.reach&&out.reach.seq<head.seq)out.lost={from:toSeq(seqOf(out.reach.seq)+1n),to:head.seq}
 const hurt=[...faults.values()].some(f=>f.type!=='staging')
 return {...done(),status:!out.reach?'none':out.lost?'partial':hurt?'whole':'ok'}
}
// 返回 {world,state,status,target,reach,paths,lost,choices,bookmarks,exports,faults}。
//  status  ok 没有坏。whole 有损坏，但最新的提交还能完整恢复。partial 只能恢复到 reach，lost 是丢掉的序号。
//          choose 没有可信的头，choices 是能走通的边界，要由人选。none 走不通，只能看书签和外部备份。
//          missing、creating、retired 是没有这个世界、没建完、已删除。
//  reach   {root,base,seq,tick,batch,digest,path}，path 是 current 或 previous。paths 是两条路各自走到哪，choices 的每项多一个 head，是第几份头。
//  faults  [{type,store,key,what,record,seq,on}]，type 见 codec.js 的 damaged，on 是哪几条路要经过它。
export async function diagnose(link,world){
 const reader=new Reader(link,world)
 const look=async()=>{const rows=await link.read('heads',t=>Promise.all([0,1].map(i=>t.get('heads',[world,i]))));return {rows,judged:await reader.heads()}}
 // 查的途中别的窗口可能压实、回收了，那时缺的页不算坏。
 const mark=({head,faults})=>JSON.stringify([faults.length,head&&[head.state,head.epoch,head.root,head.previous,head.bookmarks,head.exports]])
 for(let n=1;;n++){
  const {rows,judged}=await look(),out=await inspect(reader,rows,judged)
  if(mark((await look()).judged)===mark(judged))return out
  if(n===3)throw new CommitError('moved','查的途中一直在换快照')
 }
}
