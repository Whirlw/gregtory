import {Quaternion,Euler} from 'three'
import {M} from './models.js'

const color=(m,c)=>({...m,c:c??m.c}),wood=color(M.wood,0xc48a4c)
const dim=(c,k)=>(c>>16)*k<<16|(c>>8&255)*k<<8|(c&255)*k
const ring=(x,y,r,n=16)=>Array.from({length:n},(_,i)=>{
 const a=i*2*Math.PI/n
 return [x+r*Math.cos(a),y+r*Math.sin(a)]
})
// 空手采集，四指向掌心卷起，拇指压在食指和中指外侧。
export function fist(models){
 return models.model('hand|fist',b=>{
  const skin=0xe7a46d,light=0xffc38a,crease=0x995038
  b.solid([3,0,1],[13,5,9],M.blue)
  b.solid([3,4,1],[13,9,9],skin)
  b.solid([1,6,0],[15,13,8],skin,{rot:[Math.PI,0,0],bevel:1.5})
  b.solid([1,8,6],[15,14,9],crease)
  for(const [i,end] of [15.5,16,15,13.5].entries()){
   const x=1+i*3.5
   b.solid([x,end-5,-.6],[x+3.3,end,3],light,{rot:[Math.PI,0,0],bevel:.8})
   b.solid([x,end-6,1],[x+3.3,end,11],light,{bevel:.85})
   b.solid([x,end-8,8],[x+3.3,end-5,10],skin,{bevel:.5})
  }
  // 指根伸出掌侧，拇指下沿留一道深色指缝，小尺寸也能和四指分开。
  b.solid([-1,5,4],[4,11,12],skin,{rot:[0,.32,0],bevel:1.2})
  b.solid([0,6.5,10],[8.5,11.5,12],0x753a26,{rot:[0,-.2,0],bevel:.4})
  b.solid([0,6.5,11],[8,10.5,14.5],0xffcf99,{rot:[0,-.2,0],bevel:1})
 })
}
function shaft(b,start,end=21,r=1.25,m=wood){
 b.drum([8,4],[start,end],r,m,{axis:'y',n:10})
}
function grip(b){
 shaft(b,11,21,2.1,wood)
 shaft(b,10,12,1.8,M.cast)
 shaft(b,20,22,2,M.wood)
}
function cog(b,m,r,n){
 const teeth=[]
 for(let i=0;i<n;i++)for(const [t,d] of [[0,r-2.4],[.12,r],[.55,r],[.67,r-2.4]]){
  const a=(i+t)*2*Math.PI/n
  teeth.push([8+d*Math.cos(a),8+d*Math.sin(a)])
 }
 const hole=ring(8,8,r*.35,8)
 b.prism(teeth,[1,4],m,{holes:[hole],bevel:.35})
 b.prism(ring(8,8,r*.54),[4,5.5],m,{holes:[hole],bevel:.35})
}
function chunk(b,x,y,z,r,m,turn=0){
 b.drum([x,y],[z,z+r*.7],r*.65,m,{top:r,n:5,turn})
 b.drum([x,y],[z+r*.7,z+r*1.5],r,m,{top:r*.52,n:5,turn})
}
function frame(b,m){
 b.solid([1,1,0],[15,15,14],M.cast)
 for(const x of [0,13])for(const y of [0,13])b.solid([x,y,0],[x+3,y+3,15],m,{bevel:.5})
 for(const h of [0,12])b.solid([0,0,h],[16,16,h+3],m)
 for(const y of [3,12])b.solid([3,y,14],[13,y+1,16],M.iron,{bevel:0})
}
function spool(b,m,n){
 for(let i=0;i<n;i++)b.prism(ring(8,8,8),[i*3,i*3+2],m,{holes:[ring(8,8,5)],bevel:.45})
}
function pcb(b,m){
 b.solid([-1,1,1],[17,15,3],m,{bevel:.5})
 for(let x=1;x<16;x+=3){
  b.solid([x,12,3],[x+1.6,15,4],M.bronze,{bevel:0})
  b.solid([x,3,3],[x+1,10,4],M.copper,{bevel:0})
 }
}
const shapes={
 raw_ore(b,m){
  chunk(b,7,8,0,8,M.ore,.7)
  chunk(b,5,6,8,4.5,m)
  chunk(b,11,8,6,5,m,.5)
  chunk(b,7,13,2,3,m,1)
 },
 crushed(b,m){
  for(const [x,y,r] of [[4,5,4],[11,4,4.5],[9,10,5],[2,13,3],[15,12,2.5]])chunk(b,x,y,0,r,m,x)
 },
 purified(b,m){
  // 一堆大小均匀的小颗粒：底下一圈，中间叠两层。
  for(const [x,y,h,t] of [[8,8,5,.3],[3,4,0,0],[8,2,0,.5],[13,4,0,1],[15,9,0,.2],[12,14,0,.7],[6,15,0,.4],[1,10,0,.9],[5,8,3,.6],[11,8,3,.1],[8,12,2.5,.8],[8,5,3.5,1.1]])chunk(b,x,y,h,2.9,m,t)
 },
 dust(b,m){
  for(const [x,y,r,h] of [[6,6,7.6,10],[11,5,5,4],[8,10,4,3],[0,10,2.5,1.6],[16,11,1.6,1.6],[7,18,1.6,1.4],[18,4,1.5,1.2],[12,16,1.2,1]])
   b.drum([x,y],[0,h],r,m,{n:12,top:r*.14})
 },
 ingot(b,m){
  b.solid([-1,3,0],[17,13,7],m,{inset:[1.5,2,1.5,2],rise:5})
 },
 plate(b,m){
  b.solid([0,0,0],[16,16,2.5],m,{bevel:.6})
 },
 rod(b,m){
  shaft(b,-5,21,1.7,m)
 },
 bolt(b,m){
  shaft(b,0,15,2.5,m)
  for(let y=6;y<16;y+=3)shaft(b,y,y+1.5,3.1,m)
  b.drum([8,4],[-3,2],5,m,{axis:'y',n:6})
 },
 gear(b,m){cog(b,m,11,10)},
 small_gear(b,m){cog(b,m,8,7)},
 wire(b,m){
  spool(b,m,3)
  b.drum([14,2],[7,18],1.4,m,{axis:'x'})
 },
 gem(b,m){
  b.drum([8,8],[0,7],4,m,{top:9,n:6})
  b.drum([8,8],[7,13],9,m,{top:4,n:6})
 },
 coal(b,m){
  b.prism([[0,9],[2,4],[9,0],[15,4],[17,11],[11,16],[3,14]],[2,8],m,{bevel:1.5})
  b.prism([[1,8],[4,4],[10,1],[8,8],[3,12]],[9,12],color(m,0x78849b),{bevel:1})
  b.prism([[11,4],[15,6],[15,11],[9,14]],[9,11],color(m,0x373c48),{bevel:1})
 },
 coke(b,m){
  chunk(b,7,7,0,8,m,.3)
  chunk(b,13,11,0,5,m,1)
  chunk(b,3,13,0,4,m,2)
  for(const [x,y,h,r] of [[6,8,12,1.9],[9,6,12,1.2],[13,11,7.5,1.7],[3,13,6,1.3]])
   b.drum([x,y],[h,h+1],r,M.pit,{n:5})
 },
 flint(b,m){
  b.prism([[0,11],[4,4],[14,0],[16,7],[12,14],[6,16]],[1,4],m,{bevel:1})
  b.prism([[3,10],[13,2],[11,10],[6,14]],[5,7],m,{bevel:.8})
 },
 clay(b,m){
  // 揉成一团的泥，边上掉了一小块。
  for(const [x,y,r] of [[7,7,8],[14.5,13,3.4]]){
   b.drum([x,y],[0,r*.5],r*.8,m,{top:r})
   b.drum([x,y],[r*.5,r],r,m,{top:r*.8})
   b.drum([x,y],[r,r*1.3],r*.8,m,{top:r*.35})
  }
 },
 brick(b,m){
  for(const y of [0,8])b.solid([0,y,0],[16,y+7.5,5],m)
  for(const x of [0,8])b.solid([x,0,5],[x+7.5,16,10],m)
 },
 red_brick(b,m){
  b.solid([-1,3,0],[17,13,6],m,{bevel:.7})
  for(const x of [3,8,13])b.drum([x,8],[6,7],1.6,M.ore,{n:6})
 },
 resin(b,m){
  b.drum([8,8],[0,5],5,m,{top:7})
  b.drum([8,8],[5,10],7,m,{top:4.5})
  b.drum([8,8],[10,18],4.5,m,{top:.5})
  b.drum([14,12],[0,4],3,m,{top:1})
 },
 pipe(b,m){
  for(const [a,z,r] of [[0,16,5],[0,3,6.5],[13,16,6.5]])b.prism(ring(8,8,r),[a,z],m,{holes:[ring(8,8,3.6)],bevel:.4})
 },
 firebox(b,m){
  b.solid([0,0,0],[16,16,13],m)
  b.solid([3,15,1],[13,17,9],M.cast)
  b.solid([4,16,2],[12,17.5,7],M.pit)
  for(const x of [5,8,11])b.solid([x,17,2],[x+1,18,5],M.fire,{bevel:0})
  b.prism(ring(8,8,6,8),[13,15],M.iron,{holes:[ring(8,8,4,8)]})
  b.drum([8,8],[13,14],4,M.pit)
 },
 hull(b,m){
  frame(b,m)
  b.solid([3,3,15],[13,13,16],M.cast)
  b.drum([8,8],[16,17],4,m,{n:6})
  for(const h of [4,7,10])b.solid([3,15,h],[13,16,h+1],m,{bevel:0})
 },
 lv_hull(b,m){
  frame(b,m)
  b.solid([3,3,15],[13,13,16],M.blue)
  b.solid([3,15,3],[13,16,12],M.blue)
  b.prism([[8,4],[11,4],[9,7],[12,7],[6,12],[7,9],[5,9]],[16,17],M.warn)
 },
 piston(b,m){
  shaft(b,-3,12,2,M.bright)
  shaft(b,-5,-2,6,M.steel)
  shaft(b,6,16,5,m)
  shaft(b,17,18,3.5,M.steel)
  for(const y of [5,15])shaft(b,y,y+2,5.8,M.cast)
 },
 motor(b,m){
  shaft(b,-1,14,6,M.iron)
  for(let y=1;y<12;y+=3)shaft(b,y,y+2,6.6,m)
  for(const y of [-2,12])shaft(b,y,y+3,7,M.steel)
  shaft(b,15,20,2.5,M.bright)
 },
 pump(b,m){
  b.solid([1,1,0],[15,15,3],M.iron)
  b.drum([8,8],[3,10],7,m)
  b.drum([8,8],[10,12],6,M.steel)
  b.drum([8,8],[12,16],4,M.iron)
  b.drum([8,8],[16,17],2.8,M.pit)
  b.drum([10,7],[9,18],3,M.steel,{axis:'x'})
  b.drum([10,7],[17,19],4,M.iron,{axis:'x'})
 },
 arm(b,m){
  const cable=color(M.copper,0xe16c36)
  b.prism([[10,5],[12,6],[8,12],[8,18],[6,18],[6,11]],[1,3],cable)
  b.prism([[17,7],[21,12],[21,17],[18,21],[14,21],[10,18],[11,16],[15,19],[17,19],[19,16],[19,13],[15,8]],[1,3],cable)
  b.prism([[8,4],[10,4],[13,11],[12,13]],[3,5],M.cast,{bevel:.4})
  b.prism([[15,4],[18,6],[12,19],[9,17]],[3,6],M.cast,{bevel:.5})
  b.prism([[15,7],[17,7],[13,15],[11,15]],[6,7],M.bright)
  b.prism([[11,11],[15,13],[13,16],[9,14]],[5,8],M.iron,{bevel:.4})
  b.prism([[4,0],[17,3],[16,6],[4,3]],[3,6],M.iron,{bevel:.5})
  b.prism([[7,.5],[13,2],[13,4],[7,2.5]],[6,7],M.bright)
  for(const s of [-1,1]){
   const jaw=[[6,0],[3,5],[-2,5],[-4,2],[-2,2],[-1,3],[2,3],[4,0]]
   b.prism(jaw.map(([x,y])=>[x,2+s*y]),[4,6],M.steel,{bevel:.35})
  }
  for(const [x,y,r] of [[5,2,2],[16,5,3.5],[10,18,3]]){
   b.solid([x-r,y-r,3],[x+r,y+r,8],m,{bevel:1})
   b.drum([x,y],[8,9],r*.72,M.pit,{n:6})
   b.drum([x,y],[9,10],r*.36,M.bright,{n:6})
  }
 },
 board(b,m){pcb(b,m)},
 circuit(b,m){
  pcb(b,m)
  b.solid([3,3,3],[12,11,6],M.pit)
  for(const x of [1,12])for(const y of [4,7,10])b.solid([x,y,3],[x+2,y+1,5],M.bright,{bevel:0})
  b.solid([14,4,3],[16,9,6],M.warn)
 },
 cell(b,m){
  b.drum([8,8],[2,14],6,m)
  for(const h of [0,13])b.drum([8,8],[h,h+3],6.6,M.steel)
  b.drum([8,8],[16,18],3.5,M.cast,{n:6})
  b.drum([8,8],[18,19],2.5,m)
  for(const x of [2,13])b.solid([x,7,2],[x+1,9,14],M.iron,{bevel:0})
 },
 log(b,m){
  shaft(b,-2,17,6,m)
  shaft(b,17,18,5,wood)
  shaft(b,18,19,2.5,M.wood)
 },
 plank(b,m){
  for(const y of [1,6,11])b.solid([-1,y,0],[17,y+4.7,3],m,{bevel:.5})
 },
 rubber(b,m){
  for(let i=0;i<3;i++)b.solid([0,2,i*3],[16,14,i*3+3],m,{rot:[0,i*.16,0]})
 },
 cable(b,m){
  shaft(b,-3,15,4,m)
  shaft(b,15,20,2.5,M.copper)
  shaft(b,-5,-3,2.5,M.copper)
 },

 axe(b,m){
  shaft(b,-2)
  b.prism([[4,-1],[10,-1],[15,-2],[15.5,1],[15,4],[13,8],[11,3.5],[9,2.5],[4,3]],[2.5,5.5],m,{bevel:.45})
  b.prism([[14,-1.7],[15,-2],[15.5,1],[15,4],[13,8],[12,6],[13.6,3]],[5.3,6.3],color(m,m.light))
  b.solid([6.3,-1.5,2],[9.7,3.5,6.5],m,{bevel:.5})
 },
 pickaxe(b,m){
  shaft(b,-1)
  b.prism([[-3,6],[0,2],[5,0],[11,0],[16,2],[19,6],[14,3.8],[10,3],[6,3],[2,3.8]],[2.7,5.3],m,{bevel:.4})
  b.solid([6,-.5,2],[10,4,6.5],m,{bevel:.6})
 },
 shovel(b,m){
  shaft(b,4,17,1.15)
  b.prism([[8,-6],[12,-3],[12.5,4],[3.5,4],[4,-3]],[3,4.5],m,{bevel:.4})
  b.prism([[4,-3],[8,-6],[12,-3],[8,-4]],[4.5,5.5],color(m,m.light))
  b.drum([8,4.5],[-1,7],.4,m,{axis:'y',top:1.6})
  b.prism([[7,15],[9,15],[12,19],[12,22],[4,22],[4,19]],[3,5],wood,{holes:[[[8,17],[10.5,20.5],[5.5,20.5]]]})
 },
 hammer(b,m){
  shaft(b,-1)
  b.solid([1.5,-1.5,.5],[14.5,5.5,7.5],m)
  for(const x of [0,13])b.solid([x,-2.2,-.2],[x+3,6.2,8.2],m,{bevel:.8})
 },
 mortar(b,m){
  b.drum([8,8],[0,2],5.5,m)
  b.drum([8,8],[2,10],4.5,m,{top:8.5,open:true})
  b.prism(ring(8,8,8.6),[10,12],m,{holes:[ring(8,8,6.6)],bevel:.4})
  b.drum([8,8],[8,11],6.8,color(M.pit,m.dark))
  b.drum([11,6],[8,22],1.5,wood,{top:2.4,rot:[-.3,0,-.5]})
 },
 file(b,m){
  grip(b)
  b.solid([5.7,-5,3],[10.3,11,5],m,{bevel:.5})
  for(let y=-3;y<10;y+=2)b.solid([6,y,4.5],[10,y+1,5.5],color(m,m.light),{rot:[0,.32,0],bevel:0})
 },
 saw(b,m){
  const teeth=Array.from({length:5},(_,i)=>[[9,11-i*4],[13,10-i*4]]).flat()
  b.prism([[5,-8],[4,11],...teeth,[11,-8]],[3,4.5],m)
  b.prism([[3,9],[12,9],[14,17],[4,17]],[2,6],wood,{holes:[[[6,11],[10,11],[11,15],[6,15]]],bevel:.5})
 },
 wrench(b,m){
  b.prism([[3,-3],[5,-5],[5,0],[8,1.5],[11,0],[11,-5],[13,-3],[14,1],[12,4],[9.6,5],[9.6,16],[12,18],[12,22],[10,24],[6,24],[4,22],[4,18],[6.4,16],[6.4,5],[4,4],[2,1]],[3,5],m,{holes:[ring(8,20,2.6,6)],bevel:.45})
 },
 wire_cutter(b,m){
  for(const s of [-1,1]){
   const p=a=>a.map(([x,y])=>[8+s*x,y])
   b.prism(p([[2,-5],[4,-2],[4,2],[1,6],[4,12],[2,13],[-1,7],[-2,4],[1,0]]),[3,5],m,{bevel:.35})
   b.prism(p([[1.5,10],[4,9],[6,20],[3,20]]),[2,6],color(M.rubber,0xc14b31),{bevel:.5})
  }
  b.drum([8,5],[4,6.5],2.6,m)
  b.drum([8,5],[6.5,7.5],1.2,M.cast)
 },
 screwdriver(b,m){
  shaft(b,-4,12,1.1,m)
  b.solid([6.3,-7,3.4],[9.7,-3,4.6],m,{bevel:.3})
  shaft(b,8,10,2.8,M.cast)
  shaft(b,10,20,3,M.warn)
  shaft(b,18,21,3,M.rubber)
 },
}

const special={'base:log':'log','base:rubber':'rubber','base:plank':'plank','base:cable':'cable','base:coal':'coal','base:coke':'coke'}
const tools=new Set(['axe','pickaxe','shovel','hammer','mortar','file','saw','wrench','wire_cutter','screwdriver'])
// 深色件在深底上还要给背光面留一档明度。
const tones={'base:coal':0x4e5360,'base:rubber':0x555963,'base:cable':0x494e58,'base:flint':0x484e61}
const green=color(M.grey,0x327956)
const surface={
 coal:M.rubber,coke:M.concrete,
 log:M.wood,plank:M.wood,rubber:M.rubber,cable:M.rubber,cell:M.water,
 raw_ore:M.concrete,crushed:M.concrete,dust:M.concrete,purified:M.concrete,clay:color(M.concrete,0xb59078),
 brick:M.firebrick,red_brick:color(M.concrete,0xb45d42),firebox:M.brick,resin:color(M.warn,0xe38119),
 pipe:M.bronze,hull:M.bronze,piston:M.bronze,motor:M.copper,pump:M.blue,arm:M.steel,board:green,circuit:green,
}
// 工具模型保留建模坐标，静态图标和采集序列各自摆姿势。
const diagonal=new Quaternion().setFromEuler(new Euler(.43,.6,0,'YXZ')).multiply(new Quaternion().setFromEuler(new Euler(0,-.76,0)))
// 物品的模型。外形按资源的 icon 取，tint 是主色。
// 还没建模、但图集里有同名贴图的，先立一张贴图占位，只给测试用；再没有的，流体是罐，其余是粉末。
export function itemModel(models,art,resources,id,materials={}){
 const r=resources[id]
 if(!r)return
 const icon=special[id]??r.icon,own=Object.hasOwn(shapes,icon),card=!own&&art.drawn(icon),key=own?icon:r.unit==='ml'?'cell':'dust'
 const a=materials[r.tool?.material]
 // 工具材料的颗粒强度定表面：很粗的是石头，有一点的是糙铁，没有的是光亮的金属。
 const base=a?a.grain>=30?M.concrete:a.grain?M.iron:M.steel:surface[key]??M.steel
 const m=color(base,tones[a?.id??id]??a?.tint??r.tint)
 // 松散的料整片朝上，受光最足，底色压一档才不发白。
 if(key==='dust'||key==='purified')m.c=dim(m.c,.84)
 m.light=a?.light??0xe2e6e9
 m.dark=a?.dark??M.cast.c
 // 只在首次拼好时调整整件的摆放，缓存命中时不能再转一次。
 let built=false
 const {geometry}=models.model('item|'+id,b=>{
  if(card)b.decal([8,8],0,16,art.layers(id))
  else shapes[key](b,m)
  built=true
 })
 if(built){
  if(card)geometry.rotateX(.66).rotateY(.6)
  else if(key==='arm')geometry.rotateX(.38).rotateY(.6)
  else if(key==='mortar')geometry.rotateY(-.6).rotateX(-.3).rotateY(.6)
 }
 return {geometry,pose:tools.has(key)?diagonal:null}
}
