import {ask,say} from './ask.js'
import {ago,clock,inherit,titleOf} from './book.js'
import {SCENE} from './scene.js'
import {NAME} from '../runtime/store/codec.js'
// 把一个世界导成文件交给浏览器下载，和存档坏了以后怎么救。列表和游戏里都用。
export function download(file,name){
 const url=URL.createObjectURL(file),a=document.createElement('a'),d=new Date(),two=n=>String(n).padStart(2,'0')
 a.href=url;a.download=titleOf(name).replace(/[\\/:*?"<>|]/g,'_')+' '+d.getFullYear()+two(d.getMonth()+1)+two(d.getDate())+'-'+two(d.getHours())+two(d.getMinutes())+'.gregtory'
 a.click()
 setTimeout(()=>URL.revokeObjectURL(url),60e3)
}
// 文件、原世界和旧恢复点共用一份预览。确认时重新核对，变化过就不发布。
export async function confirmUpgrade(packs,{upgrade:r,token},title,note){
 const names=new Map()
 for(const pack of packs)for(const defs of Object.values(pack))if(Array.isArray(defs))
  for(const d of defs)if(d?.name)names.set(d.id,d.name)
 const name=id=>names.get(id)??id
 // 配方没有显示名，用设备和产物来认。
 for(const pack of packs)for(const d of [...pack.recipes??[],...pack.crafts??[]]){
  const products=Object.keys(d.outputs).map(name).join('、')
  names.set(d.id,d.machine?name(d.machine)+'制'+products:products)
 }
 const groups={machines:'机器',recipes:'配方',resources:'物料',hatches:'接口',crafts:'手工',floors:'地面',spots:'自然物',quests:'任务',tools:'工具'}
 const changes=r.changes.slice(0,4).map(k=>{const [type,id]=k.split('/');return (groups[type]??'内容')+'「'+name(id)+'」'})
 const lost=Object.entries(r.lost).map(([id,n])=>name(id)+' × '+n)
 const text=[note,'会建一份升级后的副本，原世界和恢复点都保留。以前升过就打开那份副本。',
  changes.length?'会变动的有'+changes.join('、')+(changes.length<r.changes.length?'等 '+r.changes.length+' 项':'')+'。':'内容包版本变了。',
  '管网重新计时，额度和机器批次、能耗计数清零。拆除最多退回原来付过的材料。',
  r.batches&&'停下 '+r.batches+' 批生产，原料退回机器。',
  r.orders&&'取消 '+r.orders+' 笔手工，已付的材料退回库存。',
  r.gathering&&'停止这次采集。',r.worn&&r.worn+' 件工具的耐久降到新上限。',
  r.rebuilt&&'重设 '+r.rebuilt+' 处机器或管道的连接。',r.removed&&'拆掉 '+r.removed+' 处机器或管道。',
  lost.length&&'放不下、已移除或拆除时少退的材料如下。',...lost]
 return await ask({title:'升级「'+title+'」？',text,scroll:true,buttons:[['取消',null],['升级副本','yes','main']]})==='yes'?token:null
}
export async function upgradeWorld(remote,world,from,packs,title,note){
 const args={world,from,packs,...SCENE}
 const plan=await remote.call('upgrade',args)
 if(!plan)return undefined
 const confirm=await confirmUpgrade(packs,plan,title,note)
 if(!confirm)return null
 const made=await remote.call('upgrade',{...args,confirm})
 if(!made.existing)inherit(world,made.world)
 return made.world
}
const partly='已导出能读出来的部分，后面坏掉的不在文件里。'
// 导出的文件带没带全，没带全要说出来。
export const whole=r=>r.lost?partly:r.complete===false?'已导出上次保存时的样子，后来没存上的不在文件里。':null
// 查清楚坏到什么程度，让玩家选：从还好的地方开一个副本、把能读的导出来，或者先放着。原来的一个字节都不改。
// 返回新世界的 ID；没开副本是 null。tell 报进度。
export async function rescue(remote,world,{packs,tell=()=>{},rules=false}){
 const {name}=await remote.call('label',{world}),title=titleOf(name)
 tell('正在检查「'+title+'」…')
 let d
 try{
  d=await remote.call('diagnose',{world})
  // 字节完好但规则不认：找出能载入的最远边界。
  if(rules&&(d.paths.length||d.choices.length)){
   const s=await remote.call('survey',{world,paths:d.paths.length?d.paths:d.choices,packs,...SCENE})
   if(s.status==='incompatible'){
    await ask({title:'打不开「'+title+'」',text:[say({code:'incompatible',...s.faults[0]}),'原世界留着不动。'],buttons:[['知道了','ok','main']]})
    return null
   }
   if(s.upgrade)return await upgradeWorld(remote,world,{root:s.reach.root,seq:s.reach.seq},packs,title,d.lost||s.status==='partial'?'只能救回到'+clock(s.reach.tick)+'。':'')
   d={...d,reach:s.reach,choices:[]}
  }
 }finally{tell('')}
 const from=r=>({root:r.root,seq:r.seq}),good=d.bookmarks.filter(b=>b.ok),buttons=[['先放着',null]],text=[],ways=[]
 // 按钮认的是第几个，写法可能一样的两份也不会认错。
 const way=(label,at,look)=>{buttons.push([label,ways.push(at)-1,look])}
 if(d.reach){
  text.push(d.lost||rules?'能救回到'+clock(d.reach.tick)+'，后面的已经坏了'+(d.target?'（最后存到'+clock(d.target.tick)+'）':'')+'。':'最近一次保存的内容还是完整的。')
  text.push('开一个恢复副本，从那里接着玩；原来这份留着不动。')
  way('导出','export');way('开恢复副本',{from:from(d.reach)},'main')
 }else if(d.choices.length){
  text.push('几份记录对不上，看不出哪份是最新的，选一份开恢复副本。次数大的存得晚：')
  d.choices.slice(0,3).forEach((c,k)=>way('第 '+(k+1)+' 份：存过 '+BigInt('0x'+c.seq)+' 次，'+clock(c.tick),{from:from(c)}))
 }else if(good.length){
  text.push('最近的内容救不回来了，这些恢复点还是好的，可以从里面开一个：')
  for(const b of good.slice(0,4))way(b.name+'（'+ago(b.time)+'）',{name:b.name})
 }else text.push('没有能救回来的部分。要是以前导出过文件，可以从文件导入。')
 // 导出以后还回到这里：导完多半还想开个副本接着玩。
 for(let note='';;){
  const at=ways[await ask({title:'「'+title+'」的存档有损坏',text:[note,...text],buttons})]
  if(!at)return null
  if(at==='export'){
   tell('正在导出…')
   try{const r=await remote.call('export',{world,from:from(d.reach)});download(r.file,name);note=d.lost||rules?partly:'已导出「'+title+'」。'}
   catch(e){note='没有导出成：'+say(e)}
   finally{tell('')}
   continue
  }
  tell('正在开恢复副本…')
  try{
   const upgraded=await upgradeWorld(remote,world,at.from??at,packs,title)
   if(upgraded!==undefined)return upgraded
   const made=await remote.call('branch',{world,...at,label:{name:title.slice(0,NAME-4).toWellFormed()+'（恢复）'}})
   inherit(world,made.world)
   return made.world
  }finally{tell('')}
 }
}
