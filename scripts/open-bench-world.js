// 性能测量用的世界：在 node 里用真实的 WASM、正式内容包和自然地形按命令造厂，存成导出文件，缓存在 target/open-bench/worlds/。
// 一条产线照 public/workshop.json 的示范线：采矿、破碎、洗选、压片，带回水和废料两路，泵换成水井，产物进十万件的料仓。
// 水井比洗选用掉的水多，约 9000 Tick 以后水箱满了，回水排不掉，整条线就停了。要走得更久，照 WELL 的节奏停水井。
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,writeFileSync,writeSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Core} from '../src/runtime/open.js'
import {pack} from '../src/runtime/file.js'
import {setupOf} from '../src/open/scene.js'
const at=p=>new URL('../'+p,import.meta.url),json=p=>JSON.parse(readFileSync(at(p)))
export const packs=json('public/pack.json').map(id=>json('public/mods/'+id+'.json'))
const DIR='target/open-bench/worlds/'
// 示范线的一份，坐标相对左上角。[x,y,z,机型或管道,连接]，pump 换成同一个出口位置的水井。
const line=(()=>{
 const {size:[w,h],nodes,fixtures}=json('public/workshop.json'),at=i=>[i%w,Math.floor(i/w)%h,Math.floor(i/w/h)],list=[]
 for(const {cell,machine} of nodes)if(machine!=='base:pump')list.push([...at(cell),machine,0])
 for(const [cell,id,links] of fixtures)if(/pipe/.test(id))list.push([...at(cell),id,links])
 const [x,y,z]=at(nodes.find(n=>n.key==='pump').cell);list.push([x,y-1,z,'base:well',0])
 const x0=Math.min(...list.map(p=>p[0])),y0=Math.min(...list.map(p=>p[1]))
 return list.map(([x,y,z,...r])=>[x-x0,y-y0,z,...r])
})()
const idle=(i,busy,n)=>Math.floor((i+1)*busy/n)===Math.floor(i*busy/n)
// 在产的产线的水井，note 是 build 返回的。
export const wells=({spots,busy,lines})=>spots.filter((_,i)=>!idle(i,busy,lines)).map(p=>part(...p,'base:well'))
export const PER=line.length
const W=18,H=12,MACHINES=line.filter(p=>!/pipe/.test(p[3])).length
// 从中心往外一圈圈找位置。
function*ring(){
 yield [0,0]
 for(let r=1;;r++)for(let k=-r;k<=r;k++)for(const p of k===-r||k===r?[...Array(2*r+1).keys()].map(j=>[k,j-r]):[[k,-r],[k,r]])yield p
}
const edits=(x,y)=>line.map(([a,b,z,id,links])=>/pipe/.test(id)?{at:{x:x+a,y:y+b,z},id,links}:{at:{x:x+a,y:y+b,z},id,rot:0})
// 第 m 分钟水井该不该开：隔一分钟开一分钟，水箱不满也不空。
export const WELL=m=>m%2===0
export const part=(x,y,id)=>{const [a,b,z]=line.find(p=>p[3]===id);return {x:x+a,y:y+b,z}}
// 产线照上面的样子造在 core 里。entities 是机器和管道格的总数，active 是在产的产线占多少。
// sync 为真时全部从同一个 Tick 开始；平常一条条造，时钟在走，和玩家陆续建起来的一样，相位是散的。
// 停着的产线停了采矿机和水井，东西都还在。homes 是几片厂区的中心，产线平分给它们。bus 大于 0 时另加一条挂这么多箱子的总线，是最大的调度域；
// chests 是另外架在半空的空箱子，只占地方，造大文件用。
export function build(core,{entities,active,sync=false,homes=[[0,0]],bus=0,chests=0}){
 const n=Math.max(1,Math.round(entities/PER)),busy=Math.max(1,Math.round(n*active)),grids=homes.map(ring),spots=[]
 for(let i=0;i<n;i++){
  const [hx,hy]=homes[i%homes.length],x=hx-9,y=hy-6
  for(let tries=0;;tries++){
   const [a,b]=grids[i%homes.length].next().value,p=[x+a*W,y+b*H]
   try{core.call('place',{edits:edits(...p)})}catch(e){if(!e.code||tries>20000)throw e;continue}
   spots.push(p);break
  }
  // 在产的均匀散在停着的中间。
  if(idle(i,busy,n))for(const id of ['base:miner','base:well'])core.call('stop',{at:part(...spots[i],id),stopped:true})
  else if(!sync)core.call('step',{ticks:1})
 }
 if(bus)trunk(core,bus)
 if(chests)yard(core,chests)
 return {lines:n,busy,machines:n*MACHINES,pipes:n*(PER-MACHINES),entities:n*PER,spots}
}
// 一条总线：上下两排箱子夹一条五层来回的管道，端口数是箱子数，管段数是 2.5 倍。架在半空，不碰地形。
export const BUS={z:30,y:-40}
export function trunk(core,chests){
 const list=[],n=chests/2
 for(let i=0;i<n;i++){
  const x=i*5
  list.push({at:{x,y:BUS.y-1,z:BUS.z},id:'base:chest',rot:0},{at:{x,y:BUS.y+1,z:BUS.z},id:'base:chest',rot:0})
  for(let k=0;k<5;k++)if(i<n-1||!k)list.push({at:{x:x+k,y:BUS.y,z:BUS.z},id:'base:item_pipe',links:(i||k?4:0)|(i<n-1?1:0)|(k?0:2|8)})
 }
 for(let i=0;i<list.length;i+=2000)core.call('place',{edits:list.slice(i,i+2000)})
 // 上排每隔十个装满煤，要走很久：全部经过同一条每轮 8 件的管道。
 for(let i=0;i<n;i+=10)core.call('put',{at:list.find(e=>e.id==='base:chest'&&e.at.x===i*5).at,resource:COAL,amount:256})
}
const COAL='base:coal'
function yard(core,n){
 for(let i=0;i<n;i+=2000)core.call('place',{edits:Array.from({length:Math.min(2000,n-i)},(_,k)=>({at:{x:(i+k)%500*2,y:200+Math.floor((i+k)/500)%500*2,z:40+Math.floor((i+k)/250000)*2},id:'base:chest',rot:0}))})
}
// 开局库存只够给总线装煤，装完正好一件不剩。
export function fresh(wasm,{bus=0}={}){
 const core=new Core(new WebAssembly.Instance(wasm).exports)
 core.call('new',{packs,setup:{...setupOf('sandbox','42'),id:'bench',slots:2**40,stock:bus?{[COAL]:256*Math.ceil(bus/20)}:{}}})
 return core
}
// 造好、走热、存成文件。返回 {path,note}，note 里是台数和产线位置。
export async function world(wasm,bytes,{warm=1200,...plan}){
 const name=createHash('sha256').update(bytes).update(readFileSync(new URL(import.meta.url))).update(JSON.stringify([plan,warm])).digest('hex').slice(0,16),path=DIR+name
 if(!existsSync(at(path+'.json'))){
  mkdirSync(at(DIR),{recursive:true})
  const core=fresh(wasm,plan),note=build(core,plan)
  for(let t=0;t<warm;t+=20)core.call('step',{ticks:20})
  const fd=openSync(at(path+'.gregtory'),'w')
  const {raw,count,bytes:size}=await pack(async chunk=>{
   const {tick,count}=core.call('dump')
   for(let b;(b=core.dump(256<<10)).length;)await chunk(b.slice())
   return {seq:null,tick,count}
  },async b=>writeSync(fd,b))
  closeSync(fd)
  writeFileSync(at(path+'.json'),JSON.stringify({...note,plan,raw:+raw,records:+count,bytes:size}))
 }
 return {path:path+'.gregtory',note:json(path+'.json')}
}
