// 开局地图的离线地形生成。保留手绘水体、林木和河滩采集点。
import fs from 'node:fs'
const file=new URL('../public/start.json',import.meta.url)
const scene=JSON.parse(fs.readFileSync(file,'utf8')),[w,h]=scene.size
const spots=JSON.parse(fs.readFileSync(new URL('../public/mods/base.json',import.meta.url),'utf8')).spots
const shore=[],trees=[],beach=[],occupied=new Set()
// 矿脉按露头的西北角描线，分支和断带之间留空。每组首点保留开局采集路线。
const veins={
 rock:[[37,22],[35,21],[38,24],[40,23],[35,26]],
 copper:[[42,33],[40,34],[44,32],[43,30],[47,29],[39,36]],
 tin:[[34,40],[32,41],[34,42],[30,44]],
 iron:[[45,42],[46,40],[48,40],[49,36],[47,42],[42,43],[41,46]],
 coal_seam:[[46,21],[47,23],[46,25],[49,24],[48,27]],
 sulfur_rock:[[50,33],[51,31],[48,32]]
}
scene.spots=scene.spots.filter(([,id])=>!id.startsWith('base:')||!Object.hasOwn(veins,id.slice(5)))
for(const [name,points] of Object.entries(veins)){
 for(const [x,y] of points)scene.spots.push([x+w*y,'base:'+name])
}
for(let y=0;y<h;y++)for(let x=0;x<w;x++){
 if(scene.floor.rows[y][x]==='~')shore.push([x,y])
}
for(const [i,id] of scene.spots){
 const spot=spots.find(s=>s.id===id),[a,b]=spot.size
 for(let dy=0;dy<b;dy++)for(let dx=0;dx<a;dx++){
  const x=i%w+dx,y=Math.floor(i/w)+dy
  if(occupied.has(x+w*y)||x>=w||y>=h||scene.floor.rows[y][x]==='~')throw Error(id+' 位置冲突 '+x+','+y)
  occupied.add(x+w*y)
 }
 const center=[i%w+(a-1)/2,Math.floor(i/w)+(b-1)/2]
 if(spot.class==='wood')trees.push(center)
 if(id==='base:gravel'||id==='base:claypit')beach.push(center)
}
// 分别指定山脊和丘陵的中心、半径和倾斜量。峰群间留山口，不沿地图边缘围墙。
// 石山每座再给一个峰高（层）：主峰 7 层约 8 米，高过 5 米的树，旁边的矮一截，连起来的山脊有起伏。
const TOP=7
const peaks=[[36,1,8,4,.18,6],[46,3,9,5,.24,7],[56,5,7,5,-.32,6],[61,10,4,7,.3,5],
 [61,29,5,8,-.48,6],[59,36,5,6,.32,4]]
const hills=[[13,3,5,4,-.28],[20,2,6,3,.19],[26,5,5,3,.28],
 [59,20,4,3,-.4],[60,48,5,5,.35],[55,46,4,3,-.25],[3,60,5,5,.22]]
// 风化沙堆只在部分坡脚向外延伸，坡间留草地。
const fans=hills.map(([x,y,rx,ry,t])=>[x,y,rx+3,ry+3,t])
// crest 为真时每座按自己的峰高算，得到的是层数；否则都按 1 算，只看轮廓。
function ridge(group,x,y,crest){
 let height=0
 for(const [cx,cy,rx,ry,tilt,top] of group){
  const dx=x-cx,dy=y-cy-tilt*dx
  height=Math.max(height,(1-(dx/rx)**2-(dy/ry)**2)*(crest?top:1))
 }
 return height
}
scene.relief.legend.a=['base:hill']
scene.relief.legend.b=['base:hill','base:hill']
for(let n=1;n<=TOP;n++)scene.relief.legend[n]=Array(n).fill('base:cliff')
// 从河滩穿过林缘到矿区，两条支径分别通往林中和南面的锡矿。
const trails=[
 [[16,37],[20,36],[25,33],[30,33],[34,31],[39,30],[40,27],[44,25],[46,24]],
 [[25,33],[24,30],[22,27],[24,24],[28,23],[31,22]],
 [[34,31],[35,35],[33,39],[32,42]]
]
function distance(points,x,y){
 let r=Infinity
 for(const [a,b] of points)r=Math.min(r,(x-a)**2+(y-b)**2)
 return Math.sqrt(r)
}
function trail(x,y){
 let r=Infinity
 for(const line of trails)for(let i=1;i<line.length;i++){
  const [a,b]=line[i-1],dx=line[i][0]-a,dy=line[i][1]-b
  const t=Math.max(0,Math.min(1,((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy)))
  r=Math.min(r,Math.hypot(x-a-t*dx,y-b-t*dy))
 }
 return r
}
function terrain(x,y){
 if(scene.floor.rows[y][x]==='~')return '~'
 // 低频弯曲轮廓，高频只打破整齐的边沿。矿点只占位，不参与地表选色。
 const a=Math.sin(.52*x+.32*y)+Math.sin(.73*y-.22*x),b=Math.sin(x*2.3+y*1.4)
 const u=x+.67*a,v=y+.72*Math.cos(x*.62-y*.43)
 const peak=ridge(peaks,u,v)+.09*b,slope=ridge(hills,u,v)
 if(!occupied.has(x+w*y)&&distance(shore,x,y)>1.5){
  // 山的轮廓不变，高度从山脚一层起按等高线一圈圈收上去。
  if(peak>.13)return String(Math.max(1,Math.min(TOP,1+Math.floor(ridge(peaks,u,v,true)+.22*b))))
  if(slope>.07)return slope>.74?'b':'a'
 }
 if(distance(shore,x,y)<1.95+.33*a+.17*b||distance(beach,u,v)<2.72+.43*a)return ':'
 if(trail(x+.22*a,y+.38*a)<1.02+.16*b)return ';'
 const wash=Math.sin(.63*x+.38*y)+.7*Math.cos(.79*y-.24*x)
 if(ridge(fans,u,v)>Math.max(.08,.31+.24*wash+.09*b))return ':'
 // 山口两侧留下断续露岩，崩落带横穿坡脚，草地仍可直接接到岩壁下。
 if(ridge(talus,u+.37*b,v+.28*a)>Math.max(.06,.21+.13*b+.09*wash))return '#'
 // 只有成林处才露出连片腐殖土，零星的树下留草。
 let cover=0
 for(const [tx,ty] of trees)cover+=Math.max(0,1-((u-tx)**2+(v-ty)**2)/16)
 if(cover>1.52+.27*a+.1*b)return ';'
 return '.'
}
const talus=[[37,5,4,2,.48],[42,7,4,3,-.24],[51,9,3,2,.54],[57,11,4,3,-.64],
 [59,27,3,2,.42],[56,31,3,5,-.65],[57,38,4,2,.68]]
const map=Array.from({length:h},(_,y)=>Array.from({length:w},(_,x)=>terrain(x,y)))
// 四邻里没有同类的孤格并进旁边的地表：地板交界在格角切斜边，孤零零一格会被切成两个对顶的小三角，像贴图坏了。
const soil=c=>/[1-7]/.test(c)?'#':/[ab]/.test(c)?':':c
for(let y=0;y<h;y++)for(let x=0;x<w;x++){
 const c=map[y][x],near=[[1,0],[-1,0],[0,1],[0,-1]].map(([a,b])=>map[y+b]?.[x+a]).filter(Boolean).map(soil)
 if(!'.:;#'.includes(c)||near.includes(c))continue
 map[y][x]=near.filter(n=>n!=='~').sort((p,q)=>near.filter(n=>n===q).length-near.filter(n=>n===p).length)[0]??c
}
// 砂岩下铺沙地，开采后露出沙底。
scene.floor.rows=map.map(row=>row.map(soil).join(''))
scene.relief.rows=map.map(row=>row.join('').replace(/[^1-7ab]/g,'.'))
fs.writeFileSync(file,JSON.stringify(scene,null,2)+'\n')
