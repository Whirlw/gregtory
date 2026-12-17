// 世界目录：列出、删除，把一个世界的某个边界搬成新世界。每个世界一条分支，搬出来的都用新 ID，原来的不动。
import {CommitError,STORES,blank,judgeHeads,nextU,packKey,readHint,readLabel,relabel,upgradeSource} from './codec.js'
import {Reader,checkedRecords,lineOf,reach,remains} from './restore.js'
import {Writer,again,writeHeads,writeLabel} from './commit.js'
import {concat} from './tree.js'
const DELETE=512,PIECE=256*1024
let count=0
// 一个新世界 ID 的候选。占位时撞上了就换一个。
export const candidate=now=>'w'+now.toString(36)+'-'+(count++).toString(36)+Math.random().toString(36).slice(2,8)
const rows=(t,world)=>Promise.all([0,1].map(i=>t.get('heads',[world,i])))

// 书签，新的在前。
export const marksOf=bookmarks=>Object.entries(bookmarks).map(([name,{seq,tick,time}])=>({name,seq,tick,time})).sort((a,b)=>Number(b.time)-Number(a.time))
// 列出全部世界，先按场景、再按模式、再按最近保存的时间排。带 packs 时检查升级提示。坏了的也列出来，damaged 为真，字段可能缺。
// name 是玩家起的名字，没起过或者名签坏了是 null。返回 [{world,name,state,damaged,scenario,mode,seq,tick,time,held,epoch,bookmarks:[{name,seq,tick,time}],exports:[作业号],exported:{seq,time} 或 null}]。
export async function list(link,packs){
 const all=new Map()
 for(const [[world,i],h] of await link.read('heads',t=>t.scan('heads',{}))){
  if(!all.has(world))all.set(world,[])
  all.get(world)[i]=h
 }
 // 头都丢了、数据还在的，从别的仓库里找出来。
 for(const store of ['journal','blobs'])for(let from=[''];;){
  const [key]=await link.read(store,t=>t.keys(store,{from},{limit:1}))
  if(!key)break
  if(!all.has(key[0]))all.set(key[0],[])
  from=[key[0]+'\0']
 }
 const out=[],check=[]
 for(const [world,pair] of all){
  const {head,faults,missing}=judgeHeads(world,[pair[0],pair[1]]),h=head??{},name=readLabel(world,pair[2])?.name??null
  if(h.state==='retired')continue
  const {state=null,scenario=null,mode=null,seq=null,tick=null,time=null,held=false,epoch=null,bookmarks={},exports={},exported=null}=h
  const row={world,name,state,damaged:!!missing||faults.length>0,scenario,mode,seq,tick,time,held,epoch,
   bookmarks:marksOf(bookmarks),exports:Object.keys(exports),exported}
  out.push(row)
  if(packs&&state==='ready'&&!row.damaged)check.push({row,h,hint:readHint(world,pair[3])})
 }
 if(check.length)await markUpgrades(link,all,check,packKey(packs))
 const by=(a,b)=>(a??'\uffff')<(b??'\uffff')?-1:a===b?0:1
 return out.sort((a,b)=>by(a.scenario,b.scenario)||by(a.mode,b.mode)||Number(b.time)-Number(a.time)||by(a.world,b.world))
}
// 旧存档没有目录提示。每次最多并行查八个快照，只读最右侧的路径，不试载或转换世界。
async function markUpgrades(link,all,check,current){
 const copies=new Map(),missing=check.filter(c=>!c.hint)
 for(let i=0;i<missing.length;i+=8){
  await Promise.all(missing.slice(i,i+8).map(async c=>{
   try{
    const packs=await new Reader(link,c.row.world).packs(c.h.root)
    if(Array.isArray(packs))c.hint={packs:packKey(packs)}
   }catch{} // 目录提示读不出，打开时再诊断。
  }))
 }
 for(const {row,hint} of check)if(hint){
  if(hint.packs!==current)row.upgrade=true
  else if(hint.origin)copies.set(hint.origin,row.world)
 }
 if(copies.size)for(const {row,h} of check)if(row.upgrade){
  const label=readLabel(row.world,all.get(row.world)[2])??blank()
  const copy=copies.get(upgradeSource([row.world,h.seq,h.digest],label))
  if(copy)row.copy=copy
 }
}
// 一个世界的名签，没有就是空的。
export const labelOf=async(link,world)=>readLabel(world,await link.read('heads',t=>t.get('heads',[world,2])))??blank()
// 改名签，见 codec.js 的 relabel。在事务里读了再写，两个窗口各改各的不会互相盖掉。不要写权，世界坏了也能改。
export const label=(link,world,change)=>again(()=>link.write(['heads'],async t=>{
 const {head,missing}=judgeHeads(world,await rows(t,world)),old=await t.get('heads',[world,2])
 if(missing&&!old)throw new CommitError('missing','没有世界 '+world)
 if(head?.state==='retired')throw new CommitError('retired',world+' 已经删除')
 const next=relabel(readLabel(world,old)??blank(),change)
 writeLabel(t,world,next)
 return next
}))
// 一个世界占多少字节：日志和数据页都翻一遍，分批读，不挡提交。键和索引自己占的不算。
export async function measure(link,world){
 let size=0
 for(const store of ['journal','blobs'])for(let from=[world],more=true;more;){
  const part=await link.read(store,t=>t.scan(store,{from,to:[world+'\0']},{limit:64}))
  for(const [,v] of part)size+=v?.payload?.byteLength??JSON.stringify(v??null).length
  more=part.length===64
  if(more)from=[...part.at(-1)[0],'']
 }
 return size
}
// 删掉一个世界：先把头改成 retired，从这一刻起它就不在了，任何写者都会被拒绝；然后分批清数据，断了由 tidy 接着清。
// 头留着占位，ID 不再使用。别的窗口开着时拒绝，force 是玩家确认过；坏了的世界也要 force 才删。
export async function remove(link,presence,world,{force=false}={}){
 const {head,missing,faults}=await new Reader(link,world).heads()
 if(missing)throw new CommitError('missing','没有世界 '+world)
 if(!force&&faults.length)throw faults[0]
 if(!force&&head.held&&await presence.ask(world,head.epoch))throw new CommitError('held','别的窗口开着 '+world)
 // 还开着它的窗口马上停下，不等它下一次写才发现。
 const epoch=await retire(link,world,force?undefined:head)
 if(epoch)presence.tell(world,epoch)
 await clear(link,world)
}
// expect 是刚才看到的头，中间被人取得写权就不删。
const retire=(link,world,expect)=>again(()=>link.write(['heads'],async t=>{
 const {head}=judgeHeads(world,await rows(t,world))
 if(head?.state==='retired')return
 if(expect&&['state','epoch','held'].some(k=>head?.[k]!==expect[k]))throw new CommitError('held','别的窗口刚打开 '+world)
 const epoch=head?nextU(head.epoch):'1'
 writeHeads(t,{world,format:2,state:'retired',epoch,held:false,high:head?.high??'1',seq:null,tick:null,batch:null,digest:null,root:null,previous:null,bookmarks:{},exports:{},maintenance:null,scenario:null,mode:null,time:null,exported:null})
 return epoch
}))
async function clear(link,world){
 for(const store of ['journal','blobs','staging'])for(let more=true;more;)more=await again(()=>link.write(['heads',store],async t=>{
  const {head}=judgeHeads(world,await rows(t,world))
  if(head?.state!=='retired')throw new CommitError('state',world+' 没有删除')
  const keys=await t.keys(store,[world],{limit:DELETE})
  for(const k of keys)t.delete(store,k)
  return keys.length===DELETE
 }))
}
// 收尾：删到一半的接着删，没建完又没有窗口在建的算作废。返回动过的世界。
export async function tidy(link,presence){
 const done=[]
 for(const world of new Set((await link.read('heads',t=>t.keys('heads',{}))).map(([w])=>w))){
  const reader=new Reader(link,world),{head}=await reader.heads()
  if(head?.state==='creating'){
   if(head.held&&await presence.ask(world,head.epoch))continue
   try{await retire(link,world,head)}catch(e){if(e.code!=='held')throw e;continue}
  }else if(head?.state!=='retired'||!await link.read(STORES,t=>remains(t,world)))continue
  await clear(link,world)
  done.push(world)
 }
 return done
}
// 把 point 的全部记录搬成新世界 to，不写 to 就自己起名。先完整核对一遍再占 ID，所以源头坏了不会留下半个世界。
// gate 在读每一段之前等一下。原来的名签跟着走，label 是其中要换掉的。返回新世界 S0 的确认，写权已经放开。
export async function copy(link,presence,world,point,{to,gate,label={}}={}){
 const reader=new Reader(link,world,{gate}),t=await reach(reader,point)
 let count=0n
 for await(const _ of checkedRecords(reader,t))count++
 const batch={request:'1',tick:t.tick,count:String(count),adopt:true,label:relabel(await labelOf(link,world),label)}
 let w
 for(let n=1;!w;n++)try{w=await Writer.create(link,to??candidate(link.now()),batch)}catch(e){if(to!==undefined||e.code!=='taken'||n===8)throw e}
 presence.hold(w.world,w.epoch)
 try{
  await w.begin(batch)
  let parts=[],bytes=0
  const flush=async()=>{const all=concat(parts);parts=[];bytes=0;await w.page(all)}
  for await(const r of checkedRecords(reader,t)){
   for(const p of lineOf(r)){parts.push(p);bytes+=p.length}
   if(bytes>=PIECE)await flush()
  }
  await flush()
  const {epoch,request,...made}=await w.publish(await w.seal())
  await w.release()
  return made
 }catch(e){
  await w.release({abandon:true}).then(()=>clear(link,w.world)).catch(()=>{})
  throw e
 }finally{presence.drop(w.world)}
}
