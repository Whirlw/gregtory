import * as T from 'three'
import {BLOCK,bounded,snap,wrap} from './grid.js'
import {RIM,NONE} from './soil.js'
export const pitch=1.16
const FACES=['east','south','west','north','up','down'],STEPS=[[1,0,0],[0,1,0],[-1,0,0],[0,-1,0],[0,0,1],[0,0,-1]]
const noise=(x,y)=>{
 let h=Math.imul(x,374761393)^Math.imul(y,668265263)
 h=Math.imul(h^h>>>13,1274126177)
 return ((h^h>>>16)>>>0)/4294967296
}
// 占地的宽、深、高：朝向为奇数时宽深互换。朝向是俯视顺时针转过几个 90°。
export function extent(item,rot=0){
 const [w,d,h]=item?.size??[1,1,1]
 return rot&1?[d,w,h]:[w,d,h]
}
// 把数据包里按朝向 0 写的占地格偏移和面，换算到朝向 rot。锚点始终是占地的西北下角。
export function turn(item,rot,[dx,dy,dz]=[0,0,0],face){
 const [w,d]=item.size??[1,1,1],f=typeof face==='string'?FACES.indexOf(face):face
 return [[...[[dx,dy],[d-1-dy,dx],[w-1-dx,d-1-dy],[dy,w-1-dx]][rot],dz],f<4?(f+rot)%4:f]
}
// 世界按 32×32 的块存，没装入的块什么都不占。旧地图开局把所有的块一次建好，开放世界随镜头装入和释放。
// 块里一层建了东西才有 Layer；岩体另存，每层 34×34，外圈一格是邻块的岩体，画这一块不用等邻块。
const AREA=BLOCK*BLOCK,WIDE=BLOCK+2,SOLID=255
class Layer{
 // cells 是每格的机器编号，多格机器的每个占地格都填；owner 是该格所属机器的锚点格，空格为 -1。
 // links 是管道自己的六向连接状态（东、南、西、北、上、下各一位），masks 是核心算出的机器各面连通情况。
 cells=new Uint16Array(AREA);owner=new Float64Array(AREA).fill(-1);rots=new Uint8Array(AREA);links=new Uint8Array(AREA);masks=new Uint8Array(AREA)
}
class Block{
 layers=[];rocks=[];things=new Set();rev=0;floor=null;stamp=0
 constructor(x,y){this.x=x;this.y=y}
 layer(z){return this.layers[z]??=new Layer}
 // 局部坐标从 -1 到 32。0 是空气，SOLID 是挡着岩体、自己不是岩体的格（地图外面、埋着的矿），其余是岩体的种类。
 rock(x,y,z){return this.rocks[z]?.[x+1+WIDE*(y+1)]??0}
 set(x,y,z,v){(this.rocks[z]??=new Uint8Array(WIDE*WIDE))[x+1+WIDE*(y+1)]=v}
}
const lookup=read=>new Proxy({},{get:(_,i)=>read(+i)})
// grid 是格号的换算（见 grid.js），固定大小的地图可以直接给 [宽, 深, 层数]。land 是地板的种类，固定大小的地图还带每格的地板。
export class Chunks{
 constructor(scene,grid,registry,models,land){
  if(Array.isArray(grid))grid=bounded(grid)
  this.layers=Array.from({length:grid.n},()=>new T.Group())
  // 开放世界里一块的岩体不分层，合成一批。
  this.hills=new T.Group()
  scene.add(...this.layers,this.hills)
  Object.assign(this,{grid,registry,models,land,n:grid.n})
  this.blocks=new Map()
  // 多格的东西各一条：机器按 Id 或锚点格，资源点按锚点格。占到几块就被几块引用，没有块引用了才消失。
  this.things=new Map();this.anchored=new Map();this.ground=new Map()
  // 每格六个面上装的舱室 ID，只有声明了舱位的机器才有。
  this.hatches=new Map();this.ports=new Map()
  this.areas=new Map()
  this.rocky=[null]
  // 已装入的各种机器各有几台（管道是几格），各层建了几格。
  this.tally=[];this.built=[]
  // 上次 changed 之后内容变过的块，小地图按它重画。stamp 随每次改动加一。
  this.fresh=new Set();this.stamp=0
  // 外面按下标读一格：chunks.cells[格]。没装入的格读到的和空格一样，要分清用 known。
  // 机器的锚点格可能在没装入的块里，它的编号和朝向从登记的那一条读。
  const read=(name,none,own=()=>none)=>lookup(i=>{const [l,k]=this.find(i);if(l)return l[name][k];const t=this.machine(i);return t?own(t):none})
  this.cells=read('cells',0,t=>t.kind);this.owner=read('owner',-1,t=>t.i);this.rots=read('rots',0,t=>t.rot);this.links=read('links',0);this.masks=read('masks',0)
  // 资源点：锚点格到数据包里的资源点定义，岩体也算。它们不在 cells 里。
  this.spots={get:i=>this.things.get('s'+i)?.item??this.rocky[this.rock(i)]??undefined}
  if(!grid.endless)for(let y=0;y<grid.h;y+=BLOCK)for(let x=0;x<grid.w;x+=BLOCK){
   this.blocks.set(this.slot(x,y),new Block(x,y))
  }
 }
 // 块的键：西北角底层那格的格号。
 slot(x,y){return this.grid.index(snap(x),snap(y),0)}
 block(x,y){return this.blocks.get(this.slot(x,y))}
 index(x,y,z){return this.grid.index(x,y,z)}
 point(i){return this.grid.point(i)}
 find(i){
  if(!(i>=0))return []
  const [x,y,z]=this.point(i),b=this.block(x,y)
  return [b?.layers[z],x-snap(x)+BLOCK*(y-snap(y))]
 }
 // 这一格的内容是不是已经知道。地图外面和没装入的块都不知道，上面不能放东西。
 known(i){
  if(!(i>=0))return false
  const [x,y,z]=this.point(i)
  return z<this.n&&!!this.block(x,y)
 }
 // 这一格底下的地板，land.kinds 里的一种；没有地面或不知道是 undefined。
 floor(x,y){
  const {land}=this
  if(!land)return
  if(land.cells)return land.kinds[land.cells[x+y*this.grid.w]]
  const b=this.block(x,y)
  return b&&land.kinds[b.floor[x-b.x+RIM+(BLOCK+2*RIM)*(y-b.y+RIM)]]
 }
 // 岩体：山的一格，采一次就没了。和核心同一条规则：有一面挨着空气才看得见、采得到，
 // 空气是不是岩体的邻格和顶层上面的天，地图边和地面不算。返回种类在 rocky 里的下标，不是岩体是 0。
 rock(i){
  if(!(i>=0))return 0
  const [x,y,z]=this.point(i),b=this.block(x,y),v=b?b.rock(x-b.x,y-b.y,z):0
  return v===SOLID?0:v
 }
 bare(i){
  const [x,y,z]=this.point(i),b=this.block(x,y)
  return !b||this.open(b,x-b.x,y-b.y,z)
 }
 open(b,x,y,z){
  return z+1===this.n||!b.rock(x,y,z+1)||z>0&&!b.rock(x,y,z-1)||!b.rock(x-1,y,z)||!b.rock(x+1,y,z)||!b.rock(x,y-1,z)||!b.rock(x,y+1,z)
 }
 // 这格上的资源点的锚点格，没有是 undefined。
 origin(i){return this.ground.get(i)??(this.rock(i)?i:undefined)}
 // 这格上的资源点定义，没有是 undefined。
 spot(i){return this.spots.get(this.origin(i))}
 // 改一格岩体，外圈里有它的邻块一起改。
 carve(x,y,z,v){
  for(const a of new Set([snap(x-1),snap(x+1)]))for(const c of new Set([snap(y-1),snap(y+1)])){
   const b=this.blocks.get(this.grid.index(a,c,0))
   if(b)b.set(x-b.x,y-b.y,z,v)
  }
 }
 // 采掉一块岩体：它自己和六个邻格的区块重画，原先埋着的邻格露出来。
 dig(i){
  if(!this.rock(i))return
  const [x,y,z]=this.point(i),dirty=new Map()
  this.carve(x,y,z,0)
  this.stamp++
  for(const d of [null,...STEPS]){
   const j=d?this.step(i,d):i
   if(j>=0)this.mark(dirty,j,true)
  }
  this.redraw(dirty)
 }
 // 机器放在 cover 这些格上，地面答不答应（同核心的 grounded）：bad 是落在立不住东西的地板上的格，
 // miss 是机器要的那种地板一格也没踩到。只管第一层。
 grounded(cover,item){
  const bad=[]
  if(!this.land)return {bad,miss:false}
  let met=!item.floor
  for(const c of cover){
   const [x,y,z]=this.point(c)
   if(z)continue
   const k=this.floor(x,y)
   if(!k||k.solid===false&&k.id!==item.floor)bad.push(c)
   else if(k.id===item.floor)met=true
  }
  return {bad,miss:!met}
 }
 // 机器放在锚点 i、朝向 rot 时占的所有格；有一格出界就返回 null。
 cover(i,item,rot=0){
  const [x,y,z]=this.point(i),[w,d,h]=extent(item,rot),list=[]
  if(z+h>this.n)return null
  for(let c=0;c<h;c++)for(let b=0;b<d;b++)for(let a=0;a<w;a++){
   const j=this.index(x+a,y+b,z+c)
   if(j<0)return null
   list.push(j)
  }
  return list
 }
 // 所在机器的锚点格；空格和管道返回自身。
 root(i){
  const o=this.owner[i]
  return o>=0?o:i
 }
 // 锚点格上的机器，没有是 undefined。
 machine(i){
  if(!(i>=0))return
  const t=this.anchored.get(this.index(...this.corner(i)))?.get(i)
  return t&&this.things.get('s'+i)!==t?t:undefined
 }
 // 还空着、装得下舱室 id 的舱位：[格, 面] 的列表，格和面都按机器的朝向换算过。
 free(id){
  const list=[]
  for(const {item,rot,i} of [...this.things.values()].filter(t=>t.item.sockets).sort((a,b)=>a.i-b.i)){
   const [x,y,z]=this.point(i)
   for(const s of item.sockets){
    if(s.hatch||s.accepts&&!s.accepts.includes(id))continue
    const [[a,b,c],f]=turn(item,rot,s.cell,s.face),cell=this.index(x+a,y+b,z+c)
    if(!this.hatches.get(cell)?.[f])list.push([cell,f])
   }
  }
  return list
 }
 // 方向依次是东、南、西、北、上、下；出界返回 -1。
 neighbor(i,d){return this.step(i,STEPS[d])}
 step(i,[dx,dy,dz]){
  const [x,y,z]=this.point(i)
  return z+dz>=0&&z+dz<this.n?this.index(x+dx,y+dy,z+dz):-1
 }
 pipe(i){return this.registry[this.cells[i]]?.type==='pipe'}
 // 建成了多少：机器的台数和管道的格数，count 是一种机器有几台。只数已装入的块。
 count(id){return this.tally[id]??0}
 census(){
  let machines=0,pipes=0
  this.tally.forEach((n,id)=>{if(this.registry[id].pipe)pipes+=n;else machines+=n})
  return {machines,pipes}
 }
 // 已装入的块里离 (x,y) 不到 r 格的，声音按它找附近的东西。
 *near(x,y,r){
  for(const b of this.blocks.values())if(x>b.x-r&&x<b.x+BLOCK+r&&y>b.y-r&&y<b.y+BLOCK+r)yield b
 }
 // 一块里某一列最上面的东西：[定义, 层]，没有是 undefined。x、y 是块内的格。地上的资源点垫底。
 summit(b,x,y){
  const k=x+BLOCK*y
  for(let z=Math.max(b.layers.length,b.rocks.length)-1;z>=0;z--){
   const id=b.layers[z]?.cells[k],r=b.rock(x,y,z)
   if(id)return [this.registry[id],z]
   if(r%SOLID)return [this.rocky[r],z]
  }
  const s=this.spots.get(this.ground.get(this.index(b.x+x,b.y+y,0)))
  return s&&[s,0]
 }
 // 地面上这一格有没有东西，装饰据此让开。
 taken(x,y){
  const b=this.block(x,y)
  if(!b)return false
  const u=x-b.x,v=y-b.y
  return b.layers[0]?.cells[u+BLOCK*v]>0||b.rock(u,v,0)>0||this.ground.has(this.index(x,y,0))
 }
 // 画着的东西最高到第几层。
 roof(){let t=0;for(const a of this.areas.values())t=Math.max(t,a.roof);return t}
 // 锚在这一块里的机器和资源点。
 *lodged(b){
  const s=this.grid.endless?BLOCK:16
  for(let z=0;z<this.n;z++)for(let y=b.y;y<b.y+BLOCK;y+=s)for(let x=b.x;x<b.x+BLOCK;x+=s)yield*this.anchored.get(this.index(x,y,z))?.values()??[]
 }
 // 取走变过的块。
 changed(){const list=[...this.fresh].map(k=>this.blocks.get(k)).filter(Boolean);this.fresh.clear();return list}
 // 一格属于哪一批。固定大小的地图按 16×16 一层一批；开放世界一块一层一批，岩体不分层另成一批。
 // 左上角的键是格号，岩体那批取负。
 mark(dirty,i,rock){
  const [x,y,z]=this.point(i),{endless}=this.grid,s=endless?BLOCK:16,left=snap(x,s),top=snap(y,s),all=endless&&rock
  const key=all?-1-this.index(left,top,0):this.index(left,top,z)
  if(!dirty.has(key))dirty.set(key,{key,left,top,z:all?null:z})
  this.touch(x,y)
 }
 touch(x,y){const k=this.slot(x,y),b=this.blocks.get(k);if(b){b.stamp++;this.fresh.add(k)}}
 redraw(dirty){for(const area of dirty.values())this.rebuild(area)}
 // 写一格占地。admit 给时只写这些块。
 write(i,id,owner,rot=0,admit){
  const [x,y,z]=this.point(i),b=this.block(x,y)
  if(!b||admit&&!admit.has(b))return
  const l=b.layers[z]
  if(!id&&!l)return
  const {cells,owner:o,rots,links,masks}=b.layer(z),k=x-snap(x)+BLOCK*(y-snap(y)),old=cells[k]
  if(old){this.built[z]--;if(this.registry[old].type==='pipe')this.tell(old,-1)}
  if(id){this.built[z]=(this.built[z]??0)+1;if(this.registry[id].type==='pipe')this.tell(id,1)}
  cells[k]=id;o[k]=owner;rots[k]=rot
  if(!id)links[k]=masks[k]=0
 }
 // 登记一件多格的东西：key 是 m 或 s 开头的键，i 是锚点格，list 是占的格。refs 是引用它的块。
 enter(key,thing){
  this.things.set(key,thing);if(thing.kind)this.tell(thing.kind,1)
  const k=this.index(...this.corner(thing.i))
  if(!this.anchored.has(k))this.anchored.set(k,new Map())
  this.anchored.get(k).set(thing.i,thing)
 }
 tell(id,n){this.tally[id]=(this.tally[id]??0)+n}
 leave(key){
  const thing=this.things.get(key)
  if(!thing)return
  this.things.delete(key);if(thing.kind)this.tell(thing.kind,-1)
  const k=this.index(...this.corner(thing.i)),list=this.anchored.get(k)
  list?.delete(thing.i)
  if(!list?.size)this.anchored.delete(k)
  for(const b of thing.refs??[])b.things.delete(key)
  return thing
 }
 corner(i){const [x,y,z]=this.point(i),s=this.grid.endless?BLOCK:16;return [snap(x,s),snap(y,s),z]}
 // 固定大小的地图：核心下发的编辑。
 patch({edits,base,masks=[],ports=[],hatches=[],spots}){
  const dirty=new Map(),{endless}=this.grid
  this.stamp++
  if(base===null){
   for(const key of [...this.things.keys()])if(key[0]==='m')this.leave(key)
   this.ports.clear();this.hatches.clear();this.tally=[];this.built=[]
   for(const b of this.blocks.values()){b.layers=[];b.stamp++;this.fresh.add(this.slot(b.x,b.y))}
   for(const [k,a] of this.areas)dirty.set(k,a)
  }
  // 模型挂在锚点格所在的区块上，所以占地格有变化时刷新的是锚点的区块。
  const mark=i=>{if(i>=0)this.mark(dirty,this.root(i))}
  // 管道外形只看自己的连接状态，另加上下邻格是不是机器，所以改动只波及本格，以及上下紧挨着的管道。
  const fill=(i,item,rot,id)=>{
   this.leave('m'+i)
   if(id&&item.type!=='pipe')this.enter('m'+i,{i,item,rot,kind:id})
   for(const c of this.cover(i,item,rot)??[i]){
    mark(c)
    this.write(c,id,id?i:-1);this.ports.delete(c);this.hatches.delete(c)
    for(const d of [4,5]){const j=this.neighbor(c,d);if(j>=0&&this.pipe(j))mark(j)}
   }
  }
  // 编辑项只列锚点：[格, 编号, 连接, 朝向]，朝向为 0 时省略。拆除或换成别的东西时先清掉原来的整块占地。
  for(const [i,id,links,rot=0] of edits){
   const old=this.cells[i]
   if(old&&old!==id)fill(i,this.registry[old],this.rots[i],0)
   if(id)fill(i,this.registry[id],rot,id)
   else mark(i)
   const [l,k]=this.find(i)
   if(l){l.links[k]=links;l.rots[k]=id?rot:0}
  }
  if(spots){
   for(const b of this.blocks.values()){
    b.rocks.forEach((r,z)=>r.forEach((v,k)=>{const x=k%WIDE-1,y=Math.floor(k/WIDE)-1;if(v&&v!==SOLID&&x>=0&&y>=0&&x<BLOCK&&y<BLOCK)mark(this.index(b.x+x,b.y+y,z))}))
    b.rocks=[]
   }
   for(const [key,t] of this.things)if(key[0]==='s'){mark(t.i);this.leave(key)}
   this.ground.clear();this.rocky=[null]
   // 地图外面不是空气。
   if(!endless)for(const b of this.blocks.values())for(let z=0;z<this.n;z++)b.rocks[z]=this.rim(b)
   for(const [i,item] of spots){
    mark(i)
    const [x,y,z]=this.point(i)
    if(item.rock){this.carve(x,y,z,this.sort(item));continue}
    this.enter('s'+i,{i,item,rot:0})
    // 高出世界顶的那几层不算。
    const [a,b,c]=item.size??[1,1,1]
    for(const j of this.cover(i,{size:[a,b,Math.min(c,this.n-z)]})??[i])this.ground.set(j,i)
   }
  }
  for(const [i,p] of ports)this.ports.set(i,p)
  for(const [i,h] of hatches){this.hatches.set(i,h);mark(i)}
  for(const [i,mask] of masks){
   const [l,k]=this.find(i)
   if((l?.masks[k]??0)===mask)continue
   const [x,y,z]=this.point(i)
   this.block(x,y).layer(z).masks[k]=mask;mark(i)
  }
  this.redraw(dirty)
  return dirty.size
 }
 // 岩体的种类在 rocky 里的下标，没见过的加上。
 sort(item){
  const k=this.rocky.indexOf(item)
  return k>0?k:this.rocky.push(item)-1
 }
 rim(b){
  const {w,h}=this.grid,r=new Uint8Array(WIDE*WIDE)
  for(let y=-1;y<=BLOCK;y++)for(let x=-1;x<=BLOCK;x++)if(b.x+x<0||b.y+y<0||b.x+x>=w||b.y+y>=h)r[x+1+WIDE*(y+1)]=SOLID
  return r
 }
 // 开放世界：装入一块，data 是 wire.js 解开的内容。已经装着的整块换掉。返回实例和数组占的字节数。
 load(data){
  const {x,y,rev}=data,dirty=new Map(),key=this.slot(x,y),b=new Block(x,y)
  this.blocks.has(key)&&this.drop(x,y,dirty)
  b.rev=rev;b.floor=data.floor
  this.blocks.set(key,b);this.touch(x,y)
  data.rocks.forEach((r,z)=>{if(r)b.rocks[z]=r})
  if(b.rocks.length)this.mark(dirty,key,true)
  for(const s of data.spots)this.sprout(b,s,dirty)
  for(const m of data.machines)this.erect(m,rev,[b],dirty)
  for(const p of data.pipes)this.lay(p,dirty)
  this.redraw(dirty)
  return this.weigh(b)
 }
 sprout(b,{x,y,z,item,bare},dirty){
  const i=this.index(x,y,z),key='s'+i,old=this.things.get(key)
  if(i<0)return
  const [w,d,h]=item.size??[1,1,1],list=this.cover(i,{size:[w,d,Math.min(h,this.n-z)]})??[i]
  // 只在外圈里的资源点不归这一块，它挡不挡岩体已经写在外圈里了。
  if(!list.some(c=>{const [a,e]=this.point(c);return a>=b.x&&a<b.x+BLOCK&&e>=b.y&&e<b.y+BLOCK}))return
  const t=old??{i,item,rot:0,list,refs:new Set()}
  t.refs.add(b);b.things.add(key)
  if(!old){this.enter(key,t);for(const c of list)this.ground.set(c,i)}
  else if(t.bare===bare)return
  t.bare=bare
  this.mark(dirty,i)
 }
 // 立起一台机器，跨块的只有一份。blocks 是知道它的块；别的块里已经有同一个 Id 时，新的版本说了算。
 erect(m,rev,blocks,dirty){
  const i=this.index(m.x,m.y,m.z),key='m'+m.id,old=this.things.get(key),admit=new Set(blocks)
  if(i<0)return
  let t=old
  if(old&&rev>old.rev&&m.sign!==old.sign){this.raze(key,dirty);for(const b of old.refs)admit.add(b);t=null}
  if(!t){
   t={i,id:m.id,sign:m.sign,rev,kind:m.kind,item:this.registry[m.kind],rot:m.rot,list:this.cover(i,this.registry[m.kind],m.rot)??[i],refs:new Set(),stopped:m.stopped,mask:m.mask}
   this.enter(key,t);this.ports.set(i,m.ports)
   for(const [c,h] of m.hatches)this.hatches.set(this.index(...c),h)
   this.mark(dirty,i)
  }
  t.rev=Math.max(t.rev,rev)
  for(const b of admit){t.refs.add(b);b.things.add(key)}
  for(const c of t.list){this.write(c,t.kind,i,t.rot,admit);this.shake(c,dirty)}
 }
 // 上下紧挨着的管道跟着机器变样。
 shake(c,dirty){for(const d of [4,5]){const j=this.neighbor(c,d);if(j>=0&&this.pipe(j))this.mark(dirty,j)}}
 raze(key,dirty){
  const t=this.leave(key)
  if(!t)return
  this.mark(dirty,t.i)
  for(const c of t.list){
   if(key[0]==='s'){this.ground.delete(c);continue}
   this.write(c,0,-1);this.hatches.delete(c);this.shake(c,dirty)
   this.touch(...this.point(c))
  }
  this.ports.delete(t.i)
  return t
 }
 lay([x,y,z,kind,links],dirty){
  const i=this.index(x,y,z)
  if(!this.known(i))return
  this.mark(dirty,i)
  this.write(i,kind,kind?i:-1)
  const [l,k]=this.find(i)
  if(l)l.links[k]=kind?links:0
 }
 // 释放一块。给 dirty 时调用方自己重画。
 drop(x,y,dirty){
  const key=this.slot(x,y),b=this.blocks.get(key),own=dirty??new Map()
  if(!b)return
  for(const l of b.layers)if(l)for(const id of l.cells)if(id&&this.registry[id].type==='pipe')this.tell(id,-1)
  b.layers.forEach((l,z)=>{for(const id of l.cells)if(id)this.built[z]--})
  this.blocks.delete(key);this.fresh.delete(key)
  for(const k of [...b.things]){
   const t=this.things.get(k)
   t.refs.delete(b)
   if(!t.refs.size)this.raze(k,own)
  }
  // 这一块自己的批都作废。锚在这里、别的块还看得见的机器会重新建一批。
  for(const [k,a] of this.areas)if(a.left===b.x&&a.top===b.y)own.set(k,a)
  if(!dirty)this.redraw(own)
 }
 // 改一批格子，坐标都是绝对的，跨块的改动一次给全。blocks 是接受这次改动的块。
 apply({rev,set=[],gone=[],pipes=[],air=[],bare=[]},blocks){
  const dirty=new Map(),list=new Set(blocks)
  for(const id of gone){const t=this.things.get('m'+id);if(t&&t.rev<=rev)this.raze('m'+id,dirty)}
  for(const m of set){
   const [w,d]=extent(this.registry[m.kind],m.rot),on=blocks.filter(b=>m.x<b.x+BLOCK&&m.x+w>b.x&&m.y<b.y+BLOCK&&m.y+d>b.y)
   if(on.length)this.erect(m,rev,on,dirty)
  }
  for(const p of pipes)if(list.has(this.block(p[0],p[1])))this.lay(p,dirty)
  for(const [x,y,z] of air){
   this.carve(x,y,z,0)
   for(const b of blocks)if(x>=b.x-1&&x<=b.x+BLOCK&&y>=b.y-1&&y<=b.y+BLOCK)this.mark(dirty,this.slot(b.x,b.y),true)
  }
  for(const [x,y,z] of bare){
   const i=this.index(x,y,z),t=this.things.get('s'+i)
   if(t&&!t.bare){t.bare=true;this.mark(dirty,i)}
  }
  for(const b of blocks)b.rev=rev
  this.redraw(dirty)
  return dirty.size
 }
 // 一块占的字节：自己的数组和各批的实例矩阵。
 weigh(b){
  let n=b.rocks.reduce(s=>s+WIDE*WIDE,0)+b.layers.reduce(s=>s+AREA*13,0)
  for(const a of this.areas.values())if(a.left===b.x&&a.top===b.y)n+=a.bytes??0
  return n
 }
 // 一批里要画的东西：[次序, 模型, 格号, x, y, z, 资源点或岩体的定义]，按自北向南、自西向东排。
 collect({left,top,z}){
  const {models,grid}=this,out=[],span=grid.endless?BLOCK:16,b=this.block(left,top)
  const rocks=(r,z)=>{
   for(let y=top-b.y,v=0;v<span;v++,y++)for(let x=left-b.x,u=0;u<span;u++,x++){
    const id=r[x+1+WIDE*(y+1)]
    if(!id||id===SOLID)continue
    // 岩体：露着的画成岩石，同层顶面相接；埋着的是一块黑，切层时看到的山体内部。
    const up=z+1===this.n||!b.rock(x,y,z+1),side=up?(b.rock(x,y-1,z)?0:1)|(b.rock(x+1,y,z)?0:2)|(b.rock(x,y+1,z)?0:4)|(b.rock(x-1,y,z)?0:8):0,item=this.rocky[id]
    out.push([v*span+u,models.rock(item,this.open(b,x,y,z),up,side),this.index(b.x+x,b.y+y,z),b.x+x,b.y+y,z,item])
   }
  }
  if(z==null){b?.rocks.forEach(rocks);return out}
  if(b&&!grid.endless&&b.rocks[z])rocks(b.rocks[z],z)
  const l=b?.layers[z]
  if(l)for(let y=top-b.y,v=0;v<span;v++,y++)for(let x=left-b.x,u=0;u<span;u++,x++){
   const k=x+BLOCK*y,item=this.registry[l.cells[k]]
   if(item?.type!=='pipe')continue
   const beside=z=>{const id=b.layers[z]?.cells[k];return id>0&&this.registry[id].type!=='pipe'}
   out.push([v*span+u,models.tile(item,{links:l.links[k],above:beside(z+1),below:beside(z-1)}),l.owner[k],b.x+x,b.y+y,z])
  }
  for(const [i,t] of this.anchored.get(this.index(left,top,z))??[]){
   const [x,y]=this.point(i),{item,rot}=t,at=(y-top)*span+x-left
   if(t.id===undefined&&this.spots.get(i)===item){
    // 埋着的矿和埋着的岩体一个样，分不出来。
    if(t.bare===false){
     out.push([at,models.rock(item,false),i,x,y,z,item]);continue
    }
    // 树和矿块各缓存两个朝向，仍按区块合批。半圈不改变占地和拾取锚点。
    out.push([at,models.tile(item,{rot:['wood','stone','earth'].includes(item.class)&&noise(wrap(x),wrap(y))>.5?2:0}),i,x,y,z,item]);continue
   }
   // 机器接口的外观跟随该面端口的资源单位。
   const port=this.ports.get(i),mask=t.mask??this.masks[i],face=port&&[0,1,2,3].map(j=>mask&1<<j&&port[j]?port[j].resource?models.unit(port[j].resource):'item':'').join()
   // 有舱位的机器：按舱位顺序列出各自装着的舱室，空舱位为空串。
   const hatch=item.sockets?.map(s=>{
    const [[a,b,c],f]=turn(item,rot,s.cell,s.face)
    return this.hatches.get(this.index(x+a,y+b,z+c))?.[f]??''
   })
   out.push([at,models.tile(item,{mask,port:face,rot,hatch}),i,x,y,z])
  }
  return out.sort((a,b)=>a[0]-b[0])
 }
 rebuild(area){
  const {key,left,top,z}=area,{models}=this,{endless}=this.grid,old=this.areas.get(key)
  if(old){
   for(const mesh of old.group.children)mesh.dispose()
   old.group.removeFromParent()
   this.areas.delete(key)
  }
  const batches=new Map()
  for(const e of this.collect(area)){
   if(!batches.has(e[1]))batches.set(e[1],[])
   batches.get(e[1]).push(e)
  }
  if(!batches.size)return
  const group=new T.Group(),matrix=new T.Matrix4(),next={key,left,top,z,group,bytes:0,roof:0}
  for(const [model,list] of batches){
   const mesh=new T.InstancedMesh(model.geometry,model.material,list.length),first=list[0]
   mesh.userData.cells=list.map(e=>e.slice(2,6))
   mesh.castShadow=mesh.receiveShadow=true
   // 投影用自己的深度材质：玻璃不挡光（见 models.js 的 depth）。
   mesh.customDepthMaterial=models.depth
   // 描边按此区分管道和机器：相连的管段之间不画线。
   // 岩体同理：一座山是连着的一整块，格与格之间只在高低错开时才画线。
   mesh.userData.rock=!!model.rock
   mesh.userData.pipe=!!model.rock||!first[6]&&this.registry[this.cells[first[2]]]?.type==='pipe'
   list.forEach(([,,i,x,y,z,spot],j)=>{
    next.roof=Math.max(next.roof,z+(model.rock?1:(spot??this.registry[this.cells[i]])?.size?.[2]??1))
    // 开放世界的实例位置从批的西北角算起，整批跟着世界原点挪；旧地图直接用坐标。
    const u=endless?x-left:x,v=endless?y-top:y,hx=wrap(x),hy=wrap(y)
    matrix.makeTranslation(u,z*pitch,v)
    if(spot?.class==='wood')matrix.elements[5]=.78+.22*noise(hx+37,hy)
    // 两格见方的露头在占地内缩放、偏移，避免相邻矿块排成等距的队列。
    if((spot?.class==='stone'||spot?.class==='earth')&&!model.rock&&spot.size[0]===2&&spot.size[1]===2){
     const scale=.68+.32*noise(hx+19,hy),margin=1-scale
     matrix.makeScale(scale,scale,scale)
     matrix.setPosition(u+margin*(noise(hx,hy+15)*1.5-.25),z*pitch,v+margin*(noise(hx+12,hy)*1.5-.25))
    }
    mesh.setMatrixAt(j,matrix)
   })
   mesh.computeBoundingSphere()
   group.add(mesh);next.bytes+=list.length*64
  }
  this.areas.set(key,next)
  if(endless)this.settle(next)
  ;(z==null?this.hills:this.layers[z]).add(group)
 }
 // 把一批（不给就是全部）挪到相对世界原点的位置。
 settle(area){
  const {x,y}=this.grid
  for(const a of area?[area]:this.areas.values())a.group.position.set(a.left-x,0,a.top-y)
 }
 // 当前层上方怎么画。above 为真全画。否则机器和管道不画，岩体看 flat：
 // flat 为真（铺着网格板，正要建东西）同机器一样按当前层切平，看得清这一层哪里是石头、哪里能建；
 // 平时山画全，只有当前层那一格不是岩体的那几柱不画上面的：挖进山里的洞掀掉顶，看得见里面。
 // 岩体是一格一个实例，不画的缩成零。只重写内容或画法变了的批，返回有没有，阴影图据此重画。
 show(layer,above,flat){
  const state=[layer,above,flat].join(),m=new T.Matrix4(),none=new T.Matrix4().makeScale(0,0,0)
  const all=z=>z<=layer||above
  let moved=false
  this.layers.forEach((g,z)=>g.visible=all(z)||!flat)
  for(const a of this.areas.values()){
   const b=this.block(a.left,a.top),now=state+','+(b?.stamp??0)
   if(a.shown===now)continue
   // 新建的批画法和建的时候一样就不用重写矩阵。
   let cut=false
   for(const mesh of a.group.children){
    if(!mesh.userData.rock){mesh.visible=all(a.z);continue}
    mesh.visible=true
    const hidden=mesh.userData.cells.map(([,x,y,z])=>!(all(z)||!flat&&b?.rock(x-b.x,y-b.y,layer)>0))
    if(!hidden.includes(true)&&!mesh.userData.cut)continue
    cut=true;mesh.userData.cut=hidden.includes(true)
    const {endless}=this.grid
    mesh.userData.cells.forEach(([,x,y,z],j)=>mesh.setMatrixAt(j,hidden[j]?none:m.makeTranslation(endless?x-a.left:x,z*pitch,endless?y-a.top:y)))
    mesh.instanceMatrix.needsUpdate=true
   }
   moved||=cut||a.shown?.split(',',3).join()!==state
   a.shown=now
  }
  return moved
 }
}
export {NONE}
