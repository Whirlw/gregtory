import {validateModel} from './content/validate.js'
import {M} from './render/models.js'
const $=id=>document.getElementById(id)
async function read(path){
 const response=await fetch(path,{cache:'no-store'})
 if(!response.ok)throw Error(path+' '+response.status)
 try{return await response.json()}catch(e){throw Error(path+' '+e.message)}
}
async function experiment(args){
 const worker=new Worker(new URL('./runtime/worker.js',import.meta.url),{type:'module'})
 try{
  return await new Promise((resolve,reject)=>{
   worker.onerror=e=>reject(Error(e.message))
   worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.result)
   worker.postMessage({protocol:1,id:1,command:{op:'experiment',args}})
  })
 }finally{worker.terminate()}
}
export async function loadLab(entry,params){
 // 默认进开局地图，带 world=名字 读 public/名字.json。workshop 是不扣料的沙盒车间，材质试样（lab）也摆在它上面。
 const query=entry==='legacy'?params:new URLSearchParams()
 const world=query.get('world')??(query.has('lab')?'workshop':'start')
 if(!/^[a-z0-9_-]+$/.test(world))throw Error('invalid world '+world)
 const [ids,scenario]=await Promise.all([read('/pack.json'),read('/'+world+'.json')])
 // 林缘试摆共用开局地形，只在预览里放机器、免材料，存档另用一个键。
 const showcase=world==='start'&&query.has('showcase')
 if(showcase){
  delete scenario.stock
  for(const [x,y,name] of [[28,35,'bench'],[31,35,'furnace'],[33,28,'boiler'],[36,28,'forge_hammer'],[37,33,'macerator'],[32,37,'chest']])
   scenario.fixtures.push([x+y*scenario.size[0],'base:'+name,0])
 }
 // 调试用的创造模式：还是那个世界，只多一个随意拿取物品的面板，什么都不锁。存档另用一个键，不碰正常那份。
 const creative=query.has('creative')&&!!scenario.stock
 if(creative)scenario.creative=true
 const packs=await Promise.all(ids.map(async id=>{
  if(!/^[a-z0-9_-]+$/.test(id))throw Error('invalid pack '+id)
  const pack=await read('/mods/'+id+'.json')
  if(pack.id!==id)throw Error(id+' invalid id')
  return pack
 }))
 const [reg,reports]=await experiment([packs,scenario,2400,6000])
 const registry=[null,...Object.values(reg.machines)]
 for(const m of registry)if(m?.parts)validateModel(m,M)
 showReports(reg,scenario,reports)
 // 世界的高度不由一个文件说死：取场景自己的层数和各数据包要的层数（layers）里大的那个，核心里是同一条规矩。
 const [w,h,n]=scenario.size
 return {registry,reg,packs,scenario,size:[w,h,Math.max(n,reg.layers??0)],world:showcase?'showcase':creative?world+'.creative':world}
}
function showReports(reg,scenario,reports){
 function amount(id,n){
  const r=reg.resources[id]
  return r.name+' '+(r.unit==='ml'?n/1000+' L':n+' 件')
 }
 const amounts=a=>Object.entries(a).map(([id,n])=>amount(id,n)).join('、')||'采集'
 function row(root,...cells){
  const tr=root.insertRow()
  for(const cell of cells)tr.insertCell().textContent=cell
 }
 const recipes=document.createElement('table')
 row(recipes,'机器','投入','产出','周期','能量 / Tick')
 for(const r of Object.values(reg.recipes)){
  row(recipes,reg.machines[r.machine].name,amounts(r.inputs),amounts(r.outputs),r.duration_ticks/20+' 秒',r.energy_per_tick)
 }
 $('recipes').append(recipes)
 // 没有实验用例的场景不开产线实验。
 if(!reports.length){$('openLab').hidden=true;return}
 function select(i){
  for(const [j,button] of [...$('cases').children].entries())button.setAttribute('aria-pressed',i===j)
  const table=document.createElement('table')
  row(table,'设备','批次','产出','期末库存','等待原因')
  for(const node of scenario.nodes){
   const d=reports[i].devices[node.key]
   const output=[],stock=[],wait=[]
   for(const [id,s] of Object.entries(d.slots)){
    if(s.produced)output.push(amount(id,s.produced))
    if(s.stock)stock.push(amount(id,s.stock))
    const name=reg.resources[id].name
    if(s.blocked)wait.push(name+' 空间不足 '+s.blocked/20+' 秒')
    if(s.missing)wait.push('缺'+name+' '+s.missing/20+' 秒')
   }
   row(table,reg.machines[node.machine].name,node.recipe?d.batches:'—',output.join(' · ')||'—',stock.join(' · ')||'—',wait.join(' · ')||'—')
   if(wait.length)table.rows[table.rows.length-1].lastChild.className='wait'
  }
  $('results').replaceChildren(table)
 }
 reports.forEach((report,i)=>{
  const b=document.createElement('button')
  b.textContent=report.name;b.onclick=()=>select(i)
  $('cases').append(b)
 })
 select(Math.max(0,reports.length-2))
 $('openLab').disabled=false
 $('openLab').onclick=()=>$('lab').showModal()
}
