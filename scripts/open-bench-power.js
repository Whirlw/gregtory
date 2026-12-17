// 演练的对照记录在 Chrome 用户目录外。每批先记冻结摘要，收到确认再记下界。
import {appendFileSync,closeSync,fsyncSync,openSync,readFileSync,readdirSync,statSync,truncateSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
const hash=s=>createHash('sha256').update(s).digest('hex')
const valid=({seq,digest})=>/^[a-f0-9]{16}$/.test(seq)&&/^[a-f0-9]{32}$/.test(digest)
export function checkCommit(acked,marks,r){
 if(!acked||!valid(r))throw Error('缺少确认号或重开的提交不完整')
 if(r.seq<acked)throw Error('确认到 '+acked+'，重开只有 '+r.seq)
 if(!marks.has(r.seq))throw Error('没有提交 '+r.seq+' 的冻结摘要')
 if(marks.get(r.seq)!==r.digest)throw Error('提交 '+r.seq+' 的摘要不是冻结时的样子')
}
export function line(entry){
 const text=JSON.stringify(entry)
 return JSON.stringify([hash(text),entry])+'\n'
}
export function ledger(path,meta){
 const fd=openSync(path,'wx')
 const add=entry=>{appendFileSync(fd,line(entry));fsyncSync(fd)}
 try{add(meta)}catch(e){closeSync(fd);throw e}
 return {add,close:()=>closeSync(fd)}
}
export function recover(text){
 const rows=text.split('\n'),partial=!!rows.pop()
 const [meta,...events]=rows.map(l=>{
  const [,entry]=JSON.parse(l)
  if(l!==line(entry).trimEnd())throw Error('对照记录校验失败')
  return entry
 })
 if(!meta?.id||!Number.isInteger(meta.port)||meta.port<1024||meta.port>65535||meta.port===5180)throw Error('对照记录缺少世界或端口')
 const marks=new Map()
 let acked=null
 for(const e of events){
  if(!valid(e))throw Error('对照记录不完整')
  if(e.ack){
   if(marks.get(e.seq)!==e.digest||acked&&e.seq<=acked)throw Error('确认和冻结记录不符')
   acked=e.seq
  }else{
   if(marks.has(e.seq))throw Error('冻结记录重复')
   marks.set(e.seq,e.digest)
  }
 }
 if(!acked)throw Error('还没有完整的确认记录')
 return {meta,marks,acked,partial}
}
export const readLedger=path=>recover(readFileSync(path,'utf8'))

export function* cases(times){
 if(!Number.isSafeInteger(times)||times<1)throw Error('断电模拟次数要填正整数')
 for(let round=1;round<=times;round++)for(const phase of ['日志批','压实换根'])for(const mode of ['丢尾','半截','少一字节'])yield {round,phase,mode}
}
// 轮换发生在两次取样之间时，重新造一份临时库，错开预热批数。不能重试恢复失败。
class Rotation extends Error{}
export async function retryRotation(run,notify){
 for(let attempt=1;;attempt++){
  try{return await run(attempt)}
  catch(e){
   if(!(e instanceof Rotation)||attempt>=5)throw e
   notify(attempt,e.message)
  }
 }
}
// 只动这个临时用户目录、这个来源正在追加的数字日志。文件轮换、清单变化就不猜。
export function snapshot(dir,port,base){
 const root=join(dir,'Default','IndexedDB','http_localhost_'+port+'.indexeddb.leveldb')
 let files
 try{files=readdirSync(root)}catch{throw Error('没有找到本次来源的 LevelDB，不能模拟截断')}
 const log=files.filter(f=>/^\d+\.log$/.test(f)).sort((a,b)=>parseInt(a)-parseInt(b)).at(-1)
 if(!log)throw new Rotation('取样时没有可用的 LevelDB 写前日志')
 try{
  const path=join(root,log),manifest=files.filter(f=>/^MANIFEST-\d+$/.test(f)).sort().map(f=>[f,statSync(join(root,f)).size])
  const data=readFileSync(path)
  if(!data.length)throw new Rotation('日志刚轮换，还没有内容')
  return {path,manifest,size:data.length,prefix:hash(data.subarray(0,base))}
 }catch(e){
  if(e.code==='ENOENT')throw new Rotation('取样期间日志或清单已轮换')
  throw e
 }
}
export function cutSize(before,after,mode){
 if(before.path!==after.path||JSON.stringify(before.manifest)!==JSON.stringify(after.manifest))throw new Rotation('日志或清单已经轮换，不能确定截断边界')
 if(before.prefix!==after.prefix||!before.manifest.length)throw Error('日志前缀不符或缺少清单，不能确定截断边界')
 const n=after.size-before.size
 if(!Number.isSafeInteger(n)||n<2||before.size<=0)throw Error('没有可截断的追加内容')
 if(mode==='丢尾')return before.size
 if(mode==='半截')return before.size+Math.floor(n/2)
 if(mode==='少一字节')return after.size-1
 throw Error('不认识的截断方式')
}
export function damage(dir,port,before,mode){
 const after=snapshot(dir,port,before.size),size=cutSize(before,after,mode)
 truncateSync(after.path,size)
 return {mode,baseline:before.size,end:after.size,cut:size}
}
