import {colors} from './src/render/models.js'
export {tile} from './src/render/models.js'
export const world=[new Map(),new Map(),new Map()]
const amber=0xffac40,dirs=[[1,0],[0,1],[-1,0],[0,-1]]
function machine(z,x,y,name,type,tint,info,target){
 world[z].set(x+','+y,{z,x,y,name,type,tint,info,target,water:!!target||name==='洗矿机'||name==='净水机'})
}
const M=(...a)=>machine(0,...a)
M(-6,0,'采矿机','motor',amber,'铜矿 · 30 件/分')
M(-3,0,'粉碎机','fan',0xe37843,'碎矿 · 60 件/分')
M(0,0,'洗矿机','wash',amber,'回水槽 12 / 12 L　·　L2 主管已满载',2)
M(3,0,'压板机','press',0xe37843,'铜板 · 20 / 30 件/分')
M(6,0,'铜板仓','crate',0xd67b47,'铜板 · 库存 240 件')
M(-5,-3,'补水泵','fan',0x4b9cff,'清水 · 上限 30 L/分')
M(-2,-3,'清水箱','tank',0x4b9cff,'清水 · 40 / 100 L')
M(4,-3,'净水机','tank',colors.回水,'回水处理 · 60 / 90 L/分',2)
M(0,3,'制砖机','motor',amber,'建材 · 10 / 15 件/分')
M(4,3,'建材仓','crate',amber,'建材 · 库存 120 件')
M(-5,3,'发电机','motor',colors.电力,'电网 · 负荷 82%')
M(-2,3,'配电站','press',colors.电力,'电网 · 供电正常')
function line(z,res,...points){
 let [x,y]=points.shift()
 for(const [a,b] of points){
  while(x!==a||y!==b){
   x+=Math.sign(a-x);y+=Math.sign(b-y)
   const key=x+','+y
   if(!world[z].has(key))world[z].set(key,{x,y,z,name:res+'管线',type:'pipe',tint:colors[res],water:res==='回水',info:res==='回水'?'主管 60 / 60 L/分　·　需求 90 L/分':res+' · 连接正常'})
  }
 }
}
line(0,'矿石',[-6,0],[0,0]);line(0,'精矿',[0,0],[6,0])
line(0,'清水',[-5,-3],[4,-3]);line(0,'清水',[0,-3],[0,0])
line(0,'尾砂',[0,0],[0,3],[4,3]);line(0,'电力',[-5,3],[-2,3])
for(let [x,y] of [[0,0],[4,-3]])machine(1,x,y,'回水立管','lift',colors.回水,'连接 L1 · '+world[0].get(x+','+y).name,1)
line(1,'回水',[0,0],[4,0],[4,-3])
for(let z of [1,2]){
 machine(z,-2,3,'供电立管','lift',colors.电力,'连接相邻配电层')
 if(z===1)machine(z,-5,-2,'变电站','press',colors.电力,'电网 · 供电正常')
 if(z===1)line(z,'电力',[-2,3],[-5,3],[-5,-2])
}
machine(2,4,-2,'储能站','motor',colors.电力,'储能 · 82%')
line(2,'电力',[-2,3],[-2,-2],[4,-2])
for(let layer of world)for(let v of layer.values())if(v.type==='pipe'){
 v.links=dirs.flatMap(([dx,dy],i)=>{
  const n=layer.get((v.x+dx)+','+(v.y+dy))
  return n&&(n.type!=='pipe'||n.tint===v.tint)?[i]:[]
 })
 if(!v.z&&!v.x&&v.y===-3)v.links.push(1)
}
